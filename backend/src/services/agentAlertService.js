import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { resolveAgentTechnician } from './agentCompetencyService.js';

import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { ticketLinkUrl } from '../utils/ticketLink.js';
import { isOnCallNow } from './urgentResponse/onCallNow.js';
const TRIGGERS = ['created', 'priority_raised', 'recategorized'];
const PRIORITY_LABELS = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' };
const MAX_CATEGORIES = 40; // categories one alert may watch

// Storm protection = trailing-edge debounce. A subscription's matched events
// buffer until the stream goes quiet (QUIET_MS with no new match) or a hard
// cap (MAX_WAIT_MS) elapses, then flush as ONE coalesced alert. A lone ticket
// alerts ~QUIET_MS after it arrives; a burst of 10 collapses to one message.
const TICK_MS = 10_000;
const QUIET_MS = 20_000;
const MAX_WAIT_MS = 90_000;
const MAX_LISTED = 12; // tickets named in one alert before "…and N more"
const MAX_DELIVERY_ATTEMPTS = 3; // give up (and mark sent) after this many failed flushes

const present = (v) => v !== null && v !== undefined && v !== '';

/** The categories an alert watches: the list, or the legacy single pick. */
export function effectiveCategoryIds(sub) {
  if (Array.isArray(sub?.categoryIds) && sub.categoryIds.length) return sub.categoryIds;
  return present(sub?.categoryId) ? [Number(sub.categoryId)] : [];
}

