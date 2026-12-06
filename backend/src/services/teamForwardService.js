import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ValidationError } from '../utils/errors.js';

/**
 * Team forwards (QA 09-25 item 6): per-workspace "Forward to <team>"
 * destinations — e.g. "Digital Solutions Team" in IT. A row without an
 * address is kept (the team exists, its inbox doesn't yet) but never offered
 * on the ticket page.
 *
 * Hand-over (DS hand-over, Nov 2026): a row with `handoverEnabled` is a
 * hand-over team. The ticket page offers "Hand over to <team>" instead of
 * "Forward to <team>": the forward goes out, the requester is told (unless
 * `notifyRequester` is off) and the ticket closes here. `showInAssignee` puts
 * the same action in the assignee pickers; it only counts with hand-over on.
 * The address of an enabled hand-over row is a "partner-team address": no
 * workflow acknowledges it, and its replies on a ticket handed over to a team
 * or closed ticket are filed as internal notes, never reopening it.
 *
 * Members (DS hand-over relay, Dec 2026): `memberEmails` are the team's people
 * writing from their OWN addresses. A member address counts as the team ONLY
 * on a ticket handed over to that team (ticket.handedOverTo is the row's
 * label): their reply is filed as the team's note and they get none of that
 * ticket's workflow notices. Anywhere else (their own new IT ticket, a ticket
 * not handed over to their team) they are an ordinary person.
 */

const MAX_ROWS = 20;
export const MAX_MEMBER_EMAILS = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Partner addresses are read on every workflow delivery and inbound mail; a
// short cache keeps that to one query a minute per workspace.
const PARTNER_TTL_MS = 60 * 1000;
const partnerCache = new Map(); // workspaceId -> { at, rows: [{ id, label, email }] }
const noticeCache = new Map(); // workspaceId -> { at, active }

function cleanRow(row, index) {
  const label = String(row?.label ?? '').trim();
  if (!label) throw new ValidationError(`Team forward ${index + 1}: a name is required`);
  if (label.length > 120) throw new ValidationError(`Team forward ${index + 1}: name is too long (120 max)`);
  const emailRaw = String(row?.email ?? '').trim().toLowerCase();
  if (emailRaw && !EMAIL_RE.test(emailRaw)) throw new ValidationError(`Team forward "${label}": "${emailRaw}" is not an e-mail address`);
  if (emailRaw.length > 255) throw new ValidationError(`Team forward "${label}": address is too long`);
  const handoverEnabled = row?.handoverEnabled === true;
  return {
    id: Number.isInteger(Number(row?.id)) && Number(row.id) > 0 ? Number(row.id) : null,
    label,
    email: emailRaw || null,
    enabled: row?.enabled !== false,
    handoverEnabled,
    // "Show in assignee list" only means something with hand-over on.
    showInAssignee: handoverEnabled && row?.showInAssignee === true,
    notifyRequester: row?.notifyRequester !== false,
    memberEmails: cleanMemberEmails(row?.memberEmails, { label, teamEmail: emailRaw }),
  };
}

/**
 * The team members' own addresses, as saved: an array, or one string with
 * commas, semicolons, spaces or new lines between them. Lowercase, each a
 * valid address, no repeats, at most MAX_MEMBER_EMAILS, never the team's own
 * address. A bad entry is refused (ValidationError), not dropped silently.
 */
export function cleanMemberEmails(value, { label = 'Team', teamEmail = '' } = {}) {
  if (value === undefined || value === null || value === '') return [];
  const parts = Array.isArray(value) ? value : String(value).split(/[\s,;]+/);
  const team = String(teamEmail || '').trim().toLowerCase();
  const out = [];
  for (const raw of parts) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const address = (bareAddress(text) || text).toLowerCase();
    if (!EMAIL_RE.test(address) || address.length > 255) {
      throw new ValidationError(`Team forward "${label}": "${text}" is not an e-mail address`);
    }
    if (team && address === team) {
      throw new ValidationError(`Team forward "${label}": ${address} is the team's own address — list only the members' own addresses`);
    }
    if (!out.includes(address)) out.push(address);
  }
  if (out.length > MAX_MEMBER_EMAILS) {
    throw new ValidationError(`Team forward "${label}": at most ${MAX_MEMBER_EMAILS} member addresses`);
  }
  return out;
}

