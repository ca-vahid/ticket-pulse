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
 * "laptop for Jane Doe". The last one counts only when it names a real person,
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

/** Same person's name: equal, or same first and last with every word of the shorter in the longer. */
export function samePersonName(a, b) {
  const x = words(a);
  const y = words(b);
  if (x.length < 2 || y.length < 2) return false;
  if (x.join(' ') === y.join(' ')) return true;
  if (x[0] !== y[0]) return false;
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

/** Company people whose name could be this one, one row per address. */
async function findPeople(name, domains) {
  const w = words(name);
  const last = w[w.length - 1];
  const queries = [...new Set([String(name).trim(), w.join(' '), last].filter((s) => s && s.length >= 2))];
  const { default: azureAdService } = await import('./azureAdService.js');
  const directory = typeof azureAdService.searchUsers === 'function'
    ? (await Promise.all(queries.map((s) => soft(() => azureAdService.searchUsers(s, 25), [])))).flat().filter(Boolean)
    : [];
  const known = last ? await soft(() => prisma.requester.findMany({
    where: { isActive: true, suppressedAt: null, email: { not: null }, name: { contains: String(name).trim().split(/\s+/).pop(), mode: 'insensitive' } },
    select: { name: true, email: true, jobTitle: true, entraJobTitle: true },
    take: 60,
  }), []) : [];
  const internal = (email) => !domains.length || domains.some((d) => lc(email).endsWith(`@${d}`));
  const people = new Map();
  const add = (p) => {
    const email = lc(p.email);
    if (!email.includes('@') || !p.name || !internal(email) || people.has(email)) return;
    people.set(email, { email, name: p.name, jobTitle: p.jobTitle || null, inDirectory: p.inDirectory });
  };
  for (const u of directory) add({ email: u.mail, name: u.displayName, jobTitle: u.jobTitle, inDirectory: true });
  // The directory is the authority. A name it knows is not counted a second time
  // because an old address of theirs is still a requester.
  for (const r of known || []) {
    if ([...people.values()].some((p) => p.inDirectory && samePersonName(p.name, r.name))) continue;
    add({ email: r.email, name: r.name, jobTitle: r.entraJobTitle || r.jobTitle, inDirectory: false });
  }
  return [...people.values()];
}

const publicPerson = (p) => ({ email: p.email, name: p.name, jobTitle: p.jobTitle || null });

/** Pure: one exact person in the directory → matched; anything else → choose, or no_account. */
export function pickPerson(name, people) {
  const same = people.filter((p) => samePersonName(p.name, name));
  if (same.length === 1 && same[0].inDirectory) return { status: 'matched', person: publicPerson(same[0]), candidates: [] };
  if (same.length) return { status: 'choose', person: null, candidates: same.slice(0, 5).map(publicPerson) };
  const near = people.filter((p) => similarName(p.name, name)).slice(0, 5).map(publicPerson);
  return { status: 'no_account', person: null, candidates: near };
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
    if (hit?.status === 'found' || hit?.status === 'alias') {
      const email = lc(hit.owner);
      return { status: 'matched', person: { email, name: hit.displayName || email, jobTitle: hit.jobTitle || null }, candidates: [] };
    }
  }
  return { status: 'no_account', person: null, candidates: [] };
}

/**
 * What the approval form needs to know about the owner.
 * status: matched (fill it in) | choose (more than one could be it) |
 *         no_account (a name, nobody with it) | none (nothing read; keep the requester)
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
  if (newHire) return { ...base, name: newHire, source: 'new_hire', ...pickPerson(newHire, await findPeople(newHire, domains)) };
  const named = namedPersonInSubject(ticket.subject);
  if (named && !samePersonName(named, requester?.name)) {
    const pick = pickPerson(named, await findPeople(named, domains));
    if (pick.status !== 'no_account') return { ...base, name: named, source: 'subject', ...pick };
  }
  return base;
}

export default { ownerForTicket, assertOwnerIsPerson, notAPersonReason };
