import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ValidationError } from '../utils/errors.js';
import { HR_SENDERS, normalizePersonName } from '../utils/hrNoticeClassifier.js';
import { looksAutomated } from './ticketGrouping/rules.js';
import { usernameFromSubject } from './hardwareHandoutService.js';

/**
 * Who a new laptop is for (22 Dec 2026).
 *
 * HR's notice opens a new hire's ticket, so its requester is an HR sender, and
 * the approval form offered that sender as the laptop's owner. This reads the
 * person off the ticket and finds them in the company directory. It never
 * guesses: only one exact person is filled in, anything else asks the agent.
 *
 * The name comes from, in order: the onboarding record the ticket belongs to,
 * "NH Laptop - Office - CA - JDoe - date", "New Hire: Jane Doe", and
 * "laptop for Jane Doe". The last one is only ever offered, never filled in,
 * because "for Vancouver Office" has the same shape.
 */

const lc = (v) => String(v || '').trim().toLowerCase();
const soft = (fn, fallback) => Promise.resolve().then(fn).catch((err) => { logger.debug?.(`Hardware owner lookup step skipped: ${err.message}`); return fallback; });

const HR_LOCAL = /^(hr|human[._-]?resources?|people([._-]?(and|&)?[._-]?culture)?|talent|recruiting|recruitment)$/;
const SHARED_LOCAL = /^(ticketpulse|helpdesk|servicedesk|service[._-]desk|it|itsupport|support|admin|info|office|accounting|payroll|facilities)$|reception$/;

/** Why this address is not a person who can own a laptop: 'hr' | 'automated' | 'shared' | null. */
export async function notAPersonReason(email, { workspaceId = null } = {}) {
  const address = lc(email);
  if (!address.includes('@')) return null;
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at).split('+')[0];
  const domain = address.slice(at + 1);
  if (HR_SENDERS.includes(address) || HR_LOCAL.test(local) || /(^|\.)bamboohr\.com$/.test(domain)) return 'hr';
  if (looksAutomated(address)) return 'automated';
  if (SHARED_LOCAL.test(local)) return 'shared';
  const own = await soft(async () => {
    const m = await import('./originalRecipientsService.js');
    return m.isOwnAddress(address, await m.ownMailboxAddresses({ staleOk: true }));
  }, false);
  if (own === true) return 'shared';
  const machine = workspaceId ? await soft(async () => {
    const m = await import('./machineSenderService.js');
    return Boolean(await m.machineSenderMatch(workspaceId, address));
  }, false) : false;
  if (machine) return 'automated';
  const row = await soft(() => prisma.requester.findFirst({ where: { email: { equals: address, mode: 'insensitive' }, unattended: true }, select: { id: true } }), null);
  return row ? 'automated' : null;
}

const REASON_WORDS = { hr: 'an HR address', automated: 'an automated sender', shared: 'a shared mailbox' };

/** Refuse a laptop owner that is not a person. The form asks first; this is the backstop. */
export async function assertOwnerIsPerson(recipient, workspaceId) {
  const reason = await notAPersonReason(recipient?.email, { workspaceId });
  if (reason) throw new ValidationError(`${recipient.name || recipient.email} is ${REASON_WORDS[reason]}, not a person. Choose who the laptop is for.`);
}

/** "Child Ticket - Laptop - New Hire: Jane Doe" → "Jane Doe". */
export function newHireNameFromSubject(subject) {
  const m = /\bnew\s+hire\s*:\s*([^:(]{2,120})/i.exec(String(subject || ''));
  if (!m) return null;
  const name = m[1].replace(/\s+[-–—]\s+.*$/, '').replace(/\s+/g, ' ').trim();
  return /\p{L}{2,}\s+\p{L}/u.test(name) ? name : null;
}

/** "New laptop for Jane Doe - pick up Friday" → "Jane Doe" (two or three capitalised words). */
export function namedPersonInSubject(subject) {
  const m = /\b(?:for|on behalf of)\s+(\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+){1,2})(?=\s*(?:[:\-–—(,]|$))/u.exec(String(subject || ''));
  return m ? m[1].replace(/\s+/g, ' ') : null;
}

const words = (name) => normalizePersonName(name).split(/[ -]/).filter((w) => w.length > 1);

/** The words between first and last name, initials included. */
const middles = (name) => normalizePersonName(name).split(/[ -]/).filter(Boolean).slice(1, -1);

/** Same person's name: same first and last, and no middle name or initial that contradicts the other's. */
export function samePersonName(a, b) {
  const x = words(a);
  const y = words(b);
  if (x.length < 2 || y.length < 2) return false;
  if (x[0] !== y[0] || x[x.length - 1] !== y[y.length - 1]) return false;
  const [short, long] = [middles(a), middles(b)].sort((p, q) => p.length - q.length);
  const fits = (m, n) => (m.length === 1 || n.length === 1 ? m[0] === n[0] : m === n);
  return short.every((m) => long.some((n) => fits(m, n)));
}

/** Probably the same person written differently ("Ana Maria" / "Ana Maria Lopez"): ask, never fill in. */
function maybeSamePerson(a, b) {
  const x = words(a);
  const y = words(b);
  if (x.length < 2 || y.length < 2 || x[0] !== y[0]) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w));
}

