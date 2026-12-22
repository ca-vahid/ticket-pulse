/**
 * Availability (plans/AVAILABILITY_TRACKER_PLAN.md, Oct 2026): the native
 * Vacation Tracker replacement. Company-level, keyed by e-mail.
 *
 * - Requests are decided by the pure rules engine (availabilityRules.js).
 * - Approvers come from hand-made approval groups (no Entra managers).
 * - Approved requests are projected into technician_leaves for every
 *   workspace the person is a technician in, so the dashboard, Analytics and
 *   the AI assignment tools read them unchanged. Keys: 'av:<requestId>:w<ws>'.
 * - Requests imported from Vacation Tracker are not projected into a
 *   workspace whose VT sync is still on (the sync already writes them).
 */
import prisma from '../prisma.js';
import logger from '../../utils/logger.js';
import settingsRepository from '../settingsRepository.js';
import vtWriteBack, { isVtExternalId } from './vtWriteBack.js';
import availabilityTeams from './availabilityTeams.js';
import {
  cancelledInTicketPulse, scheduledVtImportEnabled, VT_IMPORT_EVERY_MINUTES, VT_IMPORT_DAYS_BACK, VT_IMPORT_DAYS_AHEAD, VT_IMPORT_STATUS_KEY,
} from './vtImportPolicy.js';
import {
  getVacationTrackerRetirement, isVacationTrackerRetired, logRetiredOnce, saveVacationTrackerRetirement,
} from './vtRetirement.js';
import {
  CAL_SOURCE, CAL_IMPORT_MODES, getCalendarImportMode, setCalendarImportMode, calendarImportStatusAll, cancelledByPerson as calCancelledByPerson,
} from './calendarImport.js';
import { recordChange, changedFields, PAGE_SIZE as CHANGES_PAGE_SIZE } from './avSettingsChanges.js';
import { currentViewAs } from '../viewAsContext.js';
import { ValidationError, NotFoundError, AuthorizationError } from '../../utils/errors.js';
import {
  decide, workingDates, requestSize, holidayMatcher, toDay, dayKey, addDays, weekKey,
  leaveYearOf, leaveYearRange, entitlementFor, RULE_KINDS, RULE_OUTCOMES,
} from './availabilityRules.js';
import {
  isSiteVisitType, siteFieldsFor, editTouchesTypeOrDates, sitePlaceOf, projectionSiteFields,
  findAppTwin, collapseCalendarEntries, isVtRow, sameLeaveRow,
  travelFieldsFor, travelWindows, travelWords, travelMinutesOf, travelInZone, TRAVEL_LEAVE_NAME,
} from './siteVisit.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const num = (d) => ((d === null || d === undefined) ? 0 : Number(d));
const ACTIVE = ['approved', 'pending'];
const SERVICE_ACCOUNT_RE = /^ticket ?pulse$|\bdomain admin\b|^adm[_-]/i;
// "View as a role" (a super admin trying a workspace role on): the person keeps
// their e-mail, so every check here has to answer from the role being tried.
const roleView = (user) => {
  const v = currentViewAs() || user?.viewAs || null;
  return v?.mode === 'role' ? v : null;
};
const AVAILABILITY_TO_CATEGORY = { OFF: 'OFF', WFH: 'WFH', ONSITE: 'OTHER', PARTIAL: 'OTHER' };
// The office a site visit names (25 Nov 2026), read with the request.
const SITE_OFFICE = { select: { id: true, name: true, timezone: true } };
// What an import returns once Vacation Tracker is retired (26 Nov 2026).
const RETIRED_IMPORT = Object.freeze({ retired: true, created: 0, updated: 0, cancelled: 0, skipped: 0, unmatched: 0, duplicates: 0 });
// 26 Nov 2026 (Vahid): one workspace's admin never changes what other workspaces get.
const SHARED_ONLY = 'Only super admins change shared settings';
// A history row about people of no workspace: super admins only (never "company-wide").
const NO_WORKSPACE = 0;
// A read for the settings history that must never block the save it describes.
const soft = async (fn) => { try { return await fn(); } catch { return null; } };
// One-time exception (Dec 2026): asked for with `exception: { reason }` (false/null = no).
const wantsException = (input) => input?.exception !== undefined && input?.exception !== null && input?.exception !== false;
// ...and left out of capacity and per-person counts.
const notException = (r) => r?.decision?.exception !== true;
/** create | update | activate | deactivate, from the row before and the data written. */
const actionOf = (before, after) => {
  if (!before) return 'create';
  if (after && after.isActive !== undefined && Boolean(before.isActive) !== Boolean(after.isActive)) return after.isActive ? 'activate' : 'deactivate';
  return 'update';
};
const GROUP_INCLUDE = { members: true, approvers: true };
/** An approval group as the history keeps it: its fields, its members and approvers as sorted lists. */
const groupSnapshot = (g) => (g ? {
  name: g.name,
  description: g.description ?? null,
  autoApproveTypeIds: g.autoApproveTypeIds ?? [],
  requireAll: Boolean(g.requireAll),
  isActive: g.isActive !== false,
  members: (g.members || []).map((m) => lc(m.email)).sort(),
  approvers: (g.approvers || [])
    .map((a) => ({
      email: lc(a.email),
      isDelegate: Boolean(a.isDelegate),
      delegateFrom: a.delegateFrom ? dayKey(a.delegateFrom) : null,
      delegateUntil: a.delegateUntil ? dayKey(a.delegateUntil) : null,
    }))
    .sort((x, y) => x.email.localeCompare(y.email)),
} : null);

/** Today in BC (YYYY-MM-DD): "over" means over where the people are. */
export function pacificTodayKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// Defaults seeded on first use. Numbers are placeholders an admin edits under
// Availability → Settings (Vahid to confirm BGC's real entitlements).
export const DEFAULT_LEAVE_TYPES = [
  {
    key: 'vacation', name: 'Vacation', icon: 'palmtree', color: 'emerald', availability: 'OFF', requiresApproval: true, tracksBalance: true,
    balancePolicy: { annualDays: 10, tenureTiers: [{ afterYears: 5, days: 15 }], prorate: true }, sortOrder: 10,
    vtLeaveTypeNames: ['vacation', 'pto', 'paid time off', 'holiday'],
  },
  {
    key: 'sick', name: 'Sick', icon: 'thermometer', color: 'rose', availability: 'OFF', visibility: 'away', requiresApproval: false, allowPastDated: true,
    tracksBalance: true, balancePolicy: { annualDays: 5, eligibleAfterDays: 90 }, sortOrder: 20, vtLeaveTypeNames: ['sick', 'sick day', 'sick leave'],
  },
  { key: 'wfh', name: 'Working from home', icon: 'house', color: 'sky', availability: 'WFH', requiresApproval: false, sortOrder: 30, vtLeaveTypeNames: ['work from home', 'wfh', 'remote', 'working from home'] },
  { key: 'site_visit', name: 'Site visit', icon: 'hard-hat', color: 'amber', availability: 'ONSITE', requiresApproval: false, sortOrder: 40, vtLeaveTypeNames: ['site visit', 'field', 'field work', 'business trip', 'travel'] },
  { key: 'training', name: 'Training / conference', icon: 'graduation-cap', color: 'violet', availability: 'OFF', requiresApproval: true, sortOrder: 50, vtLeaveTypeNames: ['training', 'conference', 'course'] },
  { key: 'appointment', name: 'Appointment', icon: 'clock', color: 'slate', unit: 'hour', allowHalfDays: false, availability: 'OFF', visibility: 'away', requiresApproval: false, allowPastDated: true, sortOrder: 60, vtLeaveTypeNames: ['appointment', 'doctor'] },
  { key: 'bereavement', name: 'Bereavement', icon: 'flower', color: 'slate', availability: 'OFF', visibility: 'away', requiresApproval: true, sortOrder: 70, vtLeaveTypeNames: ['bereavement', 'compassionate'] },
  { key: 'banked', name: 'Banked time', icon: 'piggy-bank', color: 'teal', availability: 'OFF', requiresApproval: true, sortOrder: 80, vtLeaveTypeNames: ['banked', 'in lieu', 'toil', 'overtime'] },
  { key: 'unpaid', name: 'Unpaid leave', icon: 'calendar-x', color: 'slate', availability: 'OFF', requiresApproval: true, sortOrder: 90, vtLeaveTypeNames: ['unpaid'] },
];

class AvailabilityService {
  // ------------------------------------------------------------------ setup

  async getSettings() {
    const row = await prisma.avSettings.findUnique({ where: { id: 1 } });
    return row || prisma.avSettings.create({ data: { id: 1 } });
  }

  async updateSettings(patch, actor) {
    // Company-wide (leave year, Outlook offers, the notice): super admins only.
    await this.assertSuperAdmin(actor, SHARED_ONLY);
    const data = {};
    if ((patch.yearStartMonth !== null && patch.yearStartMonth !== undefined)) {
      const m = Number(patch.yearStartMonth);
      if (!(m >= 1 && m <= 12)) throw new ValidationError('yearStartMonth must be 1–12');
      data.yearStartMonth = m;
    }
    if ((patch.outlookEventsEnabled !== null && patch.outlookEventsEnabled !== undefined)) data.outlookEventsEnabled = Boolean(patch.outlookEventsEnabled);
    if ((patch.autoRepliesEnabled !== null && patch.autoRepliesEnabled !== undefined)) data.autoRepliesEnabled = Boolean(patch.autoRepliesEnabled);
    if ((patch.vtWriteBackEnabled !== null && patch.vtWriteBackEnabled !== undefined)) data.vtWriteBackEnabled = Boolean(patch.vtWriteBackEnabled);
    if (patch.purposeNotice !== undefined) data.purposeNotice = patch.purposeNotice ? String(patch.purposeNotice).slice(0, 2000) : null;
    const before = await this.getSettings();
    const saved = await prisma.avSettings.update({ where: { id: 1 }, data });
    const diff = changedFields(before, data);
    if (diff) await recordChange({ actor, entity: 'settings', entityId: '1', action: 'update', ...diff });
    return saved;
  }

  /** Seed leave types and offices once; idempotent. */
  async ensureSeed() {
    const count = await prisma.avLeaveType.count();
    if (count === 0) {
      for (const t of DEFAULT_LEAVE_TYPES) {
        await prisma.avLeaveType.upsert({ where: { key: t.key }, update: {}, create: t });
      }
      logger.info(`Availability: seeded ${DEFAULT_LEAVE_TYPES.length} leave types`);
    }
    const offices = await prisma.avOffice.count();
    if (offices === 0) {
      const locs = await prisma.technician.findMany({
        where: { isActive: true, location: { not: null } },
        select: { location: true },
        distinct: ['location'],
        take: 50,
      });
      const names = [...new Set(locs.map((l) => String(l.location || '').trim()).filter(Boolean))];
      for (const name of names) {
        await prisma.avOffice.upsert({ where: { name }, update: {}, create: { name, province: guessProvince(name) } });
      }
      if (names.length) logger.info(`Availability: seeded ${names.length} offices from technician locations`);
    }
    await this.getSettings();
  }

  // ------------------------------------------------------------------ access

  async isAdmin(user) {
    if (!user?.email) return false;
    const view = roleView(user);
    if (view) return view.role === 'admin';
    if (user.role === 'admin') return true;
    const row = await prisma.workspaceAccess.findFirst({ where: { email: lc(user.email), role: 'admin' }, select: { id: true } });
    return Boolean(row);
  }

  /**
   * Super admins: the global list sign-in uses (the admin_emails setting, else
   * ADMIN_EMAILS). Workspace admins are not on it.
   */
  async superAdminEmails() {
    let raw = null;
    try { raw = await settingsRepository.get('admin_emails'); } catch { /* fall through */ }
    if (!raw || !String(raw).trim()) raw = process.env.ADMIN_EMAILS || '';
    return [...new Set(String(raw).split(',').map(lc).filter(Boolean))];
  }

  async isSuperAdmin(user) {
    if (!user?.email) return false;
    if (roleView(user)) return false;
    return (await this.superAdminEmails()).includes(lc(user.email));
  }

  /** Workspaces this person administers: null = every one (super admin), else their ids. */
  async _adminWorkspaceIds(user) {
    if (!user?.email) return [];
    const view = roleView(user);
    if (view) return view.role === 'admin' ? [Number(view.workspaceId)] : [];
    if (user.role === 'admin' || await this.isSuperAdmin(user)) return null;
    const rows = await prisma.workspaceAccess.findMany({ where: { email: lc(user.email), role: 'admin' }, select: { workspaceId: true }, take: 50 });
    return rows.map((r) => r.workspaceId).filter((id) => Number.isInteger(id));
  }

  /**
   * The workspaces whose leave-type switches and settings history this person
   * owns (26 Nov 2026): null = every one (a super admin), else the workspaces
   * they are an admin of (workspaceAccess role admin). A role being tried on
   * (View as) answers from that role: an admin of the viewed workspace only.
   * Unlike _adminWorkspaceIds, a session role of 'admin' alone is not enough.
   */
  async _ownedWorkspaceIds(user) {
    if (!user?.email) return [];
    const view = roleView(user);
    if (view) return view.role === 'admin' ? [Number(view.workspaceId)] : [];
    if (await this.isSuperAdmin(user)) return null;
    const rows = await prisma.workspaceAccess.findMany({ where: { email: lc(user.email), role: 'admin' }, select: { workspaceId: true }, take: 50 });
    return [...new Set((rows || []).map((r) => r.workspaceId).filter((id) => Number.isInteger(id)))];
  }

