// Level match replay of RECORDED runs (QA 12-17). Read-only: no writes, no AI calls.
/* eslint-disable no-console */
//
// Takes the last --days (default 14) of assignment_pipeline_runs in --ws (default 1)
// that carry recommendation.levelMatch, rebuilds each run's candidate list from the
// AI's own recommendations, and decides it twice on the same data:
//   before: the rule as it ran (lightest day wins, score window 0.15)
//   after:  --lowest (default on) and --window (default 0.25)
// Prints counts only — never names: how many picks change, and the level of the
// person picked before and after.
//
//   DATABASE_URL=...connection_limit=1 node scripts/replay-level-match.mjs [--ws 1] [--days 14] [--window 0.25] [--lowest true]
//
// Caveats (printed with the result): skills, leave rows and working hours are
// today's, not the run's ("on shift" and "today" are worked out for the run's moment); the open counts of the
// people the run considered are the ones it recorded, everyone else's are today's.
// Locked runs (urgent rule, Shares, follow-up, escalation, cross-training) stay as
// they were: the rule does not act on them.
import prisma from '../src/services/prisma.js';
import levelMatchService from '../src/services/assignmentLevelMatch/levelMatchService.js';
import {
  LEVELS, SCORE_MARGIN, decide, levelNum, normalizeLevel, normalizeScoreWindow,
} from '../src/services/assignmentLevelMatch/rules.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const WS = Number(arg('--ws', '1'));
const DAYS = Math.min(Math.max(Number(arg('--days', '14')) || 14, 1), 60);
const WINDOW = normalizeScoreWindow(arg('--window', '0.25'));
const LOWEST = String(arg('--lowest', 'true')).toLowerCase() !== 'false';
if (WINDOW === null) throw new Error('--window must be a number from 0.05 to 0.5');
if (WS >= 6 && WS <= 9) throw new Error('sandbox workspaces are out of scope');

const since = new Date(Date.now() - DAYS * 86400000);
const runs = await prisma.$queryRaw`
  select r.id::int run_id, r.ticket_id::int ticket_id, r.created_at, r.recommendation
  from assignment_pipeline_runs r
  where r.workspace_id = ${WS} and r.created_at > ${since} and r.recommendation ? 'levelMatch'
  order by r.created_at asc`;
console.log(`${runs.length} runs with a Level match record in ws${WS}, last ${DAYS} days`);

const tally = {
  runs: runs.length, judged: 0, locked: 0, noLevel: 0, noSkill: 0, noPick: 0, errors: 0,
  changedVsRecorded: 0, changedVsBefore: 0, movedBefore: 0, movedAfter: 0,
};
const levelsBefore = {};
const levelsAfter = {};
const reasonsAfter = {};
const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };
// Load spread (QA 12-17 review): picks per person (ids only, never printed) and the
// today-count gap between the person a move picked and the AI's pick, at that moment.
const picksBefore = new Map();
const picksAfter = new Map();
const gaps = { before: [], after: [] };
const count = (m, id) => m.set(id, (m.get(id) || 0) + 1);
const gapOf = (result, candidates, aiPickId) => {
  const to = candidates.find((c) => c.techId === result.techId);
  const from = candidates.find((c) => c.techId === aiPickId);
  return to && from ? to.today - from.today : null;
};

