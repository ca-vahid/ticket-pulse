import prisma from './prisma.js';
import { requesterTitle } from '../utils/requesterTitle.js';
import { departmentOf } from '../utils/requesterDepartment.js';
import { currentDepartmentMap } from './departmentMapService.js';

/**
 * Who a hardware request is for (22 Dec 2026). The ticket's requester is often
 * not that person: HR's notice files every new hire's ticket. The laptop held in
 * Assetron knows its owner and follows a change of person; a request with only
 * hand-entered hardware keeps the owner on the approval rows. No answer, or the
 * same person as the requester → null, and callers show the requester as before.
 */
const lc = (v) => String(v || '').trim().toLowerCase();

const isRequester = (owner, email, name) => (owner.email ? owner.email === lc(email) : lc(owner.name) === lc(name));

/** Map(requestGroupId → { name, email }) for the groups that carry an owner. */
export async function ownersByGroup(groupIds) {
  const ids = [...new Set((groupIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const [holds, rows] = await Promise.all([
    Promise.resolve().then(() => prisma.assetronReservation.findMany({
      where: { requestGroupId: { in: ids } }, orderBy: { itemIndex: 'asc' },
      select: { requestGroupId: true, recipientEmail: true, recipientName: true },
    })).catch(() => []),
    Promise.resolve().then(() => prisma.ticketApproval.findMany({
      where: { requestGroupId: { in: ids }, OR: [{ requestedForEmail: { not: null } }, { requestedForName: { not: null } }] },
      select: { requestGroupId: true, requestedForEmail: true, requestedForName: true },
    })).catch(() => []),
  ]);
  const people = new Map();
  for (const h of holds || []) {
    if (!h?.recipientEmail || !h.requestGroupId) continue;
    const list = people.get(h.requestGroupId) || [];
    if (!list.some((p) => p.email === lc(h.recipientEmail))) list.push({ email: lc(h.recipientEmail), name: h.recipientName || h.recipientEmail });
    people.set(h.requestGroupId, list);
  }
  for (const [id, list] of people) {
    out.set(id, list.length === 1 ? list[0] : { email: null, name: list.map((p) => p.name).join(' and ') });
  }
  for (const r of rows || []) {
    if (!r?.requestGroupId || out.has(r.requestGroupId) || !(r.requestedForName || r.requestedForEmail)) continue;
    out.set(r.requestGroupId, { email: lc(r.requestedForEmail) || null, name: r.requestedForName || r.requestedForEmail });
  }
  return out;
}

/**
 * The owner of one request when it is not the ticket's requester, with the
 * facts an approver sees. `through` = the requester's name.
 */
export async function requestedFor(approval, requester = null) {
  if (!approval?.requestGroupId) return null;
  const owner = (await ownersByGroup([approval.requestGroupId])).get(approval.requestGroupId);
  if (!owner || isRequester(owner, requester?.email, requester?.name)) return null;
  const row = owner.email ? await Promise.resolve().then(() => prisma.requester.findFirst({
    where: { email: { equals: owner.email, mode: 'insensitive' } },
    select: { jobTitle: true, entraJobTitle: true, department: true, entraDepartment: true, entraOfficeLocation: true, entraCity: true },
  })).catch(() => null) : null;
  return {
    name: owner.name,
    email: owner.email,
    title: row ? requesterTitle(row) : null,
    department: row ? departmentOf(row, currentDepartmentMap()) : null,
    location: row?.entraOfficeLocation || row?.entraCity || null,
    through: requester?.name || requester?.email || null,
  };
}

/** Inbox and history rows: the owner beside the requester, one query per list. */
export async function withRequestedFor(items) {
  const owners = await ownersByGroup((items || []).map((a) => a.requestGroupId));
  return (items || []).map((a) => {
    const owner = owners.get(a.requestGroupId);
    if (!owner || isRequester(owner, a.requesterEmail, a.requesterName)) return a;
    return { ...a, requestedForName: owner.name, requestedForEmail: owner.email };
  });
}
