/**
 * Names for the To / Cc people on the ticket page (QA 12-18 Q1).
 *
 * POST /api/people/resolve { emails, ticketId? } -> one entry per address:
 *   { email, name, jobTitle, department, office, kind, source }
 *   kind:   agent | requester | mailbox | unknown
 *   source: mailbox | technician | requester | directory | email | null
 *
 * Looked up in this order, first hit wins:
 *   1. the workspace's mailboxes (display name, else its group's name);
 *      a plus address (it+ap12@) counts as its mailbox
 *   2. the workspace's technicians (agents)
 *   3. requesters SEEN IN THIS WORKSPACE: with a ticket here, or a contact
 *      of this workspace. A requester known only to another workspace is
 *      never named here.
 *   4. Entra, only for addresses on this workspace's own domains (its
 *      internal domains and its mailboxes' domains); cached in process. This
 *      names a colleague on our own domain even when their requester row is
 *      only seen in another workspace, exactly as the Cc typeahead does.
 *   5. the name the person sent mail under on THIS ticket (the From name on
 *      its thread entries): kind stays unknown, source 'email'
 *
 * Only what the requester card already shows: name, job title, department,
 * office. Never a phone number, a photo URL or an id. Photos come through the
 * existing /tickets/requester-photo route on the client. Every read is soft.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import azureAdService from './azureAdService.js';

export const MAX_RESOLVE = 50;
const MAX_DIRECTORY_LOOKUPS = 12;
const DIRECTORY_TIMEOUT_MS = 2500;
const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
export const DIRECTORY_ERROR_TTL_MS = 5 * 60 * 1000;
const DIRECTORY_CACHE_MAX = 3000;
const directoryCache = new Map(); // email -> { at, card|null }

export function _clearDirectoryCache() { directoryCache.clear(); }

const soft = (fn, fallback, label) => Promise.resolve().then(fn).catch((err) => {
  logger.warn(`People resolve: ${label} unavailable (${err.message})`);
  return fallback;
});

/** Bare, lowercase addresses from strings or "Name <address>" forms; deduped, in order. */
export function cleanEmails(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const raw = String(item ?? '').trim();
    const angled = raw.match(/<([^<>\s]+@[^<>\s]+)>/);
    const email = (angled ? angled[1] : raw).toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

const domainOf = (email) => String(email).split('@')[1] || '';
/** it+ap12@example.com -> it@example.com */
const withoutPlus = (email) => String(email).replace(/\+[^@]*@/, '@');
const clip = (v) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, 160) : null;
};

const blank = (email) => ({ email, name: null, jobTitle: null, department: null, office: null, kind: 'unknown', source: null });

/** The requester card's fields from a requester row (Entra copy first, as the card shows them). */
function requesterProfile(r) {
  return {
    jobTitle: clip(r.entraJobTitle || r.jobTitle),
    department: clip(r.entraDepartment || r.department),
    office: clip(r.entraOfficeLocation || r.entraCity),
  };
}

/**
 * Review round 1: a card or a "no such account" (404) is kept for 24 hours;
 * a failure (timeout, 429, 5xx, no token) only for 5 minutes, so an Entra
 * outage never hides a name for the rest of the day.
 */
async function directoryCard(email) {
  const hit = directoryCache.get(email);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.card;
  let card = null;
  let ttl = DIRECTORY_TTL_MS;
  try {
    card = (await azureAdService.getDirectoryCard(email, { timeoutMs: DIRECTORY_TIMEOUT_MS })) || null;
  } catch (err) {
    logger.warn(`People resolve: directory unavailable (${err?.message || 'error'})`);
    ttl = DIRECTORY_ERROR_TTL_MS;
  }
  directoryCache.set(email, { at: Date.now(), ttl, card });
  while (directoryCache.size > DIRECTORY_CACHE_MAX) directoryCache.delete(directoryCache.keys().next().value);
  return card;
}