/** Close enough to offer, never to fill in: a shared last name, or the first name and any other word. */
function similarName(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return false;
  return x[x.length - 1] === y[y.length - 1] || (x[0] === y[0] && x.slice(1).some((w) => y.includes(w)));
}

async function internalDomains(workspaceId) {
  const ws = await soft(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { internalDomains: true } }), null);
  return (ws?.internalDomains || []).map((d) => lc(d).replace(/^@/, '')).filter(Boolean);
}

/**
 * Company people whose name could be this one, one row per address. `down` =
 * the directory did not answer. Closed accounts (people who left, rooms, shared
 * mailboxes) and addresses that are not a person's are left out.
 */
async function findPeople(name, domains, workspaceId) {
  const w = words(name);
  const last = w[w.length - 1];
  const queries = [...new Set([String(name).trim(), w.join(' '), last].filter((s) => s && s.length >= 2))];
  const { default: azureAdService } = await import('./azureAdService.js');
  const answers = await Promise.all(queries.map((s) => soft(() => azureAdService.searchUsers(s, 25, { strict: true }), null)));
  const down = answers.some((a) => !Array.isArray(a));
  const found = answers.flat().filter(Boolean);
  const closed = new Set(found.filter((u) => u.accountEnabled === false).map((u) => lc(u.mail)));
  const directory = found.filter((u) => u.accountEnabled !== false);
  const known = last ? await soft(() => prisma.requester.findMany({
    where: { isActive: true, suppressedAt: null, email: { not: null }, name: { contains: String(name).trim().split(/\s+/).pop(), mode: 'insensitive' } },
    select: { name: true, email: true, jobTitle: true, entraJobTitle: true },
    take: 60,
  }), []) : [];
  const internal = (email) => !domains.length || domains.some((d) => lc(email).endsWith(`@${d}`));
  const people = new Map();
  const add = (p) => {
    const email = lc(p.email);
    if (!email.includes('@') || !p.name || !internal(email) || closed.has(email) || people.has(email)) return;
    people.set(email, { email, name: p.name, jobTitle: p.jobTitle || null, inDirectory: p.inDirectory, createdAt: p.createdAt || null });
  };
  for (const u of directory) add({ email: u.mail, name: u.displayName, jobTitle: u.jobTitle, inDirectory: true, createdAt: u.createdAt });
  // The directory is the authority. A name it knows is not counted a second time
  // because an old address of theirs is still a requester.
  for (const r of known || []) {
    if ([...people.values()].some((p) => p.inDirectory && samePersonName(p.name, r.name))) continue;
    add({ email: r.email, name: r.name, jobTitle: r.entraJobTitle || r.jobTitle, inDirectory: false });
  }
  const near = [...people.values()].filter((p) => samePersonName(p.name, name) || maybeSamePerson(p.name, name) || similarName(p.name, name)).slice(0, 25);
  const reasons = await Promise.all(near.map((p) => notAPersonReason(p.email, { workspaceId })));
  return { people: near.filter((_, i) => !reasons[i]), down };
}

const publicPerson = (p) => ({ email: p.email, name: p.name, jobTitle: p.jobTitle || null });

// A new hire's account is made around their start. One that existed long before
// HR's notice may belong to a colleague with the same name, so that one is asked.
const NEW_ACCOUNT_DAYS = 120;
const existedBefore = (person, since) => Boolean(since && person.createdAt
  && new Date(person.createdAt).getTime() < new Date(since).getTime() - NEW_ACCOUNT_DAYS * 86400000);

