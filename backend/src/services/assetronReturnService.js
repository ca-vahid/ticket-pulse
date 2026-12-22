/**
 * Laptops coming back, with Assetron (its guide of 22 Dec 2026; Vahid's
 * decisions the same day). One return ticket = one return in Assetron.
 *
 *   upgrade      the agent ticks the person's old laptops on the approval form
 *                (planned) -> approved -> a "Return old laptop" child ticket is
 *                made (due in 14 days, owned by whoever hands out the new one)
 *                -> POST /returns
 *   offboarding  the laptop child ticket exists -> exactly one person with that
 *                name in the directory -> POST /returns for everything they have;
 *                several or none -> the agent chooses the person (needs_person)
 *   closing      the return ticket stays open until every laptop is Spare,
 *                Retired or Cancelled (assertReturnDone)
 *
 * Assetron pushes nothing: open returns are read every half hour, and when
 * somebody opens the ticket. Where Assetron has not opened returns for a person
 * the row is `unavailable`, nothing is shown and nothing is blocked; an agent
 * can start the return later from the ticket, after checking it.
 *
 * `confirmed` = Assetron has answered a returns call for this person. Until
 * then a row blocks nothing: an Assetron that is down, or has not opened
 * returns, must never keep a ticket open. `postedAt` = a return was sent and may
 * exist there even without an answer, so giving up on it cancels it there first
 * (`cancelling`, finished by the sweep, blocks nothing).
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import assetronClient, { AssetronError, returnsUnavailable } from '../integrations/assetronClient.js';
import { assetLabel, desiredOutcome, resolveEntraId, snapshot, ticketNote } from './assetronReservationService.js';
import { samePersonName } from './hardwareOwnerService.js';
import { normalizePersonName } from '../utils/hrNoticeClassifier.js';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { ticketLinkUrl } from '../utils/ticketLink.js';

export const RETURN_OPEN = 'laptop_return_open';
export const RETURN_CHANGED = 'laptop_return_changed';
const ACTOR = Object.freeze({ name: 'Ticket Pulse', role: 'automation' });
const SYSTEM = Object.freeze({ email: null, displayName: 'Ticket Pulse' });
const PEOPLE_DOMAINS = ['bgcengineering.ca', 'cambioearth.com'];
const DUE_DAYS = 14;
const MAX_LAPTOPS = 10;
const LEASE_MS = 3 * 60 * 1000;
const POLL_MS = 30 * 60 * 1000;
const FRESH_MS = 60 * 1000;
const PLAN_DAYS = 120;
const BLOCKING = ['starting', 'needs_person', 'open'];
const GONE = ['Deleted', 'Spam'];
const TERMINAL = ['Resolved', 'Closed'];

const lc = (v) => String(v || '').trim().toLowerCase();
const bad = (msg) => new ValidationError(msg);
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const list = (v) => (Array.isArray(v) ? v : []);
const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const by = (actor) => (actor?.email ? { email: actor.email, displayName: actor.name || actor.email } : SYSTEM);
const backoff = (attempts) => new Date(Date.now() + Math.min(60, 2 ** Math.min(attempts, 6)) * 60000);
/** Worth trying again by itself: no answer, a busy server, an expired token. */
const waits = (err) => !returnsUnavailable(err) && (!(err instanceof AssetronError) || err.retryable || err.status === 401 || err.reason === 'RETURN_CHANGED');
const pendingOf = (items) => list(items).filter((i) => i.status === 'PENDING');

const TICKET_SELECT = {
  id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, status: true, subject: true,
  assignedTechId: true, internalCategoryId: true, internalSubcategoryId: true,
};

const OUTCOME_WORDS = { SPARE: 'spare', RETIRED: 'retired', CANCELLED: 'cancelled, it stays with them' };

function shapeAsset(a) {
  const s = snapshot(a) || {};
  return { ...s, assetType: a?.assetType || null, label: assetLabel(a) };
}

function shapeItem(i) {
  return {
    asset: shapeAsset(i.asset), status: i.status, location: i.location || null, note: i.note || null,
    decidedBy: i.decidedBy?.displayName || i.decidedBy?.email || (typeof i.decidedBy === 'string' ? i.decidedBy : null),
    decidedVia: i.decidedVia || null, decidedAt: i.decidedAt || null,
  };
}

/**
 * Company accounts with this name. Closed accounts count: people who leave are
 * often disabled first. `exact` = the whole name is the same; a middle name
 * only one side has is a suggestion, never started by itself.
 */
export async function findLeaver(name) {
  const { default: azureAdService } = await import('./azureAdService.js');
  const found = await azureAdService.searchUsers(String(name || '').trim(), 25, { strict: true }).catch(() => null);
  if (!Array.isArray(found)) return { down: true, people: [] };
  const people = new Map();
  for (const u of found) {
    const email = lc(u.mail);
    if (!PEOPLE_DOMAINS.some((d) => email.endsWith(`@${d}`)) || !samePersonName(u.displayName, name)) continue;
    people.set(email, { email, name: u.displayName, jobTitle: u.jobTitle || null, active: u.accountEnabled !== false, exact: normalizePersonName(u.displayName) === normalizePersonName(name) });
  }
  return { down: false, people: [...people.values()] };
}

const refFor = async (email) => (await resolveEntraId(email)) || email;

/**
 * Who asked, when nobody did: Ticket Pulse, with its own sending address.
 * Assetron's contract makes the e-mail required here (only `decidedBy` may
 * go without), so a return started by itself must carry one.
 */
async function automaticRequester() {
  const { default: settingsRepository } = await import('./settingsRepository.js');
  const from = await settingsRepository.getSendGridConfig().then((c) => c?.fromEmail || c?.smtpFromEmail || null).catch(() => null);
  return { ...SYSTEM, email: from };
}

class AssetronReturnService {
  constructor() { this._timer = null; this._running = false; }

  isConfigured() { return assetronClient.isConfigured(); }

  // ------------------------------------------------------------- the approval form

