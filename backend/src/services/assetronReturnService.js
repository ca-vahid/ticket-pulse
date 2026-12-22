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
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import assetronClient, { AssetronError, returnsUnavailable } from '../integrations/assetronClient.js';
import { assetLabel, desiredOutcome, resolveEntraId, snapshot, ticketNote } from './assetronReservationService.js';
import { samePersonName } from './hardwareOwnerService.js';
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

/** Company accounts with exactly this name. Closed accounts count: people who leave are often disabled first. */
export async function findLeaver(name) {
  const { default: azureAdService } = await import('./azureAdService.js');
  const found = await azureAdService.searchUsers(String(name || '').trim(), 25, { strict: true }).catch(() => null);
  if (!Array.isArray(found)) return { down: true, people: [] };
  const people = new Map();
  for (const u of found) {
    const email = lc(u.mail);
    if (!PEOPLE_DOMAINS.some((d) => email.endsWith(`@${d}`)) || !samePersonName(u.displayName, name)) continue;
    people.set(email, { email, name: u.displayName, jobTitle: u.jobTitle || null, active: u.accountEnabled !== false });
  }
  return { down: false, people: [...people.values()] };
}

const refFor = async (email) => (await resolveEntraId(email)) || email;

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
      // Somebody Assetron does not know has no laptop to hand back.
      if (returnsUnavailable(err) || err.reason === 'USER_NOT_FOUND') return { available: false, laptops: [] };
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
      personName: person.name || null, personEmail: lc(person.email), personEntraId: null, plannedAssets: assets, state: 'planned',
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
    const input = {
      subject: `Return old laptop - ${who}`.slice(0, 500),
      description: [
        `<p>${esc(who)} is getting a new laptop (${esc(ticketDisplayRef(source))}). Please collect:</p>`,
        `<ul>${list(row.plannedAssets).map((a) => `<li>${esc(a.label)}</li>`).join('')}</ul>`,
        '<p>Closing this ticket asks what happened to each laptop and records it in Assetron.</p>',
      ].join(''),
      priority: 2, requesterEmail: row.personEmail, ...(row.personName ? { requesterName: row.personName } : {}),
      dueBy: dueInstant(dueDay), notifyRequester: false, runAiTriage: !techId,
      ...(techId ? { assignedTechId: techId } : {}),
      ...(source.internalCategoryId ? { internalCategoryId: source.internalCategoryId, internalSubcategoryId: source.internalSubcategoryId || null } : {}),
    };
    const { default: ticketService } = await import('./ticketService.js');
    let created;
    try {
      created = await ticketService.createTicket(ws, input, ACTOR);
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

  /** Put the return in Assetron. Throws what Assetron says; callers decide what happens next. */
  async _post(row, ticket) {
    const entraObjectId = row.personEntraId || await resolveEntraId(row.personEmail);
    const base = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
    const planned = list(row.plannedAssets);
    const data = await assetronClient.createReturn({
      reason: row.reason,
      requestedFor: entraObjectId ? { entraObjectId } : { email: row.personEmail },
      ...(row.reason === 'UPGRADE' ? { assetIds: planned.map((a) => a.id) } : {}),
      ticket: { ref: ticketDisplayRef(ticket), url: `${ticketLinkUrl(base, ticket)}` },
      requestedBy: row.startedByEmail ? { email: row.startedByEmail, displayName: row.startedByName || row.startedByEmail } : SYSTEM,
    });
    if (!data.returnId) throw new AssetronError({ message: 'Assetron did not return a return number' });
    const items = list(data.items).map(shapeItem);
    const inReturn = new Set(items.map((i) => i.asset.id));
    // What they still have that is not in this return: waiting on another ticket, or cancelled here.
    const others = await assetronClient.userAssets(entraObjectId || row.personEmail)
      .then(({ assets }) => assets.filter((a) => a.openReturn && a.openReturn.returnId !== data.returnId)
        .map((a) => ({ label: assetLabel(a), ticketRef: a.openReturn.ticketRef || null })))
      .catch(() => list(row.others));
    const before = new Set(list(row.items).map((i) => i.asset?.id));
    const saved = await prisma.assetronReturn.update({
      where: { id: row.id },
      data: {
        returnId: data.returnId, items, others, state: data.status === 'COMPLETED' ? 'completed' : 'open', candidates: [],
        personEmail: lc(data.requestedFor?.email) || row.personEmail, personName: data.requestedFor?.displayName || row.personName, personEntraId: entraObjectId,
        attempts: 0, nextAttemptAt: null, lastError: null, lastCheckedAt: new Date(), completedAt: data.status === 'COMPLETED' ? new Date() : null,
      },
    });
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

  /** One automatic step for a `starting` row. Claimed first, so two servers never both act. */
  async _advance(row, now = new Date()) {
    const claim = await prisma.assetronReturn.updateMany({
      where: { id: row.id, state: 'starting', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    });
    if (!claim.count) return false;
    try {
      if (!row.ticketId) {
        row = await this._makeTicket(row);
        if (!row) return false;
      }
      const ticket = await prisma.ticket.findUnique({ where: { id: row.ticketId }, select: TICKET_SELECT });
      if (!ticket || GONE.includes(ticket.status) || TERMINAL.includes(ticket.status)) {
        await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'skipped', nextAttemptAt: null, lastError: 'The ticket was closed before the return started' } });
        return false;
      }
      if (!row.personEmail) {
        // Asked first: nobody is made to choose a person while Assetron has returns switched off.
        await assetronClient.locations();
        const { down, people } = await findLeaver(row.personName);
        if (down) throw new AssetronError({ message: 'The company directory did not answer' });
        if (people.length !== 1) {
          await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'needs_person', candidates: people, nextAttemptAt: null, attempts: 0, lastError: null } });
          await ticketNote(ticket.id, row.workspaceId, people.length
            ? `Laptop return: ${people.length} accounts are called ${row.personName}. Choose the right one on this ticket.`
            : `Laptop return: no company account is called ${row.personName}. Choose the person on this ticket.`);
          return false;
        }
        row = await prisma.assetronReturn.update({ where: { id: row.id }, data: { personEmail: people[0].email, personName: people[0].name } });
      }
      await this._post(row, ticket);
      return true;
    } catch (err) {
      await this._failed(row, err);
      return false;
    }
  }

  async _failed(row, err) {
    if (returnsUnavailable(err)) {
      logger[err.status === 403 ? 'warn' : 'info'](`Laptop return ${row.id}: Assetron has no returns for this person yet (${err.reason || err.status || err.code})`);
      await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'unavailable', nextAttemptAt: null, attempts: 0, lastError: null } });
      return;
    }
    const wait = !(err instanceof AssetronError) || err.retryable || err.status === 401 || err.reason === 'RETURN_CHANGED';
    const attempts = (row.attempts || 0) + 1;
    const lastError = String(err.message || err).slice(0, 1000);
    if (!wait) {
      await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'needs_person', nextAttemptAt: null, attempts: 0, lastError } });
      if (row.ticketId) await ticketNote(row.ticketId, row.workspaceId, `Laptop return not started. Assetron: ${lastError}`);
      return;
    }
    logger.warn(`Laptop return ${row.id} not started (try ${attempts}): ${lastError}`);
    await prisma.assetronReturn.update({
      where: { id: row.id },
      data: { state: 'starting', attempts, nextAttemptAt: new Date(Date.now() + Math.min(60, 2 ** Math.min(attempts, 6)) * 60000), lastError },
    });
    if (attempts === 5 && row.ticketId) await ticketNote(row.ticketId, row.workspaceId, 'Assetron has not taken this laptop return after 5 tries. Ticket Pulse keeps trying every hour.');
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
    const email = lc(rawEmail) || row.personEmail;
    if (!email || !isEmail(email)) throw bad('Choose whose laptops these are');
    const moved = Boolean(row.personEmail) && email !== lc(row.personEmail);
    let assets = list(row.plannedAssets);
    if (row.reason === 'UPGRADE') {
      const ticked = await this.checkTicked(assetIds, { email, name });
      assets = moved ? ticked : [...assets, ...ticked.filter((t) => !assets.some((a) => a.id === t.id))];
      if (!assets.length) throw bad(`Tick the laptop ${name || email} is handing back`);
    }
    // Checked before anything is cancelled: a person Assetron refuses must not cost the first return.
    if (moved && row.returnId) {
      const next = await this.currentLaptops(email);
      if (!next.available) throw bad(`Assetron cannot start a return for ${name || email} yet`);
      row = await this._refresh(row);
      if (list(row.items).some((i) => ['SPARE', 'RETIRED'].includes(i.status))) throw bad(`A laptop from ${row.personName || row.personEmail} is already recorded on this ticket, so it cannot move to someone else.`);
      const open = pendingOf(row.items);
      if (open.length) {
        await this._send(row, open.map((i) => ({ assetId: i.asset.id, outcome: 'CANCEL' })), actor);
        await ticketNote(ticket.id, workspaceId, `Laptop return: ${open.map((i) => i.asset.label).join('; ')} stays with ${row.personName || row.personEmail} (changed by ${actor?.name || actor?.email || 'Ticket Pulse'}).`);
      }
    }
    row = await prisma.assetronReturn.update({
      where: { id: row.id },
      data: {
        state: 'starting', personEmail: email, plannedAssets: assets, startedByEmail: actor?.email || null, startedByName: actor?.name || null,
        attempts: 0, nextAttemptAt: new Date(Date.now() + LEASE_MS), lastError: null,
        ...(moved || !row.personEmail ? { personName: name || email, personEntraId: null } : {}),
        ...(moved ? { returnId: null, items: [], others: [] } : {}),
      },
    });
    try {
      await this._post(row, ticket);
    } catch (err) {
      await this._failed(row, err);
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
    await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'skipped', nextAttemptAt: null } });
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
    const open = pendingOf(row.items);
    if (row.returnId && open.length) await this._send(row, open.map((i) => ({ assetId: i.asset.id, outcome: 'CANCEL' })), actor);
    else await prisma.assetronReturn.update({ where: { id: row.id }, data: { state: 'skipped', nextAttemptAt: null } });
    await ticketNote(row.ticketId, row.workspaceId, `Laptop return cancelled: ${why}.`);
    return true;
  }

  // ------------------------------------------------------------- reading and closing

  async _save(row, data) {
    const items = list(data.items).map(shapeItem);
    const state = data.status === 'COMPLETED' ? 'completed' : 'open';
    const patch = { items, state, lastCheckedAt: new Date(), lastError: null, completedAt: state === 'completed' ? new Date() : null };
    // The return id guards against an answer about the previous person's return arriving late.
    await prisma.assetronReturn.updateMany({ where: { id: row.id, returnId: row.returnId }, data: patch });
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
      await prisma.assetronReturn.update({ where: { id: row.id }, data: { lastCheckedAt: new Date() } }).catch(() => {});
      return row;
    }
  }

  /** What the ticket shows, or null for nothing. */
  async forTicket(ticketId, workspaceId) {
    if (!this.isConfigured()) return null;
    let row = await prisma.assetronReturn.findFirst({ where: { ticketId: Number(ticketId), workspaceId } });
    if (row && row.state === 'open') row = await this._refresh(row);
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

  _view(row) {
    return {
      state: row.state, reason: row.reason,
      person: row.personEmail ? { email: row.personEmail, name: row.personName || null } : null,
      askedName: row.personEmail ? null : row.personName || null,
      candidates: list(row.candidates), items: list(row.items), others: list(row.others),
      error: row.lastError || null, checkedAt: row.lastCheckedAt || null,
    };
  }

  /** A return ticket cannot close before every laptop has an answer. 409 laptop_return_open. */
  async assertReturnDone(ticketId) {
    let message = null;
    try {
      message = await this.whyOpen(ticketId);
    } catch (err) {
      // Fail open, like the open-children rule: only a real answer may block a close.
      logger.warn(`Laptop return check skipped for ticket ${ticketId} (non-fatal): ${err.message}`);
    }
    if (!message) return;
    const error = new ConflictError(message);
    error.code = RETURN_OPEN;
    throw error;
  }

  /** Why this ticket's return still keeps it open, or null. */
  async whyOpen(ticketId) {
    let row = await prisma.assetronReturn.findUnique({ where: { ticketId: Number(ticketId) } });
    if (!row || !BLOCKING.includes(row.state)) return null;
    if (row.state === 'needs_person') return 'Choose whose laptop comes back on this ticket before closing it.';
    if (row.state === 'starting') return 'This laptop return is still being sent to Assetron. Try again in a minute, or choose to finish without Assetron on the ticket.';
    row = await this._refresh(row);
    const open = pendingOf(row.items);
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
        const want = desiredOutcome(rows, now);
        // An expired request can be renewed, so its choice waits. Any other "no" forgets it.
        const state = want?.outcome === 'APPROVED' ? 'starting' : (want && want.why !== 'expired' ? 'dropped' : row.state);
        if (state !== row.state) await prisma.assetronReturn.updateMany({ where: { id: row.id, state: row.state }, data: { state, attempts: 0, nextAttemptAt: null } });
      }
    }
    const due = await prisma.assetronReturn.findMany({
      where: { ...(only || {}), state: 'starting', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }, orderBy: { id: 'asc' }, take: 25,
    });
    for (const row of due) await this._advance(row, now);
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
      if (row.state === 'open') await this._refresh(row, { force: true });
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
