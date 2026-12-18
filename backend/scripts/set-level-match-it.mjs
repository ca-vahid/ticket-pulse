// QA 12-17 (Vahid approved): Level match in IT (ws1) prefers the lowest qualified
// level and widens the score window to 0.25. Goes through the settings service,
// so the change is validated and lands in the rule's own history.
/* eslint-disable no-console */
//
//   Dry run (default — prints what would change, writes nothing):
//     DATABASE_URL=... node scripts/set-level-match-it.mjs
//   Apply (writes the undo file first, then saves):
//     DATABASE_URL=... node scripts/set-level-match-it.mjs --apply --undo scripts/.undo/level-match-it-1217.json
//   Undo (puts back the values the undo file recorded):
//     DATABASE_URL=... node scripts/set-level-match-it.mjs --restore scripts/.undo/level-match-it-1217.json [--apply]
//
// Keep undo files in backend/scripts/.undo/ (git-ignored; the folder is created
// when missing) or in your session scratchpad — never in a tracked folder.
//
// Options: --ws (default 1), --window (default 0.25), --lowest true|false (default true), --by "name".
import {
  existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import prisma from '../src/services/prisma.js';
import levelMatchService from '../src/services/assignmentLevelMatch/levelMatchService.js';
import { normalizeScoreWindow } from '../src/services/assignmentLevelMatch/rules.js';

const has = (k) => process.argv.includes(k);
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const APPLY = has('--apply');
const WS = Number(arg('--ws', '1'));
const BY = arg('--by', 'set-level-match-it script (QA 12-17)');
const UNDO = arg('--undo');
const RESTORE = arg('--restore');
if (!Number.isInteger(WS) || WS < 1) throw new Error('--ws must be a workspace id');
if (WS >= 6 && WS <= 9) throw new Error('sandbox workspaces are out of scope');

const current = await levelMatchService.getSettings(WS, { fresh: true });
if (current.unreadable) throw new Error(`Level match settings of ws${WS} could not be read; nothing done`);

let patch;
if (RESTORE) {
  const path = resolve(RESTORE);
  if (!existsSync(path)) throw new Error(`undo file not found: ${path}`);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  if (Number(saved.workspaceId) !== WS) throw new Error(`the undo file is for ws${saved.workspaceId}, not ws${WS}`);
  patch = { preferLowestLevel: saved.before.preferLowestLevel === true, scoreWindow: saved.before.scoreWindow };
} else {
  const window = normalizeScoreWindow(arg('--window', '0.25'));
  if (window === null) throw new Error('--window must be a number from 0.05 to 0.5');
  patch = { preferLowestLevel: String(arg('--lowest', 'true')).toLowerCase() !== 'false', scoreWindow: window };
}

console.log(`ws${WS} Level match now: mode=${current.mode}, preferLowestLevel=${current.preferLowestLevel}, scoreWindow=${current.scoreWindow}`);
const changes = Object.entries(patch).filter(([k, v]) => current[k] !== v);
if (!changes.length) {
  console.log('Nothing to change: the settings already say that.');
  await prisma.$disconnect();
  process.exit(0);
}
for (const [k, v] of changes) console.log(`  ${k}: ${current[k]} -> ${v}`);

if (!APPLY) {
  console.log('\nDry run: nothing written. Add --apply (and --undo <file> when setting) to save.');
  await prisma.$disconnect();
  process.exit(0);
}

if (!RESTORE) {
  if (!UNDO) throw new Error('--apply needs --undo <file> so the change can be put back');
  const undoPath = resolve(UNDO);
  if (existsSync(undoPath)) throw new Error(`undo file already exists, pick a new name: ${undoPath}`);
  mkdirSync(dirname(undoPath), { recursive: true });
  writeFileSync(undoPath, JSON.stringify({
    kind: 'level_match_settings',
    workspaceId: WS,
    writtenAt: new Date().toISOString(),
    before: { mode: current.mode, preferLowestLevel: current.preferLowestLevel, scoreWindow: current.scoreWindow },
    after: patch,
    restore: `node scripts/set-level-match-it.mjs --ws ${WS} --restore ${UNDO} --apply`,
  }, null, 2));
  console.log(`undo file written: ${undoPath}`);
}

const out = await levelMatchService.saveSettings(WS, patch, { by: BY });
if (out.errors.length) {
  console.error(`Not saved: ${out.errors.join('. ')}`);
  process.exitCode = 1;
} else {
  console.log(`Saved (${out.changes.length} change${out.changes.length === 1 ? '' : 's'}). Now: mode=${out.settings.mode}, preferLowestLevel=${out.settings.preferLowestLevel}, scoreWindow=${out.settings.scoreWindow}`);
}
await prisma.$disconnect();