/** Clean a categoryIds input: whole positive numbers, no repeats. */
function cleanCategoryIds(raw) {
  const list = Array.isArray(raw) ? raw : (present(raw) ? [raw] : []);
  const out = [];
  for (const v of list) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

// categoryIds/tagId are scalar refs (no Prisma relation), so names are resolved
// via lookup maps — { cat: Map<id,name>, path: Map<id,"Top › Sub">, tag: Map<id,name> }.
async function resolveNames(subs) {
  const catIds = [...new Set(subs.flatMap((s) => effectiveCategoryIds(s)))];
  const tagIds = [...new Set(subs.map((s) => s.tagId).filter(present))];
  const [cats, tags] = await Promise.all([
    catIds.length ? prisma.competencyCategory.findMany({ where: { id: { in: catIds } }, select: { id: true, name: true, parentId: true } }) : [],
    tagIds.length ? prisma.ticketTag.findMany({ where: { id: { in: tagIds } }, select: { id: true, name: true } }) : [],
  ]);
  const cat = new Map(cats.map((c) => [c.id, c.name]));
  const parentIds = [...new Set(cats.map((c) => c.parentId).filter((id) => present(id) && !cat.has(id)))];
  const parents = parentIds.length
    ? await prisma.competencyCategory.findMany({ where: { id: { in: parentIds } }, select: { id: true, name: true } })
    : [];
  const parentName = new Map([...cat, ...parents.map((p) => [p.id, p.name])]);
  const path = new Map(cats.map((c) => [c.id, present(c.parentId) ? `${parentName.get(c.parentId) || '?'} › ${c.name}` : c.name]));
  return { cat, path, tag: new Map(tags.map((t) => [t.id, t.name])) };
}

function categoryList(sub, names) {
  return effectiveCategoryIds(sub).map((id) => ({
    id,
    name: names?.cat?.get(id) || null,
    path: names?.path?.get(id) || names?.cat?.get(id) || null,
  }));
}

/** "Devices & Hardware, Account & Access › RDP" for one or two, "3 categories" past that. */
function categorySummary(cats) {
  const known = cats.filter((c) => c.path);
  if (!cats.length) return '';
  if (cats.length <= 2 && known.length === cats.length) return known.map((c) => c.path).join(', ');
  return `${cats.length} categor${cats.length === 1 ? 'y' : 'ies'}`;
}

function subLabel(sub, names) {
  if (sub.label) return sub.label;
  const parts = [];
  const cats = categorySummary(categoryList(sub, names));
  const tagName = present(sub.tagId) ? names?.tag?.get(sub.tagId) : null;
  if (cats) parts.push(cats);
  if (tagName) parts.push(`#${tagName}`);
  if (sub.priorityMin) parts.push(`${PRIORITY_LABELS[sub.priorityMin] || `P${sub.priorityMin}`}+`);
  return parts.join(' · ') || 'All tickets';
}

function shapeSub(sub, names) {
  const categories = categoryList(sub, names);
  return {
    id: sub.id,
    label: sub.label,
    computedLabel: subLabel(sub, names),
    categoryIds: categories.map((c) => c.id),
    categories,
    // Legacy single-category fields, kept for older clients.
    categoryId: categories[0]?.id ?? null,
    categoryName: categories[0]?.name ?? null,
    tagId: sub.tagId,
    tagName: present(sub.tagId) ? (names?.tag?.get(sub.tagId) || null) : null,
    priorityMin: sub.priorityMin,
    onCreated: sub.onCreated,
    onPriorityRaised: sub.onPriorityRaised,
    onRecategorized: sub.onRecategorized,
    channelEmail: sub.channelEmail,
    channelSms: sub.channelSms,
    channelWhatsapp: sub.channelWhatsapp,
    channelPhone: sub.channelPhone,
    channelTeams: sub.channelTeams === true,
    isActive: sub.isActive,
    updatedAt: sub.updatedAt,
  };
}

async function teamsService() {
  const { default: teams } = await import('./teamsNotificationService.js');
  return teams;
}

const handBackInFlight = new Set();
const escapeHtmlText = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "Wed 2 Dec" in Pacific time ('' when unknown). */
export function pacificShortDay(value) {
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Vancouver', weekday: 'short', day: 'numeric', month: 'short' }).format(at).replace(',', '');
}

/**
 * The hand-back alert's words (8 Dec 2026). Pure.
 *   audience 'hander'       the agent it was given back to ("which you handed …").
 *   audience 'coordinator'  the workspace's coordinators / admins when nobody
 *                           has it: the agent could not take it and no AI run
 *                           will assign it ("which <handerName> handed …",
 *                           then "Nobody has it yet.").
 * { title, sentence, teamsLines, emailSubject, emailHtml }
 */
export function handBackAlertParts({
  writerName, teamLabel, ref, subject = null, handedOverAt = null, excerpt = '', suggestion = null, workspaceName = null, url = null,
  audience = 'hander', handerName = null, whyNotHander = null,
} = {}) {
  const writer = String(writerName || 'The requester').trim();
  const team = String(teamLabel || 'another team').trim();
  const ws = String(workspaceName || '').trim() || 'your team';
  const day = pacificShortDay(handedOverAt);
  const coordinator = audience === 'coordinator';
  const who = coordinator ? (String(handerName || '').trim() || 'an agent') : 'you';
  const sentence = `${writer} wrote to ${ws} again on ${ref}, which ${who} handed to ${team}${day ? ` on ${day}` : ''}.`;
  const why = String(whyNotHander || '').trim();
  const back = coordinator ? `Nobody has it yet.${why ? ` ${why}` : ''}` : 'It has been given back to you.';
  const reason = String(suggestion?.reason || '').replace(/\s+/g, ' ').trim();
  const newRequest = reason ? `Looks like a new request: ${reason}` : '';
  const quote = String(excerpt || '').trim();
  const md = (s) => String(s || '').replace(/[[\]*_`]/g, '').replace(/\s+/g, ' ').trim();
  const teamsLines = [
    `${md(sentence)} ${back}`,
    ...(newRequest ? [md(newRequest).slice(0, 300)] : []),
    ...(quote ? [`> ${md(quote).slice(0, 300)}`] : []),
    ...(url ? [`[Open ${md(ref)}](${url})`] : []),
  ];
  // No ticket number in the subject: an answer to this e-mail must never thread onto the ticket.
  const about = String(subject || '').replace(/\[[^\]]*\]/g, ' ').replace(/\bTP-\d+\b/gi, ' ').replace(/#\d+/g, ' ').replace(/\s+/g, ' ').trim();
  const emailSubject = (coordinator
    ? `Nobody has it: ${writer} wrote to ${ws} again on a handed-over ticket${about ? `: ${about}` : ''}`
    : `${writer} wrote to ${ws} again on a ticket you handed over${about ? `: ${about}` : ''}`).slice(0, 250);
  const footer = coordinator
    ? `You get this as a coordinator of ${escapeHtmlText(ws)}: ${escapeHtmlText(ref)} came back from ${escapeHtmlText(team)} and nobody has it yet. Answer from the ticket, not by replying here.`
    : `You get this because you handed ${escapeHtmlText(ref)} over to ${escapeHtmlText(team)}. Answer from the ticket, not by replying here.`;
  const font = 'font-family:Calibri,\'Segoe UI\',Arial,sans-serif;font-size:14.5px;line-height:21px;color:#111827;';
  const emailHtml = `<div style="${font}">`
    + `<p style="margin:0 0 14px;">${escapeHtmlText(sentence)} ${escapeHtmlText(back)}</p>`
    + (newRequest ? `<p style="margin:0 0 14px;"><strong>${escapeHtmlText('Looks like a new request:')}</strong> ${escapeHtmlText(reason)}</p>` : '')
    + (quote
      ? `<div style="margin:0;padding:2px 0 2px 12px;border-left:3px solid #d1d5db;color:#374151;">${
        quote.split(/\n{2,}/).map((p) => `<p style="margin:0 0 8px;">${escapeHtmlText(p)}</p>`).join('')}</div>`
      : '')
    + (url ? `<p style="margin:18px 0 0;"><a href="${escapeHtmlText(url)}" target="_blank" style="color:#2563eb;font-weight:600;text-decoration:none;">Open the ticket&nbsp;&rarr;</a></p>` : '')
    + `<p style="margin:22px 0 0;font-size:12.5px;line-height:18px;color:#6b7280;">${footer}</p>`
    + '</div>';
  const title = coordinator ? `Nobody has it: back from ${team}, ${ref}` : `Back from ${team}: ${ref}`;
  return { title: title.slice(0, 150), sentence, teamsLines, emailSubject, emailHtml };
}

/**
 * The follow-up nudge's words (10 Dec 2026). Pure.
 *   cause 'reminder_guard'  the requester reminder was held back: the team owes the next step
 *   cause 'done_note'       the owner's note says the work is done; the requester was never told
 * `sentence` is the same line as the private note on the ticket.
 * { title, teamsLines, emailSubject, emailHtml }
 */
export function followUpNudgeAlertParts({
  cause = 'reminder_guard', sentence = '', ref = 'the ticket', subject = null, draftStaged = false, url = null,
} = {}) {
  const md = (s) => String(s || '').replace(/[[\]*_`]/g, '').replace(/\s+/g, ' ').trim();
  const line = String(sentence || '').trim();
  const draft = draftStaged ? 'A drafted reply is waiting on the ticket: check it and send it in one step.' : '';
  const about = String(subject || '').replace(/\[[^\]]*\]/g, ' ').replace(/\bTP-\d+\b/gi, ' ').replace(/#\d+/g, ' ').replace(/\s+/g, ' ').trim();
  const title = cause === 'done_note' ? `Work finished, requester not told: ${ref}` : `Reminder held back: ${ref}`;
  // No ticket number in the subject: an answer to this e-mail must never thread onto the ticket.
  const emailSubject = (cause === 'done_note'
    ? `The requester has not been told the work is done${about ? `: ${about}` : ''}`
    : `Ticket Pulse did not remind the requester: you owe the next step${about ? `: ${about}` : ''}`).slice(0, 250);
  const teamsLines = [
    md(line).slice(0, 400),
    ...(draft ? [md(draft)] : []),
    ...(url ? [`[Open ${md(ref)}](${url})`] : []),
  ];
  const font = 'font-family:Calibri,\'Segoe UI\',Arial,sans-serif;font-size:14.5px;line-height:21px;color:#111827;';
  const emailHtml = `<div style="${font}">`
    + `<p style="margin:0 0 14px;"><strong>${escapeHtmlText(ref)}</strong>${about ? ` ${escapeHtmlText(about)}` : ''}</p>`
    + `<p style="margin:0 0 14px;">${escapeHtmlText(line)}</p>`
    + (draft ? `<p style="margin:0 0 14px;">${escapeHtmlText(draft)}</p>` : '')
    + (url ? `<p style="margin:18px 0 0;"><a href="${escapeHtmlText(url)}" target="_blank" style="color:#2563eb;font-weight:600;text-decoration:none;">Open the ticket&nbsp;&rarr;</a></p>` : '')
    + `<p style="margin:22px 0 0;font-size:12.5px;line-height:18px;color:#6b7280;">You get this because ${escapeHtmlText(ref)} is assigned to you. Answer from the ticket, not by replying here.</p>`
    + '</div>';
  return { title: title.slice(0, 150), teamsLines, emailSubject, emailHtml };
}

class AgentAlertService {
  constructor() {
    this._timer = null;
    this._flushing = false;
  }

  // ---- CRUD (agent portal — identity resolved from SSO email) ----------

  async _tech(email, workspaceId) {
    const { technician } = await resolveAgentTechnician(email, workspaceId);
    return technician;
  }

  /** Teams readiness for this agent. Never throws. */
  async _teamsReadiness(tech) {
    try {
      const teams = await teamsService();
      const r = await teams.alertReadiness(tech.workspaceId, tech.email);
      return { available: r?.available === true, connected: r?.available === true && r?.connected === true };
    } catch (err) {
      logger.warn(`agentAlert Teams readiness failed (non-fatal): ${err.message}`);
      return { available: false, connected: false };
    }
  }

  /** Category (internal taxonomy) tree + tag options for the alert editor. */
  async options(email, workspaceId) {
    const tech = await this._tech(email, workspaceId);
    const [cats, tags, teams] = await Promise.all([
      prisma.competencyCategory.findMany({ where: { workspaceId: tech.workspaceId, isActive: true }, select: { id: true, name: true, parentId: true }, orderBy: [{ parentId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }] }),
      prisma.ticketTag.findMany({ where: { workspaceId: tech.workspaceId, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this._teamsReadiness(tech),
    ]);
    const nameById = new Map(cats.map((c) => [c.id, c.name]));
    const categories = cats.map((c) => ({
      id: c.id, name: c.name, parentId: c.parentId,
      path: c.parentId ? `${nameById.get(c.parentId) || '?'} › ${c.name}` : c.name,
    }));
    // Tree: top categories with their active subcategories. A subcategory
    // whose parent is inactive stands on its own as a top row.
    const tops = cats.filter((c) => !present(c.parentId) || !nameById.has(c.parentId));
    const childrenOf = new Map();
    for (const c of cats) {
      if (present(c.parentId) && nameById.has(c.parentId)) {
        if (!childrenOf.has(c.parentId)) childrenOf.set(c.parentId, []);
        childrenOf.get(c.parentId).push({ id: c.id, name: c.name });
      }
    }
    const tree = tops.map((c) => ({ id: c.id, name: c.name, children: childrenOf.get(c.id) || [] }));
    // The agent's own skill categories — the "My categories" starter ticks these.
    let mine = [];
    try {
      const skills = await prisma.technicianCompetency.findMany({
        where: { technicianId: tech.id, workspaceId: tech.workspaceId },
        select: { competencyCategoryId: true },
      });
      mine = (skills || []).map((s) => s.competencyCategoryId).filter((id) => nameById.has(id));
    } catch (err) {
      logger.warn(`agentAlert skill lookup failed (non-fatal): ${err.message}`);
    }
    return { categories, tree, tags, teams, mine };
  }

  async list(email, workspaceId) {
    const tech = await this._tech(email, workspaceId);
    const [subs, pref] = await Promise.all([
      prisma.agentAlertSubscription.findMany({ where: { technicianId: tech.id, workspaceId: tech.workspaceId }, orderBy: { id: 'asc' } }),
      prisma.technicianNotificationPreference.findUnique({ where: { technicianId: tech.id } }),
    ]);
    const names = await resolveNames(subs);
    return {
      subscriptions: subs.map((sub) => shapeSub(sub, names)),
      quietHours: {
        enabled: pref?.quietHoursEnabled || false,
        start: pref?.quietHoursStart || null,
        end: pref?.quietHoursEnd || null,
        allowUrgent: pref?.quietHoursAllowUrgent ?? true,
      },
      // Whether the agent can actually use each channel right now.
      channelReadiness: {
        email: !!tech.email,
        phoneVerified: !!pref?.phoneVerifiedAt && !!this._preferredPhone(pref),
      },
    };
  }

  _normalize(input, workspaceId, technicianId) {
    const priorityMin = present(input.priorityMin)
      ? Math.min(4, Math.max(1, Number(input.priorityMin))) : null;
    // categoryIds is the list; a legacy categoryId (older client, or an
    // untouched old row) becomes a one-item list.
    let categoryIds = cleanCategoryIds(input.categoryIds);
    if (!categoryIds.length && present(input.categoryId)) categoryIds = cleanCategoryIds([input.categoryId]);
    if (categoryIds.length > MAX_CATEGORIES) {
      throw new ValidationError(`An alert can watch up to ${MAX_CATEGORIES} categories — pick a top category to cover all of its subcategories`);
    }
    const data = {
      workspaceId, technicianId,
      label: input.label ? String(input.label).slice(0, 120) : null,
      categoryIds,
      categoryId: null, // legacy column — no longer written
      tagId: present(input.tagId) ? Number(input.tagId) : null,
      priorityMin,
      onCreated: input.onCreated !== false,
      onPriorityRaised: input.onPriorityRaised === true,
      onRecategorized: input.onRecategorized === true,
      channelEmail: input.channelEmail !== false,
      channelSms: input.channelSms === true,
      channelWhatsapp: input.channelWhatsapp === true,
      channelPhone: input.channelPhone === true,
      channelTeams: input.channelTeams === true,
      isActive: input.isActive !== false,
    };
    if (!data.onCreated && !data.onPriorityRaised && !data.onRecategorized) {
      throw new ValidationError('Pick at least one moment to be alerted: a new ticket, a priority going up, or a move into these categories');
    }
    if (!data.channelEmail && !data.channelSms && !data.channelWhatsapp && !data.channelPhone && !data.channelTeams) {
      throw new ValidationError('Pick at least one way to be alerted');
    }
    if (!data.categoryIds.length && data.tagId === null && data.priorityMin === null) {
      throw new ValidationError('Pick some categories, a tag or a priority — otherwise this alert would fire for every ticket');
    }
    return data;
  }

  /** Every id must be an active category of the workspace. */
  async _assertCategories(workspaceId, ids) {
    if (!ids.length) return;
    const found = await prisma.competencyCategory.findMany({ where: { id: { in: ids }, workspaceId, isActive: true }, select: { id: true } });
    if (found.length !== ids.length) {
      throw new ValidationError('One of the chosen categories is no longer in use — reload the page and pick again');
    }
  }

  async create(email, workspaceId, input) {
    const tech = await this._tech(email, workspaceId);
    const data = this._normalize(input, tech.workspaceId, tech.id);
    await this._assertCategories(tech.workspaceId, data.categoryIds);
    const sub = await prisma.agentAlertSubscription.create({ data });
    return shapeSub(sub, await resolveNames([sub]));
  }

  async update(email, workspaceId, id, input) {
    const tech = await this._tech(email, workspaceId);
    const existing = await prisma.agentAlertSubscription.findFirst({ where: { id: Number(id), technicianId: tech.id, workspaceId: tech.workspaceId } });
    if (!existing) throw new NotFoundError('Alert subscription not found');
    const merged = { ...existing, ...input };
    // An explicit list (even empty) replaces the legacy single pick.
    if (Object.prototype.hasOwnProperty.call(input || {}, 'categoryIds')) merged.categoryId = null;
    const data = this._normalize(merged, tech.workspaceId, tech.id);
    // Only newly added categories must still be live — pausing an alert whose
    // category was retired must not fail.
    const before = new Set(effectiveCategoryIds(existing));
    await this._assertCategories(tech.workspaceId, data.categoryIds.filter((c) => !before.has(c)));
    delete data.workspaceId; delete data.technicianId;
    const sub = await prisma.agentAlertSubscription.update({ where: { id: existing.id }, data });
    return shapeSub(sub, await resolveNames([sub]));
  }

  async remove(email, workspaceId, id) {
    const tech = await this._tech(email, workspaceId);
    const existing = await prisma.agentAlertSubscription.findFirst({ where: { id: Number(id), technicianId: tech.id, workspaceId: tech.workspaceId } });
    if (!existing) throw new NotFoundError('Alert subscription not found');
    await prisma.agentAlertSubscription.delete({ where: { id: existing.id } });
    return { deleted: true };
  }

  async saveQuietHours(email, workspaceId, { enabled, start, end, allowUrgent }) {
    const tech = await this._tech(email, workspaceId);
    const timeOk = (t) => t === null || t === undefined || /^\d{2}:\d{2}$/.test(t);
    if (!timeOk(start) || !timeOk(end)) throw new ValidationError('Quiet-hours times must be HH:MM');
    await prisma.technicianNotificationPreference.upsert({
      where: { technicianId: tech.id },
      update: { quietHoursEnabled: !!enabled, quietHoursStart: start || null, quietHoursEnd: end || null, quietHoursAllowUrgent: allowUrgent !== false },
      create: { workspaceId: tech.workspaceId, technicianId: tech.id, quietHoursEnabled: !!enabled, quietHoursStart: start || null, quietHoursEnd: end || null, quietHoursAllowUrgent: allowUrgent !== false },
    });
    return { saved: true };
  }

  // ---- Matching (called from ticket lifecycle hooks) -------------------

  /** Buffer alert events for every subscription this ticket matches for the
   *  given trigger. Idempotent per (subscription, ticket, trigger). Never
   *  throws — ticket flows must not block on alerts. */
  async evaluate(eventKind, ticketId) {
    try {
      if (!TRIGGERS.includes(eventKind)) return;
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true, workspaceId: true, priority: true,
          internalCategoryId: true, internalSubcategoryId: true,
          tagLinks: { select: { tagId: true } },
        },
      });
      if (!ticket) return;
      const triggerCol = eventKind === 'created' ? 'onCreated' : (eventKind === 'priority_raised' ? 'onPriorityRaised' : 'onRecategorized');
      const catIds = [ticket.internalCategoryId, ticket.internalSubcategoryId].filter((v) => v !== null && v !== undefined);
      const tagIds = new Set(ticket.tagLinks.map((l) => l.tagId));
      const priority = Number(ticket.priority) || null;

      const subs = await prisma.agentAlertSubscription.findMany({
        where: { workspaceId: ticket.workspaceId, isActive: true, [triggerCol]: true },
        select: { id: true, technicianId: true, categoryId: true, categoryIds: true, tagId: true, priorityMin: true },
      });
      // A ticket matches a category list through its top category OR its
      // subcategory, so picking a top category covers all its subcategories.
      const inCategories = (s) => {
        const wanted = effectiveCategoryIds(s);
        return !wanted.length || wanted.some((id) => catIds.includes(id));
      };
      const matched = subs.filter((s) => (
        inCategories(s)
        && (s.tagId === null || tagIds.has(s.tagId))
        && (s.priorityMin === null || (priority !== null && priority !== undefined && priority >= s.priorityMin))
      ));
      if (!matched.length) return;
      await prisma.agentAlertEvent.createMany({
        data: matched.map((s) => ({ workspaceId: ticket.workspaceId, subscriptionId: s.id, technicianId: s.technicianId, ticketId: ticket.id, trigger: eventKind, priority })),
        skipDuplicates: true,
      });
    } catch (err) {
      logger.warn(`agentAlert evaluate(${eventKind}, ${ticketId}) failed (non-fatal): ${err.message}`);
    }
  }

  // ---- Flush worker ----------------------------------------------------

  start() {
    if (this._timer || process.env.AGENT_ALERTS_ENABLED === 'false') return;
    this._timer = setInterval(() => {
      this.flushDue().catch((err) => logger.warn(`Agent-alert flush tick failed (non-fatal): ${err.message}`));
    }, TICK_MS);
    this._timer.unref?.();
    logger.info('Agent-alert flush worker started (tick 10s)');
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async flushDue() {
    if (this._flushing) return;
    this._flushing = true;
    try {
      const now = Date.now();
      // Subscriptions with any pending (unsent) events.
      const pendingSubs = await prisma.agentAlertEvent.groupBy({
        by: ['subscriptionId'],
        where: { sentAt: null },
        _min: { matchedAt: true },
        _max: { matchedAt: true },
      });
      for (const row of pendingSubs) {
        const oldest = row._min.matchedAt?.getTime() ?? now;
        const newest = row._max.matchedAt?.getTime() ?? now;
        const quietedDown = now - newest >= QUIET_MS;   // stream went quiet
        const hardCap = now - oldest >= MAX_WAIT_MS;     // waited long enough
        if (!quietedDown && !hardCap) continue;
        await this._flushSubscription(row.subscriptionId).catch((err) => logger.warn(`Agent-alert flush for sub ${row.subscriptionId} failed (non-fatal): ${err.message}`));
      }
    } finally {
      this._flushing = false;
    }
  }

  async _flushSubscription(subscriptionId) {
    const sub = await prisma.agentAlertSubscription.findUnique({
      where: { id: subscriptionId },
      include: { technician: { select: { id: true, name: true, email: true, timezone: true } } },
    });
    if (!sub || !sub.isActive) {
      // Drop pending for an inactive/deleted subscription.
      await prisma.agentAlertEvent.updateMany({ where: { subscriptionId, sentAt: null }, data: { sentAt: new Date() } });
      return;
    }
    const pref = await prisma.technicianNotificationPreference.findUnique({ where: { technicianId: sub.technicianId } });

    const events = await prisma.agentAlertEvent.findMany({ where: { subscriptionId, sentAt: null }, orderBy: { matchedAt: 'asc' } });
    if (!events.length) return;

    // Quiet hours: hold the batch unless an urgent event is allowed through.
    // Never while the person is on call (QA 10-27 #2).
    const hasUrgent = events.some((e) => Number(e.priority) >= 4);
    if (this._inQuietHours(pref, sub.technician.timezone)
      && !(await isOnCallNow(sub.workspaceId ?? pref?.workspaceId, sub.technicianId))) {
      if (!(pref?.quietHoursAllowUrgent && hasUrgent)) return; // keep pending; deliver after quiet hours
    }

    const ticketIds = [...new Set(events.map((e) => e.ticketId))];
    const tickets = await prisma.ticket.findMany({
      where: { id: { in: ticketIds } },
      select: { id: true, subject: true, origin: true, nativeNumber: true, freshserviceTicketId: true, priority: true, status: true },
    });
    const result = await this._deliver(sub, pref, events, tickets);
    const ids = events.map((e) => e.id);
    const delivered = Object.values(result.channels || {}).some((c) => c?.sent);
    const anyChannel = sub.channelEmail || sub.channelSms || sub.channelWhatsapp || sub.channelPhone || sub.channelTeams;
    if (delivered || !anyChannel) {
      await prisma.agentAlertEvent.updateMany({ where: { id: { in: ids } }, data: { sentAt: new Date(), deliveryResult: result } });
      if (delivered) await this._recordOnTickets(sub, tickets, result);
      return;
    }
    // Nothing was delivered (transient email outage, unverified phone, …). Leave
    // the batch pending so it retries rather than being silently consumed —
    // capped so a permanent failure doesn't retry forever.
    const attempts = Math.max(0, ...events.map((e) => e.attempts || 0)) + 1;
    if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      await prisma.agentAlertEvent.updateMany({ where: { id: { in: ids } }, data: { sentAt: new Date(), attempts, deliveryResult: { ...result, gaveUpAfter: attempts } } });
      await this._recordOnTickets(sub, tickets, result);
    } else {
      await prisma.agentAlertEvent.updateMany({ where: { id: { in: ids } }, data: { attempts } });
    }
  }

  /**
   * QA 11-24 item 9: each ticket in a delivered (or given-up) batch says on its
   * Activity tab that this person's own alert went out, how, and why. Never throws.
   */
  async _recordOnTickets(sub, tickets, result) {
    try {
      const { recordAlertActivity, alertReason } = await import('./alertActivityService.js');
      const channelKey = { phone: 'phone_call' };
      const deliveries = Object.entries(result?.channels || {}).map(([channel, outcome]) => ({
        channel: channelKey[channel] || channel,
        sent: Boolean(outcome?.sent),
        error: outcome?.error || outcome?.reason || null,
      }));
      if (!deliveries.length) return;
      const reason = alertReason({ kind: 'custom', subscriptionLabel: result?.scope || null });
      for (const ticket of tickets || []) {
        await recordAlertActivity({
          ticketId: ticket.id,
          kind: 'custom',
          priority: PRIORITY_LABELS[ticket.priority] || null,
          technicianId: sub.technicianId,
          technicianName: sub.technician?.name || null,
          reason,
          deliveries,
        });
      }
    } catch (err) {
      logger.warn(`Agent alert history rows not written (non-fatal): ${err.message}`);
    }
  }

  // ---- delivery --------------------------------------------------------

  _preferredPhone(pref) {
    return pref?.phoneOverride || pref?.entraMobilePhone || pref?.entraPhone || null;
  }

  _inQuietHours(pref, tz) {
    if (!pref?.quietHoursEnabled || !pref.quietHoursStart || !pref.quietHoursEnd) return false;
    let hhmm;
    try {
      hhmm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || 'America/Vancouver' }).format(new Date());
    } catch { hhmm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); }
    const [s, e, n] = [pref.quietHoursStart, pref.quietHoursEnd, hhmm];
    // Window may wrap past midnight (e.g. 22:00 → 07:00).
    return s <= e ? (n >= s && n < e) : (n >= s || n < e);
  }

  async _deliver(sub, pref, events, tickets) {
    const scope = subLabel(sub, await resolveNames([sub]));
    const byTrigger = { created: 0, priority_raised: 0, recategorized: 0 };
    for (const ev of events) byTrigger[ev.trigger] = (byTrigger[ev.trigger] || 0) + 1;
    const verbs = [];
    if (byTrigger.created) verbs.push(`${byTrigger.created} new`);
    if (byTrigger.priority_raised) verbs.push(`${byTrigger.priority_raised} escalated`);
    if (byTrigger.recategorized) verbs.push(`${byTrigger.recategorized} re-categorized`);
    const count = tickets.length;
    const headline = `${verbs.join(', ') || count} ticket${count === 1 ? '' : 's'} in ${scope}`;

    const refs = tickets.map((t) => ticketDisplayRef(t));
    const listed = refs.slice(0, MAX_LISTED).join(', ') + (refs.length > MAX_LISTED ? ` …and ${refs.length - MAX_LISTED} more` : '');
    const publicBase = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });

    const out = { channels: {}, scope };

    // Teams — one message per batch from the Ticket Pulse bot. A failure here
    // never stops the other channels.
    if (sub.channelTeams) {
      try {
        const md = (s) => String(s || '').replace(/[[\]*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const lines = tickets.slice(0, MAX_LISTED).map((t) => {
          const link = ticketLinkUrl(publicBase, t);
          const ref = link ? `[${ticketDisplayRef(t)}](${link})` : ticketDisplayRef(t);
          return `${ref} — ${md(t.subject) || '(no subject)'} (${PRIORITY_LABELS[t.priority] || 'P?'})`;
        });
        if (tickets.length > MAX_LISTED) lines.push(`…and ${tickets.length - MAX_LISTED} more`);
        const teams = await teamsService();
        out.channels.teams = await teams.sendAgentAlert({
          workspaceId: sub.workspaceId,
          technician: sub.technician,
          title: headline.charAt(0).toUpperCase() + headline.slice(1),
          lines,
          url: tickets.length === 1 ? ticketLinkUrl(publicBase, tickets[0]) : null,
        });
      } catch (err) {
        logger.warn(`Agent alert Teams send failed (non-fatal): ${err.message}`);
        out.channels.teams = { sent: false, error: err.message };
      }
    }

    // Email
    if (sub.channelEmail && sub.technician.email) {
      const esc = (s) => String(s || '').replace(/</g, '&lt;');
      const rows = tickets.map((t) => `<li><a href="${ticketLinkUrl(publicBase, t)}">${ticketDisplayRef(t)}</a> — ${esc(t.subject) || '(no subject)'} <span style="color:#64748b">(${PRIORITY_LABELS[t.priority] || 'P?'}, ${esc(t.status)})</span></li>`).join('');
      const html = [
        `<p>Your alert <b>${esc(scope)}</b> matched ${headline}.</p>`,
        `<ul>${rows}</ul>`,
        '<p style="color:#64748b;font-size:12px">You’re receiving this because you subscribed to this alert in Ticket Pulse. Manage your alerts in the agent portal.</p>',
      ].join('');
      try {
        const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
        out.channels.email = await sendTransactionalEmail({ workspaceId: sub.workspaceId, to: sub.technician.email, subject: `Ticket Pulse alert: ${headline}`, html, label: 'agent alert' });
      } catch (err) {
        logger.warn(`Agent alert e-mail send failed (non-fatal): ${err.message}`);
        out.channels.email = { sent: false, error: err.message };
      }
    }

    // SMS / WhatsApp / Phone — need a verified phone.
    const phone = this._preferredPhone(pref);
    const phoneReady = !!pref?.phoneVerifiedAt && !!phone;
    const smsBody = `Ticket Pulse: ${headline}. ${listed}. Open the portal to review.`;
    if (sub.channelSms) {
      out.channels.sms = phoneReady ? await this._twilio('sms', { to: phone, body: smsBody }) : { sent: false, reason: 'phone_not_verified' };
      await this._recordChannelHealth(sub.workspaceId, 'sms', out.channels.sms);
    }
    if (sub.channelWhatsapp) {
      out.channels.whatsapp = phoneReady ? await this._twilio('whatsapp', { to: phone, body: smsBody }) : { sent: false, reason: 'phone_not_verified' };
      await this._recordChannelHealth(sub.workspaceId, 'whatsapp', out.channels.whatsapp);
    }
    if (sub.channelPhone) {
      out.channels.phone = phoneReady ? await this._twilio('phone', { to: phone, message: `New Ticket Pulse alert. ${headline}. Please open the portal to review.` }) : { sent: false, reason: 'phone_not_verified' };
      await this._recordChannelHealth(sub.workspaceId, 'phone', out.channels.phone);
    }

    logger.info(`Agent alert delivered to ${sub.technician.name} — ${headline} (${count} ticket(s))`);
    return out;
  }

  /** Feed a Twilio channel result into delivery-health telemetry so SMS/voice
   *  outages are visible too (the exact silent-drop failure email health was
   *  built for). Skips config gaps (unverified phone) — those aren't transport
   *  failures — and never lets telemetry break delivery. */
  async _recordChannelHealth(workspaceId, channel, result) {
    if (!result || result.reason === 'phone_not_verified') return;
    try {
      const { default: emailHealthService } = await import('./emailHealthService.js');
      if (result.sent) {
        await emailHealthService.recordSuccess({ workspaceId, channel, context: 'agent alert', provider: 'twilio' });
      } else {
        await emailHealthService.recordFailure({ workspaceId, channel, context: 'agent alert', provider: 'twilio', error: new Error(result.error || 'send failed') });
      }
    } catch { /* telemetry must not break delivery */ }
  }

  // ---- back-from-team alert (8 Dec 2026; kind 'handback') -------------------------------------

  /**
   * "<Writer> wrote to IT again on <ref>, which you handed to <team> on
   * <date>." — to the agent a hand-back gave the ticket back to
   * (handBackService). Not a subscription: it goes whatever their alert
   * settings, like the hand-over reply notice. Teams when they have a chat with
   * the bot (an alert never installs the app), and e-mail. The e-mail's
   * subject names no ticket number and its Reply-To is the agent, so an answer
   * never threads onto the ticket. One `alert_sent` row (kind 'handback');
   * once per `key` (the reply): a row with that key that reached the person on
   * any channel means it was already sent. Never throws.
   *
   * audience 'coordinator' (+ handerName, whyNotHander): the same alert to a
   * workspace coordinator / admin when nobody has the ticket, with "Nobody has
   * it yet." The caller passes one key per person. A person with no technician
   * row here (an admin by access only) gets the e-mail alone.
   * @returns {Promise<{ sent: boolean, channels?: object, reason?: string }>}
   */
  async sendHandBackAlert({
    ticket, technician, writerName, teamLabel, handedOverAt = null, excerpt = '', suggestion = null, workspaceName = null, key = null,
    audience = 'hander', handerName = null, whyNotHander = null,
  } = {}) {
    const flight = key ? `${ticket?.id}\u0000${key}` : null;
    try {
      if (!ticket?.id || (!technician?.id && !technician?.email)) return { sent: false, reason: 'no_recipient' };
      if (!key) return { sent: false, reason: 'no_key' };
      if (handBackInFlight.has(flight)) return { sent: false, reason: 'duplicate' };
      handBackInFlight.add(flight);
      const already = await prisma.ticketActivity.findFirst({
        where: { ticketId: ticket.id, activityType: 'alert_sent', details: { path: ['handbackKey'], equals: String(key) } },
        select: { id: true },
      });
      if (already) return { sent: false, reason: 'duplicate' };

      const publicBase = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
      const url = ticketLinkUrl(publicBase, ticket);
      const parts = handBackAlertParts({
        writerName, teamLabel, ref: ticketDisplayRef(ticket), subject: ticket.subject, handedOverAt, excerpt, suggestion, workspaceName, url,
        audience, handerName, whyNotHander,
      });
      const deliveries = [];

      if (technician.id) {
        const teams = await teamsService();
        const viaTeams = await teams.sendAgentAlert({
          workspaceId: ticket.workspaceId,
          technician,
          title: parts.title,
          lines: parts.teamsLines,
          url,
        }).catch((err) => ({ sent: false, error: err.message }));
        // Teams off, or no chat with the bot: not a failure, just not a channel.
        if (viaTeams?.sent || viaTeams?.error) deliveries.push({ channel: 'teams', sent: Boolean(viaTeams.sent), error: viaTeams.error || null });
      }

      if (technician.email) {
        let viaEmail;
        try {
          const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
          viaEmail = await sendTransactionalEmail({
            workspaceId: ticket.workspaceId,
            to: [String(technician.email).toLowerCase()],
            subject: parts.emailSubject,
            html: parts.emailHtml,
            label: 'back-from-team alert',
            replyTo: String(technician.email).toLowerCase(),
            mailboxTicket: { workspaceId: ticket.workspaceId, groupId: ticket.groupId ?? null, internalGroupId: ticket.internalGroupId ?? null },
          });
        } catch (err) {
          viaEmail = { sent: false, error: err.message };
        }
        deliveries.push({ channel: 'email', sent: viaEmail?.sent === true, error: viaEmail?.sent === true ? null : String(viaEmail?.error || viaEmail?.reason || 'not sent') });
      }

      const sent = deliveries.some((d) => d.sent);
      const { recordAlertActivity, alertReason } = await import('./alertActivityService.js');
      await recordAlertActivity({
        ticketId: ticket.id,
        kind: 'handback',
        technicianId: technician.id ?? null,
        technicianName: technician.name || technician.email || null,
        reason: alertReason({ kind: 'handback', audience }),
        deliveries,
        // The once-only key only on an alert that reached them: a later copy may retry a failed one.
        extra: {
          ...(sent ? { handbackKey: String(key) } : { handbackKeyFailed: String(key) }),
          teamLabel: teamLabel || null,
          ...(audience === 'coordinator' ? { audience: 'coordinator' } : {}),
        },
      });
      logger.info(`Hand-back alert (${audience}) for ${ticketDisplayRef(ticket)} ${sent ? 'sent' : 'not sent'} to ${technician.name || technician.email || `technician ${technician.id}`}`);
      return { sent, channels: Object.fromEntries(deliveries.map((d) => [d.channel, d.sent])) };
    } catch (err) {
      logger.warn(`Hand-back alert for ticket ${ticket?.id} failed (non-fatal): ${err.message}`);
      return { sent: false, reason: 'error', error: err.message };
    } finally {
      if (flight) handBackInFlight.delete(flight);
    }
  }

  /**
   * The follow-up nudge to a ticket's assignee (10 Dec 2026,
   * followUpNudgeService): the same two channels as the hand-back alert —
   * Teams when they chat with the bot, and e-mail — and the same "alert
   * sent" row on the ticket. Once per `key` (the nudge's own claim already
   * makes it once; the key guards a retried call). In the agent's quiet
   * hours nothing is sent ({ reason: 'quiet_hours' }): followUpNudgeService
   * marks it deferred and sends it on a later deferred-alert tick. Never throws.
   * @returns {Promise<{ sent: boolean, channels?: object, reason?: string }>}
   */
  async sendFollowUpNudgeAlert({
    ticket, technician, cause = 'reminder_guard', sentence = '', draftStaged = false, key = null,
  } = {}) {
    try {
      if (!ticket?.id || (!technician?.id && !technician?.email)) return { sent: false, reason: 'no_recipient' };
      if (!key) return { sent: false, reason: 'no_key' };
      const already = await prisma.ticketActivity.findFirst({
        where: { ticketId: ticket.id, activityType: 'alert_sent', details: { path: ['followUpKey'], equals: String(key) } },
        select: { id: true },
      }).catch(() => null);
      if (already) return { sent: false, reason: 'duplicate' };
      // Review I4: the agent's own quiet hours (the same rule as their alert
      // subscriptions; never while on call). Nothing is sent now; the caller
      // marks the alert deferred and the deferred-alert tick sends it later.
      if (technician.id) {
        const pref = await Promise.resolve()
          .then(() => prisma.technicianNotificationPreference.findUnique({ where: { technicianId: technician.id } }))
          .catch(() => null);
        if (this._inQuietHours(pref, technician.timezone)
          && !(await Promise.resolve().then(() => isOnCallNow(ticket.workspaceId, technician.id)).catch(() => false))) {
          return { sent: false, reason: 'quiet_hours' };
        }
      }
      const publicBase = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
      const url = ticketLinkUrl(publicBase, ticket);
      const ref = ticketDisplayRef(ticket);
      const parts = followUpNudgeAlertParts({ cause, sentence, ref, subject: ticket.subject, draftStaged, url });
      const deliveries = [];
      if (technician.id) {
        const teams = await teamsService();
        const viaTeams = await teams.sendAgentAlert({
          workspaceId: ticket.workspaceId, technician, title: parts.title, lines: parts.teamsLines, url,
        }).catch((err) => ({ sent: false, error: err.message }));
        if (viaTeams?.sent || viaTeams?.error) deliveries.push({ channel: 'teams', sent: Boolean(viaTeams.sent), error: viaTeams.error || null });
      }
      if (technician.email) {
        let viaEmail;
        try {
          const { sendTransactionalEmail } = await import('./transactionalEmailService.js');
          viaEmail = await sendTransactionalEmail({
            workspaceId: ticket.workspaceId,
            to: [String(technician.email).toLowerCase()],
            subject: parts.emailSubject,
            html: parts.emailHtml,
            label: 'follow-up nudge',
            replyTo: String(technician.email).toLowerCase(),
            mailboxTicket: { workspaceId: ticket.workspaceId, groupId: ticket.groupId ?? null, internalGroupId: ticket.internalGroupId ?? null },
          });
        } catch (err) {
          viaEmail = { sent: false, error: err.message };
        }
        deliveries.push({ channel: 'email', sent: viaEmail?.sent === true, error: viaEmail?.sent === true ? null : String(viaEmail?.error || viaEmail?.reason || 'not sent') });
      }
      const sent = deliveries.some((d) => d.sent);
      const { recordAlertActivity, alertReason } = await import('./alertActivityService.js');
      await recordAlertActivity({
        ticketId: ticket.id,
        kind: 'follow_up',
        technicianId: technician.id ?? null,
        technicianName: technician.name || technician.email || null,
        reason: alertReason({ kind: 'follow_up', audience: cause }),
        deliveries,
        extra: { ...(sent ? { followUpKey: String(key) } : { followUpKeyFailed: String(key) }), cause },
      });
      logger.info(`Follow-up nudge (${cause}) for ${ref} ${sent ? 'sent' : 'not sent'} to ${technician.name || technician.email || `technician ${technician.id}`}`);
      return { sent, channels: Object.fromEntries(deliveries.map((d) => [d.channel, d.sent])) };
    } catch (err) {
      logger.warn(`Follow-up nudge alert for ticket ${ticket?.id} failed (non-fatal): ${err.message}`);
      return { sent: false, reason: 'error', error: err.message };
    }
  }

  async _twilio(kind, args) {
    try {
      const twilio = await import('./twilioNotificationService.js');
      if (kind === 'sms') { await twilio.sendSms(args); return { sent: true, via: 'sms' }; }
      if (kind === 'whatsapp') { await twilio.sendWhatsApp(args); return { sent: true, via: 'whatsapp' }; }
      if (kind === 'phone') { await twilio.placeVoiceCall(args); return { sent: true, via: 'phone' }; }
      return { sent: false, reason: 'unknown_channel' };
    } catch (err) {
      logger.warn(`Agent alert ${kind} send failed (non-fatal): ${err.message}`);
      return { sent: false, error: err.message };
    }
  }
}

export default new AgentAlertService();
export { AgentAlertService, TRIGGERS };
