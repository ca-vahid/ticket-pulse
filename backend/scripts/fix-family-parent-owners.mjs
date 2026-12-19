// QA 12-18 #4: open onboarding / offboarding family parents in IT (ws1) that
// are not with the Comings & Goings owner (Settings → Comings & Goings,
// hr_lifecycle_settings.parent_assignee_tech_id) go back to that owner. Older
// families adopted from FreshService kept their FreshService owner.
//
// Every move goes through the app's own assignment service (assignTicket for a
// Ticket Pulse ticket, updateFsTicket for a FreshService one), so the activity
// row, the notifications and the FreshService write-back are the normal ones,
// and each ticket gets a short internal note:
//   "Family tickets stay with the Comings & Goings owner."
//
// WHAT --apply SENDS: for every ticket moved, ONE assignment notification to
// the owner (e-mail / Teams, as any assignment), the "ticket assigned"
// workflows fire as usual, and a FreshService-born ticket is written back to
// FreshService. The links in those messages use PUBLIC_APP_URL, so --apply
// refuses to run unless it is set to the https address of the live app
// (a local run once mailed localhost links).
/* eslint-disable no-console */
//
//   Dry run (default: lists what would move, writes nothing, sends nothing):
//     DATABASE_URL=... node scripts/fix-family-parent-owners.mjs
//   Apply (writes the undo file first, then moves):
//     PUBLIC_APP_URL=https://<live app> DATABASE_URL=... node scripts/fix-family-parent-owners.mjs --apply --undo scripts/.undo/family-parent-owners-1218.json
//   Undo (puts each ticket back with its earlier owner, while it is still with the Comings & Goings owner):
//     DATABASE_URL=... node scripts/fix-family-parent-owners.mjs --restore scripts/.undo/family-parent-owners-1218.json [--apply]
//
// Keep undo files in backend/scripts/.undo/ (git-ignored) or a scratchpad,
// never in a tracked folder. IT (ws1) only; open family parents only.
import {
  existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const WORKSPACE_ID = 1;
export const NOTE = 'Family tickets stay with the Comings & Goings owner.';
export const SCRIPT_ACTOR = Object.freeze({ name: 'Ticket Pulse (family ticket owner)', email: null, role: 'automation', technicianId: null });
const KINDS = ['onboarding', 'offboarding'];
const CLOSED = ['Resolved', 'Closed', 'Deleted', 'Spam'];

const refOf = (t) => (t.origin === 'ticketpulse' && t.nativeNumber ? `TP-${t.nativeNumber}` : (t.freshserviceTicketId ? `#${t.freshserviceTicketId}` : `ticket ${t.id}`));

/**
 * What would move: { owner: { id, name } | null, moves: [{ ticketId, ref, origin, kind, personName, fromTechId, fromName }], skipped: [...] }.
 * Reads only.
 */
export async function planFamilyOwnerFix({ prisma, statusService, workspaceId = WORKSPACE_ID } = {}) {
  const settings = await prisma.hrLifecycleSettings.findUnique({ where: { workspaceId }, select: { parentAssigneeTechId: true } });
  const ownerId = Number(settings?.parentAssigneeTechId) || null;
  if (!ownerId) return { owner: null, moves: [], skipped: [], reason: 'No Comings & Goings owner is set for this workspace.' };
  const owner = await prisma.technician.findFirst({ where: { id: ownerId, workspaceId }, select: { id: true, name: true, isActive: true } });
  if (!owner?.isActive) return { owner: owner ? { id: owner.id, name: owner.name } : null, moves: [], skipped: [], reason: 'The Comings & Goings owner is not an active agent here.' };

  const families = await prisma.hrLifecycleFamily.findMany({
    where: { workspaceId, status: 'open', kind: { in: KINDS }, parentTicketId: { not: null } },
    select: { id: true, kind: true, personName: true, parentTicketId: true },
    orderBy: { id: 'asc' },
  });
  const ids = [...new Set(families.map((f) => f.parentTicketId))];
  const tickets = ids.length ? await prisma.ticket.findMany({
    where: { id: { in: ids }, workspaceId },
    select: {
      id: true, origin: true, nativeNumber: true, freshserviceTicketId: true, status: true, assignedTechId: true,
      assignedTech: { select: { id: true, name: true } },
    },
  }) : [];
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const moves = [];
  const skipped = [];
  for (const f of families) {
    const t = byId.get(f.parentTicketId);
    if (!t) { skipped.push({ familyId: f.id, why: 'parent ticket not found' }); continue; }
    const base = statusService ? await statusService.resolveBaseStatus(workspaceId, t.status).catch(() => null) : null;
    if (CLOSED.includes(t.status) || CLOSED.includes(base)) continue; // open parents only
    if (Number(t.assignedTechId) === ownerId) continue;
    moves.push({
      ticketId: t.id,
      ref: refOf(t),
      origin: t.origin,
      familyId: f.id,
      kind: f.kind,
      personName: f.personName || null,
      fromTechId: t.assignedTechId ?? null,
      fromName: t.assignedTech?.name || null,
    });
  }
  return { owner: { id: owner.id, name: owner.name }, moves, skipped };
}

/** Move one ticket through the app's own assignment service. */
async function moveTo(ticketService, move, techId, workspaceId, { restore = false } = {}) {
  // A restore puts back a fact (the earlier owner): it passes the family guard on purpose.
  const options = { allowAssignableOnly: true, assignableOnlyFact: true, ...(restore ? { familyOwnerBypass: true } : {}) };
  if (move.origin === 'ticketpulse') {
    return ticketService.assignTicket(move.ticketId, workspaceId, techId, { ...SCRIPT_ACTOR }, options);
  }
  return ticketService.updateFsTicket(move.ticketId, workspaceId, { assignedTechId: techId }, { ...SCRIPT_ACTOR }, options);
}

/** Apply a plan: move each ticket to the owner and leave the note. Returns { moved, failed }. */
export async function applyFamilyOwnerFix({ ticketService, plan, workspaceId = WORKSPACE_ID, log = console.log }) {
  const out = { moved: [], failed: [] };
  for (const m of plan.moves) {
    try {
      await moveTo(ticketService, m, plan.owner.id, workspaceId);
      await ticketService.addPrivateNote(m.ticketId, workspaceId, { bodyHtml: `<p>${NOTE}</p>` }, { ...SCRIPT_ACTOR })
        .catch((err) => log(`  ${m.ref}: moved, but the note was not added (${err.message})`));
      out.moved.push(m.ref);
      log(`  ${m.ref}: ${m.fromName || 'nobody'} -> ${plan.owner.name}`);
    } catch (err) {
      out.failed.push({ ref: m.ref, error: err.message });
      log(`  ${m.ref}: NOT moved (${err.message})`);
    }
  }
  return out;
}

/** --apply sends notifications with links: PUBLIC_APP_URL must be the live https address. Pure. */
export function applyRefusal(env = process.env) {
  const url = String(env.PUBLIC_APP_URL || '').trim();
  if (!url) return 'PUBLIC_APP_URL is not set: --apply sends one assignment notification per ticket, and its links must point at the live app.';
  let parsed;
  try { parsed = new URL(url); } catch { return `PUBLIC_APP_URL is not a URL: ${url}`; }
  if (parsed.protocol !== 'https:') return `PUBLIC_APP_URL must be an https address (got ${url}).`;
  if (/^(localhost|127\.|0\.0\.0\.0|\[?::1\]?)/i.test(parsed.hostname)) return `PUBLIC_APP_URL points at this computer (${url}); use the live app's address.`;
  return null;
}

async function main() {
  const has = (k) => process.argv.includes(k);
  const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
  const APPLY = has('--apply');
  const UNDO = arg('--undo');
  const RESTORE = arg('--restore');
  if (APPLY) {
    const refusal = applyRefusal();
    if (refusal) throw new Error(`${refusal} Nothing was changed.`);
  }
  const { default: prisma } = await import('../src/services/prisma.js');
  const { default: statusService } = await import('../src/services/statusService.js');
  const { default: ticketService } = await import('../src/services/ticketService.js');
  try {
    if (RESTORE) {
      const path = resolve(RESTORE);
      if (!existsSync(path)) throw new Error(`undo file not found: ${path}`);
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      if (saved.kind !== 'family_parent_owners' || Number(saved.workspaceId) !== WORKSPACE_ID) throw new Error('that is not an undo file of this script for ws1');
      const rows = await prisma.ticket.findMany({ where: { id: { in: saved.moves.map((m) => m.ticketId) }, workspaceId: WORKSPACE_ID }, select: { id: true, assignedTechId: true } });
      const now = new Map(rows.map((r) => [r.id, r.assignedTechId]));
      const back = saved.moves.filter((m) => Number(now.get(m.ticketId)) === Number(saved.ownerId));
      const moved = saved.moves.filter((m) => !back.includes(m));
      console.log(`Put back ${back.length} of ${saved.moves.length} (the others have moved on since and are left as they are):`);
      for (const m of back) console.log(`  ${m.ref}: -> ${m.fromName || 'nobody'}`);
      for (const m of moved) console.log(`  ${m.ref}: left (no longer with the Comings & Goings owner)`);
      if (!APPLY) { console.log('\nDry run: nothing written. Add --apply to put them back.'); return; }
      for (const m of back) {
        try {
          await moveTo(ticketService, m, m.fromTechId ?? null, WORKSPACE_ID, { restore: true });
          console.log(`  ${m.ref}: put back`);
        } catch (err) {
          console.log(`  ${m.ref}: NOT put back (${err.message})`);
          process.exitCode = 1;
        }
      }
      return;
    }

    const plan = await planFamilyOwnerFix({ prisma, statusService });
    if (!plan.owner || plan.reason) { console.log(plan.reason || 'No owner.'); return; }
    console.log(`ws${WORKSPACE_ID} Comings & Goings owner: ${plan.owner.name} (#${plan.owner.id})`);
    console.log(`${plan.moves.length} open family parent${plan.moves.length === 1 ? '' : 's'} not with the owner:`);
    for (const m of plan.moves) console.log(`  ${m.ref}  ${m.kind} for ${m.personName || '(no name)'}  now: ${m.fromName || 'nobody'}`);
    for (const s of plan.skipped) console.log(`  family ${s.familyId}: skipped (${s.why})`);
    if (!plan.moves.length) return;
    if (!APPLY) { console.log('\nDry run: nothing written. Add --apply --undo <file> to move them.'); return; }
    if (!UNDO) throw new Error('--apply needs --undo <file> so the change can be put back');
    const undoPath = resolve(UNDO);
    if (existsSync(undoPath)) throw new Error(`undo file already exists, pick a new name: ${undoPath}`);
    mkdirSync(dirname(undoPath), { recursive: true });
    writeFileSync(undoPath, JSON.stringify({
      kind: 'family_parent_owners',
      workspaceId: WORKSPACE_ID,
      ownerId: plan.owner.id,
      ownerName: plan.owner.name,
      writtenAt: new Date().toISOString(),
      moves: plan.moves,
      restore: `node scripts/fix-family-parent-owners.mjs --restore ${UNDO} --apply`,
    }, null, 2));
    console.log(`undo file written: ${undoPath}`);
    const out = await applyFamilyOwnerFix({ ticketService, plan });
    console.log(`\nMoved ${out.moved.length}; failed ${out.failed.length}.`);
    if (out.failed.length) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