  /** Super admin, or an admin of this one workspace (View as honoured). */
  async canAdministerWorkspace(user, workspaceId) {
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) return false;
    const ids = await this._ownedWorkspaceIds(user);
    return ids === null || ids.includes(ws);
  }

  /** email -> Set of workspace ids (agent rows of any state, and workspace memberships), as canManagePerson counts them. */
  async _workspacesByEmail(emails) {
    const list = [...new Set((emails || []).map(lc).filter(Boolean))];
    const out = new Map(list.map((e) => [e, new Set()]));
    if (!list.length) return out;
    const [techs, access] = await Promise.all([
      // Active agent rows only: inactive, assignable-only agent rows (people from other
      // teams kept in IT) must not make them count as that workspace's people.
      prisma.technician.findMany({ where: { email: { in: list, mode: 'insensitive' }, isActive: true }, select: { email: true, workspaceId: true }, take: 10000 }),
      prisma.workspaceAccess.findMany({ where: { email: { in: list } }, select: { email: true, workspaceId: true }, take: 10000 }),
    ]);
    for (const r of [...(techs || []), ...(access || [])]) {
      const e = lc(r.email);
      if (out.has(e) && Number.isInteger(r.workspaceId)) out.get(e).add(r.workspaceId);
    }
    return out;
  }

  /**
   * May this person change something that applies to these people? A super
   * admin always; anyone else only when every one of them belongs to a
   * workspace they administer. Nobody in scope: no (a rule for an empty
   * office or group would reach whoever joins it later).
   */
  async _allInMyWorkspaces(actor, emails) {
    const ids = await this._ownedWorkspaceIds(actor);
    if (ids === null) return true;
    const list = [...new Set((emails || []).map(lc).filter(Boolean))];
    if (!ids.length || !list.length) return false;
    const byEmail = await this._workspacesByEmail(list);
    return list.every((e) => [...(byEmail.get(e) || [])].some((w) => ids.includes(w)));
  }

  /**
   * The history stamp for a change about these people: { workspaceId,
   * workspaceIds } of every workspace they belong to, or [NO_WORKSPACE]
   * when none, so the row is never shown as company-wide.
   */
  async _historyWorkspaces(emails) {
    const byEmail = await soft(() => this._workspacesByEmail(emails));
    const ids = [...new Set([...(byEmail?.values() || [])].flatMap((s) => [...s]))].sort((a, b) => a - b);
    return ids.length ? { workspaceId: ids[0], workspaceIds: ids } : { workspaceId: null, workspaceIds: [NO_WORKSPACE] };
  }

  /** The people a rule reaches: null for a company rule, else the person, the group's members or the office's people. */
  async _ruleScopeEmails(scopeType, scopeRef) {
    if (!scopeType || scopeType === 'company') return null;
    if (scopeType === 'person') return [lc(scopeRef)].filter(Boolean);
    if (scopeType === 'group') {
      const rows = await prisma.avApprovalGroupMember.findMany({ where: { groupId: Number(scopeRef) }, select: { email: true } });
      return (rows || []).map((r) => lc(r.email));
    }
    if (scopeType === 'office') {
      const rows = await prisma.avPerson.findMany({ where: { officeId: Number(scopeRef), isActive: true }, select: { email: true }, take: 5000 });
      return (rows || []).map((r) => lc(r.email));
    }
    return [];
  }

  /** An approval group whose members are all in this admin's workspaces (an empty group is anyone's to set up). */
  async _assertGroupMembers(actor, emails) {
    const list = [...new Set((emails || []).map(lc).filter(Boolean))];
    if (!list.length || await this.isSuperAdmin(actor)) return;
    if (!(await this._allInMyWorkspaces(actor, list))) {
      throw new AuthorizationError('You can change approval groups whose members are all in workspaces you administer', 'availability_not_your_workspace');
    }
  }

  /** A rule for everyone is the super admins'; a scoped one may be changed by an admin of everyone it reaches. */
  async _assertRuleScope(actor, rule) {
    if (await this.isSuperAdmin(actor)) return;
    const emails = await this._ruleScopeEmails(rule.scopeType, rule.scopeRef);
    if (emails === null) throw new AuthorizationError('Only super admins change rules for everyone', 'availability_super_admin');
    if (!(await this._allInMyWorkspaces(actor, emails))) {
      throw new AuthorizationError('You can change rules only for people, groups and offices whose people are all in workspaces you administer', 'availability_not_your_workspace');
    }
  }

  /** Sees waiting and private entries of this workspace's people: its admins and the super admins. */
  async _privilegedIn(user, workspaceId) {
    const ids = await this._adminWorkspaceIds(user);
    return ids === null || ids.includes(Number(workspaceId));
  }

  /**
   * May this person open, cancel, book for or adjust `email`? Super admins for
   * anyone; a workspace admin only for the people of a workspace they
   * administer (QA 10-13 #8: it used to be any admin of any workspace).
   *
   * Dec 2026 (review of the booking exception): "administer" means an admin
   * workspace-access row (or a super admin, or View as admin), never a session
   * role alone; and the people are the ACTIVE agents of those workspaces, or
   * their admins. An assignable-only agent row (isActive false) or a viewer /
   * member access row no longer makes someone yours to manage.
   */
  async canManagePerson(user, email) {
    const ids = await this._ownedWorkspaceIds(user);
    if (ids === null) return true;
    if (!ids.length || !lc(email)) return false;
    const [tech, access] = await Promise.all([
      prisma.technician.findFirst({ where: { workspaceId: { in: ids }, isActive: true, email: { equals: lc(email), mode: 'insensitive' } }, select: { id: true } }),
      prisma.workspaceAccess.findFirst({ where: { workspaceId: { in: ids }, email: lc(email), role: 'admin' }, select: { id: true } }),
    ]);
    return Boolean(tech || access);
  }

  /**
   * Who the team calendar shows (5 Oct 2026, Vahid): the active agents of the
   * workspace the viewer is in, never the whole company. "Other teams" people
   * kept as assignable-only (isActive false) are not part of the team. The
   * viewer must belong to that workspace (admin, member, or active agent);
   * otherwise, or with no workspace, the workspaces they are an active agent
   * in. Returns a Set of e-mails.
   *
   * QA 11-05 #4: the viewer is no longer added on top. A disabled member
   * (agent row isActive false) — super admin or not — showed up in their own
   * team's Overview, wallchart, calendar, balances and history, and counted in
   * "of N people". Only the workspace's enabled agents are the team; a
   * disabled person's own bookings stay (My time) but leave the team views.
   * Opening and managing the page is unchanged (access is checked above and
   * in _adminWorkspaceIds, not by being on the roster).
   */
  async rosterFor(user, workspaceId = null) {
    const email = lc(user?.email);
    const ws = Number(workspaceId);
    let workspaceIds = [];
    // QA 10-13 #7: a super admin viewing as a role in another workspace was
    // looked up as themselves, not found there, and shown their own team (IT)
    // under that workspace's name. The view decides which workspace they are in.
    const view = roleView(user);
    if (Number.isInteger(ws) && ws > 0) {
      let allowed = view ? Number(view.workspaceId) === ws : user?.role === 'admin';
      if (!allowed && !view) {
        const [access, tech] = await Promise.all([
          prisma.workspaceAccess.findFirst({ where: { workspaceId: ws, email: { equals: email, mode: 'insensitive' } }, select: { id: true } }),
          prisma.technician.findFirst({ where: { workspaceId: ws, isActive: true, email: { equals: email, mode: 'insensitive' } }, select: { id: true } }),
        ]);
        allowed = Boolean(access || tech);
      }
      if (allowed) workspaceIds = [ws];
    }
    if (!workspaceIds.length && !view) {
      const mine = await prisma.technician.findMany({ where: { isActive: true, email: { equals: email, mode: 'insensitive' } }, select: { workspaceId: true }, take: 20 });
      workspaceIds = [...new Set(mine.map((t) => t.workspaceId))];
    }
    const techs = workspaceIds.length
      ? await prisma.technician.findMany({ where: { workspaceId: { in: workspaceIds }, isActive: true, email: { not: null } }, select: { email: true, name: true }, take: 2000 })
      : [];
    // Service accounts are agents in FreshService but not people who take time
    // off (the "Ticket Pulse" automation agent, admin twins of real people).
    return new Set(techs.filter((t) => !SERVICE_ACCOUNT_RE.test(String(t.name || ''))).map((t) => lc(t.email)).filter(Boolean));
  }

  async assertAdmin(user) {
    if (!(await this.isAdmin(user))) throw new AuthorizationError('Only administrators can change Vacation Pulse settings', 'availability_admin');
  }

  /** E-mails of active approvers (incl. delegates active today) of the groups containing `email`. */
  async approversFor(email, { today = new Date() } = {}) {
    const groups = await this._groupsOf(email);
    const out = new Set();
    for (const g of groups) {
      for (const a of g.approvers || []) {
        if (a.isDelegate) {
          const from = a.delegateFrom ? toDay(a.delegateFrom) : null;
          const until = a.delegateUntil ? toDay(a.delegateUntil) : null;
          const t = toDay(today);
          if ((from && t < from) || (until && t > until)) continue;
        }
        if (lc(a.email) !== lc(email)) out.add(lc(a.email));
      }
    }
    if (out.size === 0) {
      // Nobody set up yet: fall back to the super admins so nothing is stuck.
      // (13 Oct 2026: this used to be every admin of every workspace, and a
      // vacation request reached eleven people.)
      for (const a of await this.superAdminEmails()) if (a !== lc(email)) out.add(a);
    }
    if (out.size === 0) {
      // Last resort (no super admin other than the person asking): workspace admins.
      const admins = await prisma.workspaceAccess.findMany({ where: { role: 'admin' }, select: { email: true }, take: 50 });
      for (const a of admins) if (lc(a.email) !== lc(email)) out.add(lc(a.email));
    }
    return [...out];
  }

  async _groupsOf(email) {
    const rows = await prisma.avApprovalGroupMember.findMany({
      where: { email: lc(email), group: { isActive: true } },
      select: { group: { include: { approvers: true } } },
    });
    return rows.map((r) => r.group);
  }

  async canDecide(user, request) {
    if (!user?.email) return false;
    if (lc(user.email) === lc(request.email)) return false; // no self-approval
    // Super admins can always step in; a workspace admin decides only when
    // named as an approver.
    if (await this.isSuperAdmin(user)) return true;
    return (await this.approversFor(request.email)).includes(lc(user.email));
  }

  // ------------------------------------------------------------------ people

  /** Make sure every Ticket Pulse user has a person row (agents + workspace members). */
  async syncPeople() {
    const [techs, access, offices] = await Promise.all([
      prisma.technician.findMany({ where: { isActive: true, email: { not: null } }, select: { email: true, name: true, location: true }, take: 2000 }),
      prisma.workspaceAccess.findMany({ select: { email: true }, take: 2000 }),
      prisma.avOffice.findMany({ select: { id: true, name: true } }),
    ]);
    const officeByName = new Map(offices.map((o) => [lc(o.name), o.id]));
    const byEmail = new Map();
    for (const t of techs) {
      const e = lc(t.email);
      if (!e || byEmail.has(e)) continue;
      byEmail.set(e, { email: e, name: t.name || e, officeId: officeByName.get(lc(t.location)) || null });
    }
    for (const a of access) {
      const e = lc(a.email);
      if (e && !byEmail.has(e)) byEmail.set(e, { email: e, name: e.split('@')[0], officeId: null });
    }
    const existingRows = await prisma.avPerson.findMany({ select: { id: true, email: true, officeId: true } });
    const existing = new Map(existingRows.map((p) => [p.email, p]));
    let created = 0;
    let officesFilled = 0;
    for (const p of byEmail.values()) {
      const row = existing.get(p.email);
      if (row) {
        // Offices come from the person's location (Vahid, 3 Oct 2026); an
        // office an admin set by hand is never overwritten.
        if (!row.officeId && p.officeId) {
          await prisma.avPerson.update({ where: { id: row.id }, data: { officeId: p.officeId } }).catch(() => null);
          officesFilled += 1;
        }
        continue;
      }
      await prisma.avPerson.create({ data: p }).catch(() => null);
      created += 1;
    }
    return { created, officesFilled, total: byEmail.size };
  }

  async ensurePerson(user) {
    const email = lc(user?.email);
    if (!email) throw new AuthorizationError('Sign in first');
    const found = await prisma.avPerson.findUnique({ where: { email } });
    if (found) return found;
    const tech = await prisma.technician.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, isActive: true }, select: { name: true, location: true } });
    let officeId = null;
    if (tech?.location) {
      const office = await prisma.avOffice.findFirst({ where: { name: { equals: tech.location.trim(), mode: 'insensitive' } }, select: { id: true } });
      officeId = office?.id || null;
    }
    return prisma.avPerson.create({ data: { email, name: tech?.name || user.name || email, officeId } });
  }

  async listPeople() {
    return prisma.avPerson.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, email: true, name: true, officeId: true, startDate: true, workdays: true, dailyHours: true, entitlementOverrides: true },
      take: 2000,
    });
  }

  async updatePerson(id, patch, actor) {
    await this.assertAdmin(actor);
    const target = await prisma.avPerson.findUnique({
      where: { id: Number(id) },
      select: { email: true, officeId: true, startDate: true, workdays: true, dailyHours: true, isActive: true, entitlementOverrides: true },
    });
    if (!target) throw new NotFoundError('Person not found');
    if (!(await this.canManagePerson(actor, target.email))) throw new AuthorizationError('You can change people in the workspaces you administer', 'availability_not_your_team');
    const data = {};
    if (patch.officeId !== undefined) data.officeId = patch.officeId ? Number(patch.officeId) : null;
    if (patch.startDate !== undefined) data.startDate = patch.startDate ? toDay(patch.startDate) : null;
    if (patch.workdays !== undefined) {
      const w = Array.isArray(patch.workdays) ? patch.workdays.map(Number).filter((d) => d >= 1 && d <= 7) : null;
      data.workdays = w && w.length ? w : null;
    }
    if (patch.dailyHours !== undefined) {
      const h = Number(patch.dailyHours);
      if (!(h > 0 && h <= 24)) throw new ValidationError('dailyHours must be between 0 and 24');
      data.dailyHours = h;
    }
    if (patch.isActive !== undefined) data.isActive = Boolean(patch.isActive);
    if (patch.entitlementOverrides !== undefined) {
      const clean = {};
      for (const [k, v] of Object.entries(patch.entitlementOverrides || {})) {
        if (v === null || v === '' || v === undefined) continue;
        const n = Number(v);
        if (!(n >= 0 && n <= 366)) throw new ValidationError('Allowances must be between 0 and 366 days');
        clean[String(Number(k))] = n;
      }
      data.entitlementOverrides = Object.keys(clean).length ? clean : null;
    }
    const saved = await prisma.avPerson.update({ where: { id: Number(id) }, data });
    const diff = changedFields({ ...target, startDate: target.startDate ? dayKey(target.startDate) : null }, { ...data, ...(data.startDate !== undefined ? { startDate: data.startDate ? dayKey(data.startDate) : null } : {}) });
    if (diff) {
      // The row belongs to the person's workspaces, so only their admins (and super admins) read it.
      const ws = await this._historyWorkspaces([target.email]);
      await recordChange({ actor, entity: 'person', entityId: String(Number(id)), action: 'update', ...ws, ...diff });
    }
    return saved;
  }

  // ------------------------------------------------------------------ catalogue CRUD (admin)

  listOffices() { return prisma.avOffice.findMany({ orderBy: { name: 'asc' } }); }

  /**
   * "Which office?" for a site visit (25 Nov 2026): { siteOfficeId,
   * siteLocation }, both null for any other type. Required on a new booking
   * and on an edit that touches the type or the dates.
   */
  async _siteFields(leaveType, input, { existing = null, required = true } = {}) {
    if (!isSiteVisitType(leaveType)) return { siteOfficeId: null, siteLocation: null };
    const offices = await prisma.avOffice.findMany({ select: { id: true, name: true, isActive: true } });
    return siteFieldsFor({ leaveType, input: input || {}, offices, existing, required });
  }

  async saveOffice(input, actor) {
    // Offices are shared by every workspace: super admins only.
    await this.assertSuperAdmin(actor, SHARED_ONLY);
    const name = String(input.name || '').trim();
    if (!name) throw new ValidationError('Office name is required');
    const data = { name, province: input.province || null, timezone: input.timezone || 'America/Vancouver', isActive: input.isActive !== false };
    const before = input.id ? await soft(() => prisma.avOffice.findUnique({ where: { id: Number(input.id) } })) : null;
    const saved = input.id
      ? await prisma.avOffice.update({ where: { id: Number(input.id) }, data })
      : await prisma.avOffice.create({ data });
    await this._recordSave(actor, 'office', saved, before, data, { updated: Boolean(input.id) });
    return saved;
  }

  /**
   * One history row for a create or an update of a catalogue row (office,
   * leave type, rule): a create keeps what was written, an update only the
   * fields that changed (no row when nothing did).
   */
  async _recordSave(actor, entity, saved, before, data, { updated = false, stamp = {} } = {}) {
    if (!before) {
      // An update whose earlier row could not be read keeps what was written.
      await recordChange({ actor, entity, entityId: saved?.id ?? null, action: updated ? 'update' : 'create', ...stamp, after: data });
      return;
    }
    const diff = changedFields(before, data);
    if (diff) await recordChange({ actor, entity, entityId: saved?.id ?? before.id ?? null, action: actionOf(before, data), ...stamp, ...diff });
  }

  listLeaveTypes({ includeInactive = false } = {}) {
    return prisma.avLeaveType.findMany({ where: includeInactive ? {} : { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  }

  // ------------------------------------------------------------------ leave types per workspace (26 Nov 2026)

  /** Rows that switch a type off somewhere. Never throws: unreadable reads as "nothing switched off". */
  async _disabledTypeRows() {
    try {
      return (await prisma.avLeaveTypeWorkspace.findMany({ where: { enabled: false }, select: { leaveTypeId: true, workspaceId: true }, take: 5000 })) || [];
    } catch (err) {
      logger.warn(`Availability: could not read the per-workspace leave type switches (${err.message}); every active type stays bookable`);
      return [];
    }
  }

  /**
   * The workspaces a person belongs to for leave types: the ones they are an
   * active agent in (as the team views count them, rosterFor); someone who is
   * nobody's agent, their workspace memberships. [] = no workspace.
   */
  async _personWorkspaceIds(email) {
    const e = lc(email);
    if (!e) return [];
    try {
      const techs = await prisma.technician.findMany({ where: { isActive: true, email: { equals: e, mode: 'insensitive' } }, select: { workspaceId: true }, take: 20 });
      let ids = (techs || []).map((t) => t.workspaceId);
      if (!ids.length) {
        const access = await prisma.workspaceAccess.findMany({ where: { email: e }, select: { workspaceId: true }, take: 50 });
        ids = (access || []).map((a) => a.workspaceId);
      }
      return [...new Set(ids.filter((id) => Number.isInteger(id)))];
    } catch (err) {
      logger.warn(`Availability: could not read the workspaces of a person (${err.message}); every active type stays bookable for them`);
      return [];
    }
  }

  /** The ids of the types switched off for this person (off in every workspace they belong to). */
  async _typesOffFor(email) {
    const off = await this._disabledTypeRows();
    if (!off.length) return new Set();
    const ws = await this._personWorkspaceIds(email);
    return typesOffForWorkspaces(off, ws);
  }

  /**
   * The booking form's types (me.leaveTypes): every globally active type,
   * each with bookable = active AND on in at least one workspace the person
   * belongs to (no workspace: every active type). Types switched off stay in
   * the list (bookable false) so the person's existing bookings of them keep
   * their name and colour and can still be cancelled.
   */
  async leaveTypesFor(user) {
    const [types, off] = await Promise.all([this.listLeaveTypes(), this._typesOffFor(user?.email)]);
    return (types || []).map((t) => ({ ...t, bookable: !off.has(t.id) }));
  }

  /** Can `email` book this type? */
  async isTypeBookableFor(email, leaveTypeId) {
    return !(await this._typesOffFor(email)).has(Number(leaveTypeId));
  }

  /**
   * Settings → Leave types: may this person change the shared list (super
   * admins), the workspaces whose switches they own (all active ones for a
   * super admin, else the ones they administer), and those switches.
   */
  async leaveTypeAccess(user) {
    const [canEditTypes, ids] = await Promise.all([this.isSuperAdmin(user), this._ownedWorkspaceIds(user)]);
    let workspaces = [];
    if (ids === null) {
      workspaces = await prisma.workspace.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    } else if (ids.length) {
      workspaces = await prisma.workspace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    }
    workspaces = workspaces || [];
    const toggles = workspaces.length
      ? (await soft(() => prisma.avLeaveTypeWorkspace.findMany({
        where: { workspaceId: { in: workspaces.map((w) => w.id) } },
        select: { leaveTypeId: true, workspaceId: true, enabled: true, updatedAt: true, updatedBy: true },
      }))) || []
      : [];
    return { canEditTypes, workspaces, toggles };
  }

  /**
   * Switch a shared type on or off for ONE workspace: a super admin, or an
   * admin of that workspace (View as honoured). Never another workspace.
   */
  async setLeaveTypeWorkspace(actor, { leaveTypeId, workspaceId, enabled } = {}) {
    const ws = Number(workspaceId);
    const typeId = Number(leaveTypeId);
    if (!Number.isInteger(ws) || ws <= 0) throw new ValidationError('Pick a workspace');
    if (!Number.isInteger(typeId) || typeId <= 0) throw new ValidationError('Pick a leave type');
    if (typeof enabled !== 'boolean') throw new ValidationError('Say whether the type is on or off');
    if (!(await this.canAdministerWorkspace(actor, ws))) {
      throw new AuthorizationError('You can switch leave types on or off for the workspaces you administer', 'availability_not_your_workspace');
    }
    const type = await prisma.avLeaveType.findUnique({ where: { id: typeId }, select: { id: true, name: true } });
    if (!type) throw new NotFoundError('Leave type not found');
    const existing = await soft(() => prisma.avLeaveTypeWorkspace.findUnique({ where: { leaveTypeId_workspaceId: { leaveTypeId: typeId, workspaceId: ws } } }));
    const was = existing ? existing.enabled !== false : true;
    const by = lc(actor.email);
    const row = await prisma.avLeaveTypeWorkspace.upsert({
      where: { leaveTypeId_workspaceId: { leaveTypeId: typeId, workspaceId: ws } },
      update: { enabled, updatedAt: new Date(), updatedBy: by },
      create: { leaveTypeId: typeId, workspaceId: ws, enabled, updatedAt: new Date(), updatedBy: by },
    });
    if (was !== enabled) {
      await recordChange({
        actor, workspaceId: ws, entity: 'leave_type_workspace', entityId: typeId, action: enabled ? 'enable' : 'disable', before: { enabled: was }, after: { enabled },
      });
      logger.info(`Availability: leave type ${typeId} switched ${enabled ? 'on' : 'off'} for workspace ${ws} by ${by}`);
    }
    return { leaveTypeId: row.leaveTypeId, workspaceId: row.workspaceId, enabled: row.enabled, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
  }

  /**
   * Settings → Recent changes: newest first, 50 a page. Super admins see
   * everything; a workspace admin the changes to their workspaces plus the
   * company-wide ones. Each row carries the names it needs to read in plain
   * words (who, which type / office / group / rule / person, which workspace).
   */
  async listSettingsChanges(actor, { page = 1 } = {}) {
    await this.assertAdmin(actor);
    const ids = await this._ownedWorkspaceIds(actor);
    const p = Math.max(1, Math.min(1000, Math.floor(Number(page)) || 1));
    // Company-wide rows (no workspace at all) for every admin; rows about a
    // workspace (or its people) only for that workspace's admins.
    const where = ids === null ? {} : {
      OR: [
        { workspaceId: null, workspaceIds: { isEmpty: true } },
        ...(ids.length ? [{ workspaceId: { in: ids } }, { workspaceIds: { hasSome: ids } }] : []),
      ],
    };
    const rows = (await prisma.avSettingsChange.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (p - 1) * CHANGES_PAGE_SIZE,
      take: CHANGES_PAGE_SIZE + 1,
    })) || [];
    const hasMore = rows.length > CHANGES_PAGE_SIZE;
    const shown = rows.slice(0, CHANGES_PAGE_SIZE);
    const idsOf = (...entities) => [...new Set(shown.filter((r) => entities.includes(r.entity)).map((r) => Number(r.entityId)).filter((n) => Number.isInteger(n) && n > 0))];
    const typeIds = idsOf('leave_type', 'leave_type_workspace');
    const officeIds = idsOf('office');
    const groupIds = idsOf('approval_group');
    const ruleIds = idsOf('rule');
    const personIds = idsOf('person');
    const wsIds = [...new Set(shown.map((r) => r.workspaceId).filter((n) => Number.isInteger(n)))];
    const actors = [...new Set(shown.map((r) => lc(r.actor)).filter(Boolean))];
    const names = async (ids2, fn) => (ids2.length ? (await soft(fn)) || [] : []);
    const [types, offices, groups, rules, peopleById, workspaces, actorPeople, actorTechs] = await Promise.all([
      names(typeIds, () => prisma.avLeaveType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true } })),
      names(officeIds, () => prisma.avOffice.findMany({ where: { id: { in: officeIds } }, select: { id: true, name: true } })),
      names(groupIds, () => prisma.avApprovalGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } })),
      names(ruleIds, () => prisma.avRule.findMany({ where: { id: { in: ruleIds } }, select: { id: true, name: true } })),
      names(personIds, () => prisma.avPerson.findMany({ where: { id: { in: personIds } }, select: { id: true, name: true } })),
      names(wsIds, () => prisma.workspace.findMany({ where: { id: { in: wsIds } }, select: { id: true, name: true } })),
      names(actors, () => prisma.avPerson.findMany({ where: { email: { in: actors } }, select: { email: true, name: true } })),
      // Who, by the name people know them by: the agent name first, else the person row, else the e-mail.
      names(actors, () => prisma.technician.findMany({ where: { email: { in: actors, mode: 'insensitive' }, name: { not: null } }, select: { email: true, name: true }, take: 500 })),
    ]);
    const map = (list) => new Map(list.map((x) => [x.id, x.name]));
    const nameBy = {
      leave_type: map(types), leave_type_workspace: map(types), office: map(offices), approval_group: map(groups), rule: map(rules), person: map(peopleById),
    };
    const wsName = map(workspaces);
    const actorName = new Map(actorPeople.map((x) => [lc(x.email), x.name]));
    for (const t of actorTechs) if (t?.name && t.email) actorName.set(lc(t.email), t.name);
    return {
      changes: shown.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        actor: r.actor,
        actorName: actorName.get(lc(r.actor)) || null,
        workspaceId: r.workspaceId ?? null,
        workspaceName: r.workspaceId ? (wsName.get(r.workspaceId) || null) : null,
        entity: r.entity,
        entityId: r.entityId ?? null,
        // A deleted row is gone from its table: its name comes from what it was.
        entityName: nameBy[r.entity]?.get(Number(r.entityId)) || r.before?.name || r.after?.name || null,
        action: r.action,
        before: r.before ?? null,
        after: r.after ?? null,
      })),
      page: p,
      pageSize: CHANGES_PAGE_SIZE,
      hasMore,
    };
  }

  async saveLeaveType(input, actor) {
    // 26 Nov 2026: the shared list is the super admins'. A workspace admin
    // switches a type off for their own workspace (setLeaveTypeWorkspace).
    await this.assertSuperAdmin(actor, 'Only super admins can change the shared leave types. You can switch a type off for your own workspace.');
    const name = String(input.name || '').trim();
    if (!name) throw new ValidationError('Leave type name is required');
    const pick = (k, allowed) => ((input[k] !== null && input[k] !== undefined) && allowed.includes(input[k]) ? input[k] : undefined);
    const data = {
      name,
      icon: input.icon || null,
      color: input.color || 'blue',
      unit: pick('unit', ['day', 'hour']),
      allowHalfDays: input.allowHalfDays,
      requiresApproval: input.requiresApproval,
      availability: pick('availability', ['OFF', 'WFH', 'ONSITE', 'PARTIAL', 'NONE']),
      visibility: pick('visibility', ['public', 'away', 'private']),
      requiresNote: input.requiresNote,
      allowPastDated: input.allowPastDated,
      tracksBalance: input.tracksBalance,
      balancePolicy: input.balancePolicy === undefined ? undefined : (input.balancePolicy || null),
      vtLeaveTypeNames: input.vtLeaveTypeNames === undefined ? undefined : (input.vtLeaveTypeNames || null),
      sortOrder: (input.sortOrder !== null && input.sortOrder !== undefined) ? Number(input.sortOrder) : undefined,
      isActive: input.isActive,
    };
    Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
    if (input.id) {
      const before = await soft(() => prisma.avLeaveType.findUnique({ where: { id: Number(input.id) } }));
      const saved = await prisma.avLeaveType.update({ where: { id: Number(input.id) }, data });
      await this._recordSave(actor, 'leave_type', saved, before, data, { updated: true });
      return saved;
    }
    const key = (String(input.key || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'type').slice(0, 40);
    const saved = await prisma.avLeaveType.create({ data: { ...data, key } });
    await this._recordSave(actor, 'leave_type', saved, null, { ...data, key });
    return saved;
  }

  listGroups() {
    return prisma.avApprovalGroup.findMany({ orderBy: { name: 'asc' }, include: { members: true, approvers: true } });
  }

  async saveGroup(input, actor) {
    await this.assertAdmin(actor);
    const name = String(input.name || '').trim();
    if (!name) throw new ValidationError('Group name is required');
    const auto = input.autoApproveTypeIds === '*' || (Array.isArray(input.autoApproveTypeIds) && input.autoApproveTypeIds.includes('*'))
      ? ['*']
      : (Array.isArray(input.autoApproveTypeIds) ? input.autoApproveTypeIds.map(Number).filter(Boolean) : []);
    const data = { name, description: input.description || null, autoApproveTypeIds: auto, requireAll: Boolean(input.requireAll), isActive: input.isActive !== false };
    const before = input.id ? groupSnapshot(await soft(() => prisma.avApprovalGroup.findUnique({ where: { id: Number(input.id) }, include: GROUP_INCLUDE }))) : null;
    // 26 Nov 2026: workspace admins manage approval groups, but not one with
    // members (now or after this save) outside the workspaces they administer.
    const nextMembers = Array.isArray(input.members) ? input.members : (before?.members || []);
    await this._assertGroupMembers(actor, [...(before?.members || []), ...nextMembers]);
    const group = input.id
      ? await prisma.avApprovalGroup.update({ where: { id: Number(input.id) }, data })
      : await prisma.avApprovalGroup.create({ data });
    if (Array.isArray(input.members)) {
      const emails = [...new Set(input.members.map(lc).filter(Boolean))];
      await prisma.avApprovalGroupMember.deleteMany({ where: { groupId: group.id, email: { notIn: emails } } });
      for (const email of emails) {
        await prisma.avApprovalGroupMember.upsert({ where: { groupId_email: { groupId: group.id, email } }, update: {}, create: { groupId: group.id, email } });
      }
    }
    if (Array.isArray(input.approvers)) {
      const rows = input.approvers.map((a) => (typeof a === 'string' ? { email: a } : a)).filter((a) => lc(a.email));
      const emails = [...new Set(rows.map((a) => lc(a.email)))];
      if (emails.length === 0) throw new ValidationError('An approval group needs at least one approver');
      await prisma.avApprovalGroupApprover.deleteMany({ where: { groupId: group.id, email: { notIn: emails } } });
      for (const a of rows) {
        const email = lc(a.email);
        const d = {
          isDelegate: Boolean(a.isDelegate),
          delegateFrom: a.delegateFrom ? toDay(a.delegateFrom) : null,
          delegateUntil: a.delegateUntil ? toDay(a.delegateUntil) : null,
        };
        await prisma.avApprovalGroupApprover.upsert({ where: { groupId_email: { groupId: group.id, email } }, update: d, create: { groupId: group.id, email, ...d } });
      }
    }
    const saved = await prisma.avApprovalGroup.findUnique({ where: { id: group.id }, include: GROUP_INCLUDE });
    // Members and approvers are part of the group's history: who was added or removed shows as before/after lists.
    const after = groupSnapshot(saved || { ...data, members: [], approvers: [] });
    if (!before) {
      await recordChange({ actor, entity: 'approval_group', entityId: group.id, action: input.id ? 'update' : 'create', after });
    } else {
      const diff = changedFields(before, after);
      if (diff) await recordChange({ actor, entity: 'approval_group', entityId: group.id, action: actionOf(before, after), ...diff });
    }
    return saved;
  }

  async deleteGroup(id, actor) {
    await this.assertAdmin(actor);
    const before = groupSnapshot(await prisma.avApprovalGroup.findUnique({ where: { id: Number(id) }, include: GROUP_INCLUDE }));
    if (!before) throw new NotFoundError('Approval group not found');
    await this._assertGroupMembers(actor, before.members);
    await prisma.avApprovalGroup.delete({ where: { id: Number(id) } });
    await recordChange({ actor, entity: 'approval_group', entityId: Number(id), action: 'delete', before });
    return { deleted: true };
  }

  listRules() { return prisma.avRule.findMany({ orderBy: [{ priority: 'asc' }, { id: 'asc' }] }); }

  async saveRule(input, actor) {
    await this.assertAdmin(actor);
    const name = String(input.name || '').trim();
    if (!name) throw new ValidationError('Rule name is required');
    const kind = input.condition?.kind;
    if (!RULE_KINDS.includes(kind)) throw new ValidationError(`Unknown condition "${kind}"`);
    if (!RULE_OUTCOMES.includes(input.outcome)) throw new ValidationError(`Unknown outcome "${input.outcome}"`);
    if (!['company', 'office', 'group', 'person'].includes(input.scopeType || 'company')) throw new ValidationError('Unknown scope');
    if ((input.scopeType || 'company') !== 'company' && !input.scopeRef) throw new ValidationError('Pick the office, group or person this rule is for');
    const data = {
      name,
      scopeType: input.scopeType || 'company',
      scopeRef: input.scopeType && input.scopeType !== 'company' ? String(input.scopeRef) : null,
      leaveTypeIds: Array.isArray(input.leaveTypeIds) && input.leaveTypeIds.length ? input.leaveTypeIds.map(Number) : null,
      condition: input.condition,
      outcome: input.outcome,
      message: input.message || null,
      priority: (input.priority !== null && input.priority !== undefined) ? Number(input.priority) : 100,
      isActive: input.isActive !== false,
    };
    // 26 Nov 2026: a workspace admin may change a rule only when everyone it
    // reached and everyone it will reach is in a workspace they administer.
    const before = input.id ? await prisma.avRule.findUnique({ where: { id: Number(input.id) } }) : null;
    if (input.id && !before) throw new NotFoundError('Rule not found');
    if (before) await this._assertRuleScope(actor, before);
    await this._assertRuleScope(actor, data);
    const saved = input.id ? await prisma.avRule.update({ where: { id: Number(input.id) }, data }) : await prisma.avRule.create({ data });
    await this._recordSave(actor, 'rule', saved, before, data, { updated: Boolean(input.id), stamp: await this._ruleStamp(before, data) });
    return saved;
  }

  async deleteRule(id, actor) {
    await this.assertAdmin(actor);
    const before = await prisma.avRule.findUnique({ where: { id: Number(id) } });
    if (!before) throw new NotFoundError('Rule not found');
    await this._assertRuleScope(actor, before);
    const stamp = await this._ruleStamp(before, null);
    await prisma.avRule.delete({ where: { id: Number(id) } });
    await recordChange({
      actor, entity: 'rule', entityId: Number(id), action: 'delete', ...stamp,
      before: { name: before.name, scopeType: before.scopeType, scopeRef: before.scopeRef, leaveTypeIds: before.leaveTypeIds, condition: before.condition, outcome: before.outcome, isActive: before.isActive },
    });
    return { deleted: true };
  }

  /**
   * The history stamp of a rule change: none for a rule for everyone
   * (company-wide), else the workspaces of everyone it reached or reaches.
   */
  async _ruleStamp(before, after) {
    const scoped = [before, after].filter((r) => r && r.scopeType && r.scopeType !== 'company');
    if (!scoped.length) return {};
    const emails = [];
    for (const r of scoped) emails.push(...((await soft(() => this._ruleScopeEmails(r.scopeType, r.scopeRef))) || []));
    return this._historyWorkspaces(emails);
  }

  // ------------------------------------------------------------------ requests

  async _holidays() {
    return prisma.holiday.findMany({ where: { workspaceId: null, isEnabled: true }, select: { date: true, name: true, isRecurring: true, isEnabled: true }, take: 2000 });
  }

  /** { 'YYYY-MM-DD': name } for the holidays in [start, end] (recurring ones by month-day). */
  async _holidayNames(start, end) {
    const rows = await this._holidays();
    const exact = new Map();
    const recurring = new Map();
    for (const h of rows) {
      const k = dayKey(h.date);
      if (h.isRecurring) recurring.set(k.slice(5), h.name || 'Holiday');
      else exact.set(k, h.name || 'Holiday');
    }
    const out = {};
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const k = dayKey(d);
      const name = exact.get(k) || recurring.get(k.slice(5));
      if (name) out[k] = name;
    }
    return out;
  }

  /** The next `limit` holidays from today (within a year), for the Overview. */
  async upcomingHolidays({ from = new Date(), limit = 4 } = {}) {
    const start = toDay(dayKey(from));
    const names = await this._holidayNames(start, addDays(start, 365));
    return Object.entries(names).slice(0, Math.max(1, Math.min(10, Number(limit) || 4))).map(([date, name]) => ({ date, name }));
  }

  /**
   * The people the team views show (5 Oct 2026): the workspace roster
   * (rosterFor) with their office, approval groups and directory photo.
   * Photos come once per page here, never per calendar entry. Groups are
   * only the approval groups that have someone on this roster.
   */
  async roster(user, workspaceId = null) {
    const emails = [...(await this.rosterFor(user, workspaceId))];
    const ws = Number(workspaceId);
    const [people, techs, members, groups, offices] = await Promise.all([
      prisma.avPerson.findMany({ where: { isActive: true, email: { in: emails } }, orderBy: { name: 'asc' }, select: { email: true, name: true, officeId: true }, take: 2000 }),
      prisma.technician.findMany({
        where: { isActive: true, email: { in: emails, mode: 'insensitive' }, ...(Number.isInteger(ws) && ws > 0 ? { workspaceId: ws } : {}) },
        select: { email: true, name: true, photoUrl: true },
        take: 2000,
      }),
      prisma.avApprovalGroupMember.findMany({ where: { email: { in: emails } }, select: { email: true, groupId: true }, take: 5000 }),
      prisma.avApprovalGroup.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      prisma.avOffice.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    const techByEmail = new Map();
    for (const t of techs) if (t.email && !techByEmail.has(lc(t.email))) techByEmail.set(lc(t.email), t);
    const groupIdsByEmail = new Map();
    for (const m of members) {
      if (!groupIdsByEmail.has(m.email)) groupIdsByEmail.set(m.email, []);
      groupIdsByEmail.get(m.email).push(m.groupId);
    }
    const usedGroups = new Set(members.map((m) => m.groupId));
    return {
      people: people.map((p) => {
        const t = techByEmail.get(lc(p.email));
        return { email: p.email, name: t?.name || p.name, officeId: p.officeId, photoUrl: t?.photoUrl || null, groupIds: groupIdsByEmail.get(p.email) || [] };
      }),
      groups: groups.filter((g) => usedGroups.has(g.id)),
      offices,
    };
  }

  /** Normalise input and compute dates/size. Throws ValidationError on bad input. */
  async _shape(person, input, { keepTypeId = null, forName = null } = {}) {
    const leaveType = await prisma.avLeaveType.findUnique({ where: { id: Number(input.leaveTypeId) } });
    if (!leaveType || !leaveType.isActive) throw new ValidationError('Pick a leave type');
    // 26 Nov 2026: a type switched off for every workspace of this person can't
    // be booked, through the API either. A waiting request keeps its own type.
    // Booked by an admin for someone else, it names whose workspace (Dec 2026).
    if (leaveType.id !== Number(keepTypeId) && !(await this.isTypeBookableFor(person.email, leaveType.id))) {
      throw new ValidationError(`${leaveType.name} isn't available in ${forName ? `${forName}'s` : 'your'} workspace`);
    }
    const startDate = toDay(input.startDate);
    const endDate = toDay(input.endDate || input.startDate);
    if (!startDate || !endDate) throw new ValidationError('Pick the dates');
    if (endDate < startDate) throw new ValidationError('The end date is before the start date');
    if (daysSpan(startDate, endDate) > 366) throw new ValidationError('A request can cover at most a year');
    let dayPart = ['full', 'am', 'pm', 'hours'].includes(input.dayPart) ? input.dayPart : 'full';
    if (leaveType.unit === 'hour') dayPart = 'hours';
    if ((dayPart === 'am' || dayPart === 'pm') && !leaveType.allowHalfDays) throw new ValidationError(`${leaveType.name} can't be booked as a half day`);
    let startMinute = null;
    let endMinute = null;
    if (dayPart === 'hours') {
      startMinute = Number(input.startMinute);
      endMinute = Number(input.endMinute);
      if (!(startMinute >= 0 && endMinute <= 24 * 60 && endMinute > startMinute)) throw new ValidationError('Pick a start and end time');
    }
    if (leaveType.requiresNote && !String(input.note || '').trim()) throw new ValidationError(`${leaveType.name} needs a note`);
    const isHoliday = holidayMatcher(await this._holidays());
    const dates = workingDates({ startDate, endDate, workdays: person.workdays, isHoliday });
    if (dates.length === 0) throw new ValidationError('Those dates have no working days (weekends and holidays are skipped)');
    const size = requestSize({ dates, dayPart, startMinute, endMinute, dailyHours: num(person.dailyHours) || 8 });
    return { leaveType, startDate, endDate, dayPart, startMinute, endMinute, dates, ...size, note: input.note ? String(input.note).slice(0, 2000) : null };
  }

  /** People (e-mails) in the capacity scope for this requester. */
  async _scopeEmails(scope, person, rule) {
    if (scope === 'company') return null; // everyone
    if (scope === 'group') {
      const groupIds = rule.scopeType === 'group' && rule.scopeRef
        ? [Number(rule.scopeRef)]
        : (await prisma.avApprovalGroupMember.findMany({ where: { email: person.email }, select: { groupId: true } })).map((g) => g.groupId);
      if (!groupIds.length) return [];
      const rows = await prisma.avApprovalGroupMember.findMany({ where: { groupId: { in: groupIds } }, select: { email: true } });
      return [...new Set(rows.map((r) => r.email))];
    }
    const officeId = rule.scopeType === 'office' && rule.scopeRef ? Number(rule.scopeRef) : person.officeId;
    if (!officeId) return [];
    const rows = await prisma.avPerson.findMany({ where: { officeId, isActive: true }, select: { email: true } });
    return rows.map((r) => r.email);
  }

  async _capacityWindows(rule, person, shaped, excludeRequestId = null) {
    const c = rule.condition || {};
    const types = Array.isArray(rule.leaveTypeIds) && rule.leaveTypeIds.length ? rule.leaveTypeIds.map(Number) : [shaped.leaveType.id];
    const emails = await this._scopeEmails(c.scope || 'office', person, rule);
    if (Array.isArray(emails) && emails.length === 0) return [];
    const byWeek = c.window !== 'day';
    const from = byWeek ? toDay(weekKey(shaped.startDate)) : shaped.startDate;
    const to = byWeek ? addDays(toDay(weekKey(shaped.endDate)), 6) : shaped.endDate;
    const others = await prisma.avRequest.findMany({
      where: {
        status: { in: ACTIVE },
        leaveTypeId: { in: types },
        startDate: { lte: to },
        endDate: { gte: from },
        email: { not: person.email, ...(emails ? { in: emails } : {}) },
        ...(excludeRequestId ? { id: { not: excludeRequestId } } : {}),
      },
      select: { email: true, startDate: true, endDate: true, decision: true },
      take: 5000,
    });
    const windows = new Map();
    const myWindows = [...new Set(shaped.dates.map((d) => (byWeek ? weekKey(d) : d)))];
    for (const w of myWindows) windows.set(w, new Set());
    // A one-time exception (Dec 2026) never takes one of the office's places.
    for (const o of others.filter(notException)) {
      for (let d = toDay(o.startDate); d <= toDay(o.endDate); d = addDays(d, 1)) {
        const w = byWeek ? weekKey(d) : dayKey(d);
        if (windows.has(w)) windows.get(w).add(o.email);
      }
    }
    return [...windows.entries()].map(([window, set]) => ({ window, others: set.size }));
  }

  /**
   * The person's own booked days (approved + pending) of the rule's types per
   * day|week window this request touches, and what this request adds there.
   */
  async _ownUsage(rule, person, shaped, excludeRequestId = null) {
    const c = rule.condition || {};
    const types = Array.isArray(rule.leaveTypeIds) && rule.leaveTypeIds.length ? rule.leaveTypeIds.map(Number) : [shaped.leaveType.id];
    if (!types.includes(shaped.leaveType.id)) return [];
    const byWeek = c.window !== 'day';
    const keyOf = (d) => (byWeek ? weekKey(d) : dayKey(d));
    const perDay = shaped.dayPart === 'am' || shaped.dayPart === 'pm' ? 0.5 : shaped.dates.length ? shaped.days / shaped.dates.length : 1;
    const windows = new Map();
    for (const d of shaped.dates) {
      const k = keyOf(d);
      const w = windows.get(k) || { window: k, used: 0, adding: 0 };
      w.adding = Math.round((w.adding + perDay) * 100) / 100;
      windows.set(k, w);
    }
    const from = byWeek ? toDay(weekKey(shaped.startDate)) : shaped.startDate;
    const to = byWeek ? addDays(toDay(weekKey(shaped.endDate)), 6) : shaped.endDate;
    const mine = await prisma.avRequest.findMany({
      where: {
        email: person.email, status: { in: ACTIVE }, leaveTypeId: { in: types }, startDate: { lte: to }, endDate: { gte: from },
        ...(excludeRequestId ? { id: { not: excludeRequestId } } : {}),
      },
      select: { startDate: true, endDate: true, dayPart: true, days: true, decision: true },
      take: 500,
    });
    // A one-time exception does not use up the person's own allowance either,
    // so their later ordinary bookings are judged as if it were not there.
    const counted = mine.filter(notException);
    if (counted.length) {
      const isHoliday = holidayMatcher(await this._holidays());
      for (const r of counted) {
        const dates = workingDates({ startDate: r.startDate, endDate: r.endDate, workdays: person.workdays, isHoliday });
        const each = r.dayPart === 'am' || r.dayPart === 'pm' ? 0.5 : dates.length ? num(r.days) / dates.length : 1;
        for (const d of dates) {
          const w = windows.get(keyOf(d));
          if (w) w.used = Math.round((w.used + each) * 100) / 100;
        }
      }
    }
    return [...windows.values()];
  }

  async _decideFor(person, shaped, { excludeRequestId = null, today = new Date() } = {}) {
    const [rules, groups, settings] = await Promise.all([
      prisma.avRule.findMany({ where: { isActive: true } }),
      this._groupsOf(person.email),
      this.getSettings(),
    ]);
    const groupIds = groups.map((g) => g.id);
    const groupAutoApprove = groups.some((g) => {
      const ids = Array.isArray(g.autoApproveTypeIds) ? g.autoApproveTypeIds : [];
      return ids.includes('*') || ids.map(Number).includes(shaped.leaveType.id);
    });
    let remaining = null;
    if (shaped.leaveType.tracksBalance) {
      const year = leaveYearOf(shaped.startDate, settings.yearStartMonth);
      const b = await this._balanceFor(person, shaped.leaveType, year, settings, { excludeRequestId });
      remaining = b.remaining;
    }
    const capacityCache = new Map();
    const usageCache = new Map();
    for (const rule of rules) {
      if (rule.condition?.kind === 'capacity') {
        capacityCache.set(rule.id, await this._capacityWindows(rule, person, shaped, excludeRequestId));
      }
      if (rule.condition?.kind === 'per_person') {
        usageCache.set(rule.id, await this._ownUsage(rule, person, shaped, excludeRequestId));
      }
    }
    const ctx = {
      today: toDay(today), startDate: shaped.startDate, endDate: shaped.endDate, dates: shaped.dates, days: shaped.days,
      person,
      capacity: (rule) => capacityCache.get(rule.id) || [],
      ownUsage: (rule) => usageCache.get(rule.id) || [],
      remaining,
    };
    const verdict = decide({ rules, leaveType: shaped.leaveType, person, groupIds, groupAutoApprove, ctx });
    if (!shaped.leaveType.allowPastDated && toDay(shaped.startDate) < toDay(today) && verdict.outcome !== 'refused') {
      return { ...verdict, outcome: 'pending', reason: 'It starts in the past, so an approver has to confirm it.' };
    }
    return { ...verdict, remaining };
  }

  async preview(user, input, { workspaceId = null } = {}) {
    let person = await this.ensurePerson(user);
    // Changing a waiting request (Nov 2026): the dry run leaves that request
    // out of balances and per-week counts, so it is not counted twice.
    let excludeRequestId = null;
    let keepTypeId = null;
    if (input?.requestId) {
      const existing = await this._editableRequest(input.requestId, user);
      excludeRequestId = existing.id;
      keepTypeId = existing.leaveTypeId;
      if (lc(existing.email) !== lc(person.email)) person = await this.ensurePerson({ email: existing.email });
    } else if (input?.onBehalfOf && lc(input.onBehalfOf) !== lc(user.email)) {
      // Dec 2026: an admin booking for someone sees that person's check.
      person = await this._personToBookFor(user, input.onBehalfOf);
    }
    const shaped = await this._shape(person, input, { keepTypeId, forName: this._otherName(user, person) });
    if (!input?.requestId && wantsException(input)) {
      await this._assertExceptionAllowed(user, person, { workspaceId });
      // No rule runs, but the days still come off a tracked balance: say what is left.
      let remaining = null;
      if (shaped.leaveType.tracksBalance) {
        const settings = await this.getSettings();
        const b = await this._balanceFor(person, shaped.leaveType, leaveYearOf(shaped.startDate, settings.yearStartMonth), settings);
        remaining = b.remaining;
      }
      return {
        outcome: 'exception', reason: null, fired: [], warnings: [],
        days: shaped.days, hours: shaped.hours, dates: shaped.dates, remaining,
      };
    }
    const verdict = await this._decideFor(person, shaped, { excludeRequestId });
    return {
      outcome: verdict.outcome, reason: verdict.reason, fired: verdict.fired, warnings: verdict.warnings,
      days: shaped.days, hours: shaped.hours, dates: shaped.dates, remaining: verdict.remaining,
    };
  }

  /** The person an admin books for: admins only, and only people they manage. */
  async _personToBookFor(user, email) {
    await this.assertAdmin(user);
    if (!(await this.canManagePerson(user, email))) throw new AuthorizationError('You can book for people in the workspaces you administer', 'availability_not_your_team');
    return this.ensurePerson({ email });
  }

  /** The person's name when someone else is booking for them (for "isn't available in Lee Park's workspace"). */
  _otherName(user, person) {
    return lc(person?.email) !== lc(user?.email) ? (person?.name || person?.email || null) : null;
  }

  /**
   * A one-time exception (Dec 2026) is an admin's call about someone else:
   * never on your own booking (that would be approving yourself), and only by
   * an admin of the workspace on screen for a person on its active roster
   * (review, Dec 2026: not just anyone canManagePerson would allow).
   */
  async _assertExceptionAllowed(user, person, { workspaceId = null } = {}) {
    if (lc(person?.email) === lc(user?.email)) {
      throw new AuthorizationError('A one-time exception is only for time an admin books for someone else', 'availability_exception_on_behalf');
    }
    const ws = Number(workspaceId);
    const admin = Number.isInteger(ws) && ws > 0 && await this.canAdministerWorkspace(user, ws);
    if (!admin || !(await this.rosterFor(user, ws)).has(lc(person?.email))) {
      throw new AuthorizationError('A one-time exception is for the people of a workspace you administer, booked from that workspace', 'availability_exception_roster');
    }
  }

  async submit(user, input, { onBehalfOf = null, workspaceId = null } = {}) {
    const self = await this.ensurePerson(user);
    let person = self;
    if (onBehalfOf && lc(onBehalfOf) !== lc(user.email)) {
      person = await this._personToBookFor(user, onBehalfOf);
    }
    const onBehalf = lc(person.email) !== lc(user.email);
    // Outlook events and automatic replies are the person's own choices (review, Dec 2026).
    if (onBehalf) input = { ...input, wantsOutlookEvent: false, wantsAutoReply: false };
    const exception = wantsException(input);
    let exceptionReason = null;
    if (exception) {
      await this._assertExceptionAllowed(user, person, { workspaceId });
      exceptionReason = String(input.exception?.reason ?? '').trim();
      if (exceptionReason.length < 3) throw new ValidationError('Say why this is a one-time exception (at least 3 characters)');
      if (exceptionReason.length > 500) throw new ValidationError('Keep the exception reason to 500 characters');
    }
    const shaped = await this._shape(person, input, { forName: this._otherName(user, person) });
    // QA 12-21 #5: a site visit's travel time rides with its place.
    const site = {
      ...(await this._siteFields(shaped.leaveType, input, { required: true })),
      ...travelFieldsFor({ leaveType: shaped.leaveType, input: { ...input, startDate: shaped.startDate, endDate: shaped.endDate } }),
    };
    const overlap = await prisma.avRequest.findFirst({
      where: { email: person.email, status: { in: ACTIVE }, startDate: { lte: shaped.endDate }, endDate: { gte: shaped.startDate }, leaveTypeId: shaped.leaveType.id },
      select: { id: true },
    });
    if (overlap) {
      throw new ValidationError(onBehalf
        ? `${person.name || person.email} already has a request of this type on those dates — change or cancel that one`
        : 'You already have a request of this type on those dates — change or cancel that one');
    }
    if (exception) return this._submitException(user, person, shaped, site, input, exceptionReason, { byName: self?.name || user.name || null });
    const verdict = await this._decideFor(person, shaped);
    if (verdict.outcome === 'refused') {
      const err = new ValidationError(verdict.reason);
      err.details = { fired: verdict.fired };
      throw err;
    }
    const settings = await this.getSettings();
    const approvers = verdict.outcome === 'pending' ? await this.approversFor(person.email) : [];
    const status = verdict.outcome === 'approved' ? 'approved' : 'pending';
    const now = new Date();
    const request = await prisma.avRequest.create({
      data: {
        email: person.email,
        leaveTypeId: shaped.leaveType.id,
        startDate: shaped.startDate,
        endDate: shaped.endDate,
        dayPart: shaped.dayPart,
        startMinute: shaped.startMinute,
        endMinute: shaped.endMinute,
        days: shaped.days,
        hours: shaped.hours,
        note: shaped.note,
        ...(isSiteVisitType(shaped.leaveType) ? site : {}),
        status,
        decision: { outcome: verdict.outcome, reason: verdict.reason, fired: verdict.fired, approvers },
        decidedBy: status === 'approved' ? 'rules' : null,
        decidedAt: status === 'approved' ? now : null,
        wantsOutlookEvent: Boolean(settings.outlookEventsEnabled && input.wantsOutlookEvent),
        wantsAutoReply: Boolean(settings.autoRepliesEnabled && input.wantsAutoReply),
        createdBy: lc(user.email),
        events: {
          create: [
            { kind: 'created', actor: lc(user.email), details: { days: shaped.days, hours: shaped.hours } },
            { kind: status === 'approved' ? 'auto_approved' : 'sent_for_approval', actor: 'rules', details: { reason: verdict.reason, fired: verdict.fired, approvers } },
          ],
        },
      },
    });
    if (status === 'approved') {
      await this.project(request).catch((err) => logger.warn(`Availability: projection failed for request ${request.id}: ${err.message}`));
      vtWriteBack.pushApproved(request.id); // never throws; not awaited so booking stays quick
    } else this._notifyApprovers(request, shaped.leaveType, person, approvers).catch((err) => logger.warn(`Availability: approver notice failed for request ${request.id}: ${err.message}`));
    this._teamsSubmitted(request, shaped.leaveType, person, user, approvers).catch(() => {});
    logger.info(`Availability: request ${request.id} by ${person.email} (${shaped.leaveType.name}, ${shaped.days} day(s)) → ${status}`);
    return this.getRequest(request.id, user);
  }

  /**
   * One-time exception (owner request, Dec 2026): an admin books for someone
   * the rules would refuse or send for approval (a fixed holiday stretch of
   * WFH, say). No rule runs; it is approved at once in the admin's name, and
   * it is left out of every capacity and per-person count (`notException`),
   * so the office's places stay free for everyone else. Everywhere else
   * (calendar, Overview, dashboard rows, Vacation Tracker) it is an ordinary
   * approved booking. Changing it means cancel and book again, as for any
   * approved request.
   */
  async _submitException(user, person, shaped, site, input, reason, { byName = null } = {}) {
    const settings = await this.getSettings();
    const admin = lc(user.email);
    const request = await prisma.avRequest.create({
      data: {
        email: person.email,
        leaveTypeId: shaped.leaveType.id,
        startDate: shaped.startDate,
        endDate: shaped.endDate,
        dayPart: shaped.dayPart,
        startMinute: shaped.startMinute,
        endMinute: shaped.endMinute,
        days: shaped.days,
        hours: shaped.hours,
        note: shaped.note,
        ...(isSiteVisitType(shaped.leaveType) ? site : {}),
        status: 'approved',
        // byName: the admin's name as the people list had it then, for "approved by …" where no directory is at hand.
        decision: { outcome: 'exception', reason, fired: [], exception: true, by: admin, byName: byName || null, approvers: [] },
        decidedBy: admin,
        decidedAt: new Date(),
        wantsOutlookEvent: Boolean(settings.outlookEventsEnabled && input.wantsOutlookEvent),
        wantsAutoReply: Boolean(settings.autoRepliesEnabled && input.wantsAutoReply),
        createdBy: admin,
        events: {
          create: [
            { kind: 'created', actor: admin, details: { days: shaped.days, hours: shaped.hours } },
            { kind: 'exception_approved', actor: admin, details: { reason } },
          ],
        },
      },
    });
    await this.project(request).catch((err) => logger.warn(`Availability: projection failed for request ${request.id}: ${err.message}`));
    vtWriteBack.pushApproved(request.id); // never throws; not awaited so booking stays quick
    this._teamsSubmitted(request, shaped.leaveType, person, user, []).catch(() => {});
    logger.info(`Availability: request ${request.id} for ${person.email} (${shaped.leaveType.name}, ${shaped.days} day(s)) → approved as a one-time exception by ${admin}`);
    return this.getRequest(request.id, user);
  }

  async getRequest(id, user) {
    const r = await prisma.avRequest.findUnique({ where: { id: Number(id) }, include: { events: { orderBy: { createdAt: 'asc' } }, siteOffice: SITE_OFFICE } });
    if (!r) throw new NotFoundError('Request not found');
    const mine = lc(r.email) === lc(user?.email);
    if (!mine && !(await this.canDecide(user, r)) && !(await this.canManagePerson(user, r.email))) throw new NotFoundError('Request not found');
    return serializeRequest(r);
  }

  async decideRequest(id, action, user, note = null) {
    const r = await prisma.avRequest.findUnique({ where: { id: Number(id) } });
    if (!r) throw new NotFoundError('Request not found');
    if (r.status !== 'pending') throw new ValidationError(`This request is already ${r.status}`);
    if (!(await this.canDecide(user, r))) throw new AuthorizationError('You are not an approver for this person', 'availability_not_approver');
    if (!['approve', 'deny'].includes(action)) throw new ValidationError('Approve or deny');
    if (action === 'deny' && !String(note || '').trim()) throw new ValidationError('Add a short reason when denying');
    const status = action === 'approve' ? 'approved' : 'denied';
    const updated = await prisma.avRequest.update({
      where: { id: r.id },
      data: {
        status,
        decidedBy: lc(user.email),
        decidedAt: new Date(),
        decisionNote: note ? String(note).slice(0, 2000) : null,
        events: { create: { kind: status, actor: lc(user.email), details: note ? { note } : null } },
      },
    });
    if (status === 'approved') {
      await this.project(updated).catch((err) => logger.warn(`Availability: projection failed for request ${r.id}: ${err.message}`));
      vtWriteBack.pushApproved(updated.id); // never throws
    }
    this._notifyRequester(updated, user).catch((err) => logger.warn(`Availability: requester notice failed for request ${r.id}: ${err.message}`));
    this._teamsDecided(updated, user).catch(() => {});
    logger.info(`Availability: request ${r.id} ${status} by ${lc(user.email)}`);
    return this.getRequest(r.id, user);
  }

  async cancelRequest(id, user, reason = null) {
    const r = await prisma.avRequest.findUnique({ where: { id: Number(id) } });
    if (!r) throw new NotFoundError('Request not found');
    const mine = lc(r.email) === lc(user.email);
    if (!mine && !(await this.canDecide(user, r)) && !(await this.canManagePerson(user, r.email))) throw new AuthorizationError('You can only cancel your own requests', 'availability_not_owner');
    if (!ACTIVE.includes(r.status)) throw new ValidationError(`This request is already ${r.status}`);
    // QA 11-09 #2: leave imported from Vacation Tracker can be cancelled here
    // too (it used to say "cancel it there"), while it has not ended yet.
    const fromVt = r.source === 'vacation_tracker';
    // QA 11-16: leave from the shared calendar too; the cancel sticks (the
    // import never brings it back, the calendar sync drops its dashboard rows).
    const fromCal = r.source === CAL_SOURCE;
    if ((fromVt || fromCal) && dayKey(r.endDate) < pacificTodayKey()) throw new ValidationError('This time away is already over, so it can no longer be cancelled');
    const details = (fromVt || fromCal) ? { ...(reason ? { reason } : {}), cancelledIn: 'ticket_pulse' } : (reason ? { reason } : null);
    const updated = await prisma.avRequest.update({
      where: { id: r.id },
      data: { status: 'cancelled', events: { create: { kind: 'cancelled', actor: lc(user.email), details } } },
    });
    await this.unproject(updated).catch((err) => logger.warn(`Availability: unprojection failed for request ${r.id}: ${err.message}`));
    let vacationTracker = null;
    if (fromVt) vacationTracker = await this._cancelImportedLeave(updated, reason);
    else if (r.status === 'approved' && !fromCal) vtWriteBack.pushCancelled(updated.id, reason); // never throws
    if (!mine) {
      this._notifyRequester(updated, user).catch(() => {});
      this._teamsDecided(updated, user).catch(() => {});
    }
    const out = await this.getRequest(r.id, user);
    return vacationTracker ? { ...out, vacationTracker } : out;
  }

  /**
   * An imported leave cancelled in Ticket Pulse (QA 11-09 #2), the same end
   * state as a cancel that comes from Vacation Tracker: the leave sync's
   * dashboard rows go (the request's own were removed by unproject), and the
   * cancel is written to Vacation Tracker when the write-back can do it. The
   * import and the leave sync then leave it cancelled whatever Vacation
   * Tracker still says (vtWriteBack.cancelledHereExternalIds).
   */
  async _cancelImportedLeave(request, reason = null) {
    const leaveId = isVtExternalId(request.externalId) ? request.externalId.slice(3) : null;
    if (leaveId) {
      await Promise.resolve()
        // Today on only: the past days of a leave already under way stay as history.
        .then(() => prisma.technicianLeave.deleteMany({ where: { vtLeaveId: leaveId, leaveDate: { gte: toDay(pacificTodayKey()) } } }))
        .catch((err) => logger.warn(`Availability: could not clear Vacation Tracker rows for request ${request.id}: ${err.message}`));
    }
    // Retired (26 Nov 2026): a booking that came from there is a Vacation Pulse
    // booking now; there is nothing left to tell Vacation Tracker.
    if (await isVacationTrackerRetired()) return null;
    const res = leaveId ? await vtWriteBack.pushCancelled(request.id, reason) : { skipped: 'not_applicable' };
    if (res?.ok) return { updated: true, message: 'Cancelled in Ticket Pulse and in Vacation Tracker.' };
    logger.info(`Availability: imported request ${request.id} cancelled in Ticket Pulse only (${res?.skipped || res?.failed || 'not written'})`);
    return { updated: false, message: 'Cancelled in Ticket Pulse. Cancel it in Vacation Tracker too.' };
  }

  /**
   * A request its owner may still change: waiting for approval, booked in
   * Ticket Pulse, and theirs (or booked by an admin who manages them).
   */
  async _editableRequest(id, user) {
    const r = await prisma.avRequest.findUnique({ where: { id: Number(id) } });
    if (!r) throw new NotFoundError('Request not found');
    const mine = lc(r.email) === lc(user.email);
    if (!mine && !(await this.canManagePerson(user, r.email))) throw new AuthorizationError('You can only change your own requests', 'availability_not_owner');
    if (r.status !== 'pending') {
      throw new ValidationError(r.status === 'approved'
        ? 'This request is already approved. Cancel it and book again to change it.'
        : `This request is already ${r.status}`);
    }
    // Once Vacation Tracker is retired its bookings are changed here like any other.
    if (r.source === 'vacation_tracker' && !(await isVacationTrackerRetired())) throw new ValidationError('This came from Vacation Tracker. Change it there, or cancel it here and book again.');
    if (r.source === CAL_SOURCE) throw new ValidationError('This came from the shared calendar. Change it there, or cancel it here and book again.');
    return r;
  }

  /**
   * Change a request that is still waiting (Vahid, 9 Nov 2026: Gaby asked for
   * Thu + Fri, then wanted only Fri, and had to cancel and book again). The
   * rules run again on the new dates, exactly as for a new booking: it can
   * now be approved automatically, still wait, or be refused, in which case
   * nothing changes. Approvers are told what changed.
   */
  async updateRequest(id, user, input) {
    const r = await this._editableRequest(id, user);
    const person = await this.ensurePerson(lc(r.email) === lc(user.email) ? user : { email: r.email });
    const shaped = await this._shape(person, input, { keepTypeId: r.leaveTypeId });
    // "Which office?" is asked again only when the type or the dates change;
    // a note-only change of an older site visit without one stays valid.
    const site = {
      ...(await this._siteFields(shaped.leaveType, input, {
        existing: r,
        required: editTouchesTypeOrDates(r, { leaveTypeId: shaped.leaveType.id, startDate: shaped.startDate, endDate: shaped.endDate }),
      })),
      // QA 12-21 #5: travel fields left out of a change keep what the booking had; null clears a leg.
      ...travelFieldsFor({ leaveType: shaped.leaveType, input: { ...input, startDate: shaped.startDate, endDate: shaped.endDate }, existing: r }),
    };
    const overlap = await prisma.avRequest.findFirst({
      where: {
        email: person.email, status: { in: ACTIVE }, startDate: { lte: shaped.endDate }, endDate: { gte: shaped.startDate },
        leaveTypeId: shaped.leaveType.id, id: { not: r.id },
      },
      select: { id: true },
    });
    if (overlap) throw new ValidationError('You already have another request of this type on those dates');
    const verdict = await this._decideFor(person, shaped, { excludeRequestId: r.id });
    if (verdict.outcome === 'refused') {
      const err = new ValidationError(verdict.reason);
      err.details = { fired: verdict.fired };
      throw err;
    }
    const before = {
      leaveTypeId: r.leaveTypeId, startDate: dayKey(r.startDate), endDate: dayKey(r.endDate), dayPart: r.dayPart,
      startMinute: r.startMinute, endMinute: r.endMinute, days: num(r.days), hours: num(r.hours), note: r.note,
      siteOfficeId: r.siteOfficeId ?? null, siteLocation: r.siteLocation ?? null,
      travelOutStartMinute: r.travelOutStartMinute ?? null, travelOutMinutes: r.travelOutMinutes ?? null,
      travelBackStartMinute: r.travelBackStartMinute ?? null, travelBackMinutes: r.travelBackMinutes ?? null,
    };
    const after = {
      leaveTypeId: shaped.leaveType.id, startDate: dayKey(shaped.startDate), endDate: dayKey(shaped.endDate), dayPart: shaped.dayPart,
      startMinute: shaped.startMinute, endMinute: shaped.endMinute, days: shaped.days, hours: shaped.hours, note: shaped.note,
      siteOfficeId: site.siteOfficeId, siteLocation: site.siteLocation,
      travelOutStartMinute: site.travelOutStartMinute, travelOutMinutes: site.travelOutMinutes,
      travelBackStartMinute: site.travelBackStartMinute, travelBackMinutes: site.travelBackMinutes,
    };
    const changed = Object.keys(after).filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    if (!changed.length) return this.getRequest(r.id, user);

    const settings = await this.getSettings();
    const approvers = verdict.outcome === 'pending' ? await this.approversFor(person.email) : [];
    const status = verdict.outcome === 'approved' ? 'approved' : 'pending';
    const now = new Date();
    // Only while still waiting: an approver who decided a moment ago wins.
    const res = await prisma.avRequest.updateMany({
      where: { id: r.id, status: 'pending' },
      data: {
        leaveTypeId: shaped.leaveType.id,
        startDate: shaped.startDate,
        endDate: shaped.endDate,
        dayPart: shaped.dayPart,
        startMinute: shaped.startMinute,
        endMinute: shaped.endMinute,
        days: shaped.days,
        hours: shaped.hours,
        note: shaped.note,
        ...(isSiteVisitType(shaped.leaveType) || r.siteOfficeId || r.siteLocation ? site : {}),
        status,
        decision: { outcome: verdict.outcome, reason: verdict.reason, fired: verdict.fired, approvers },
        decidedBy: status === 'approved' ? 'rules' : null,
        decidedAt: status === 'approved' ? now : null,
        ...(input.wantsOutlookEvent !== undefined ? { wantsOutlookEvent: Boolean(settings.outlookEventsEnabled && input.wantsOutlookEvent) } : {}),
        ...(input.wantsAutoReply !== undefined ? { wantsAutoReply: Boolean(settings.autoRepliesEnabled && input.wantsAutoReply) } : {}),
      },
    });
    if (!res.count) throw new ValidationError('This request was just decided, so it can no longer be changed');
    await prisma.avRequestEvent.createMany({
      data: [
        { requestId: r.id, kind: 'edited', actor: lc(user.email), details: { before, after, changed } },
        { requestId: r.id, kind: status === 'approved' ? 'auto_approved' : 'sent_for_approval', actor: 'rules', details: { reason: verdict.reason, fired: verdict.fired, approvers } },
      ],
    });
    const updated = await prisma.avRequest.findUnique({ where: { id: r.id } });
    if (status === 'approved') {
      await this.project(updated).catch((err) => logger.warn(`Availability: projection failed for request ${r.id}: ${err.message}`));
      vtWriteBack.pushApproved(updated.id); // never throws
    } else {
      const beforeType = before.leaveTypeId === shaped.leaveType.id ? shaped.leaveType : await prisma.avLeaveType.findUnique({ where: { id: before.leaveTypeId } });
      const was = `${describeRange(before)}${beforeType && beforeType.id !== shaped.leaveType.id ? ` (${beforeType.name})` : ''}`;
      this._notifyApprovers(updated, shaped.leaveType, person, approvers, { was }).catch((err) => logger.warn(`Availability: approver notice failed for changed request ${r.id}: ${err.message}`));
    }
    const editCount = await prisma.avRequestEvent.count({ where: { requestId: r.id, kind: 'edited' } }).catch(() => 1);
    this._teamsSubmitted(updated, shaped.leaveType, person, user, approvers, { changedTag: `changed${editCount}` }).catch(() => {});
    logger.info(`Availability: request ${r.id} changed by ${lc(user.email)} (${changed.join(', ')}) → ${status}`);
    return this.getRequest(r.id, user);
  }

  /** How many requests wait for this person's decision (the nav badge). */
  async pendingCountFor(user) {
    const pending = await this.listPendingFor(user);
    return pending.filter((r) => r.mine !== false).length;
  }

  /** Is Vacation Tracker still syncing for a workspace this person works in? */
  async _vtSyncOnFor(email) {
    const techs = await prisma.technician.findMany({ where: { email: { equals: email, mode: 'insensitive' } }, select: { workspaceId: true }, take: 20 });
    const ws = [...new Set(techs.map((t) => t.workspaceId))];
    if (!ws.length) return false;
    const on = await prisma.vacationTrackerConfig.count({ where: { workspaceId: { in: ws }, syncEnabled: true } });
    return on > 0;
  }

  async listMine(user, { year = null } = {}) {
    const person = await this.ensurePerson(user);
    const settings = await this.getSettings();
    const y = year || leaveYearOf(new Date(), settings.yearStartMonth);
    const { start, end } = leaveYearRange(y, settings.yearStartMonth);
    const rows = await prisma.avRequest.findMany({
      where: { email: person.email, startDate: { lte: addDays(end, 366) }, endDate: { gte: start } },
      include: { siteOffice: SITE_OFFICE },
      orderBy: { startDate: 'desc' },
      take: 500,
    });
    // A waiting request says who it waits for (names, not addresses).
    const waitingEmails = [...new Set(rows.filter((r) => r.status === 'pending').flatMap((r) => (Array.isArray(r.decision?.approvers) ? r.decision.approvers : [])).map(lc))];
    const names = waitingEmails.length
      ? new Map((await prisma.avPerson.findMany({ where: { email: { in: waitingEmails } }, select: { email: true, name: true } }).catch(() => [])).map((p) => [lc(p.email), p.name]))
      : new Map();
    // QA 11-09 #2: an imported leave cancelled here that Vacation Tracker could
    // not be told about says so on its row.
    // Retired (26 Nov 2026): bookings made in Vacation Tracker are ordinary
    // Vacation Pulse bookings now, and nothing is "still there" to cancel.
    const vtRetired = rows.some((r) => r.source === 'vacation_tracker') ? await isVacationTrackerRetired() : false;
    const cancelledVt = vtRetired ? [] : rows.filter((r) => r.source === 'vacation_tracker' && r.status === 'cancelled').map((r) => r.id);
    const vtEvents = cancelledVt.length
      ? await Promise.resolve()
        .then(() => prisma.avRequestEvent.findMany({ where: { requestId: { in: cancelledVt }, kind: { in: ['cancelled', 'vt_cancelled'] } }, select: { id: true, requestId: true, kind: true, details: true } }))
        .catch(() => [])
      : [];
    return rows.map((r) => {
      const out = serializeRequest(r);
      if (r.status === 'pending') {
        out.waitingOn = (Array.isArray(r.decision?.approvers) ? r.decision.approvers : []).map((e) => ({ email: lc(e), name: names.get(lc(e)) || null }));
        out.editable = (r.source !== 'vacation_tracker' || vtRetired) && r.source !== CAL_SOURCE;
      }
      if (vtRetired && r.source === 'vacation_tracker') out.vtRetired = true;
      if (cancelledVt.includes(r.id)) {
        const mineEv = (vtEvents || []).filter((e) => e.requestId === r.id);
        out.stillInVacationTracker = cancelledInTicketPulse(mineEv) && !mineEv.some((e) => e.kind === 'vt_cancelled');
      }
      return out;
    });
  }

  /**
   * Request history for admins (QA 10-21 #1): every request of the people in
   * the workspace on screen (or one person), any status, newest first, with
   * how it reached Vacation Tracker and its event trail. Filters: person,
   * status, leave type and a date window the request overlaps.
   */
  async requestHistory(user, { email = null, status = null, leaveTypeId = null, from = null, to = null, workspaceId = null, limit = 200 } = {}) {
    await this.assertAdmin(user);
    // Review, Dec 2026: other people's requests (exception reasons among them)
    // only where the viewer administers that workspace, manages the person, or
    // is their approver. Being a member of the workspace on screen is not enough.
    const viewer = lc(user.email);
    const isApprover = async (e) => (await this.approversFor(e)).includes(viewer);
    let emails;
    if (email) {
      const e = lc(email);
      if (e !== viewer && !(await this.canManagePerson(user, e)) && !(await isApprover(e))) {
        throw new AuthorizationError('You can look up people in the workspaces you administer', 'availability_not_your_team');
      }
      emails = [e];
    } else {
      emails = [...(await this.rosterFor(user, workspaceId))].map(lc);
      if (!(await this.canAdministerWorkspace(user, workspaceId))) {
        const mine = [];
        for (const e of emails) if (e === viewer || await isApprover(e)) mine.push(e);
        emails = mine;
      }
    }
    if (!emails.length) return { requests: [], truncated: false };
    const where = { email: { in: emails, mode: 'insensitive' } };
    if (status && ['approved', 'pending', 'denied', 'cancelled'].includes(status)) where.status = status;
    if (Number(leaveTypeId) > 0) where.leaveTypeId = Number(leaveTypeId);
    if (from) where.endDate = { gte: toDay(from) };
    if (to) where.startDate = { lte: toDay(to) };
    const take = Math.min(Math.max(Number(limit) || 200, 1), 500);
    const rows = await prisma.avRequest.findMany({
      where,
      include: { events: { orderBy: { createdAt: 'asc' }, take: 40 }, siteOffice: SITE_OFFICE },
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });
    const truncated = rows.length > take;
    const shown = rows.slice(0, take);
    const people = await prisma.avPerson.findMany({ where: { email: { in: [...new Set(shown.map((r) => r.email))] } }, select: { email: true, name: true } });
    const nameOf = new Map(people.map((p) => [lc(p.email), p.name]));
    const retired = shown.length ? await isVacationTrackerRetired() : false;
    return {
      requests: shown.map((r) => ({ ...serializeRequest(r), name: nameOf.get(lc(r.email)) || null, vacationTracker: vacationTrackerState(r, { retired }) })),
      truncated,
    };
  }

  /**
   * Pending requests this person may decide. `mine` marks the ones they are a
   * named approver for; a super admin also gets the rest (they can step in),
   * each with who it is waiting on and the person's team, so a request from
   * another team never looks like it belongs to the workspace on screen
   * (QA 10-13 #8).
   */
  async listPendingFor(user) {
    const stepIn = await this.isSuperAdmin(user);
    const rows = await prisma.avRequest.findMany({ where: { status: 'pending' }, include: { siteOffice: SITE_OFFICE }, orderBy: { startDate: 'asc' }, take: 500 });
    const out = [];
    for (const r of rows) {
      if (lc(r.email) === lc(user.email)) continue;
      const approvers = await this.approversFor(r.email);
      const mine = approvers.includes(lc(user.email));
      if (!mine && !stepIn) continue;
      out.push({ ...serializeRequest(r), mine, waitingOn: mine ? [] : approvers });
    }
    if (out.length) {
      const requesters = [...new Set(out.map((r) => r.email))];
      const everyone = [...new Set([...requesters, ...out.flatMap((r) => r.waitingOn)])];
      const [people, techs] = await Promise.all([
        prisma.avPerson.findMany({ where: { email: { in: everyone } }, select: { email: true, name: true } }),
        // The team is a label; a failed lookup must not hide the approvals.
        Promise.resolve().then(() => prisma.technician.findMany({ where: { isActive: true, email: { in: requesters, mode: 'insensitive' } }, select: { email: true, workspace: { select: { name: true } } }, take: 2000 })).catch(() => []),
      ]);
      const nameOf = new Map(people.map((p) => [p.email, p.name]));
      const teamsOf = new Map();
      for (const t of techs || []) {
        const e = lc(t.email);
        const name = t.workspace?.name;
        if (!name) continue;
        if (!teamsOf.has(e)) teamsOf.set(e, []);
        if (!teamsOf.get(e).includes(name)) teamsOf.get(e).push(name);
      }
      for (const r of out) {
        r.name = nameOf.get(r.email) || null; // approvers see a name, not just an e-mail
        r.teams = teamsOf.get(lc(r.email)) || [];
        r.waitingOn = r.waitingOn.map((e) => ({ email: e, name: nameOf.get(e) || null }));
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ balances

  async _balanceFor(person, leaveType, year, settings, { excludeRequestId = null } = {}) {
    const { start, end } = leaveYearRange(year, settings.yearStartMonth);
    // A per-person allowance (e.g. 3-5 weeks of vacation by seniority) replaces
    // the type's annual days and tenure tiers; pro-rating still applies.
    const own = person.entitlementOverrides && typeof person.entitlementOverrides === 'object'
      ? person.entitlementOverrides[String(leaveType.id)] : undefined;
    const policy = own !== undefined && own !== null && own !== '' && Number.isFinite(Number(own))
      ? { ...(leaveType.balancePolicy || {}), annualDays: Number(own), tenureTiers: [] }
      : leaveType.balancePolicy;
    const entitled = entitlementFor(policy, { startDate: person.startDate, year, yearStartMonth: settings.yearStartMonth });
    const [adj, reqs] = await Promise.all([
      prisma.avBalanceAdjustment.findMany({ where: { email: person.email, leaveTypeId: leaveType.id, year }, select: { days: true, kind: true } }),
      prisma.avRequest.findMany({
        where: { email: person.email, leaveTypeId: leaveType.id, status: { in: ACTIVE }, startDate: { gte: start, lte: end }, ...(excludeRequestId ? { id: { not: excludeRequestId } } : {}) },
        select: { days: true, status: true, startDate: true, endDate: true, dayPart: true, startMinute: true, endMinute: true, source: true },
      }),
    ]);
    const adjustments = adj.reduce((s, a) => s + num(a.days), 0);
    const today = toDay(new Date());
    let taken = 0;
    let scheduled = 0;
    let pending = 0;
    // 25 Nov 2026: days booked here and again in Vacation Tracker count once.
    const counted = collapseCalendarEntries((reqs || []).map((r) => ({ ...r, email: person.email, leaveTypeId: leaveType.id })));
    for (const r of counted) {
      if (r.status === 'pending') pending += num(r.days);
      else if (toDay(r.endDate) < today) taken += num(r.days);
      else scheduled += num(r.days);
    }
    const r2 = (x) => Math.round(x * 100) / 100;
    return {
      leaveTypeId: leaveType.id, name: leaveType.name, year,
      entitled: r2(entitled), adjustments: r2(adjustments), taken: r2(taken), scheduled: r2(scheduled), pending: r2(pending),
      remaining: r2(entitled + adjustments - taken - scheduled - pending),
    };
  }

  async balances(email, { year = null } = {}) {
    const person = await prisma.avPerson.findUnique({ where: { email: lc(email) } });
    if (!person) return [];
    const settings = await this.getSettings();
    const y = year || leaveYearOf(new Date(), settings.yearStartMonth);
    const types = await prisma.avLeaveType.findMany({ where: { isActive: true, tracksBalance: true }, orderBy: { sortOrder: 'asc' } });
    const out = [];
    for (const t of types) out.push(await this._balanceFor(person, t, y, settings));
    return out;
  }

  async balanceReport(user, { year = null, workspaceId = null } = {}) {
    await this.assertAdmin(user);
    // QA 10-05 #2: the workspace's own people, not the whole company.
    // QA 10-13 #8: and only for a workspace this person administers.
    if (!(await this._privilegedIn(user, workspaceId))) return [];
    const roster = await this.rosterFor(user, workspaceId);
    const people = (await this.listPeople()).filter((p) => roster.has(lc(p.email)));
    const out = [];
    for (const p of people) out.push({ email: p.email, name: p.name, balances: await this.balances(p.email, { year }) });
    return out;
  }

  async adjustBalance(input, actor) {
    await this.assertAdmin(actor);
    if (!(await this.canManagePerson(actor, input.email))) throw new AuthorizationError('You can adjust balances for people in the workspaces you administer', 'availability_not_your_team');
    const days = Number(input.days);
    if (!Number.isFinite(days) || days === 0) throw new ValidationError('Enter the number of days to add (or subtract)');
    if (!String(input.note || '').trim()) throw new ValidationError('Add a reason for the adjustment');
    const kind = ['adjustment', 'carryover', 'import'].includes(input.kind) ? input.kind : 'adjustment';
    return prisma.avBalanceAdjustment.create({
      data: { email: lc(input.email), leaveTypeId: Number(input.leaveTypeId), year: Number(input.year), kind, days, note: String(input.note).slice(0, 1000), actor: lc(actor.email) },
    });
  }

  // ------------------------------------------------------------------ calendar

  /** Team calendar: people + their approved/pending entries in [from, to], redacted by visibility. */
  async calendar(user, { from, to, officeId = null, groupId = null, workspaceId = null }) {
    const start = toDay(from);
    const end = toDay(to);
    if (!start || !end || end < start) throw new ValidationError('Pick a date range');
    if (daysSpan(start, end) > 93) throw new ValidationError('Show at most three months at a time');
    // QA 10-13 #8: waiting requests and private types show to the admins of
    // THIS workspace (and super admins), not to an admin of some other one.
    const admin = await this._privilegedIn(user, workspaceId);
    const roster = await this.rosterFor(user, workspaceId);
    let people = await prisma.avPerson.findMany({ where: { isActive: true, email: { in: [...roster] }, ...(officeId ? { officeId: Number(officeId) } : {}) }, orderBy: { name: 'asc' }, select: { email: true, name: true, officeId: true }, take: 2000 });
    if (groupId) {
      const members = new Set((await prisma.avApprovalGroupMember.findMany({ where: { groupId: Number(groupId) }, select: { email: true } })).map((m) => m.email));
      people = people.filter((p) => members.has(p.email));
    }
    const emails = people.map((p) => p.email);
    const [found, types] = await Promise.all([
      prisma.avRequest.findMany({
        where: { email: { in: emails }, status: { in: ACTIVE }, startDate: { lte: end }, endDate: { gte: start } },
        select: {
          id: true, email: true, leaveTypeId: true, startDate: true, endDate: true, dayPart: true, startMinute: true, endMinute: true, status: true, days: true, source: true,
          siteOfficeId: true, siteLocation: true, siteOffice: { select: { name: true } }, decision: true,
        },
        take: 10000,
      }),
      prisma.avLeaveType.findMany(),
    ]);
    // 25 Nov 2026: a visit booked both in Vacation Tracker and here shows once
    // (the imported copy goes when a booking of the same type covers it).
    const rows = collapseCalendarEntries(found || []);
    const typeById = new Map(types.map((t) => [t.id, t]));
    const approverOf = new Set();
    for (const r of rows) {
      if (!admin && lc(r.email) !== lc(user.email) && !approverOf.has(r.email) && (await this.approversFor(r.email)).includes(lc(user.email))) approverOf.add(r.email);
    }
    const entries = [];
    for (const r of rows) {
      const t = typeById.get(r.leaveTypeId);
      const privileged = admin || lc(r.email) === lc(user.email) || approverOf.has(r.email);
      if (!t) continue;
      // Waiting requests are for the people who decide them (Vahid, 5 Oct 2026).
      if (r.status === 'pending' && !privileged) continue;
      if (t.visibility === 'private' && !privileged) continue;
      const redact = t.visibility === 'away' && !privileged;
      entries.push({
        id: privileged ? r.id : null,
        email: r.email,
        startDate: dayKey(r.startDate),
        endDate: dayKey(r.endDate),
        dayPart: r.dayPart,
        startMinute: r.startMinute,
        endMinute: r.endMinute,
        status: r.status,
        leaveTypeId: redact ? null : t.id,
        label: redact ? 'Away' : t.name,
        // Where a site visit is ("Site visit · Toronto"), never on a redacted entry.
        place: redact || !isSiteVisitType(t) ? null : sitePlaceOf(r),
        color: redact ? 'slate' : t.color,
        availability: t.availability,
        source: r.source || 'app',
        // A one-time exception says so (who approved it, and why) to the people who may open it.
        ...(privileged && r.decision?.exception === true ? {
          exception: true,
          exceptionBy: r.decision.by || null,
          exceptionByName: r.decision.byName || null,
          exceptionReason: r.decision.reason || null,
        } : {}),
      });
    }
    const holidayNames = await this._holidayNames(start, end);
    const holidays = Object.keys(holidayNames);
    return { from: dayKey(start), to: dayKey(end), people, entries, holidays, holidayNames, canSeePending: admin || approverOf.size > 0 };
  }

  /** Who is out today (OFF / WFH / ONSITE) — for the dashboard strip and Teams digest. */
  async outToday(user, { date = new Date(), workspaceId = null } = {}) {
    const d = dayKey(date);
    const cal = await this.calendar(user, { from: d, to: d, workspaceId });
    return cal.entries;
  }

  // ------------------------------------------------------------------ projection into technician_leaves

  async _projectionTargets(request, { vtRetired = false } = {}) {
    // timezone: the person's own zone, in which they enter a site visit's travel (QA 12-21 review).
    const techs = await prisma.technician.findMany({ where: { email: { equals: request.email, mode: 'insensitive' } }, select: { id: true, workspaceId: true, timezone: true }, take: 20 });
    // QA 11-16: entries from the shared calendar are already on the dashboard
    // (the calendar sync's 'graph:' rows) wherever that sync is on.
    if (request.source === CAL_SOURCE) {
      const cal = await prisma.calendarLeaveSourceConfig.findMany({ where: { syncEnabled: true }, select: { workspaceId: true } });
      const synced = new Set(cal.map((c) => c.workspaceId));
      return techs.filter((t) => !synced.has(t.workspaceId));
    }
    // Retired (26 Nov 2026): no Vacation Tracker sync writes these days any
    // more, so a booking from there projects like any other.
    if (request.source !== 'vacation_tracker' || vtRetired) return techs;
    const vt = await prisma.vacationTrackerConfig.findMany({ where: { syncEnabled: true }, select: { workspaceId: true } });
    const synced = new Set(vt.map((v) => v.workspaceId));
    return techs.filter((t) => !synced.has(t.workspaceId));
  }

  async project(request) {
    if (request.status !== 'approved') return { written: 0 };
    const type = await prisma.avLeaveType.findUnique({ where: { id: request.leaveTypeId } });
    const category = AVAILABILITY_TO_CATEGORY[type?.availability];
    if (!category) return { written: 0 }; // NONE: doesn't affect availability
    const person = await prisma.avPerson.findUnique({ where: { email: request.email } });
    const isHoliday = holidayMatcher(await this._holidays());
    const dates = workingDates({ startDate: request.startDate, endDate: request.endDate, workdays: person?.workdays, isHoliday });
    // Fails closed: if the switch cannot be read, nothing is rewritten (the
    // caller logs it) rather than guessing which workspaces to write.
    const retirement = request.source === 'vacation_tracker' ? await getVacationTrackerRetirement({ strict: true }) : null;
    const targets = await this._projectionTargets(request, { vtRetired: Boolean(retirement) });
    // A booking from a retired Vacation Tracker keeps its past: in a workspace
    // the old leave sync wrote, the days before retirement stay the rows it
    // wrote (analytics history) and are not written a second time here.
    const syncedBefore = new Set((retirement?.syncedWorkspaceIds || []).map(Number));
    const handedOverOn = retirement ? pacificTodayKey(new Date(retirement.retiredAt)) : null;
    const half = request.dayPart === 'am' ? 'AM' : request.dayPart === 'pm' ? 'PM' : null;
    const partial = request.dayPart !== 'full';
    // 25 Nov 2026: a site visit's office (name + time zone) rides along, so
    // the assigner knows where the person is that day.
    const office = isSiteVisitType(type) && request.siteOfficeId
      ? await Promise.resolve()
        .then(() => prisma.avOffice.findUnique({ where: { id: request.siteOfficeId }, select: { id: true, name: true, timezone: true } }))
        .catch(() => null)
      : null;
    const site = projectionSiteFields(request, type, office);
    const siteData = site.siteLocation ? site : {};
    // QA 12-21 #5: a site visit's travel (getting there on the first working
    // day, coming back on the last) is written as part-day "Travel" rows of
    // their own, so every reader treats it like a part-day leave: away for
    // assignment inside the window, at work on site the rest of the day.
    const travel = isSiteVisitType(type) ? travelWindows(request, dates) : [];
    // The travel was entered in the person's own zone; the rows are in each workspace's (QA 12-21 review).
    const zones = travel.length ? await this._workspaceZones(targets.map((t) => t.workspaceId)) : new Map();
    let written = 0;
    const keys = [];
    for (const t of targets) {
      const key = `av:${request.id}:w${t.workspaceId}`;
      const travelKey = (leg) => `${key}:${leg}`;
      keys.push(key, travelKey('out'), travelKey('back'));
      // One transaction per workspace: a failure part-way never leaves the
      // person with their old rows gone and the new ones half written.
      written += await prisma.$transaction(async (tx) => {
        await tx.technicianLeave.deleteMany({ where: { vtLeaveId: { in: [key, travelKey('out'), travelKey('back')] } } });
        let n = 0;
        for (const date of dates) {
          if (handedOverOn && syncedBefore.has(Number(t.workspaceId)) && dayKey(date) < handedOverOn) continue;
          await tx.technicianLeave.create({
            data: {
              workspaceId: t.workspaceId,
              technicianId: t.id,
              vtLeaveId: key,
              leaveDate: toDay(date),
              leaveTypeName: type.name,
              category,
              status: 'APPROVED',
              isFullDay: !partial,
              halfDayPart: half || (request.dayPart === 'hours' ? (((request.startMinute + request.endMinute) / 2) < 720 ? 'AM' : 'PM') : null),
              startMinute: request.dayPart === 'hours' ? request.startMinute : (half === 'AM' ? 0 : half === 'PM' ? 720 : null),
              endMinute: request.dayPart === 'hours' ? request.endMinute : (half === 'AM' ? 720 : half === 'PM' ? 1440 : null),
              ...siteData,
            },
          });
          n += 1;
        }
        const wsZone = zones.get(Number(t.workspaceId)) || null;
        for (const w of travel.map((x) => travelInZone(x, t.timezone || wsZone, wsZone))) {
          if (handedOverOn && syncedBefore.has(Number(t.workspaceId)) && dayKey(w.date) < handedOverOn) continue;
          await tx.technicianLeave.create({
            data: {
              workspaceId: t.workspaceId,
              technicianId: t.id,
              vtLeaveId: travelKey(w.leg),
              leaveDate: toDay(w.date),
              leaveTypeName: TRAVEL_LEAVE_NAME,
              category: 'OTHER',
              status: 'APPROVED',
              isFullDay: false,
              halfDayPart: (w.startMinute + w.endMinute) / 2 < 720 ? 'AM' : 'PM',
              startMinute: w.startMinute,
              endMinute: w.endMinute,
            },
          });
          n += 1;
        }
        return n;
      }, { timeout: 20000 });
    }
    return { written, keys };
  }

  /**
   * "3 h travel, no tickets" for the notices (review round 2): only the legs
   * that are written count (none on a non-working day). Never throws.
   */
  async _travelWords(request) {
    if (!travelMinutesOf(request)) return '';
    try {
      const person = await prisma.avPerson.findUnique({ where: { email: request.email } });
      const isHoliday = holidayMatcher(await this._holidays());
      return travelWords(request, workingDates({ startDate: request.startDate, endDate: request.endDate, workdays: person?.workdays, isHoliday }));
    } catch {
      return travelWords(request);
    }
  }

  /** Workspace id → its time zone (empty when it cannot be read: the travel then stays as entered). */
  async _workspaceZones(ids = []) {
    const list = [...new Set(ids.map(Number).filter(Number.isInteger))];
    if (!list.length) return new Map();
    const rows = await Promise.resolve()
      .then(() => prisma.workspace.findMany({ where: { id: { in: list } }, select: { id: true, defaultTimezone: true } }))
      .catch(() => []);
    return new Map((rows || []).filter((w) => w?.defaultTimezone).map((w) => [w.id, w.defaultTimezone]));
  }

  /**
   * The person's own time zone and shift (QA 12-21 review: they enter a site
   * visit's travel in their zone, and the day bar uses their shift): their
   * agent row in this workspace, else any. Nulls when not an agent.
   */
  async personWorkday(email, workspaceId = null) {
    const rows = await Promise.resolve()
      .then(() => prisma.technician.findMany({
        where: { email: { equals: lc(email), mode: 'insensitive' } },
        select: { workspaceId: true, timezone: true, workStartTime: true, workEndTime: true },
        take: 20,
      }))
      .catch(() => []);
    const list = (rows || []).filter((r) => r.timezone);
    const row = list.find((r) => Number(r.workspaceId) === Number(workspaceId)) || list[0] || null;
    return { timezone: row?.timezone || null, workStartTime: row?.workStartTime || null, workEndTime: row?.workEndTime || null };
  }

  async unproject(request) {
    const res = await prisma.technicianLeave.deleteMany({ where: { vtLeaveId: { startsWith: `av:${request.id}:` } } });
    return { deleted: res.count };
  }

  /** Re-write every approved request's projection (after cut-over from Vacation Tracker). */
  async reprojectAll(actor, { from = null } = {}) {
    await this.assertAdmin(actor);
    const since = from ? toDay(from) : addDays(toDay(new Date()), -30);
    const rows = await prisma.avRequest.findMany({ where: { status: 'approved', endDate: { gte: since } }, take: 20000 });
    let written = 0;
    for (const r of rows) {
      // Write first (project() replaces each workspace's rows in its own transaction), then
      // remove only rows for workspaces the person no longer belongs to. Never delete before
      // the new rows exist: a failure here must not leave someone looking available.
      const res = await this.project(r);
      written += res.written || 0;
      if (Array.isArray(res.keys)) {
        await prisma.technicianLeave.deleteMany({ where: { vtLeaveId: { startsWith: `av:${r.id}:`, notIn: res.keys } } });
      }
    }
    return { requests: rows.length, written };
  }

  // ------------------------------------------------------------------ notifications

  /** Where a site visit is: the office's name, or the "Other site" text. Never throws. */
  async _sitePlace(request) {
    if (request?.siteOffice?.name || !request?.siteOfficeId) return sitePlaceOf(request);
    const office = await Promise.resolve()
      .then(() => prisma.avOffice.findUnique({ where: { id: request.siteOfficeId }, select: { name: true } }))
      .catch(() => null);
    return office?.name || sitePlaceOf(request);
  }

  async _baseUrl() {
    const { resolvePublicBaseUrl } = await import('../../utils/publicBaseUrl.js');
    return resolvePublicBaseUrl({ fallback: 'https://ticketpulse.bgcsi.com' });
  }

  async _notifyApprovers(request, leaveType, person, approvers, { was = null } = {}) {
    if (!approvers.length) return;
    const { sendEmail } = await import('../sendgridNotificationService.js');
    const base = await this._baseUrl();
    const range = describeRange(request);
    const place = isSiteVisitType(leaveType) ? await this._sitePlace(request) : null;
    const html = emailHtml({
      title: was ? `${person.name} changed their ${leaveType.name.toLowerCase()} request` : `${person.name} asked for ${leaveType.name.toLowerCase()}`,
      lines: [
        was ? `Now: ${range}` : range,
        ...(place ? [`Where: ${place}`] : []),
        // QA 12-21 review: the site visit's travel ("3 h travel, no tickets").
        (await this._travelWords(request)) || null,
        was ? `Was: ${was}` : null,
        request.note ? `Note: ${request.note}` : null,
        request.decision?.reason ? `Why it needs you: ${request.decision.reason}` : null,
      ],
      button: { label: 'Review in Ticket Pulse', url: `${base}/availability/approvals` },
    });
    // One copy each: approvers do not see each other and Reply All goes nowhere.
    const subject = `Vacation Pulse: ${person.name} — ${leaveType.name}, ${range}${was ? ' (changed)' : ''}`;
    const sent = await Promise.allSettled([...new Set(approvers.map(lc).filter(Boolean))].map((to) => sendEmail({ to: [to], subject, html, context: 'availability' })));
    const failed = sent.filter((r) => r.status === 'rejected');
    if (failed.length) logger.warn(`Availability: ${failed.length} of ${sent.length} approver notice(s) failed for request ${request.id}: ${failed[0].reason?.message}`);
  }

  // Teams (QA 10-13 #6): the same moments, in the person's chat with the bot.
  // Each is a choice in their own Teams settings; none of these ever throws.

  async _teamsSubmitted(request, leaveType, person, actor, approvers = [], { changedTag = null } = {}) {
    const range = `${describeRange(request)} · ${describeAmount(request, leaveType)}`;
    const byOther = lc(actor?.email) !== lc(person.email);
    const approved = request.status === 'approved';
    // A changed request is a new notice (its own refKey), worded as a change.
    const suffix = changedTag ? `:${changedTag}` : '';
    let waiting = null;
    if (!approved && approvers.length) {
      const people = await prisma.avPerson.findMany({ where: { email: { in: approvers } }, select: { email: true, name: true } }).catch(() => []);
      const nameOf = new Map(people.map((p) => [p.email, p.name]));
      waiting = `Waiting for ${approvers.map((e) => nameOf.get(e) || e).join(' or ')}.`;
    }
    await availabilityTeams.notify(person.email, 'av_submitted', {
      title: changedTag
        ? `${approved ? 'Changed and approved' : 'Changed, sent for approval'}: ${leaveType.name}`
        : `${approved ? 'Booked' : 'Sent for approval'}: ${leaveType.name}`,
      lines: [
        range,
        (await this._travelWords(request)) || null,
        byOther ? `${changedTag ? 'Changed' : 'Booked'} for you by ${actor?.name || actor?.email}.` : null,
        waiting,
        request.decision?.exception ? `One-time exception: ${request.decision.reason}` : request.decision?.reason || null,
      ],
      refKey: `av:${request.id}:submitted${suffix}`,
      path: '/availability/my-time',
      icon: approved ? '✅' : '🕓',
    });
    if (!approved) {
      const place = isSiteVisitType(leaveType) ? await this._sitePlace(request) : null;
      for (const to of [...new Set(approvers.map(lc).filter(Boolean))]) {
        await availabilityTeams.notify(to, 'av_approval_waiting', {
          title: changedTag ? `${person.name} changed their ${leaveType.name.toLowerCase()} request` : `${person.name} asked for ${leaveType.name.toLowerCase()}`,
          lines: [range, ...(place ? [`Where: ${place}`] : []), (await this._travelWords(request)) || null, request.note ? `Note: ${request.note}` : null, request.decision?.reason ? `Why it needs you: ${request.decision.reason}` : null],
          refKey: `av:${request.id}:approval${suffix}`,
          path: '/availability/approvals',
          button: 'Review the request',
          icon: '🙋',
        });
      }
    }
  }

  async _teamsDecided(request, actor) {
    const type = await prisma.avLeaveType.findUnique({ where: { id: request.leaveTypeId } });
    const word = request.status === 'approved' ? 'Approved' : request.status === 'denied' ? 'Denied' : 'Cancelled';
    await availabilityTeams.notify(request.email, 'av_decided', {
      title: `${word}: ${type?.name || 'time away'}`,
      lines: [
        `${describeRange(request)} · ${describeAmount(request, type)}`,
        (await this._travelWords(request)) || null,
        `By ${actor?.name || actor?.email || 'an approver'}.`,
        request.decisionNote ? `Note: ${request.decisionNote}` : null,
      ],
      refKey: `av:${request.id}:${request.status}`,
      path: '/availability/my-time',
      icon: request.status === 'approved' ? '✅' : '🚫',
    });
  }

  async _notifyRequester(request, actor) {
    const { sendEmail } = await import('../sendgridNotificationService.js');
    const type = await prisma.avLeaveType.findUnique({ where: { id: request.leaveTypeId } });
    const base = await this._baseUrl();
    const verb = request.status === 'approved' ? 'approved' : request.status === 'denied' ? 'denied' : 'cancelled';
    const html = emailHtml({
      title: `Your ${type?.name?.toLowerCase() || 'request'} was ${verb}`,
      lines: [describeRange(request), (await this._travelWords(request)) || null, `By ${actor?.name || actor?.email || 'an approver'}`, request.decisionNote ? `Note: ${request.decisionNote}` : null],
      button: { label: 'Open Vacation Pulse', url: `${base}/availability` },
    });
    await sendEmail({ to: [request.email], subject: `Vacation Pulse: ${type?.name || 'Request'} ${verb} — ${describeRange(request)}`, html, context: 'availability' });
  }

  // ------------------------------------------------------------------ Vacation Tracker import

  /**
   * Import approved leaves from Vacation Tracker (read-only v1 API) as
   * approved requests. Idempotent on externalId 'vt:<leaveId>'. Unmapped VT
   * leave types are created as new (inactive-for-requests) types so nothing
   * is lost; people are matched by e-mail.
   */
  async importFromVacationTracker(actor, { workspaceId, from, to }, { client = null } = {}) {
    // 26 Nov 2026: the import can create shared leave types, so it is the
    // super admins' (the scheduled run has no person and is unchanged).
    await this.assertSuperAdmin(actor, SHARED_ONLY);
    const ws = Number(workspaceId);
    if (await isVacationTrackerRetired()) {
      logRetiredOnce('the import');
      return { ...RETIRED_IMPORT };
    }
    try {
      const summary = await this.syncFromVacationTracker(ws, { from, to, client, actorEmail: lc(actor.email) });
      await this._recordVtImport([ws], 'manual', { ok: true, ...summary });
      return summary;
    } catch (err) {
      await this._recordVtImport([ws], 'manual', { ok: false, error: String(err.message || err).slice(0, 300) });
      throw err;
    }
  }

  /** Is a Vacation Tracker import running now (any workspace)? */
  vtImportBusy() {
    return (this._vtImportRuns || 0) > 0;
  }

  /**
   * QA 11-09 #1: the automatic import, every 15 minutes (scheduledSyncService).
   * The same syncFromVacationTracker the Settings → Import button runs, for
   * each active workspace with a Vacation Tracker key, from 30 days back to a
   * year ahead. Workspaces sharing one key are read once. Runs one after the
   * other with a short gap, skips a tick while another import is running, and
   * never throws: a failure is a warning and the time is kept for Settings.
   */
  async runScheduledVtImport({ now = new Date(), gapMs = 10000, sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); }) } = {}) {
    if (!scheduledVtImportEnabled()) return { skipped: 'off' };
    if (await isVacationTrackerRetired()) {
      logRetiredOnce('the 15-minute import');
      return { skipped: 'retired' };
    }
    if (this._scheduledVtImport) return { skipped: 'running' };
    this._scheduledVtImport = true;
    const results = [];
    try {
      const configs = await Promise.resolve()
        .then(() => prisma.vacationTrackerConfig.findMany({ where: { workspace: { isActive: true } }, select: { workspaceId: true, apiKey: true }, orderBy: { workspaceId: 'asc' } }))
        .catch((err) => { logger.warn(`Availability: automatic Vacation Tracker import could not read the keys: ${err.message}`); return []; });
      const from = dayKey(addDays(toDay(now), -VT_IMPORT_DAYS_BACK));
      const to = dayKey(addDays(toDay(now), VT_IMPORT_DAYS_AHEAD));
      const byKey = new Map(); // key -> workspace ids sharing it
      for (const c of configs || []) {
        const key = String(c.apiKey || '').trim();
        if (!key) { results.push({ workspaceId: c.workspaceId, skipped: 'no_key' }); continue; }
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(c.workspaceId);
      }
      let ran = 0;
      for (const workspaceIds of byKey.values()) {
        const [workspaceId, ...sharing] = workspaceIds;
        if (this.vtImportBusy()) { results.push({ workspaceId, skipped: 'busy' }); continue; }
        if (ran > 0 && gapMs > 0) await sleep(gapMs);
        ran += 1;
        try {
          const summary = await this.syncFromVacationTracker(workspaceId, { from, to, actorEmail: 'vacation_tracker' });
          await this._recordVtImport(workspaceIds, 'auto', { ok: true, ...summary });
          results.push({ workspaceId, sharing, ...summary });
        } catch (err) {
          logger.warn(`Availability: automatic Vacation Tracker import failed for workspace ${workspaceId} (will try again in ${VT_IMPORT_EVERY_MINUTES} min): ${err.message}`);
          await this._recordVtImport(workspaceIds, 'auto', { ok: false, error: String(err.message || err).slice(0, 300) });
          results.push({ workspaceId, sharing, error: err.message });
        }
      }
      return { results };
    } finally {
      this._scheduledVtImport = false;
    }
  }

  /** Last manual and automatic import per workspace, kept in app settings. Never throws. */
  async _vtImportStatusAll() {
    try {
      const raw = await settingsRepository.get(VT_IMPORT_STATUS_KEY);
      if (!raw) return {};
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async _recordVtImport(workspaceIds, trigger, entry) {
    try {
      const all = await this._vtImportStatusAll();
      const at = new Date().toISOString();
      for (const ws of workspaceIds) {
        if (!Number.isInteger(ws)) continue;
        all[ws] = { ...(all[ws] || {}), [trigger]: { at, ...entry } };
      }
      await settingsRepository.set(VT_IMPORT_STATUS_KEY, JSON.stringify(all));
    } catch (err) {
      logger.warn(`Availability: could not keep the Vacation Tracker import time: ${err.message}`);
    }
  }

  /** For Settings → Import: is the automatic import on, and when did each run last. */
  async vtImportStatus(actor) {
    await this.assertAdmin(actor);
    return { automatic: scheduledVtImportEnabled(), everyMinutes: VT_IMPORT_EVERY_MINUTES, workspaces: await this._vtImportStatusAll() };
  }

  /**
   * QA 11-16, Settings → Import: the shared calendar import of the workspace
   * on screen, when it has a calendar set up: its mode, window and last run.
   *
   * QA 12-21 #4: only that workspace (it used to list every workspace the
   * admin administers, so IT showed Accounting's import). Super admins too:
   * this page is about the workspace on screen. No workspace on screen, or one
   * the person does not administer → nothing.
   */
  async calendarImportStatus(actor, { workspaceId = null } = {}) {
    await this.assertAdmin(actor);
    const ws = Number(workspaceId);
    const empty = { modes: CAL_IMPORT_MODES, everyMinutes: 60, workspaces: [] };
    if (!Number.isInteger(ws) || ws <= 0) return empty;
    if (!(await this._privilegedIn(actor, ws))) return empty;
    const configs = await prisma.calendarLeaveSourceConfig.findMany({
      where: { workspaceId: ws },
      select: { workspaceId: true, syncEnabled: true, lookbackDays: true, horizonDays: true, lastSyncAt: true, workspace: { select: { name: true } } },
      orderBy: { workspaceId: 'asc' },
      take: 50,
    });
    const status = await calendarImportStatusAll();
    const workspaces = [];
    for (const c of configs) {
      workspaces.push({
        workspaceId: c.workspaceId,
        name: c.workspace?.name || `Workspace ${c.workspaceId}`,
        syncEnabled: c.syncEnabled,
        lookbackDays: c.lookbackDays,
        horizonDays: c.horizonDays,
        lastSyncAt: c.lastSyncAt,
        mode: await getCalendarImportMode(c.workspaceId),
        lastRun: status[c.workspaceId] || status[String(c.workspaceId)] || null,
      });
    }
    return { modes: CAL_IMPORT_MODES, everyMinutes: 60, workspaces };
  }

  /**
   * Off / Shadow / Live for one workspace's shared calendar import (its admins).
   * QA 12-21 #4: from the workspace on screen only (`currentWorkspaceId`, when
   * the request names one), as the status lists only that one.
   */
  async setCalendarImportMode(actor, { workspaceId, mode } = {}, { currentWorkspaceId = null } = {}) {
    await this.assertAdmin(actor);
    const ws = Number(workspaceId);
    if (!Number.isInteger(ws) || ws <= 0) throw new ValidationError('Pick a workspace');
    const current = Number(currentWorkspaceId);
    if (Number.isInteger(current) && current > 0 && current !== ws) {
      throw new AuthorizationError('Change the shared calendar import from its own workspace', 'availability_admin');
    }
    if (!CAL_IMPORT_MODES.includes(String(mode || '').toLowerCase())) throw new ValidationError('Pick Off, Shadow or Live');
    if (!(await this._privilegedIn(actor, ws))) throw new AuthorizationError('You can change this for the workspaces you administer', 'availability_admin');
    const config = await prisma.calendarLeaveSourceConfig.findUnique({ where: { workspaceId: ws }, select: { workspaceId: true } });
    if (!config) throw new NotFoundError('That workspace has no shared calendar set up');
    const was = await soft(() => getCalendarImportMode(ws));
    const saved = await setCalendarImportMode(ws, mode);
    if (was !== saved) await recordChange({ actor, workspaceId: ws, entity: 'calendar_import', entityId: ws, action: 'update', before: { mode: was ?? null }, after: { mode: saved } });
    logger.info(`Availability: shared calendar import for workspace ${ws} set to ${saved} by ${lc(actor.email)}`);
    return { workspaceId: ws, mode: saved };
  }

  /**
   * One-way Vacation Tracker -> Availability sync (Vahid, 3 Oct 2026: people
   * may keep using VT until Availability is ready; like FreshService, either
   * works). Runs every 15 minutes for every workspace with a VT key
   * (runScheduledVtImport, QA 11-09 #1; it used to follow the hourly leave
   * sync, so it waited up to an hour, never ran where that sync was off, and
   * was skipped whenever the leave sync failed), and from Settings -> Import.
   * Idempotent on externalId 'vt:<leaveId>':
   *   - new approved VT leave       -> approved request (source vacation_tracker)
   *   - changed dates / type / part -> request updated, projection rebuilt
   *   - no longer approved, or gone from VT within the window -> cancelled
   *   - cancelled by a person in Ticket Pulse -> stays cancelled (QA 11-09 #2)
   *   - a Vacation Pulse booking of the same person and type already covers
   *     its dates and part of the day -> not imported, logged; a partial
   *     overlap is imported (25 Nov 2026: one leave, one request; the leave
   *     sync skips its dashboard rows the same way)
   * Unknown VT leave types become new types so nothing is lost; people are
   * matched by e-mail.
   */
  async syncFromVacationTracker(workspaceId, options = {}) {
    // QA 11-09 #1: one import at a time, across workspaces (two keys can read
    // the same Vacation Tracker account, and externalId is not unique). The
    // Import button waits its turn; the 15-minute run skips a busy tick.
    this._vtImportRuns = (this._vtImportRuns || 0) + 1;
    const prev = this._vtImportChain || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this._syncFromVacationTracker(workspaceId, options));
    this._vtImportChain = run;
    try {
      return await run;
    } finally {
      this._vtImportRuns -= 1;
      if (this._vtImportChain === run) this._vtImportChain = null;
    }
  }

  async _syncFromVacationTracker(workspaceId, { from = null, to = null, client = null, actorEmail = 'vacation_tracker' } = {}) {
    // Retired (26 Nov 2026): nothing is read, created, changed or cancelled.
    if (await isVacationTrackerRetired()) {
      logRetiredOnce('the import');
      return { ...RETIRED_IMPORT };
    }
    if (!client) {
      const config = await prisma.vacationTrackerConfig.findUnique({ where: { workspaceId: Number(workspaceId) } });
      if (!config?.apiKey) throw new ValidationError('Vacation Tracker is not set up for that workspace');
      const { default: VacationTrackerClient } = await import('../../integrations/vacationTracker.js');
      client = new VacationTrackerClient(config.apiKey);
    }
    await this.ensureSeed();
    const start = dayKey(from ? toDay(from) : addDays(toDay(new Date()), -60));
    const end = dayKey(to ? toDay(to) : addDays(toDay(new Date()), 365));
    const [vtTypes, vtUsers, vtLeaves] = await Promise.all([client.fetchLeaveTypes(), client.fetchUsers(), client.fetchLeaves(start, end)]);
    const types = await prisma.avLeaveType.findMany();
    const typeForVt = new Map();
    for (const vt of vtTypes || []) {
      const name = lc(vt.name);
      let match = types.find((t) => (Array.isArray(t.vtLeaveTypeNames) ? t.vtLeaveTypeNames.map(lc) : []).includes(name))
        || types.find((t) => lc(t.name) === name)
        || types.find((t) => (Array.isArray(t.vtLeaveTypeNames) ? t.vtLeaveTypeNames.map(lc) : []).some((n) => name.includes(n)));
      if (!match) {
        const key = `vt_${name.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`.slice(0, 40);
        match = await prisma.avLeaveType.upsert({
          where: { key },
          update: {},
          create: { key, name: vt.name, availability: guessAvailability(name), requiresApproval: true, sortOrder: 200, vtLeaveTypeNames: [name] },
        });
        types.push(match);
      }
      typeForVt.set(vt.id, match);
    }
    const emailForVtUser = new Map((vtUsers || []).map((u) => [u.id, lc(u.email)]));
    const nameForVtUser = new Map((vtUsers || []).map((u) => [u.id, u.name || null]));
    await this.syncPeople();
    const people = new Map((await prisma.avPerson.findMany({ select: { email: true, workdays: true, dailyHours: true } })).map((p) => [p.email, p]));
    const isHoliday = holidayMatcher(await this._holidays());
    const existing = new Map((await prisma.avRequest.findMany({
      where: { source: 'vacation_tracker', externalId: { not: null } },
      select: { id: true, externalId: true, email: true, leaveTypeId: true, startDate: true, endDate: true, dayPart: true, startMinute: true, endMinute: true, status: true },
      take: 50000,
    })).map((r) => [r.externalId, r]));

    // Leaves Ticket Pulse wrote to Vacation Tracker itself (write-back, 13 Oct
    // 2026) belong to their own request: never imported a second time.
    const written = new Map((await prisma.avRequest.findMany({
      where: { source: { not: 'vacation_tracker' }, externalId: { startsWith: 'vt:' } },
      select: { id: true, externalId: true, status: true, startDate: true, updatedAt: true },
      take: 50000,
    })).map((r) => [r.externalId, r]));
    // Imported leaves a person cancelled in Ticket Pulse: never brought back,
    // even while Vacation Tracker still lists them as approved.
    const cancelledHere = await vtWriteBack.cancelledHereExternalIds({ since: toDay(start), strict: true });
    // 25 Nov 2026: a visit booked in Vacation Pulse and again in Vacation
    // Tracker counts once. The Vacation Pulse bookings (approved or waiting)
    // in the window; a new Vacation Tracker leave of the same person and type
    // that one of them covers (all its dates, and its part of the day) is not
    // imported (the booking stays the one request, and the leave sync writes
    // no second dashboard row for it either). A partial overlap is imported.
    const appBookings = (await prisma.avRequest.findMany({
      where: { source: { not: 'vacation_tracker' }, status: { in: ACTIVE }, startDate: { lte: toDay(end) }, endDate: { gte: toDay(start) } },
      select: { id: true, email: true, leaveTypeId: true, startDate: true, endDate: true, dayPart: true, startMinute: true, endMinute: true, status: true, source: true, externalId: true },
      take: 50000,
    })) || [];

    let created = 0;
    let updated = 0;
    let cancelled = 0;
    let skipped = 0;
    let unmatched = 0;
    let duplicates = 0;
    const seen = new Set();
    for (const leave of vtLeaves || []) {
      const externalId = `vt:${leave.id}`;
      if (written.has(externalId) || cancelledHere.has(externalId)) { seen.add(externalId); skipped += 1; continue; }
      const approved = !leave.status || String(leave.status).toUpperCase() === 'APPROVED';
      const mine = existing.get(externalId);
      seen.add(externalId); // handled here; never cancelled again below as "gone"
      if (!approved) {
        if (mine && ACTIVE.includes(mine.status)) {
          await this._cancelSynced(mine, `Vacation Tracker status ${leave.status}`, actorEmail);
          cancelled += 1;
        } else skipped += 1;
        continue;
      }
      const email = emailForVtUser.get(leave.userId);
      const type = typeForVt.get(leave.leaveTypeId);
      if (!email || !type) { unmatched += 1; continue; }
      if (!people.has(email)) {
        const p = await prisma.avPerson.create({ data: { email, name: nameForVtUser.get(leave.userId) || email.split('@')[0] } }).catch(() => null);
        if (p) people.set(email, p);
      }
      const person = people.get(email) || {};
      const partial = leave.isFullDayLeave === false;
      const startMinute = partial ? (leave.startHour ?? 0) * 60 + (leave.startMinute ?? 0) : null;
      const endMinute = partial ? (leave.endHour ?? 0) * 60 + (leave.endMinute ?? 0) : null;
      // 3 h or more is a half day (VT sync reads every partial as AM/PM); shorter stays hours.
      const dayPart = partial ? (endMinute - startMinute >= 180 ? (((startMinute + endMinute) / 2) < 720 ? 'am' : 'pm') : 'hours') : 'full';
      const dates = workingDates({ startDate: leave.startDate, endDate: leave.endDate, workdays: person.workdays, isHoliday });
      const size = requestSize({ dates, dayPart, startMinute, endMinute, dailyHours: num(person.dailyHours) || 8 });
      const fields = {
        email, leaveTypeId: type.id, startDate: toDay(leave.startDate), endDate: toDay(leave.endDate), dayPart,
        startMinute: dayPart === 'hours' ? startMinute : null, endMinute: dayPart === 'hours' ? endMinute : null,
        days: size.days, hours: size.hours,
      };
      if (mine) {
        const same = mine.leaveTypeId === fields.leaveTypeId && dayKey(mine.startDate) === dayKey(fields.startDate)
          && dayKey(mine.endDate) === dayKey(fields.endDate) && mine.dayPart === fields.dayPart
          && (mine.startMinute ?? null) === (fields.startMinute ?? null) && (mine.endMinute ?? null) === (fields.endMinute ?? null)
          && mine.status === 'approved';
        if (same) { skipped += 1; continue; }
        const row = await prisma.avRequest.update({
          where: { id: mine.id },
          data: {
            ...fields, status: 'approved',
            events: { create: { kind: 'synced_update', actor: actorEmail, details: { vtLeaveId: leave.id, from: { start: dayKey(mine.startDate), end: dayKey(mine.endDate), status: mine.status } } } },
          },
        });
        await this.unproject(row).catch(() => null);
        await this.project(row).catch(() => null);
        updated += 1;
        continue;
      }
      const twin = findAppTwin(fields, appBookings);
      if (twin) {
        logger.info(`Availability: Vacation Tracker leave ${leave.id} not imported: ${email} already booked ${type.name} ${dayKey(twin.startDate)}..${dayKey(twin.endDate)} in Vacation Pulse (request ${twin.id})`);
        duplicates += 1;
        continue;
      }
      const request = await prisma.avRequest.create({
        data: {
          ...fields, note: leave.reason ? String(leave.reason).slice(0, 2000) : null,
          status: 'approved', decidedBy: 'vacation_tracker', decidedAt: new Date(), source: 'vacation_tracker', externalId,
          decision: { outcome: 'approved', reason: 'Approved in Vacation Tracker', fired: [] },
          createdBy: actorEmail,
          events: { create: { kind: 'imported', actor: actorEmail, details: { vtLeaveId: leave.id, vtLeaveType: type.name } } },
        },
      });
      await this.project(request).catch(() => null);
      created += 1;
    }

    // Gone from VT: an active synced request starting inside the window that
    // VT no longer returns was deleted there. Guard against an empty or
    // failed listing wiping everything.
    const windowStart = toDay(start);
    const windowEnd = toDay(end);
    const candidates = [...existing.values()].filter((r) => ACTIVE.includes(r.status) && !seen.has(r.externalId)
      && toDay(r.startDate) >= windowStart && toDay(r.startDate) <= windowEnd);
    const listedApproved = (vtLeaves || []).filter((l) => !l.status || String(l.status).toUpperCase() === 'APPROVED').length;
    if (candidates.length && listedApproved === 0) {
      logger.warn(`Availability: VT sync ws ${workspaceId} listed no approved leaves; not cancelling ${candidates.length} synced request(s)`);
    } else {
      for (const r of candidates) {
        await this._cancelSynced(r, 'No longer in Vacation Tracker', actorEmail);
        cancelled += 1;
      }
      // A leave Ticket Pulse wrote that someone then cancelled in Vacation
      // Tracker: follow it. Two hours' grace so a fresh write is never undone
      // by a listing that has not caught up.
      const grace = Date.now() - 2 * 3600 * 1000;
      for (const r of written.values()) {
        if (r.status !== 'approved' || seen.has(r.externalId) || new Date(r.updatedAt).getTime() > grace) continue;
        if (toDay(r.startDate) < windowStart || toDay(r.startDate) > windowEnd) continue;
        await this._cancelSynced(r, 'Cancelled in Vacation Tracker', actorEmail);
        cancelled += 1;
      }
    }
    const summary = { created, updated, cancelled, skipped, unmatched, duplicates, from: start, to: end };
    if (created || updated || cancelled) logger.info(`Availability: Vacation Tracker sync ws ${workspaceId} (${start}..${end})`, summary);
    return summary;
  }

  async _cancelSynced(request, reason, actorEmail) {
    const row = await prisma.avRequest.update({
      where: { id: request.id },
      data: { status: 'cancelled', events: { create: { kind: 'cancelled', actor: actorEmail, details: { reason, source: 'vacation_tracker' } } } },
    });
    await this.unproject(row).catch(() => null);
  }

  // ------------------------------------------------------------------ retire Vacation Tracker (26 Nov 2026)

  async assertSuperAdmin(user, message = 'Only super admins can retire Vacation Tracker') {
    if (!(await this.isSuperAdmin(user))) throw new AuthorizationError(message, 'availability_super_admin');
  }

  /**
   * Vacation Pulse → Settings → Vacation Tracker: still syncing or retired
   * (when, by whom, and what the handover did), and how many upcoming
   * bookings came from there. Vacation Pulse admins read it; only a super
   * admin may retire (canRetire).
   */
  async vtRetirementStatus(actor) {
    await this.assertAdmin(actor);
    const today = toDay(pacificTodayKey());
    const [retirement, upcomingFromVt, configs, settings, canRetire] = await Promise.all([
      getVacationTrackerRetirement(),
      prisma.avRequest.count({ where: { source: 'vacation_tracker', status: { in: ACTIVE }, endDate: { gte: today } } }),
      prisma.vacationTrackerConfig.findMany({ select: { workspaceId: true, syncEnabled: true, lastSyncAt: true, apiKey: true } }),
      this.getSettings(),
      this.isSuperAdmin(actor),
    ]);
    const synced = (configs || []).filter((c) => c.syncEnabled && String(c.apiKey || '').trim());
    const last = synced.map((c) => (c.lastSyncAt ? new Date(c.lastSyncAt).getTime() : 0)).filter(Boolean);
    return {
      retired: retirement
        ? { retiredAt: retirement.retiredAt, retiredBy: retirement.retiredBy || null, retiredByName: retirement.retiredByName || null, report: retirement.report || null }
        : null,
      upcomingFromVt,
      syncing: !retirement && synced.length > 0,
      lastSyncAt: last.length ? new Date(Math.max(...last)).toISOString() : null,
      writeBackEnabled: settings?.vtWriteBackEnabled !== false,
      canRetire,
    };
  }

  /**
   * Retire Vacation Tracker (super admins). Idempotent: a second run keeps
   * the first retiredAt / retiredBy and does the handover again, which then
   * finds nothing left to move.
   *   1. The switch first, so every Vacation Tracker caller (hourly sync,
   *      import, write-back, user and type syncs, tests) stops before anything
   *      moves; a running import or leave sync is waited for.
   *   2. The handover (_handOverFromVacationTracker).
   * Returns { retiredAt, retiredBy, retiredByName, handedOver,
   * directRowsReplaced, keptUnmatched: [...] }.
   */
  async retireVacationTracker(actor, options = {}) {
    await this.assertSuperAdmin(actor);
    // Single flight: a double-click, or two admins at once, wait for the run
    // already going and get its report; the handover never runs twice at once.
    if (this._retiring) return this._retiring;
    const run = this._retireVacationTracker(actor, options);
    this._retiring = run;
    try {
      return await run;
    } finally {
      if (this._retiring === run) this._retiring = null;
    }
  }

  async _retireVacationTracker(actor, { now = new Date() } = {}) {
    const previous = await getVacationTrackerRetirement();
    // The workspaces the old leave sync was writing: their days before
    // retirement stay its rows (project() never writes them again).
    const syncedWorkspaceIds = previous?.syncedWorkspaceIds
      || ((await prisma.vacationTrackerConfig.findMany({ where: { syncEnabled: true }, select: { workspaceId: true } })) || []).map((c) => c.workspaceId);
    const record = {
      retiredAt: previous?.retiredAt || now.toISOString(),
      retiredBy: previous?.retiredBy || lc(actor.email),
      retiredByName: previous ? (previous.retiredByName || null) : (actor.name || null),
      syncedWorkspaceIds,
    };
    await saveVacationTrackerRetirement({ ...record, report: previous?.report || null });
    if (this._vtImportChain) await this._vtImportChain.catch(() => {});
    await this._waitForLeaveSync();
    const report = await this._handOverFromVacationTracker({ actorEmail: lc(actor.email), today: pacificTodayKey(now) });
    await saveVacationTrackerRetirement({ ...record, report: { ...report, at: now.toISOString() } });
    await recordChange({
      actor,
      entity: 'settings',
      entityId: 'vacation_tracker',
      action: previous ? 'handover_again' : 'retire_vacation_tracker',
      before: previous ? { retiredAt: previous.retiredAt } : { retired: false },
      after: { retired: true, retiredAt: record.retiredAt, handedOver: report.handedOver, directRowsReplaced: report.directRowsReplaced, keptUnmatched: report.keptUnmatched.length },
    });
    logger.info(`Availability: Vacation Tracker ${previous ? 'handover run again' : 'retired'} by ${lc(actor.email)}: ${report.handedOver} booking(s) handed over, ${report.directRowsReplaced} leave-day(s) replaced, ${report.keptUnmatched.length} kept for a look`);
    return { ...record, ...report };
  }

  /** A leave sync already past its own retired check finishes before the handover reads (at most a minute). */
  async _waitForLeaveSync({ timeoutMs = 60000, stepMs = 500 } = {}) {
    try {
      const { default: vtService } = await import('../vacationTrackerService.js');
      const until = Date.now() + timeoutMs;
      while (vtService.getSyncStatus().running && Date.now() < until) {
        await new Promise((r) => { setTimeout(r, stepMs).unref?.(); });
      }
    } catch (err) {
      logger.warn(`Availability: could not check for a running Vacation Tracker sync (${err.message})`);
    }
  }

  /**
   * The one-time handover. Idempotent; past days (before today, BC time) are
   * never touched — they are analytics history.
   *   - Every booking that came from Vacation Tracker (approved or waiting)
   *     and is not over becomes an ordinary Vacation Pulse booking: it keeps
   *     source 'vacation_tracker' (the "Booked in Vacation Tracker" label) and
   *     its externalId, gets a 'vt_handed_over' event, and an approved one is
   *     projected like any booking ('av:' rows, today onwards; its past days
   *     stay the rows the old sync wrote).
   *   - A leave-day the old sync wrote (not 'av:', not 'graph:') from today
   *     on is removed only when an 'av:' row now stands for it: the same
   *     person, the same day, the same kind and part of the day.
   *   - Every other upcoming leave-day the old sync wrote (a weekend or
   *     holiday inside a leave, a person not set up in Vacation Pulse, another
   *     kind of leave) is kept and listed (keptUnmatched), so an admin can
   *     check it.
   */
  async _handOverFromVacationTracker({ actorEmail, today }) {
    const from = toDay(today);
    const requests = await prisma.avRequest.findMany({
      where: { source: 'vacation_tracker', status: { in: ACTIVE }, endDate: { gte: from } },
      include: { events: { where: { kind: 'vt_handed_over' }, select: { id: true } } },
      orderBy: { id: 'asc' },
      take: 5000,
    });
    let handedOver = 0;
    const failed = [];
    for (const r of requests || []) {
      try {
        await this.project(r);
        if (!(r.events || []).length) {
          await prisma.avRequestEvent.create({
            data: { requestId: r.id, kind: 'vt_handed_over', actor: actorEmail, details: { note: 'Vacation Tracker retired: this booking now lives in Vacation Pulse' } },
          });
          handedOver += 1;
        }
      } catch (err) {
        failed.push(r.id);
        logger.warn(`Availability: Vacation Tracker handover could not move request ${r.id} (${err.message}); its leave-days are kept`);
      }
    }

    const notVt = [{ vtLeaveId: { startsWith: 'av:' } }, { vtLeaveId: { startsWith: 'graph:' } }];
    const rowSelect = {
      id: true, workspaceId: true, technicianId: true, vtLeaveId: true, leaveDate: true, leaveTypeName: true, category: true,
      isFullDay: true, halfDayPart: true, startMinute: true, endMinute: true,
    };
    const direct = ((await prisma.technicianLeave.findMany({ where: { leaveDate: { gte: from }, NOT: notVt }, select: rowSelect, take: 20000 })) || []).filter(isVtRow);
    let directRowsReplaced = 0;
    let kept = [];
    if (direct.length) {
      const [appRows, avTypes] = await Promise.all([
        prisma.technicianLeave.findMany({ where: { leaveDate: { gte: from }, vtLeaveId: { startsWith: 'av:' } }, select: rowSelect, take: 50000 }),
        prisma.avLeaveType.findMany({ select: { id: true, name: true, availability: true, vtLeaveTypeNames: true } }),
      ]);
      // Coverage is per person-day: a direct row goes only when an 'av:' row
      // stands for that same technician on that same day with the same kind
      // and part of the day. The old sync wrote every calendar day, the
      // projection only working days, so weekends, holidays and other
      // non-working days of a leave keep their direct rows (and are listed).
      const appByDay = new Map(); // "<technicianId>|<day>" -> 'av:' rows
      for (const a of appRows || []) {
        const k = `${a.technicianId}|${dayKey(a.leaveDate)}`;
        if (!appByDay.has(k)) appByDay.set(k, []);
        appByDay.get(k).push(a);
      }
      const replace = [];
      for (const d of direct) {
        const covered = (appByDay.get(`${d.technicianId}|${dayKey(d.leaveDate)}`) || []).some((a) => sameLeaveRow(d, a, avTypes || []));
        if (covered) replace.push(d.id);
        else kept.push(d);
      }
      if (replace.length) {
        const chunks = [];
        for (let i = 0; i < replace.length; i += 500) chunks.push(replace.slice(i, i + 500));
        // All or nothing, and only ever upcoming leave-days the old sync wrote.
        const results = await prisma.$transaction(chunks.map((ids) => prisma.technicianLeave.deleteMany({ where: { id: { in: ids }, leaveDate: { gte: from }, NOT: notVt } })));
        directRowsReplaced = results.reduce((s, res) => s + (res?.count || 0), 0);
      }
    }
    if (kept.length) kept = await this._describeKeptRows(kept);
    return { handedOver, directRowsReplaced, keptUnmatched: kept, requestsChecked: (requests || []).length, failed };
  }

  /** Kept leave-days, one line per person and Vacation Tracker leave: { technicianId, technicianName, workspaceId, leaveType, category, dates }. */
  async _describeKeptRows(rows) {
    const ids = [...new Set(rows.map((r) => r.technicianId))];
    const techs = await Promise.resolve()
      .then(() => prisma.technician.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }))
      .catch(() => []);
    const nameOf = new Map((techs || []).map((t) => [t.id, t.name]));
    const groups = new Map();
    for (const r of rows) {
      const k = `${r.workspaceId}|${r.technicianId}|${r.vtLeaveId}`;
      if (!groups.has(k)) {
        groups.set(k, {
          technicianId: r.technicianId, technicianName: nameOf.get(r.technicianId) || null, workspaceId: r.workspaceId,
          leaveType: r.leaveTypeName || null, category: r.category || null, dates: [],
        });
      }
      groups.get(k).dates.push(dayKey(r.leaveDate));
    }
    return [...groups.values()]
      .map((g) => ({ ...g, dates: [...new Set(g.dates)].sort() }))
      .sort((a, b) => a.dates[0].localeCompare(b.dates[0]) || a.technicianId - b.technicianId);
  }

  /**
   * Opening balances from Vacation Tracker's Leave Balance Report (CSV/Excel
   * pasted as CSV). Columns (case-insensitive): email, leave type,
   * remaining OR (entitlement + taken + brought forward). Writes one 'import'
   * adjustment per row so remaining matches VT for the year.
   */
  async importBalancesCsv(actor, { csv, year }) {
    await this.assertAdmin(actor);
    const rows = parseCsv(String(csv || ''));
    if (rows.length < 2) throw new ValidationError('Paste the CSV including its header row');
    const header = rows[0].map(lc);
    const col = (...names) => header.findIndex((h) => names.some((n) => h === n || h.includes(n)));
    const iEmail = col('email');
    const iType = col('leave type', 'leavetype', 'type');
    const iRemaining = col('remaining', 'available');
    if (iEmail < 0 || iType < 0 || iRemaining < 0) throw new ValidationError('The CSV needs Email, Leave type and Remaining columns');
    const settings = await this.getSettings();
    const y = Number(year) || leaveYearOf(new Date(), settings.yearStartMonth);
    const types = await prisma.avLeaveType.findMany({ where: { tracksBalance: true } });
    let written = 0;
    const problems = [];
    for (const r of rows.slice(1)) {
      const email = lc(r[iEmail]);
      const typeName = lc(r[iType]);
      const target = Number(String(r[iRemaining] || '').replace(/[^0-9.-]/g, ''));
      if (!email || !typeName || !Number.isFinite(target)) continue;
      const type = types.find((t) => lc(t.name) === typeName || (Array.isArray(t.vtLeaveTypeNames) && t.vtLeaveTypeNames.map(lc).includes(typeName)));
      if (!type) { problems.push(`${email}: no balance-tracked type matches "${r[iType]}"`); continue; }
      const person = await prisma.avPerson.findUnique({ where: { email } });
      if (!person) { problems.push(`${email}: not a Ticket Pulse user`); continue; }
      const current = await this._balanceFor(person, type, y, settings);
      const delta = Math.round((target - current.remaining) * 100) / 100;
      if (delta === 0) continue;
      await prisma.avBalanceAdjustment.create({ data: { email, leaveTypeId: type.id, year: y, kind: 'import', days: delta, note: 'Opening balance from Vacation Tracker', actor: lc(actor.email) } });
      written += 1;
    }
    return { written, problems: problems.slice(0, 50), year: y };
  }
}

/**
 * The leave type ids switched off for someone in `workspaceIds`: a type is off
 * only when every one of those workspaces has switched it off (on in one is
 * enough). No workspace: nothing is off.
 */
export function typesOffForWorkspaces(offRows, workspaceIds) {
  const ws = [...new Set((workspaceIds || []).map(Number).filter((n) => Number.isInteger(n)))];
  if (!ws.length) return new Set();
  const offIn = new Map();
  for (const r of offRows || []) {
    const id = Number(r.leaveTypeId);
    if (!offIn.has(id)) offIn.set(id, new Set());
    offIn.get(id).add(Number(r.workspaceId));
  }
  const out = new Set();
  for (const [id, set] of offIn) if (ws.every((w) => set.has(w))) out.add(id);
  return out;
}

function daysSpan(a, b) {
  return Math.round((toDay(b).getTime() - toDay(a).getTime()) / 86400000);
}

function guessProvince(name) {
  const n = lc(name);
  if (/vancouver|victoria|kamloops|kelowna|burnaby|nanaimo|prince george|bc\b/.test(n)) return 'BC';
  if (/calgary|edmonton|alberta|ab\b/.test(n)) return 'AB';
  if (/toronto|ottawa|ontario|on\b/.test(n)) return 'ON';
  if (/montr|qu[eé]bec/.test(n)) return 'QC';
  if (/yellowknife/.test(n)) return 'NT';
  if (/whitehorse/.test(n)) return 'YT';
  return null;
}

function guessAvailability(name) {
  if (/home|remote|wfh/.test(name)) return 'WFH';
  if (/site|field|travel|trip/.test(name)) return 'ONSITE';
  return 'OFF';
}

/**
 * Where a request stands with Vacation Tracker, in words (QA 10-21 #1):
 * imported from it, written to it, or why not.
 */
export function vacationTrackerState(r, { retired = false } = {}) {
  // QA 11-16: imported from Accounting's shared calendar; never sent anywhere.
  if (r.source === CAL_SOURCE) {
    if (r.status === 'cancelled' && r.events && calCancelledByPerson(r.events)) return { state: 'cancelled', label: 'From the shared calendar; cancelled here' };
    return { state: 'imported', label: 'From the shared calendar' };
  }
  // 26 Nov 2026: Vacation Tracker is retired; its bookings live here now.
  if (r.source === 'vacation_tracker' && retired) return { state: 'imported', label: 'Booked in Vacation Tracker' };
  if (r.source === 'vacation_tracker') {
    // QA 11-09 #2: cancelled in Ticket Pulse — and was Vacation Tracker told?
    if (r.status === 'cancelled' && r.events && cancelledInTicketPulse(r.events)) {
      return r.events.some((e) => e.kind === 'vt_cancelled')
        ? { state: 'cancelled', label: 'Came from Vacation Tracker; cancelled here and there' }
        : { state: 'skipped', label: 'Came from Vacation Tracker; cancelled here only, still in Vacation Tracker' };
    }
    return { state: 'imported', label: 'Came from Vacation Tracker' };
  }
  const vt = (r.events || []).filter((e) => String(e.kind || '').startsWith('vt_'));
  const last = vt[vt.length - 1] || null;
  if (last?.kind === 'vt_cancelled') return { state: 'cancelled', label: 'Cancelled in Vacation Tracker too' };
  if (isVtExternalId(r.externalId) || last?.kind === 'vt_written') return { state: 'written', label: 'Added to Vacation Tracker' };
  if (last?.kind === 'vt_write_skipped') {
    const reason = String(last.details?.reason || '');
    const type = /matches "([^"]+)"/.exec(reason)?.[1];
    if (type) return { state: 'skipped', label: `Not in Vacation Tracker: it has no "${type}" leave type` };
    if (/not a vacation tracker user/i.test(reason)) return { state: 'skipped', label: 'Not in Vacation Tracker: this person is not a user there' };
    return { state: 'skipped', label: `Not in Vacation Tracker${reason ? `: ${reason}` : ''}` };
  }
  if (last?.kind === 'vt_write_failed') return { state: 'failed', label: `Vacation Tracker refused it: ${String(last.details?.error || 'unknown error').slice(0, 160)}` };
  if (retired) return { state: 'not_sent', label: 'Not sent: Vacation Tracker is retired' };
  if (r.status !== 'approved') return { state: 'not_sent', label: 'Only approved requests go to Vacation Tracker' };
  return { state: 'waiting', label: 'Not sent to Vacation Tracker yet' };
}

