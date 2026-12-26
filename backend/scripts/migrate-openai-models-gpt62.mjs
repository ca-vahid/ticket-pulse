// One-off settings migration (26 Dec 2026): GPT-6.1 Sol -> GPT-6.2 Sol, same
// provider and same jobs. Luna rows are left alone.
//
//   node scripts/migrate-openai-models-gpt62.mjs                        # dry run
//   node scripts/migrate-openai-models-gpt62.mjs --apply --undo <file>  # writes
//
// Run only after a release whose default OpenAI model is gpt-6.2-sol.
import fs from 'node:fs';
import prisma from '../src/services/prisma.js';

const FROM = 'gpt-6.1-sol';
const TO = 'gpt-6.2-sol';
const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo') ? process.argv[process.argv.indexOf('--undo') + 1] : null;
if (APPLY && !UNDO) throw new Error('--apply needs --undo <file>');

const rows = await prisma.aiProviderSetting.findMany({
  where: { workspaceId: { notIn: [6, 7, 8, 9] }, OR: [{ primaryModel: FROM }, { fallbackModel: FROM }] },
  select: { id: true, workspaceId: true, operation: true, primaryModel: true, fallbackModel: true, lastChangedBy: true },
  orderBy: [{ workspaceId: 'asc' }, { operation: 'asc' }],
});
if (APPLY) fs.writeFileSync(UNDO, JSON.stringify(rows, null, 1), { flag: 'wx' });
for (const r of rows) {
  const data = {};
  if (r.primaryModel === FROM) data.primaryModel = TO;
  if (r.fallbackModel === FROM) data.fallbackModel = TO;
  console.log(`ws${r.workspaceId} ${r.operation}: ${Object.keys(data).join(' + ')} -> ${TO}`);
  if (APPLY) await prisma.aiProviderSetting.update({ where: { id: r.id }, data: { ...data, lastChangedBy: 'model-migration 2026-12-26' } });
}
console.log(`${APPLY ? 'UPDATED' : 'DRY RUN, would update'} ${rows.length} settings.`);
await prisma.$disconnect();
