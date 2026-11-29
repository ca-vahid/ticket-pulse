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


 * or closed ticket are filed as internal notes, never reopening it.
 */

const MAX_ROWS = 20;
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
  };
}

const ROW_SELECT = {
  id: true, label: true, email: true, enabled: true,
  handoverEnabled: true, showInAssignee: true, notifyRequester: true,
  updatedAt: true,
};

function bareAddress(value) {
  const match = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return match ? match[0].toLowerCase() : '';
}

const teamForwardService = {
  async list(workspaceId) {
    return Promise.resolve()
      .then(() => prisma.teamForward.findMany({
        where: { workspaceId },
        orderBy: [{ label: 'asc' }, { id: 'asc' }],
        select: ROW_SELECT,
      }))
      .then((rows) => (Array.isArray(rows) ? rows : []).map((r) => ({
        ...r,
        handoverEnabled: r.handoverEnabled === true,
        showInAssignee: r.handoverEnabled === true && r.showInAssignee === true,
        notifyRequester: r.notifyRequester !== false,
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
    const row = await prisma.teamForward.findFirst({
      where: { id, workspaceId },
      select: ROW_SELECT,
    });
    return row || null;
  },

  /**
   * The workspace's partner-team addresses: every enabled hand-over row with
   * an address. [{ id, label, email }]. A failed read gives [] (nothing is
   * treated as a partner) and is not cached.
   */
  async partnerTeams(workspaceId) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return [];
    const hit = partnerCache.get(ws);
    if (hit && Date.now() - hit.at < PARTNER_TTL_MS) return hit.rows;
    try {
      const rows = await prisma.teamForward.findMany({
        where: { workspaceId: ws, enabled: true, handoverEnabled: true, email: { not: null } },
        select: { id: true, label: true, email: true },
      });
      const clean = (Array.isArray(rows) ? rows : [])
        .filter((r) => r.email)
        .map((r) => ({ id: r.id, label: r.label, email: String(r.email).trim().toLowerCase() }));
      partnerCache.set(ws, { at: Date.now(), rows: clean });
      return clean;
    } catch (err) {
      logger.debug?.(`Partner-team addresses unavailable for workspace ${ws}: ${err.message}`);
      return [];
    }
  },

  /** The partner team whose address this is ("Name <a@b>" or "a@b"), or null. */
  async partnerForAddress(workspaceId, address) {
    const bare = bareAddress(address);
    if (!bare) return null;
    const teams = await this.partnerTeams(workspaceId);
    return teams.find((t) => t.email === bare) || null;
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
    const data = (r) => ({
      label: r.label,
      email: r.email,
      enabled: r.enabled,
      handoverEnabled: r.handoverEnabled,
      showInAssignee: r.showInAssignee,
      notifyRequester: r.notifyRequester,
    });
    await prisma.$transaction([
      prisma.teamForward.deleteMany({ where: { workspaceId, id: { notIn: keepIds } } }),
      ...rows.map((r) => (r.id && existingIds.has(r.id)
        ? prisma.teamForward.update({ where: { id: r.id }, data: data(r) })
        : prisma.teamForward.create({ data: { workspaceId, ...data(r) } }))),
    ]);
    this.resetPartnerCache(workspaceId);
    return this.list(workspaceId);
  },
};

export default teamForwardService;
