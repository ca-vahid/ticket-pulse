// QA 12-21 (Vahid asked): in IT (ws1) the Urgent rule moves an untouched ticket
// after 15 minutes and tells the team after 30 (measured from the first clock
// start, once per ticket). Everything else is kept. Goes through the settings
// service, so the change is validated and audited like a save from the Rules tab.
/* eslint-disable no-console */
//
//   Dry run (default — prints what would change, writes nothing):
//     DATABASE_URL=... node scripts/set-urgent-timings-it.mjs
//   Apply (writes the undo file first, then saves):
//     DATABASE_URL=... node scripts/set-urgent-timings-it.mjs --apply --undo scripts/.undo/urgent-timings-it-1221.json
//   Undo (puts back the values the undo file recorded):
//     DATABASE_URL=... node scripts/set-urgent-timings-it.mjs --restore scripts/.undo/urgent-timings-it-1221.json [--apply]
//
// Keep undo files in backend/scripts/.undo/ (git-ignored; the folder is created
// when missing) or in your session scratchpad — never in a tracked folder.
//
// Options: --ws (default 1), --move (default 15), --tell (default 30), --by "name".
import {
  existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import prisma from '../src/services/prisma.js';
import settingsService from '../src/services/urgentResponse/settingsService.js';

const has = (k) => process.argv.includes(k);
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const APPLY = has('--apply');
const WS = Number(arg('--ws', '1'));
const BY = arg('--by', 'set-urgent-timings-it script (QA 12-21)');
const UNDO = arg('--undo');
const RESTORE = arg('--restore');
const FIELDS = ['clockMoveMinutes', 'clockNotifyMinutes'];
if (!Number.isInteger(WS) || WS < 1) throw new Error('--ws must be a workspace id');
if (WS >= 6 && WS <= 9) throw new Error('sandbox workspaces are out of scope');

const current = await settingsService.getSettings(WS, { suggest: false });
if (current.unreadable) throw new Error(`Urgent response settings of ws${WS} could not be read; nothing done`);
if (!current.persisted) throw new Error(`ws${WS} has no urgent response settings saved; set the rule up in the app first`);

let patch;
if (RESTORE) {
  const path = resolve(RESTORE);
  if (!existsSync(path)) throw new Error(`undo file not found: ${path}`);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  if (saved.kind !== 'urgent_response_timings') throw new Error('this is not an urgent-timings undo file');
  if (Number(saved.workspaceId) !== WS) throw new Error(`the undo file is for ws${saved.workspaceId}, not ws${WS}`);
  patch = Object.fromEntries(FIELDS.map((k) => [k, Number(saved.before[k])]));
} else {
  patch = { clockMoveMinutes: Number(arg('--move', '15')), clockNotifyMinutes: Number(arg('--tell', '30')) };
}
for (const [k, v] of Object.entries(patch)) if (!Number.isInteger(v) || v < 1 || v > 480) throw new Error(`${k} must be a whole number of minutes from 1 to 480`);

console.log(`ws${WS} urgent response now: mode=${current.mode}, move after ${current.clockMoveMinutes} min, tell after ${current.clockNotifyMinutes} min`);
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
    kind: 'urgent_response_timings',
    workspaceId: WS,
    writtenAt: new Date().toISOString(),
    before: Object.fromEntries(FIELDS.map((k) => [k, current[k]])),
    after: patch,
    restore: `node scripts/set-urgent-timings-it.mjs --ws ${WS} --restore ${UNDO} --apply`,
  }, null, 2));
  console.log(`undo file written: ${undoPath}`);
}

try {
  const out = await settingsService.updateSettings(WS, patch, { email: null, name: BY });
  console.log(`Saved (${out.changes.length} change${out.changes.length === 1 ? '' : 's'}, audited). Now: move after ${out.settings.clockMoveMinutes} min, tell after ${out.settings.clockNotifyMinutes} min`);
} catch (err) {
  console.error(`Not saved: ${err.message}`);
  process.exitCode = 1;
}
await prisma.$disconnect();