  /** A person's laptops for the form. { available: false } hides the picker. */
  async currentLaptops(rawEmail) {
    const email = lc(rawEmail);
    if (!isEmail(email) || !this.isConfigured()) return { available: false, laptops: [] };
    try {
      const { user, assets } = await assetronClient.userAssets(await refFor(email));
      return {
        available: true, active: user?.isActive !== false,
        laptops: assets.map((a) => ({ ...shapeAsset(a), waitingIn: a.openReturn ? (a.openReturn.ticketRef || 'another ticket') : null })),
      };
    } catch (err) {
      if (returnsUnavailable(err)) logger.info(`Assetron does not share a person's laptops: ${err.status ?? '-'} ${err.code} ${/^[A-Z_]+$/.test(err.reason || '') ? err.reason : 'no reason code'}`);
      // Somebody Assetron does not know has no laptop to hand back.
      if (returnsUnavailable(err) || err.reason === 'USER_NOT_FOUND') return { available: false, laptops: [], ...(err.reason === 'USER_NOT_FOUND' ? { unknown: true } : {}) };
      throw err;
    }
  }

  async locations() {
    try { return await assetronClient.locations(); } catch (err) { if (returnsUnavailable(err)) return []; throw err; }
  }

  /** The ticked laptops, checked against what the person has now. [] = nothing comes back. */
  async checkTicked(rawIds, person) {
    const ids = [...new Set(list(rawIds).map((x) => String(x || '').trim()).filter(Boolean))];
    if (!ids.length) return [];
    if (ids.length > MAX_LAPTOPS) throw bad(`At most ${MAX_LAPTOPS} laptops can come back on one request`);
    if (!person?.email) throw bad('Choose who the new laptop is for before ticking an old one');
    const { available, laptops } = await this.currentLaptops(person.email);
    if (!available) return [];
    return ids.map((id) => {
      const hit = laptops.find((l) => l.id === id);
      if (!hit) throw bad(`One of the old laptops is no longer with ${person.name || person.email}. Go back a step and tick them again.`);
      if (hit.waitingIn) throw bad(`${hit.label} is already coming back in ${hit.waitingIn}. Untick it.`);
      return hit;
    });
  }

  /** Keep (or replace) the choice until the approval. No laptops = forget it. */
  async plan({ ticket, requestGroupId, person, assets, actor }) {
    if (!assets.length) {
      await prisma.assetronReturn.deleteMany({ where: { requestGroupId, state: { in: ['planned', 'dropped'] } } });
      return null;
    }
    const data = {
      personName: person.name || null, personEmail: lc(person.email), personEntraId: null, plannedAssets: assets, state: 'planned', confirmed: true,
      startedByEmail: actor?.email || null, startedByName: actor?.name || null,
    };
    const row = await prisma.assetronReturn.upsert({
      where: { requestGroupId },
      create: { ...data, workspaceId: ticket.workspaceId, reason: 'UPGRADE', sourceTicketId: ticket.id, requestGroupId },
      update: data,
    });
    await ticketNote(ticket.id, ticket.workspaceId, `Coming back from ${person.name || person.email} once this is approved: ${assets.map((a) => a.label).join('; ')}. Ticket Pulse then opens a "Return old laptop" ticket.`);
    return row;
  }

  /** Whose old laptops wait on this request, or null. */
  async plannedFor(requestGroupId) {
    const row = await prisma.assetronReturn.findFirst({ where: { requestGroupId, state: { in: ['planned', 'dropped'] } } });
    return row ? { email: lc(row.personEmail), name: row.personName || row.personEmail, assets: list(row.plannedAssets) } : null;
  }

  /** The person on a waiting request changed: the first person's laptops are not theirs to return. */
  async forgetPlan({ ticket, requestGroupId }) {
    const gone = await prisma.assetronReturn.deleteMany({ where: { requestGroupId, state: { in: ['planned', 'dropped'] } } });
    if (gone.count) await ticketNote(ticket.id, ticket.workspaceId, 'The new laptop is now for someone else, so the old laptops ticked before were cleared.');
  }

  async forgetRequest(requestGroupId) {
    await prisma.assetronReturn.deleteMany({ where: { requestGroupId, state: { in: ['planned', 'dropped'] } } }).catch(() => {});
  }

  // ------------------------------------------------------------- starting

  /** A new offboarding laptop ticket. Never throws: the ticket matters more. */
  async startOffboarding({ ticketId, workspaceId, personName }) {
    if (!this.isConfigured() || !personName) return null;
    try {
      const row = await prisma.assetronReturn.upsert({
        where: { ticketId }, update: {},
        create: { workspaceId, ticketId, reason: 'OFFBOARDING', personName: String(personName).slice(0, 255), state: 'starting' },
      });
      await this.reconcile({ id: row.id });
      return row;
    } catch (err) {
      logger.warn(`Laptop return for ticket ${ticketId} not started (the sweep retries what was saved): ${err.message}`);
      return null;
    }
  }