export function serializeRequest(r) {
  return {
    id: r.id,
    email: r.email,
    leaveTypeId: r.leaveTypeId,
    startDate: dayKey(r.startDate),
    endDate: dayKey(r.endDate),
    dayPart: r.dayPart,
    startMinute: r.startMinute,
    endMinute: r.endMinute,
    days: num(r.days),
    hours: num(r.hours),
    note: r.note,
    // Site visits (25 Nov 2026): the office, or the "Other site" text.
    siteOfficeId: r.siteOfficeId ?? null,
    siteLocation: r.siteLocation ?? null,
    sitePlace: sitePlaceOf(r),
    // Site-visit travel time (QA 12-21 #5): local minutes, null = none that way.
    travelOutStartMinute: r.travelOutStartMinute ?? null,
    travelOutMinutes: r.travelOutMinutes ?? null,
    travelBackStartMinute: r.travelBackStartMinute ?? null,
    travelBackMinutes: r.travelBackMinutes ?? null,
    status: r.status,
    decision: r.decision || null,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    source: r.source,
    inVacationTracker: isVtExternalId(r.externalId),
    wantsOutlookEvent: r.wantsOutlookEvent,
    wantsAutoReply: r.wantsAutoReply,
    createdAt: r.createdAt,
    events: r.events ? r.events.map((e) => ({ kind: e.kind, actor: e.actor, details: e.details, createdAt: e.createdAt })) : undefined,
  };
}