const memberList = (value) => (Array.isArray(value) ? value : [])
  .map((a) => String(a || '').trim().toLowerCase())
  .filter(Boolean);

const BASE_ROW_SELECT = {
  id: true, label: true, email: true, enabled: true,
  handoverEnabled: true, showInAssignee: true, notifyRequester: true,
  updatedAt: true,
};
const rowSelect = (withMembers) => (withMembers ? { ...BASE_ROW_SELECT, memberEmails: true } : BASE_ROW_SELECT);

/*
 * Deploy before migration (review, 6 Dec 2026): the code can run before
 * `team_forwards.member_emails` exists (migrations are applied by hand after
 * the merge). Every read retries without the column when the database says it
 * is missing, remembers that for MEMBER_COLUMN_RECHECK_MS, and treats every
 * row as having no members. Partner addresses, Settings and the hand-over keep
 * working exactly as before the column.
 */
export const MEMBER_COLUMN_RECHECK_MS = 5 * 60 * 1000;
let memberColumnAbsentUntil = 0;

/** Is this Prisma error "the member_emails column does not exist"? */
export function isMissingMemberColumn(err) {
  const message = String(err?.message || '');
  if (err?.code === 'P2022') return /member_emails|memberEmails/i.test(message) || !message;
  return /member_emails|memberEmails/i.test(message) && /does not exist|unknown (field|argument|column)/i.test(message);
}

const memberColumnKnownAbsent = () => Date.now() < memberColumnAbsentUntil;

function noteMemberColumnAbsent(err) {
  if (!memberColumnKnownAbsent()) {
    logger.warn(`team_forwards.member_emails is missing (migration 20261206120000 not applied yet?): team members are ignored for ${Math.round(MEMBER_COLUMN_RECHECK_MS / 60000)} min (${err.message})`);
  }
  memberColumnAbsentUntil = Date.now() + MEMBER_COLUMN_RECHECK_MS;
}

/** Run `query(withMembers)`; without the column when it is missing. */
async function withMemberColumn(query) {
  if (!memberColumnKnownAbsent()) {
    try {
      return await query(true);
    } catch (err) {
      if (!isMissingMemberColumn(err)) throw err;
      noteMemberColumnAbsent(err);
    }
  }
  return query(false);
}

/** Is this ticket handed over to this team? (The ticket keeps the row's label.) */
export function handedOverToTeam(ticket, team) {
  const to = String(ticket?.handedOverTo || '').trim().toLowerCase();
  return Boolean(to) && Boolean(team?.label) && to === String(team.label).trim().toLowerCase();
}

function bareAddress(value) {
  const match = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return match ? match[0].toLowerCase() : '';
}