  /** The upgrade was approved: the child ticket the old laptops come back on. */
  async _makeTicket(row) {
    const source = await prisma.ticket.findUnique({ where: { id: row.sourceTicketId }, select: TICKET_SELECT });
    if (!source || GONE.includes(source.status)) {
      await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'dropped', lastError: 'The upgrade ticket was deleted' } });
      return null;
    }
    const ws = row.workspaceId;
    const who = row.personName || row.personEmail;
    // Whoever hands out the new laptop: the ticket's owner, else the agent who asked for the approval.
    let techId = source.assignedTechId || null;
    if (!techId && row.startedByEmail) {
      const tech = await prisma.technician.findFirst({ where: { workspaceId: ws, isActive: true, email: { equals: row.startedByEmail, mode: 'insensitive' } }, select: { id: true } }).catch(() => null);
      techId = tech?.id || null;
    }
    const { dueInstant } = await import('./hrLifecycleService.js');
    const dueDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + DUE_DAYS * 86400e3));
    // One ticket per row, also when an earlier try made it and stopped before saving its number.
    const externalRef = `assetron-return-${row.id}`;
    const input = {
      subject: `Return old laptop - ${who}`.slice(0, 500),
      description: [
        `<p>${esc(who)} is getting a new laptop (${esc(ticketDisplayRef(source))}). Please collect:</p>`,
        `<ul>${list(row.plannedAssets).map((a) => `<li>${esc(a.label)}</li>`).join('')}</ul>`,
        '<p>Closing this ticket asks what happened to each laptop and records it in Assetron.</p>',
      ].join(''),
      priority: 2, requesterEmail: row.personEmail, ...(row.personName ? { requesterName: row.personName } : {}),
      externalRef, dueBy: dueInstant(dueDay), notifyRequester: false, runAiTriage: !techId,
      ...(techId ? { assignedTechId: techId } : {}),
      ...(source.internalCategoryId ? { internalCategoryId: source.internalCategoryId, internalSubcategoryId: source.internalSubcategoryId || null } : {}),
    };
    const { default: ticketService } = await import('./ticketService.js');
    let created = await prisma.ticket.findFirst({ where: { workspaceId: ws, externalRef }, select: TICKET_SELECT });
    try {
      created = created || await ticketService.createTicket(ws, input, ACTOR);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      // An owner or a category that can no longer be used must never cost the ticket.
      logger.warn(`Laptop return ticket for request ${row.requestGroupId}: ${err.message}; made without owner and category`);
      const rest = { ...input };
      for (const k of ['assignedTechId', 'internalCategoryId', 'internalSubcategoryId']) delete rest[k];
      created = await ticketService.createTicket(ws, { ...rest, runAiTriage: true }, ACTOR);
    }
    const saved = await prisma.assetronReturn.update({ where: { id: row.id }, data: { ticketId: created.id } });
    const { default: links } = await import('./ticketLinkService.js');
    await links.setParent(created.id, ws, { parentTicketId: source.id }, ACTOR)
      .catch((err) => logger.warn(`Laptop return ticket ${created.id} not linked to ${source.id}: ${err.message}`));
    await ticketNote(source.id, ws, `${ticketDisplayRef(created)} was opened to collect the old laptop from ${who}. This ticket can close once that one is closed.`);
    return saved;
  }

  /** Change a row only while it is still being started for the same person: an agent may have finished or moved it meanwhile. */
  async _set(row, data) {
    const done = await prisma.assetronReturn.updateMany({ where: { id: row.id, state: 'starting', personEmail: row.personEmail ?? null }, data });
    return done.count ? { ...row, ...data } : null;
  }

  async _payload(row, ticket) {
    const entraObjectId = row.personEntraId || await resolveEntraId(row.personEmail);
    const base = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
    return {
      reason: row.reason,
      requestedFor: entraObjectId ? { entraObjectId } : { email: row.personEmail },
      ...(row.reason === 'UPGRADE' ? { assetIds: list(row.plannedAssets).map((a) => a.id) } : {}),
      ticket: { ref: ticketDisplayRef(ticket), url: `${ticketLinkUrl(base, ticket)}` },
      requestedBy: row.startedByEmail ? { email: row.startedByEmail, displayName: row.startedByName || row.startedByEmail } : await automaticRequester(),
    };
  }

  /** Put the return in Assetron. Throws what Assetron says; callers decide what happens next. */
  async _post(row, ticket) {
    const body = await this._payload(row, ticket);
    const entraObjectId = body.requestedFor.entraObjectId || null;
    const planned = list(row.plannedAssets);
    if (!await this._set(row, { postedAt: new Date() })) return null;
    const data = await assetronClient.createReturn(body);
    if (!data.returnId) throw new AssetronError({ message: 'Assetron did not return a return number' });
    const items = list(data.items).map(shapeItem);
    const inReturn = new Set(items.map((i) => i.asset.id));
    // What they still have that is not in this return: waiting on another ticket, or cancelled here.
    const others = await assetronClient.userAssets(entraObjectId || row.personEmail)
      .then(({ assets }) => assets.filter((a) => a.openReturn && a.openReturn.returnId !== data.returnId)
        .map((a) => ({ label: assetLabel(a), ticketRef: a.openReturn.ticketRef || null })))
      .catch(() => list(row.others));
    const before = new Set(list(row.items).map((i) => i.asset?.id));
    const saved = await this._set(row, {
      returnId: data.returnId, items, others, state: data.status === 'COMPLETED' ? 'completed' : 'open', candidates: [], confirmed: true,
      personEmail: lc(data.requestedFor?.email) || row.personEmail, personName: data.requestedFor?.displayName || row.personName, personEntraId: entraObjectId,
      attempts: 0, nextAttemptAt: null, lastError: null, lastCheckedAt: new Date(), completedAt: data.status === 'COMPLETED' ? new Date() : null,
    });
    if (!saved) {
      await this._late(row, data.returnId, items);
      return null;
    }
    const who = saved.personName || saved.personEmail;
    const fresh = items.filter((i) => i.status === 'PENDING' && !before.has(i.asset.id));
    const missing = planned.filter((a) => !inReturn.has(a.id));
    const lines = [];
    if (fresh.length) lines.push(`Assetron: to collect from ${who}: ${fresh.map((i) => i.asset.label).join('; ')}.`);
    else if (!pendingOf(items).length) lines.push(others.length ? `Assetron: nothing to collect on this ticket from ${who}.` : `Assetron lists no laptop to collect from ${who}.`);
    if (missing.length) lines.push(`Not taken, because it is no longer with them or is already coming back elsewhere: ${missing.map((a) => a.label).join('; ')}.`);
    if (others.length) lines.push(`Already coming back on another ticket: ${others.map((o) => `${o.label}${o.ticketRef ? ` (${o.ticketRef})` : ''}`).join('; ')}.`);
    if (lines.length) await ticketNote(ticket.id, row.workspaceId, lines.join(' '));
    return saved;
  }

  /** An answer that came after the row was finished, cancelled or moved: what it put in Assetron is cancelled again. */
  async _late(row, returnId, items) {
    const now = await prisma.assetronReturn.findUnique({ where: { id: row.id } });
    if (now && now.returnId === returnId && ['open', 'completed'].includes(now.state)) return; // another send saved the same return
    if (now && lc(now.personEmail) === lc(row.personEmail) && ['skipped', 'cancelling', 'completed'].includes(now.state)) {
      const kept = await prisma.assetronReturn.updateMany({ where: { id: row.id, state: now.state, personEmail: now.personEmail }, data: { state: 'cancelling', returnId, items, attempts: 0, nextAttemptAt: null } });
      if (kept.count) return;
    }
    const open = pendingOf(items);
    if (!open.length) return;
    await assetronClient.decideReturn(returnId, { decidedBy: SYSTEM, items: open.map((i) => ({ assetId: i.asset.id, outcome: 'CANCEL' })) }).catch(async (err) => {
      logger.warn(`Laptop return ${returnId} for an earlier person on row ${row.id} not cancelled: ${err.message}`);
      if (row.ticketId) await ticketNote(row.ticketId, row.workspaceId, `Laptop return: ${open.map((i) => i.asset.label).join('; ')} from ${row.personName || row.personEmail} may still be marked as coming back. Cancel that return in Assetron.`);
    });
  }

  /** Has Assetron opened returns for any of these people? Throws when it does not answer. */
  async _anyOpen(people) {
    for (const p of people) {
      try { await assetronClient.userAssets(await refFor(p.email)); return true; } catch (err) {
        if (!returnsUnavailable(err) && err.reason !== 'USER_NOT_FOUND') throw err;
      }
    }
    return false;
  }

  /** Two servers never both act on a row. The lease counts from now, not from when the sweep began. */
  async _claim(row, now) {
    const claim = await prisma.assetronReturn.updateMany({
      where: { id: row.id, state: row.state, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      data: { nextAttemptAt: new Date(Date.now() + LEASE_MS) },
    });
    return claim.count > 0;
  }

  /** One automatic step for a `starting` row. */
  async _advance(first, now = new Date()) {
    let row = first;
    if (!await this._claim(row, now)) return false;
    const change = async (data) => { const next = await this._set(row, data); if (next) row = next; return Boolean(next); };
    try {
      if (!row.ticketId) {
        const made = await this._makeTicket(row);
        if (!made) return false;
        row = made;
      }
      const ticket = await prisma.ticket.findUnique({ where: { id: row.ticketId }, select: TICKET_SELECT });
      if (!ticket || GONE.includes(ticket.status) || TERMINAL.includes(ticket.status)) {
        await this._cancel(row, null);
        return false;
      }
      if (!row.personEmail) {
        // Asked first: nobody is made to choose a person while Assetron has returns switched off.
        await assetronClient.locations();
        const { down, people } = await findLeaver(row.personName);
        if (down) throw new AssetronError({ message: 'The company directory did not answer' });
        if (people.length !== 1 || !people[0].exact) {
          const confirmed = await this._anyOpen(people);
          if (people.length && !confirmed) {
            await change({ state: 'unavailable', nextAttemptAt: null, attempts: 0, lastError: null });
            return false;
          }
          // Nobody found: Assetron cannot say whether returns are open for this leaver, so it is shown and blocks nothing.
          if (await change({ state: 'needs_person', candidates: people, confirmed, nextAttemptAt: null, attempts: 0, lastError: null }) && confirmed) {
            await ticketNote(ticket.id, row.workspaceId, people.length > 1
              ? `Laptop return: ${people.length} accounts could be ${row.personName}. Choose the right one on this ticket.`
              : `Laptop return: is ${row.personName} the same person as ${people[0].name} (${people[0].email})? Choose the person on this ticket.`);
          }
          return false;
        }
        if (!await change({ personEmail: people[0].email, personName: people[0].name })) return false;
      }
      if (!row.confirmed) {
        await assetronClient.userAssets(await refFor(row.personEmail));
        if (!await change({ confirmed: true })) return false;
      }
      return Boolean(await this._post(row, ticket));
    } catch (err) {
      await this._failed(row, err);
      return false;
    }
  }

  async _failed(row, err) {
    const lastError = String(err.message || err).slice(0, 1000);
    if (row.returnId) {
      // Sending an open return again did not work: the return itself is still there, with its laptops.
      logger.warn(`Laptop return ${row.id} not sent again: ${lastError}`);
      await this._set(row, { state: pendingOf(row.items).length ? 'open' : 'completed', nextAttemptAt: null, attempts: 0, lastError });
      return;
    }
    if (returnsUnavailable(err)) {
      logger[err.status === 403 ? 'warn' : 'info'](`Laptop return ${row.id}: Assetron has no returns for this person yet (${err.reason || err.status || err.code})`);
      // An earlier send may have landed: keep asking quietly instead of forgetting it.
      if (row.postedAt) await this._set(row, { confirmed: false, attempts: (row.attempts || 0) + 1, nextAttemptAt: backoff((row.attempts || 0) + 1), lastError: null });
      else await this._set(row, { state: 'unavailable', confirmed: false, postedAt: null, nextAttemptAt: null, attempts: 0, lastError: null });
      return;
    }
    if (!waits(err)) {
      const kept = await this._set(row, { state: 'needs_person', postedAt: row.postedAt || null, nextAttemptAt: null, attempts: 0, lastError });
      if (kept && row.confirmed && row.ticketId) await ticketNote(row.ticketId, row.workspaceId, `Laptop return not started. Assetron: ${lastError}`);
      return;
    }
    const attempts = (row.attempts || 0) + 1;
    logger.warn(`Laptop return ${row.id} not started (try ${attempts}): ${lastError}`);
    const kept = await this._set(row, { attempts, nextAttemptAt: backoff(attempts), lastError });
    if (kept && row.confirmed && attempts === 5 && row.ticketId) await ticketNote(row.ticketId, row.workspaceId, 'Assetron has not taken this laptop return after 5 tries. Ticket Pulse keeps trying every hour.');
  }

  /** Give this return up. The ticket is free at once; what Assetron still holds is cancelled now or by the sweep. */
  async _cancel(row, actor) {
    const done = await prisma.assetronReturn.updateMany({
      where: { id: row.id, state: { in: BLOCKING } }, data: { state: 'cancelling', attempts: 0, nextAttemptAt: new Date(Date.now() + LEASE_MS) },
    });
    if (done.count) await this._finishCancel(row.id, actor);
    return done.count > 0;
  }

  async _finishCancel(id, actor = null) {
    let row = await prisma.assetronReturn.findUnique({ where: { id } });
    if (row?.state !== 'cancelling') return;
    const save = (data) => prisma.assetronReturn.updateMany({ where: { id, state: 'cancelling' }, data });
    const nothing = () => save({ state: 'skipped', nextAttemptAt: null, lastError: null });
    try {
      let data;
      if (row.returnId) data = await assetronClient.getReturn(row.returnId);
      else {
        const ticket = row.postedAt && row.ticketId ? await prisma.ticket.findUnique({ where: { id: row.ticketId }, select: TICKET_SELECT }) : null;
        if (!ticket) { await nothing(); return; }
        // The answer to our send was lost. Sending it again gives the same return back, with its number.
        data = await assetronClient.createReturn(await this._payload(row, ticket));
        await save({ returnId: data.returnId });
        row = { ...row, returnId: data.returnId };
      }
      const open = pendingOf(data.items);
      if (open.length) data = await assetronClient.decideReturn(row.returnId, { decidedBy: by(actor), items: open.map((i) => ({ assetId: i.asset.id, outcome: 'CANCEL' })) });
      await save({ state: 'completed', items: list(data.items).map(shapeItem), nextAttemptAt: null, lastError: null, lastCheckedAt: new Date(), completedAt: new Date() });
    } catch (err) {
      if (err.reason === 'RETURN_NOT_FOUND' || (!row.returnId && !waits(err))) { await nothing(); return; }
      const attempts = (row.attempts || 0) + 1;
      logger.warn(`Laptop return ${id} not cancelled in Assetron (try ${attempts}): ${err.message}`);
      await save({ attempts, nextAttemptAt: backoff(attempts), lastError: String(err.message).slice(0, 1000) });
    }
  }

  // ------------------------------------------------------------- the agent's buttons

  async _ticket(ticketId, workspaceId) {
    const ticket = await prisma.ticket.findFirst({ where: { id: Number(ticketId), workspaceId }, select: TICKET_SELECT });
    if (!ticket) throw new NotFoundError('Ticket not found in this workspace');
    return ticket;
  }

  /** The leaver's name when this is an offboarding laptop ticket, else null. */
  async _leaverName(ticket) {
    if (ticket.origin !== 'ticketpulse') return null;
    const member = await prisma.hrLifecycleFamilyMember.findFirst({
      where: { ticketId: ticket.id, workspaceId: ticket.workspaceId, role: 'child', templateKey: 'laptop', family: { kind: 'offboarding' } },
      select: { family: { select: { personName: true } } },
    });
    return member?.family?.personName || null;
  }

  /**
   * Start the return, send it again after a missing laptop was added in
   * Assetron, or move it to another person (their laptops are cancelled first:
   * Assetron never switches people on a ticket by itself).
   */
  async start(ticketId, workspaceId, { email: rawEmail = null, name = null, assetIds = null } = {}, actor = null) {
    const ticket = await this._ticket(ticketId, workspaceId);
    if (GONE.includes(ticket.status) || TERMINAL.includes(ticket.status)) throw bad('This ticket is closed. Reopen it to change its laptop return.');
    let row = await prisma.assetronReturn.findUnique({ where: { ticketId: ticket.id } });
    if (!row) {
      const leaver = await this._leaverName(ticket);
      if (!leaver) throw bad('This is not a laptop return ticket');
      row = await prisma.assetronReturn.upsert({
        where: { ticketId: ticket.id }, update: {},
        create: { workspaceId, ticketId: ticket.id, reason: 'OFFBOARDING', personName: leaver, state: 'unavailable' },
      });
    }
    if (row.state === 'cancelling') throw bad('The earlier return is still being cancelled in Assetron. Try again in a few minutes.');
    const email = lc(rawEmail) || row.personEmail;
    if (!email || !isEmail(email)) throw bad('Choose whose laptops these are');
    const moved = Boolean(row.personEmail) && email !== lc(row.personEmail);
    let assets = list(row.plannedAssets);
    if (row.reason === 'UPGRADE') {
      const ticked = await this.checkTicked(assetIds, { email, name });
      // Everything cancelled = a fresh return: only what is ticked now, never the first choice again.
      const fresh = moved || (list(row.items).length > 0 && list(row.items).every((i) => i.status === 'CANCELLED'));
      assets = fresh ? ticked : [...assets, ...ticked.filter((t) => !assets.some((a) => a.id === t.id))];
      if (!assets.length) throw bad(`Tick the laptop ${name || email} is handing back`);
    }
    const changed = () => this._changed('This laptop return changed meanwhile. Reload the ticket.');
    const refused = (err) => bad(waits(err) ? 'Assetron did not answer, so nothing changed. Try again in a minute.' : `Assetron: ${err.message}`);
    // Checked before anything changes: a person Assetron refuses must not cost the first return.
    const next = await this.currentLaptops(email).catch((err) => { throw refused(err); });
    if (!next.available) throw bad(`Assetron cannot start a return for ${name || email} yet${next.unknown ? ': it does not know this person. Add them there first' : ''}`);
    if (moved && !row.returnId && row.postedAt) {
      // The first person's return may be there although its answer was lost.
      const data = await this._payload(row, ticket).then((body) => assetronClient.createReturn(body)).catch((err) => { if (waits(err)) throw refused(err); return null; });
      if (data?.returnId) {
        const found = { returnId: data.returnId, items: list(data.items).map(shapeItem) };
        const kept = await prisma.assetronReturn.updateMany({ where: { id: row.id, state: row.state, personEmail: row.personEmail }, data: found });
        if (!kept.count) { await this._late(row, found.returnId, found.items); throw changed(); }
        row = { ...row, ...found };
      }
    }
    if (moved && row.returnId) {
      row = await this._refresh(row);
      if (list(row.items).some((i) => ['SPARE', 'RETIRED'].includes(i.status))) throw bad(`A laptop from ${row.personName || row.personEmail} is already recorded on this ticket, so it cannot move to someone else.`);
      const open = pendingOf(row.items);
      if (open.length) {
        row = await this._send(row, open.map((i) => ({ assetId: i.asset.id, outcome: 'CANCEL' })), actor).catch((err) => { throw refused(err); });
        await ticketNote(ticket.id, workspaceId, `Laptop return: ${open.map((i) => i.asset.label).join('; ')} stays with ${row.personName || row.personEmail} (changed by ${actor?.name || actor?.email || 'Ticket Pulse'}).`);
      }
    }
    // A finished return is sent like a new one, so a lost answer is tried again instead of forgotten.
    const finished = !moved && row.returnId && !pendingOf(row.items).length ? row : null;
    const claimed = await prisma.assetronReturn.updateMany({
      where: { id: row.id, state: row.state, returnId: row.returnId ?? null, personEmail: row.personEmail ?? null },
      data: {
        state: 'starting', confirmed: true, personEmail: email, plannedAssets: assets, startedByEmail: actor?.email || null, startedByName: actor?.name || null,
        attempts: 0, nextAttemptAt: new Date(Date.now() + LEASE_MS), lastError: null,
        ...(moved || !row.personEmail ? { personName: name || email, personEntraId: null } : {}),
        ...(moved ? { returnId: null, items: [], others: [], postedAt: null } : {}),
        ...(finished ? { returnId: null, postedAt: null } : {}),
      },
    });
    if (!claimed.count) throw changed();
    row = await prisma.assetronReturn.findUnique({ where: { id: row.id } });
    try {
      await this._post(row, ticket);
    } catch (err) {
      if (finished && !waits(err)) {
        await this._set(row, { state: 'completed', returnId: finished.returnId, postedAt: finished.postedAt || null, nextAttemptAt: null });
        throw bad(`Assetron: ${err.message}`);
      }
      await this._failed(row, err);
      if (row.returnId) throw bad(waits(err) ? 'Assetron did not answer. Try again in a minute.' : `Assetron: ${err.message}`);
      if (returnsUnavailable(err)) throw bad(`Assetron cannot start a return for ${name || email} yet. Carry on without one.`);
      if (err instanceof AssetronError && !err.retryable && err.status !== 401) throw bad(`Assetron: ${err.message}`);
      throw bad('Assetron did not answer. Ticket Pulse keeps trying by itself.');
    }
    return this.forTicket(ticket.id, workspaceId);
  }

  /** Nothing to record in Assetron for this ticket (never while a return is open there). */
  async skip(ticketId, workspaceId, actor) {
    const ticket = await this._ticket(ticketId, workspaceId);
    const row = await prisma.assetronReturn.findUnique({ where: { ticketId: ticket.id } });
    if (!row || !['starting', 'needs_person'].includes(row.state)) throw bad('There is nothing to skip on this ticket');
    if (row.returnId && pendingOf(row.items).length) throw bad('Assetron is waiting for these laptops. Choose what happened to each one instead.');
    await this._cancel(row, actor);
    await ticketNote(ticket.id, workspaceId, `Laptop return: ${actor?.name || actor?.email || 'an agent'} chose to finish this ticket without a return in Assetron.`);
    return this.forTicket(ticket.id, workspaceId);
  }

  /** Raw decisions to Assetron, once more after RETURN_CHANGED. Saves the answer. */
  async _send(row, items, actor) {
    const body = { decidedBy: by(actor), items };
    let data;
    try {
      data = await assetronClient.decideReturn(row.returnId, body);
    } catch (err) {
      if (err?.reason !== 'RETURN_CHANGED') throw err;
      data = await assetronClient.decideReturn(row.returnId, body);
    }
    return this._save(row, data);
  }

  /** What happened to each laptop. items: [{ assetId, outcome: SPARE | RETIRE | CANCEL, location, note }] */
  async decide(ticketId, workspaceId, rawItems, actor) {
    const ticket = await this._ticket(ticketId, workspaceId);
    const row = await prisma.assetronReturn.findUnique({ where: { ticketId: ticket.id } });
    if (!row?.returnId || row.state !== 'open') throw this._changed('This laptop return is not open any more. Reload the ticket.');
    const known = new Map(list(row.items).map((i) => [i.asset.id, i.asset]));
    const items = list(rawItems).slice(0, 50).map((raw) => {
      const assetId = String(raw?.assetId || '');
      const outcome = String(raw?.outcome || '').toUpperCase();
      const label = known.get(assetId)?.label;
      if (!label) throw this._changed('The laptops on this return changed. Reload the ticket.');
      if (!['SPARE', 'RETIRE', 'CANCEL'].includes(outcome)) throw bad(`Choose what happened to ${label}`);
      if (outcome === 'CANCEL') return { assetId, outcome };
      const location = String(raw.location || '').trim();
      const note = String(raw.note || '').trim().slice(0, 500);
      if (!location) throw bad(`Choose where ${label} is`);
      if (outcome === 'RETIRE' && !note) throw bad(`Say why ${label} is retired`);
      return { assetId, outcome, location, ...(note ? { note } : {}) };
    });
    if (!items.length) throw bad('Choose what happened to each laptop');
    try {
      await this._send(row, items, actor);
    } catch (err) {
      if (!(err instanceof AssetronError)) throw err;
      if (['RETURN_ITEM_CLOSED', 'RETURN_CHANGED', 'ASSET_NOT_IN_RETURN', 'RETURN_NOT_FOUND'].includes(err.reason)) {
        await this._refresh(row, { force: true });
        throw this._changed(`Assetron: ${err.message}`);
      }
      throw bad(err.retryable ? 'Assetron did not answer, so nothing was recorded. Try again in a minute.' : `Assetron: ${err.message}`);
    }
    const done = { SPARE: 'spare', RETIRE: 'retired', CANCEL: 'not coming back, stays with them' };
    await ticketNote(ticket.id, workspaceId, `Laptop return, recorded in Assetron by ${actor?.name || actor?.email || 'Ticket Pulse'}: ${items.map((i) => `${known.get(i.assetId).label} ${done[i.outcome]}${i.location ? `, ${i.location}` : ''}${i.note ? ` (${i.note})` : ''}`).join('; ')}.`);
    return this.forTicket(ticket.id, workspaceId);
  }

  _changed(message) { const e = new ConflictError(message); e.code = RETURN_CHANGED; return e; }

  /** The ticket is going away or the person is staying: whatever is still pending stays with them. */
  async cancelForTicket(ticketId, why, actor = null) {
    const row = await prisma.assetronReturn.findUnique({ where: { ticketId: Number(ticketId) } }).catch(() => null);
    if (!row || !BLOCKING.includes(row.state)) return false;
    const shown = row.confirmed || row.state === 'needs_person';
    if (!await this._cancel(row, actor) || !shown) return false;
    await ticketNote(row.ticketId, row.workspaceId, `Laptop return cancelled: ${why}.`);
    return true;
  }

  // ------------------------------------------------------------- reading and closing

  async _save(row, data) {
    const items = list(data.items).map(shapeItem);
    const state = data.status === 'COMPLETED' ? 'completed' : 'open';
    const patch = { items, state, confirmed: true, lastCheckedAt: new Date(), lastError: null, completedAt: state === 'completed' ? new Date() : null };
    // The return id guards against an answer about the previous person's return arriving late.
    await prisma.assetronReturn.updateMany({ where: { id: row.id, returnId: row.returnId, state: { in: [...BLOCKING, 'completed'] } }, data: patch });
    return { ...row, ...patch };
  }

  /** Read the return again. Best effort: the last known answer stays when Assetron is silent. */
  async _refresh(row, { force = false } = {}) {
    if (!row.returnId || (!force && row.lastCheckedAt && Date.now() - new Date(row.lastCheckedAt).getTime() < FRESH_MS)) return row;
    try {
      const before = new Set(pendingOf(row.items).map((i) => i.asset.id));
      const next = await this._save(row, await assetronClient.getReturn(row.returnId));
      const elsewhere = next.items.filter((i) => before.has(i.asset.id) && i.status !== 'PENDING' && i.decidedVia === 'ASSETRON');
      if (elsewhere.length && row.ticketId) {
        await ticketNote(row.ticketId, row.workspaceId, `Recorded in Assetron itself: ${elsewhere.map((i) => `${i.asset.label} ${OUTCOME_WORDS[i.status] || i.status}${i.decidedBy ? ` by ${i.decidedBy}` : ''}`).join('; ')}.${next.state === 'completed' ? ' Nothing is left to collect, so this ticket can close.' : ''}`);
      }
      return next;
    } catch (err) {
      logger.warn(`Laptop return ${row.id} not read: ${err.message}`);
      // Returns switched off again: like before they were opened, nothing is blocked until Assetron answers.
      const patch = { lastCheckedAt: new Date(), ...(returnsUnavailable(err) ? { confirmed: false } : {}) };
      await prisma.assetronReturn.update({ where: { id: row.id }, data: patch }).catch(() => {});
      return { ...row, ...patch };
    }
  }

  /** What the ticket shows, or null for nothing. */
  async forTicket(ticketId, workspaceId) {
    if (!this.isConfigured()) return null;
    let row = await prisma.assetronReturn.findFirst({ where: { ticketId: Number(ticketId), workspaceId } });
    if (row && row.state === 'open') row = await this._refresh(row);
    if (row && !row.confirmed && ['starting', 'open'].includes(row.state)) return null;
    if (row && row.state !== 'unavailable') return this._view(row);
    // An offboarding ticket from before Assetron opened returns: the agent checks it and starts it.
    const ticket = await this._ticket(ticketId, workspaceId);
    if (GONE.includes(ticket.status) || TERMINAL.includes(ticket.status)) return null;
    const leaver = row?.reason === 'UPGRADE' ? null : await this._leaverName(ticket);
    if (!leaver && !row) return null;
    try {
      await assetronClient.locations();
      const base = { ...(row || {}), reason: row?.reason || 'OFFBOARDING', state: 'not_started', items: [], others: [] };
      let person = row?.personEmail ? { email: row.personEmail, name: row.personName } : null;
      let candidates = [];
      if (!person) {
        const { people } = await findLeaver(leaver);
        if (people.length === 1) [person] = people; else candidates = people;
        if (candidates.length && !await this._anyOpen(candidates)) return null;
      }
      if (!person) return this._view({ ...base, personName: leaver, personEmail: null, candidates });
      const { user, assets } = await assetronClient.userAssets(await refFor(person.email));
      return this._view({
        ...base, personName: person.name, personEmail: person.email, active: user?.isActive !== false,
        items: assets.filter((a) => !a.openReturn).map((a) => ({ asset: shapeAsset(a), status: 'PENDING' })),
        others: assets.filter((a) => a.openReturn).map((a) => ({ label: assetLabel(a), ticketRef: a.openReturn.ticketRef || null })),
      });
    } catch (err) {
      if (!returnsUnavailable(err)) logger.warn(`Laptop return for ticket ${ticketId} not shown: ${err.message}`);
      return null;
    }
  }

  _view(found) {
    // Being cancelled: over for this ticket, whatever Assetron still has to confirm.
    const row = found.state === 'cancelling' ? { ...found, items: [], others: [], lastError: null } : found;
    return {
      state: row.state === 'cancelling' ? 'skipped' : row.state, reason: row.reason,
      person: row.personEmail ? { email: row.personEmail, name: row.personName || null } : null,
      askedName: row.personEmail ? null : row.personName || null,
      candidates: list(row.candidates), items: list(row.items), others: list(row.others),
      error: row.lastError || null, checkedAt: row.lastCheckedAt || null,
    };
  }

  /** A return ticket cannot close before every laptop has an answer. 409 laptop_return_open. */
  async assertReturnDone(ticketId, opts = {}) {
    let message = null;
    try {
      message = await this.whyOpen(ticketId, opts);
    } catch (err) {
      // Fail open, like the open-children rule: only a real answer may block a close.
      logger.warn(`Laptop return check skipped for ticket ${ticketId} (non-fatal): ${err.message}`);
    }
    if (!message) return;
    const error = new ConflictError(message);
    error.code = RETURN_OPEN;
    throw error;
  }

  /**
   * Why a return still keeps this ticket open, or null. An upgrade ticket also
   * waits for its return ticket (`own` = look at this ticket's own return only),
   * so the rule holds even if the parent link could not be made.
   */
  async whyOpen(ticketId, { own = false } = {}) {
    const id = Number(ticketId);
    const rows = await prisma.assetronReturn.findMany({ where: { OR: own ? [{ ticketId: id }] : [{ ticketId: id }, { sourceTicketId: id }], state: { in: BLOCKING } }, take: 20 });
    for (const found of rows.filter((r) => r.confirmed)) {
      const why = await this._whyRowOpen(found);
      if (why && found.ticketId === id) return why;
      if (!why || !found.ticketId) continue;
      const child = await prisma.ticket.findUnique({ where: { id: found.ticketId }, select: TICKET_SELECT });
      if (child && !GONE.includes(child.status) && !TERMINAL.includes(child.status)) return `${ticketDisplayRef(child)} is still open: finish the laptop return there first.`;
    }
    return null;
  }

  async _whyRowOpen(found) {
    if (found.state === 'needs_person') return 'Choose whose laptop comes back on this ticket before closing it.';
    if (found.state === 'starting') return 'This laptop return is still being sent to Assetron. Try again in a minute, or choose to finish without Assetron on the ticket.';
    const row = await this._refresh(found);
    const open = row.confirmed ? pendingOf(row.items) : [];
    if (!open.length) return null;
    return `Say what happened to ${open.length === 1 ? 'the laptop' : `the ${open.length} laptops`} before closing this ticket: ${open.map((i) => i.asset.label).join('; ')}.`;
  }

  // ------------------------------------------------------------- the sweep

  async reconcile({ id = null, requestGroupId = null, now = new Date() } = {}) {
    if (!this.isConfigured()) return;
    const only = id ? { id } : (requestGroupId ? { requestGroupId } : null);
    if (!id) {
      const waiting = await prisma.assetronReturn.findMany({
        where: only ? { ...only, state: { in: ['planned', 'dropped'] } } : { state: 'planned', updatedAt: { gte: new Date(now.getTime() - PLAN_DAYS * 86400e3) } },
        orderBy: { id: 'desc' }, take: 200,
      });
      for (const row of waiting) {
        const rows = await prisma.ticketApproval.findMany({
          where: { requestGroupId: row.requestGroupId },
          select: { status: true, expiresAt: true, approverEmail: true, approverName: true, decidedAt: true, decidedVia: true, decisionNote: true, conditionNote: true },
        });
        // Saved a moment before its approval rows: not a deleted request.
        if (!rows.length && row.updatedAt && Date.now() - new Date(row.updatedAt).getTime() < 5 * 60000) continue;
        const want = desiredOutcome(rows, now);
        // An expired request can be renewed, so its choice waits. Any other "no" forgets it.
        const state = want?.outcome === 'APPROVED' ? 'starting' : (want && want.why !== 'expired' ? 'dropped' : row.state);
        if (state !== row.state) await prisma.assetronReturn.updateMany({ where: { id: row.id, state: row.state }, data: { state, attempts: 0, nextAttemptAt: null } });
      }
    }
    const due = await prisma.assetronReturn.findMany({
      where: { ...(only || {}), state: { in: ['starting', 'cancelling'] }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }, orderBy: { id: 'asc' }, take: 25,
    });
    for (const row of due) {
      if (row.state === 'starting') await this._advance(row, now);
      else if (await this._claim(row, now)) await this._finishCancel(row.id);
    }
    if (only) return;
    const open = await prisma.assetronReturn.findMany({
      where: { state: { in: ['open', 'needs_person'] }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - POLL_MS) } }] },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } }, take: 25,
    });
    for (const row of open) await this._check(row);
  }

  async _check(row) {
    try {
      const ticket = await prisma.ticket.findUnique({ where: { id: row.ticketId }, select: { status: true } });
      if (!ticket || GONE.includes(ticket.status)) { await this.cancelForTicket(row.ticketId, 'the ticket was deleted'); return; }
      if (row.state === 'open') {
        const next = await this._refresh(row, { force: true });
        // Closed while Assetron could not hold it open: said once (attempts is unused while open).
        const left = next.confirmed && next.state === 'open' && TERMINAL.includes(ticket.status) && !row.attempts ? pendingOf(next.items) : [];
        if (left.length) {
          await ticketNote(row.ticketId, row.workspaceId, `Laptop return: this ticket is closed, but Assetron still waits for ${left.map((i) => i.asset.label).join('; ')}. Record what happened there, or reopen this ticket.`);
          await prisma.assetronReturn.updateMany({ where: { id: row.id, state: 'open' }, data: { attempts: 1 } });
        }
      }
      else await prisma.assetronReturn.update({ where: { id: row.id }, data: { lastCheckedAt: new Date() } });
    } catch (err) {
      logger.warn(`Laptop return ${row.id} not checked: ${err.message}`);
      await prisma.assetronReturn.update({ where: { id: row.id }, data: { lastCheckedAt: new Date() } }).catch(() => {});
    }
  }

  startSweep() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      if (this._running || !this.isConfigured()) return;
      this._running = true;
      this.reconcile().catch((err) => logger.warn(`Laptop return sweep failed (non-fatal): ${err.message}`)).finally(() => { this._running = false; });
    }, 2 * 60 * 1000);
    if (this._timer.unref) this._timer.unref();
  }
}

const assetronReturnService = new AssetronReturnService();
export default assetronReturnService;
export { AssetronReturnService };