export function describeRange(r) {
  const s = dayKey(r.startDate);
  const e = dayKey(r.endDate);
  const fmt = (k) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const part = r.dayPart === 'am' ? ' (morning)' : r.dayPart === 'pm' ? ' (afternoon)' : r.dayPart === 'hours' && (r.startMinute !== null && r.startMinute !== undefined)
    ? ` (${hhmm(r.startMinute)}–${hhmm(r.endMinute)})` : '';
  return s === e ? `${fmt(s)}${part}` : `${fmt(s)} – ${fmt(e)}${part}`;
}

export function describeAmount(r, type = null) {
  if (type?.unit === 'hour' || r.dayPart === 'hours') {
    const h = num(r.hours);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = num(r.days);
  return `${d} day${d === 1 ? '' : 's'}`;
}

function hhmm(m) {
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  return `${h}:${mm}`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Outlook-safe: no gradients, explicit colours, bgcolor on cells. Exported for
// the approvers' morning list when Teams cannot reach them (MEGA 11-14 Part I).
export function emailHtml({ title, lines = [], button = null }) {
  const body = lines.filter(Boolean).map((l) => `<p style="margin:0 0 8px;color:#334155;font-size:14px;line-height:1.5">${escapeHtml(l)}</p>`).join('');
  const btn = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:12px"><tr><td bgcolor="#2563eb" style="background-color:#2563eb;border-radius:8px"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:10px 16px;color:#ffffff;font-weight:600;font-size:14px;text-decoration:none">${escapeHtml(button.label)}</a></td></tr></table>`
    : '';
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px"><h2 style="margin:0 0 12px;color:#0f172a;font-size:18px">${escapeHtml(title)}</h2>${body}${btn}<p style="margin:16px 0 0;color:#64748b;font-size:12px">Ticket Pulse · Vacation Pulse</p></div>`;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === '\t') { row.push(cell.trim()); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell.trim()); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

const availabilityService = new AvailabilityService();
export default availabilityService;