export async function resolvePeople({ workspaceId, emails, ticketId = null }) {
  const ws = Number(workspaceId);
  const list = cleanEmails(emails).slice(0, MAX_RESOLVE);
  const out = new Map(list.map((e) => [e, blank(e)]));
  if (!list.length || !Number.isInteger(ws) || ws <= 0) return list.map((e) => out.get(e));
  const open = () => list.filter((e) => out.get(e).kind === 'unknown' && !out.get(e).name);

  const [mailboxes, workspace] = await Promise.all([
    soft(() => prisma.mailboxConnection.findMany({
      where: { workspaceId: ws },
      select: { address: true, displayName: true, defaultInternalGroup: { select: { name: true } } },
      take: 100,
    }), [], 'mailboxes'),
    soft(() => prisma.workspace.findUnique({ where: { id: ws }, select: { internalDomains: true } }), null, 'workspace'),
  ]);

  // 1. Mailboxes
  const boxByAddress = new Map((mailboxes || []).map((m) => [String(m.address || '').trim().toLowerCase(), m]));
  for (const e of list) {
    const box = boxByAddress.get(e) || boxByAddress.get(withoutPlus(e));
    if (!box) continue;
    out.set(e, { ...blank(e), name: clip(box.displayName) || clip(box.defaultInternalGroup?.name), kind: 'mailbox', source: 'mailbox' });
  }

  // 2. Technicians of this workspace
  let todo = list.filter((e) => out.get(e).kind === 'unknown');
  if (todo.length) {
    const techs = await soft(() => prisma.technician.findMany({
      where: { workspaceId: ws, OR: todo.map((e) => ({ email: { equals: e, mode: 'insensitive' } })) },
      select: { name: true, email: true, isActive: true },
      orderBy: { isActive: 'desc' },
      take: MAX_RESOLVE * 2,
    }), [], 'technicians');
    for (const t of techs || []) {
      const e = String(t.email || '').toLowerCase();
      if (!out.has(e) || out.get(e).kind !== 'unknown') continue;
      out.set(e, { ...blank(e), name: clip(t.name), kind: 'agent', source: 'technician' });
    }
  }

  // 3. Requesters seen in this workspace (and the card fields for agents who are also requesters)
  const agents = list.filter((e) => out.get(e).kind === 'agent');
  todo = list.filter((e) => out.get(e).kind === 'unknown');
  if (todo.length || agents.length) {
    const select = {
      name: true, email: true, jobTitle: true, department: true, entraJobTitle: true, entraDepartment: true, entraOfficeLocation: true, entraCity: true,
    };
    const [seen, agentRows] = await Promise.all([
      todo.length ? soft(() => prisma.requester.findMany({
        where: {
          // Review round 1: stored e-mails can be mixed case (FreshService copies).
          email: { in: todo, mode: 'insensitive' },
          OR: [{ tickets: { some: { workspaceId: ws } } }, { workspaceContacts: { some: { workspaceId: ws } } }],
        },
        select,
        take: MAX_RESOLVE * 2,
      }), [], 'requesters') : [],
      // An agent of this workspace is visible here anyway: their own requester row only adds the card fields.
      agents.length ? soft(() => prisma.requester.findMany({ where: { email: { in: agents, mode: 'insensitive' } }, select, take: MAX_RESOLVE * 2 }), [], 'agent profiles') : [],
    ]);
    for (const r of seen || []) {
      const e = String(r.email || '').toLowerCase();
      if (!out.has(e) || out.get(e).kind !== 'unknown') continue;
      out.set(e, { ...blank(e), name: clip(r.name), ...requesterProfile(r), kind: 'requester', source: 'requester' });
    }
    for (const r of agentRows || []) {
      const e = String(r.email || '').toLowerCase();
      const cur = out.get(e);
      if (cur?.kind === 'agent' && !cur.jobTitle && !cur.department && !cur.office) out.set(e, { ...cur, ...requesterProfile(r) });
    }
  }

  // 4. Entra, own domains only
  const own = new Set([
    ...((workspace?.internalDomains || []).map((d) => String(d).trim().toLowerCase().replace(/^@/, ''))),
    ...[...boxByAddress.keys()].map(domainOf),
  ].filter(Boolean));
  const inHouse = open().filter((e) => own.has(domainOf(e))).slice(0, MAX_DIRECTORY_LOOKUPS);
  if (inHouse.length) {
    const cards = await Promise.all(inHouse.map((e) => directoryCard(e)));
    inHouse.forEach((e, i) => {
      const c = cards[i];
      if (!c?.name) return;
      out.set(e, { ...blank(e), name: clip(c.name), jobTitle: clip(c.jobTitle), department: clip(c.department), office: clip(c.office), kind: 'requester', source: 'directory' });
    });
  }

  // 5. The name they sent mail under, on this ticket
  const tid = Number(ticketId);
  if (open().length && Number.isInteger(tid) && tid > 0) {
    const entries = await soft(() => prisma.ticketThreadEntry.findMany({
      where: { ticketId: tid, workspaceId: ws, actorEmail: { not: null }, actorName: { not: null } },
      select: { actorEmail: true, actorName: true, incoming: true, authorType: true },
      orderBy: { occurredAt: 'desc' },
      take: 500,
    }), [], 'thread names');
    // The latest mail the person sent in (inbound / requester entries) wins over older or agent-side rows.
    const sentByThem = (en) => en.incoming === true || en.authorType === 'requester';
    const ordered = [...(entries || []).filter(sentByThem), ...(entries || []).filter((en) => !sentByThem(en))];
    for (const en of ordered) {
      const e = String(en.actorEmail || '').trim().toLowerCase();
      const name = clip(en.actorName);
      const cur = out.get(e);
      if (!cur || cur.kind !== 'unknown' || cur.name || !name || name.toLowerCase() === e || name.includes('@')) continue;
      out.set(e, { ...cur, name, source: 'email' });
    }
  }

  return list.map((e) => out.get(e));
}

export default { resolvePeople, cleanEmails, MAX_RESOLVE };
