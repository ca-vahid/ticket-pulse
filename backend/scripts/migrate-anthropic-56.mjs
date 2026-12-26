// One-off settings migration (26 Dec 2026): saved AI settings that name Claude Sonnet 5.5 move to Sonnet 5.6, and Opus 4.8 / 5.5 to Opus 5.6.
//
//   DATABASE_URL=... node scripts/migrate-anthropic-56.mjs                        # dry run: prints the diff
//   DATABASE_URL=... node scripts/migrate-anthropic-56.mjs --apply --undo <file>  # writes, after saving the old values
//
// Run only after a release that knows the 5.6 models: an older one sends settings they reject.
import fs from 'node:fs';
import prisma from '../src/services/prisma.js';

const MAP = { 'claude-sonnet-5-5': 'claude-sonnet-5-6', 'claude-opus-5-5': 'claude-opus-5-6', 'claude-opus-4-8': 'claude-opus-5-6' };
const FROM = Object.keys(MAP);
const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo') ? process.argv[process.argv.indexOf('--undo') + 1] : null;
const SKIP_WORKSPACES = [6, 7, 8, 9]; // sandboxes
if (APPLY && !UNDO) throw new Error('--apply needs --undo <file>');

const rows = await prisma.aiProviderSetting.findMany({
  where: { workspaceId: { notIn: SKIP_WORKSPACES }, OR: [{ primaryModel: { in: FROM } }, { fallbackModel: { in: FROM } }] },
  select: { id: true, workspaceId: true, operation: true, primaryModel: true, fallbackModel: true, lastChangedBy: true },
  orderBy: [{ workspaceId: 'asc' }, { operation: 'asc' }],
});
// The older per-workspace model only seeds operations that have no saved row yet; keep it in step.
const configs = await prisma.assignmentConfig.findMany({
  where: { workspaceId: { notIn: SKIP_WORKSPACES }, llmModel: { in: ['claude-sonnet-5', 'claude-sonnet-5-5'] } },
  select: { id: true, workspaceId: true, llmModel: true },
});
if (APPLY) fs.writeFileSync(UNDO, JSON.stringify({ aiProviderSetting: rows, assignmentConfig: configs }, null, 1), { flag: 'wx' });
for (const r of rows) {
  const data = {};
  if (MAP[r.primaryModel]) data.primaryModel = MAP[r.primaryModel];
  if (MAP[r.fallbackModel]) data.fallbackModel = MAP[r.fallbackModel];
  console.log(`ws${r.workspaceId} ${r.operation}: ${r.primaryModel} -> ${data.primaryModel || 'same'} | fallback ${r.fallbackModel} -> ${data.fallbackModel || 'same'}`);
  if (APPLY) await prisma.aiProviderSetting.update({ where: { id: r.id }, data: { ...data, lastChangedBy: 'model-migration 2026-12-26 (Claude 5.6)' } });
}
for (const c of configs) {
  console.log(`ws${c.workspaceId} assignment_configs: ${c.llmModel} -> claude-sonnet-5-6`);
  if (APPLY) await prisma.assignmentConfig.update({ where: { id: c.id }, data: { llmModel: 'claude-sonnet-5-6' } });
}
console.log(`${APPLY ? 'UPDATED' : 'DRY RUN, would update'} ${rows.length} settings and ${configs.length} configs.`);
await prisma.$disconnect();