const teamForwardService = {
  async list(workspaceId) {
    return Promise.resolve()
      .then(() => withMemberColumn((withMembers) => prisma.teamForward.findMany({
        where: { workspaceId },
        orderBy: [{ label: 'asc' }, { id: 'asc' }],
        select: rowSelect(withMembers),
      })))
      .then((rows) => (Array.isArray(rows) ? rows : []).map((r) => ({
        ...r,
        handoverEnabled: r.handoverEnabled === true,
        showInAssignee: r.handoverEnabled === true && r.showInAssignee === true,
        notifyRequester: r.notifyRequester !== false,
        memberEmails: memberList(r.memberEmails),
      })))
      .catch((err) => {
        logger.debug?.(`Team forwards unavailable: ${err.message}`);
        return [];
      });
  },

  /**
   * Enabled rows that have an address — what the ticket page may offer.
   * `handover` (forward, tell the requester, close) and `showInAssignee`
   * (also in the assignee pickers) tell the page which action to show.
   * `notifiesRequester`: a hand-over to this team really tells the requester —
   * the row says to AND the workspace has a live "Handed over to another
   * team" workflow (handoverNoticeActive).
   */
  async listForMeta(workspaceId) {
    const rows = (await this.list(workspaceId)).filter((r) => r.enabled && r.email);
    const noticeActive = rows.some((r) => r.handoverEnabled === true) ? await this.handoverNoticeActive(workspaceId) : false;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      email: r.email,
      handover: r.handoverEnabled === true,
      showInAssignee: r.handoverEnabled === true && r.showInAssignee === true,
      notifyRequester: r.notifyRequester !== false,
      notifiesRequester: r.handoverEnabled === true && r.notifyRequester !== false && noticeActive,
      // The hand-over dialog says when one of them is already on the conversation.
      memberEmails: r.handoverEnabled === true ? memberList(r.memberEmails) : [],
    }));
  },

  /**
   * Does the workspace have a live workflow on `ticket.handed_over` — enabled,
   * published, not archived, not in Shadow? That is what tells the requester.
   * Cached a minute; a failed read says no (and is not cached).
   */
  async handoverNoticeActive(workspaceId) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return false;
    const hit = noticeCache.get(ws);
    if (hit && Date.now() - hit.at < PARTNER_TTL_MS) return hit.active;
    try {
      const count = await prisma.notificationWorkflow.count({
        where: {
          workspaceId: ws, triggerType: 'ticket.handed_over', isEnabled: true, publishedVersion: { gt: 0 }, archivedAt: null, mockModeEnabled: false,
        },
      });
      const active = Number(count) > 0;
      noticeCache.set(ws, { at: Date.now(), active });
      return active;
    } catch (err) {
      logger.debug?.(`Hand-over notice workflow check failed for workspace ${ws}: ${err.message}`);
      return false;
    }
  },

  /** One enabled hand-over row of this workspace, or null. */
  async findHandoverTeam(workspaceId, teamForwardId) {
    const id = Number(teamForwardId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = await withMemberColumn((withMembers) => prisma.teamForward.findFirst({
      where: { id, workspaceId },
      select: rowSelect(withMembers),
    }));
    return row ? { ...row, memberEmails: memberList(row.memberEmails) } : null;
  },

  /**
   * The workspace's partner-team addresses: every enabled hand-over row with
   * an address. [{ id, label, email, memberEmails }]. A failed read gives []
   * (nothing is treated as a partner) and is not cached; with `strict` it
   * throws instead, for callers that must fail closed (who gets a notice).
   * A missing member_emails column is not a failure (no members).
   */
  async partnerTeams(workspaceId, { strict = false } = {}) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return [];
    const hit = partnerCache.get(ws);
    if (hit && Date.now() - hit.at < PARTNER_TTL_MS) return hit.rows;
    try {
      const rows = await withMemberColumn((withMembers) => prisma.teamForward.findMany({
        where: { workspaceId: ws, enabled: true, handoverEnabled: true, email: { not: null } },
        select: {
          id: true, label: true, email: true, ...(withMembers ? { memberEmails: true } : {}),
        },
      }));
      const clean = (Array.isArray(rows) ? rows : [])
        .filter((r) => r.email)
        .map((r) => ({
          id: r.id, label: r.label, email: String(r.email).trim().toLowerCase(), memberEmails: memberList(r.memberEmails),
        }));
      partnerCache.set(ws, { at: Date.now(), rows: clean });
      return clean;
    } catch (err) {
      logger.debug?.(`Partner-team addresses unavailable for workspace ${ws}: ${err.message}`);
      if (strict) throw err;
      return [];
    }
  },

  /**
   * The partner team whose SHARED address this is ("Name <a@b>" or "a@b"), or
   * null. Member addresses never match here: without a ticket handed over to
   * the team, a member is an ordinary person (partnerForTicketAddress).
   */
  async partnerForAddress(workspaceId, address) {
    const bare = bareAddress(address);
    if (!bare) return null;
    const teams = await this.partnerTeams(workspaceId);
    return teams.find((t) => t.email === bare) || null;
  },

  /**
   * Member-aware partner lookup, in the context of one ticket: the team's
   * shared address counts exactly as partnerForAddress (any handed-over
   * ticket, as before), and a member's own address counts only when THIS
   * ticket is handed over to THAT member's team. Returns the team (with
   * `matchedBy: 'team_address' | 'member'`) or null. The caller decides
   * whether the ticket being handed over matters for the shared address.
   */
  async partnerForTicketAddress(workspaceId, ticket, address) {
    const bare = bareAddress(address);
    if (!bare) return null;
    const teams = await this.partnerTeams(workspaceId);
    const shared = teams.find((t) => t.email === bare);
    if (shared) return { ...shared, matchedBy: 'team_address' };
    const member = teams.find((t) => handedOverToTeam(ticket, t) && memberList(t.memberEmails).includes(bare));
    return member ? { ...member, matchedBy: 'member' } : null;
  },

  /**
   * The team this ticket is handed over to (an enabled hand-over row whose
   * label is ticket.handedOverTo), or null. Never throws — unless `strict`
   * and the teams could not be read (a ticket not handed over is not an error).
   */
  async handoverTeamForTicket(workspaceId, ticket, { strict = false } = {}) {
    if (!String(ticket?.handedOverTo || '').trim()) return null;
    const teams = await this.partnerTeams(workspaceId ?? ticket?.workspaceId, { strict });
    return teams.find((t) => handedOverToTeam(ticket, t)) || null;
  },

  /** Tests and the settings save: forget the cached partner addresses. */
  resetPartnerCache(workspaceId = null) {
    for (const cache of [partnerCache, noticeCache]) {
      if (workspaceId === null || workspaceId === undefined) cache.clear();
      else cache.delete(Number(workspaceId));
    }
  },

  /**
   * Replace the workspace's list with `items` (ids keep their rows; missing
   * rows are deleted). Returns the saved list.
   */
  async replace(workspaceId, items) {
    if (!Array.isArray(items)) throw new ValidationError('items must be an array');
    if (items.length > MAX_ROWS) throw new ValidationError(`At most ${MAX_ROWS} team forwards per workspace`);
    const rows = items.map(cleanRow);
    const labels = new Set();
    for (const r of rows) {
      const key = r.label.toLowerCase();
      if (labels.has(key)) throw new ValidationError(`Team forward "${r.label}" is listed twice`);
      labels.add(key);
      if (r.handoverEnabled && !r.email) {
        throw new ValidationError(`Team forward "${r.label}": hand-over needs the team's e-mail address`);
      }
    }
    const existing = await prisma.teamForward.findMany({ where: { workspaceId }, select: { id: true } });
    const existingIds = new Set(existing.map((r) => r.id));
    const keepIds = rows.map((r) => r.id).filter((id) => id && existingIds.has(id));
    const data = (r, withMembers) => ({
      label: r.label,
      email: r.email,
      enabled: r.enabled,
      handoverEnabled: r.handoverEnabled,
      showInAssignee: r.showInAssignee,
      notifyRequester: r.notifyRequester,
      ...(withMembers ? { memberEmails: r.memberEmails } : {}),
    });
    const anyMembers = rows.some((r) => r.memberEmails.length > 0);
    const refuseMembers = () => new ValidationError('Team members\' addresses can\'t be saved yet: the database update that adds them has not run. '
      + 'Save without the members for now, or try again after the update.');
    // Without the column a write must not ask for it back either (create and
    // update return every column unless told otherwise).
    const write = (withMembers) => prisma.$transaction([
      prisma.teamForward.deleteMany({ where: { workspaceId, id: { notIn: keepIds } } }),
      ...rows.map((r) => (r.id && existingIds.has(r.id)
        ? prisma.teamForward.update({ where: { id: r.id }, data: data(r, withMembers), ...(withMembers ? {} : { select: { id: true } }) })
        : prisma.teamForward.create({ data: { workspaceId, ...data(r, withMembers) }, ...(withMembers ? {} : { select: { id: true } }) }))),
    ]);
    if (memberColumnKnownAbsent()) {
      if (anyMembers) throw refuseMembers();
      await write(false);
    } else {
      try {
        await write(true);
      } catch (err) {
        if (!isMissingMemberColumn(err)) throw err;
        noteMemberColumnAbsent(err);
        if (anyMembers) throw refuseMembers();
        logger.info(`Team forwards for workspace ${workspaceId} saved without team members (member_emails column missing)`);
        await write(false);
      }
    }
    this.resetPartnerCache(workspaceId);
    return this.list(workspaceId);
  },

  /** Tests: forget that the member_emails column was found missing. */
  resetMemberColumnState() {
    memberColumnAbsentUntil = 0;
  },
};

export default teamForwardService;