/** Pure: one exact person in the directory → matched; anything else → choose, no_account or unavailable. */
export function pickPerson(name, people, { down = false, since = null } = {}) {
  const exact = people.filter((p) => samePersonName(p.name, name));
  const same = exact.length ? exact : people.filter((p) => maybeSamePerson(p.name, name));
  if (!down && exact.length === 1 && exact[0].inDirectory && !existedBefore(exact[0], since)) return { status: 'matched', person: publicPerson(exact[0]), candidates: [] };
  if (same.length) return { status: 'choose', person: null, candidates: same.slice(0, 5).map(publicPerson) };
  const near = people.filter((p) => similarName(p.name, name)).slice(0, 5).map(publicPerson);
  return { status: down ? 'unavailable' : 'no_account', person: null, candidates: near };
}

async function onboardingPerson(ticket) {
  const member = await soft(() => prisma.hrLifecycleFamilyMember.findFirst({
    where: { ticketId: ticket.id, workspaceId: ticket.workspaceId, family: { kind: 'onboarding' } },
    select: { family: { select: { personName: true } } },
    orderBy: { id: 'desc' },
  }), null);
  if (member?.family?.personName) return member.family.personName;
  const parent = await soft(() => prisma.hrLifecycleFamily.findFirst({
    where: { parentTicketId: ticket.id, workspaceId: ticket.workspaceId, kind: 'onboarding' },
    select: { personName: true }, orderBy: { id: 'desc' },
  }), null);
  return parent?.personName || null;
}

async function byUsername(username, domains) {
  const { default: azureAdService } = await import('./azureAdService.js');
  for (const domain of domains) {
    const hit = await soft(() => azureAdService.resolveAddress(`${username}@${domain}`), null);
    // No answer is not "no account", and the same username elsewhere may be someone else.
    if (!hit || hit.status === 'unavailable') return { status: 'unavailable', person: null, candidates: [] };
    if (hit.status === 'found' || hit.status === 'alias') {
      if (hit.accountEnabled === false) break;
      const email = lc(hit.mail || hit.owner);
      return { status: 'matched', person: { email, name: hit.displayName || email, jobTitle: hit.jobTitle || null }, candidates: [] };
    }
  }
  return { status: 'no_account', person: null, candidates: [] };
}

/**
 * What the approval form needs to know about the owner.
 * status: matched (fill it in) | choose (more than one could be it) |
 *         no_account (a name, nobody with it) | unavailable (the directory
 *         did not answer) | none (nothing read; keep the requester)
 */
export async function ownerForTicket(ticket) {
  const requester = ticket.requester || null;
  const requesterReason = requester?.email ? await notAPersonReason(requester.email, { workspaceId: ticket.workspaceId }) : null;
  const base = {
    requesterReason, name: null, source: null, status: 'none', person: null, candidates: [],
  };
  const domains = await internalDomains(ticket.workspaceId);
  const onboarding = await onboardingPerson(ticket);
  const username = onboarding ? null : usernameFromSubject(ticket.subject);
  if (username) return { ...base, name: username, source: 'new_hire', ...(await byUsername(username, domains)) };
  const newHire = onboarding || newHireNameFromSubject(ticket.subject);
  if (newHire) {
    const { people, down } = await findPeople(newHire, domains, ticket.workspaceId);
    return { ...base, name: newHire, source: 'new_hire', ...pickPerson(newHire, people, { down, since: ticket.createdAt || new Date() }) };
  }
  const named = namedPersonInSubject(ticket.subject);
  if (named && !samePersonName(named, requester?.name)) {
    const { people, down } = await findPeople(named, domains, ticket.workspaceId);
    const candidates = people.filter((p) => samePersonName(p.name, named)).slice(0, 5).map(publicPerson);
    // The requester may still be right ("for Victoria Reception"), so they are offered beside the name.
    // Only the requester's own address: nothing to ask.
    if (candidates.length === 1 && candidates[0].email === lc(requester?.email)) return base;
    if ((candidates.length || down) && requester?.email && !requesterReason && !candidates.some((c) => c.email === lc(requester.email))) {
      candidates.push(publicPerson({ email: lc(requester.email), name: requester.name || requester.email }));
    }
    if (candidates.length) return { ...base, name: named, source: 'subject', status: down ? 'unavailable' : 'choose', candidates };
  }
  return base;
}

export default { ownerForTicket, assertOwnerIsPerson, notAPersonReason };