for (const run of runs) {
  const rec = run.recommendation || {};
  const record = rec.levelMatch || {};
  if (record.locked) { tally.locked += 1; continue; }
  const requiredLevel = rec.requiredLevelSource === 'cross_training' ? null : normalizeLevel(rec.requiredLevel ?? record.requiredLevel);
  if (!requiredLevel) { tally.noLevel += 1; continue; }
  const aiPickId = Number(record.from?.techId) || null;
  if (!aiPickId) { tally.noPick += 1; continue; }
  try {
    const candidates = await levelMatchService.loadCandidates({ workspaceId: WS, ticketId: run.ticket_id, recommendation: rec, now: new Date(run.created_at) });
    // The run's own numbers for the people it considered.
    for (const seen of Array.isArray(record.considered) ? record.considered : []) {
      const c = candidates.find((x) => x.techId === Number(seen.techId));
      if (c) { c.today = Number(seen.today) || 0; c.open = Number(seen.open) || 0; }
    }
    const before = decide({ requiredLevel, aiPickId, candidates, scoreMargin: SCORE_MARGIN, preferLowestLevel: false });
    const after = decide({ requiredLevel, aiPickId, candidates, scoreMargin: WINDOW, preferLowestLevel: LOWEST });
    if (after.outcome === 'no_skill' && before.outcome === 'no_skill') { tally.noSkill += 1; continue; }
    tally.judged += 1;
    const recordedId = Number(record.to?.techId || record.from?.techId) || aiPickId;
    const levelOf = (id) => candidates.find((c) => c.techId === id)?.skill?.level || 'unrated';
    if (before.outcome === 'moved') {
      tally.movedBefore += 1;
      const g = gapOf(before, candidates, aiPickId);
      if (g !== null) gaps.before.push(g);
    }
    if (after.outcome === 'moved') {
      tally.movedAfter += 1;
      bump(reasonsAfter, after.moveReason || 'moved');
      const g = gapOf(after, candidates, aiPickId);
      if (g !== null) gaps.after.push(g);
    }
    count(picksBefore, before.techId);
    count(picksAfter, after.techId);
    if (after.techId !== before.techId) tally.changedVsBefore += 1;
    if (after.techId !== recordedId) tally.changedVsRecorded += 1;
    bump(levelsBefore, levelOf(before.techId));
    bump(levelsAfter, levelOf(after.techId));
  } catch (err) {
    tally.errors += 1;
    console.log(`  run ${run.run_id}: could not replay (${String(err.message).slice(0, 120)})`);
  }
}

const ordered = (m) => Object.fromEntries([...LEVELS, 'unrated'].filter((l) => m[l]).map((l) => [l, m[l]]));
const avg = (m) => {
  const n = LEVELS.reduce((s, l) => s + (m[l] || 0), 0);
  return n ? (LEVELS.reduce((s, l) => s + (m[l] || 0) * levelNum(l), 0) / n).toFixed(2) : '-';
};
console.log(`\nnew rules: preferLowestLevel=${LOWEST}, scoreWindow=${WINDOW} (before: lightest day, window ${SCORE_MARGIN})`);
console.log('runs     :', tally);
console.log('level of the person picked, before:', ordered(levelsBefore), `(average ${avg(levelsBefore)}, basic=1 … expert=4)`);
console.log('level of the person picked, after :', ordered(levelsAfter), `(average ${avg(levelsAfter)})`);
console.log('why the new rule moved:', reasonsAfter);
const busiest = (m) => {
  const total = [...m.values()].reduce((s, n) => s + n, 0);
  const top = Math.max(0, ...m.values());
  return total ? `${top} of ${total} picks (${((100 * top) / total).toFixed(1)}%) for the busiest person; ${m.size} people picked` : '-';
};
const gapLine = (list) => (list.length
  ? `largest ${Math.max(...list)}, average ${(list.reduce((s, n) => s + n, 0) / list.length).toFixed(2)}, moves to someone with 3+ more today: ${list.filter((g) => g >= 3).length} of ${list.length}`
  : 'no moves');
console.log('busiest person, before:', busiest(picksBefore));
console.log('busiest person, after :', busiest(picksAfter));
console.log('today gap at each move (moved-to minus AI pick), before:', gapLine(gaps.before));
console.log('today gap at each move (moved-to minus AI pick), after :', gapLine(gaps.after));
console.log('\nchangedVsBefore = the same data decided with the old and the new settings (the effect of the change).');
console.log('changedVsRecorded = the new pick differs from what the run recorded (includes data that changed since).');
console.log('Caveats: skills and working hours are today\'s; open counts outside the recorded "considered" are today\'s; counts only, no names.');
await prisma.$disconnect();
