/**
 * Availability (plans/AVAILABILITY_TRACKER_PLAN.md, Oct 2026) — the native
 * Vacation Tracker replacement. Company-level: mounted after requireAuth and
 * before workspace enforcement, so every Ticket Pulse user (agents included)
 * can book their own time away. Settings writes are admin-only inside the
 * service; approvals are checked per request.
 */
import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AuthenticationError } from '../utils/errors.js';
import availabilityService from '../services/availability/availabilityService.js';
import { isVacationTrackerRetired } from '../services/availability/vtRetirement.js';

const router = express.Router();

const me = (req) => {
  const user = req.session?.user ?? req.user;
  if (!user?.email) throw new AuthenticationError('Authentication required');
  return user;
};
const ok = (res, data) => res.json({ success: true, data });
// 5 Oct 2026: the team calendar shows the workspace you are in (the app sends
// X-Workspace-Id on every call); the service checks you belong to it.
const wsOf = (req) => {
  const raw = req.headers['x-workspace-id'] ?? me(req).selectedWorkspaceId ?? null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

let seeded = null;
// Every Ticket Pulse user is a person here: the roster refreshes on first use
// and every 6 h (3 Oct 2026 — the calendar showed only whoever had visited).
const PEOPLE_SYNC_MS = 6 * 60 * 60 * 1000;
let peopleSyncedAt = 0;
let peopleSync = null;
router.use(asyncHandler(async (_req, _res, next) => {
  if (!seeded) seeded = availabilityService.ensureSeed().catch((err) => { seeded = null; throw err; });
  await seeded;
  if (!peopleSync && Date.now() - peopleSyncedAt > PEOPLE_SYNC_MS) {
    peopleSync = availabilityService.syncPeople()
      .then(() => { peopleSyncedAt = Date.now(); })
      .catch(() => {})
      .finally(() => { peopleSync = null; });
    if (!peopleSyncedAt) await peopleSync; // first time: wait so the calendar is complete
  }
  next();
}));

// --- everyone ---------------------------------------------------------------

router.get('/me', asyncHandler(async (req, res) => {
  const user = me(req);
  const person = await availabilityService.ensurePerson(user);
  const [settings, types, offices, balances, isAdmin, pending, adminHere, workday] = await Promise.all([
    availabilityService.getSettings(),
    // 26 Nov 2026: each type says whether this person can book it (bookable),
    // after the per-workspace switches; the form offers only those.
    availabilityService.leaveTypesFor(user),
    availabilityService.listOffices(),
    availabilityService.balances(person.email),
    availabilityService.isAdmin(user),
    availabilityService.listPendingFor(user),
    // Dec 2026: "Booking for" someone else is offered to the admins of the workspace on screen.
    wsOf(req) ? availabilityService.canAdministerWorkspace(user, wsOf(req)) : false,
    // QA 12-21 review: a site visit's travel times are in the person's own zone; the day bar uses their shift.
    availabilityService.personWorkday(person.email, wsOf(req)),
  ]);
  ok(res, {
    person: { ...person, dailyHours: Number(person.dailyHours), ...workday },
    settings: {
      yearStartMonth: settings.yearStartMonth,
      outlookEventsEnabled: settings.outlookEventsEnabled,
      autoRepliesEnabled: settings.autoRepliesEnabled,
      purposeNotice: settings.purposeNotice,
    },
    leaveTypes: types,
    offices,
    balances,
    isAdmin,
    adminHere: Boolean(adminHere),
    // The badge counts what is waiting for THIS person; a super admin's
    // step-in list (other people's approvals) is not their to-do.
    pendingApprovals: pending.filter((r) => r.mine !== false).length,
    otherApprovals: pending.filter((r) => r.mine === false).length,
  });
}));

router.get('/requests/mine', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.listMine(me(req), { year: req.query.year ? Number(req.query.year) : null }));
}));

router.post('/requests/preview', asyncHandler(async (req, res) => {
  // Dec 2026: the workspace on screen decides whether its admin may book a one-time exception.
  ok(res, await availabilityService.preview(me(req), req.body || {}, { workspaceId: wsOf(req) }));
}));

router.post('/requests', asyncHandler(async (req, res) => {
  const body = req.body || {};
  ok(res, await availabilityService.submit(me(req), body, { onBehalfOf: body.onBehalfOf || null, workspaceId: wsOf(req) }));
}));

router.get('/requests/:id', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.getRequest(req.params.id, me(req)));
}));

// Change a request that is still waiting (Nov 2026); the rules run again.
router.patch('/requests/:id', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.updateRequest(req.params.id, me(req), req.body || {}));
}));

router.post('/requests/:id/cancel', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.cancelRequest(req.params.id, me(req), req.body?.reason || null));
}));

router.get('/calendar', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.calendar(me(req), {
    from: req.query.from, to: req.query.to, officeId: req.query.officeId || null, groupId: req.query.groupId || null, workspaceId: wsOf(req),
  }));
}));

router.get('/roster', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.roster(me(req), wsOf(req)));
}));

router.get('/holidays/upcoming', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.upcomingHolidays({ limit: req.query.limit ? Number(req.query.limit) : 4 }));
}));

router.get('/out-today', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.outToday(me(req), { workspaceId: wsOf(req) }));
}));

// --- approvers --------------------------------------------------------------

router.get('/approvals', asyncHandler(async (req, res) => {
  ok(res, await availabilityService.listPendingFor(me(req)));
}));

// The side-rail badge: requests waiting for this person's decision.
router.get('/approvals/count', asyncHandler(async (req, res) => {
  ok(res, { count: await availabilityService.pendingCountFor(me(req)) });
}));

router.post('/requests/:id/decision', asyncHandler(async (req, res) => {
  const { action, note } = req.body || {};
  ok(res, await availabilityService.decideRequest(req.params.id, action, me(req), note || null));
}));

// --- admin (checked in the service) ------------------------------------------

router.get('/admin/config', asyncHandler(async (req, res) => {
  const user = me(req);
  await availabilityService.assertAdmin(user);
  // QA 10-05 #2: every person still comes back (approver pickers and names
  // need the whole company), each marked inWorkspace so the People and
  // Balances lists show only the workspace the admin is in.
  const [settings, types, offices, groups, rules, people, roster, vtRetired, typeAccess] = await Promise.all([
    availabilityService.getSettings(),
    availabilityService.listLeaveTypes({ includeInactive: true }),
    availabilityService.listOffices(),
    availabilityService.listGroups(),
    availabilityService.listRules(),
    availabilityService.listPeople(),
    availabilityService.rosterFor(user, wsOf(req)),
    isVacationTrackerRetired(),
    availabilityService.leaveTypeAccess(user),
  ]);
  ok(res, {
    // 26 Nov 2026: once retired, the write-back switch and the import hide.
    settings: { ...settings, vtRetired },
    leaveTypes: types,
    // 26 Nov 2026: who may change the shared list, and the per-workspace switches this person owns.
    typeAccess,
    offices,
    groups,
    rules,
    people: people.map((p) => ({ ...p, dailyHours: Number(p.dailyHours), inWorkspace: roster.has(String(p.email).toLowerCase()) })),
  });
}));

router.patch('/admin/settings', asyncHandler(async (req, res) => ok(res, await availabilityService.updateSettings(req.body || {}, me(req)))));
router.post('/admin/offices', asyncHandler(async (req, res) => ok(res, await availabilityService.saveOffice(req.body || {}, me(req)))));
router.post('/admin/leave-types', asyncHandler(async (req, res) => ok(res, await availabilityService.saveLeaveType(req.body || {}, me(req)))));
// 26 Nov 2026: one shared type on or off for one workspace (super admins, or that workspace's admins).
router.put('/admin/leave-types/:id/workspaces/:workspaceId', asyncHandler(async (req, res) => ok(res, await availabilityService.setLeaveTypeWorkspace(me(req), {
  leaveTypeId: req.params.id, workspaceId: req.params.workspaceId, enabled: req.body?.enabled,
}))));
// 26 Nov 2026: who changed which Vacation Pulse setting, and when (50 a page).
router.get('/admin/changes', asyncHandler(async (req, res) => ok(res, await availabilityService.listSettingsChanges(me(req), { page: req.query.page ? Number(req.query.page) : 1 }))));
router.post('/admin/groups', asyncHandler(async (req, res) => ok(res, await availabilityService.saveGroup(req.body || {}, me(req)))));
router.delete('/admin/groups/:id', asyncHandler(async (req, res) => ok(res, await availabilityService.deleteGroup(req.params.id, me(req)))));
router.post('/admin/rules', asyncHandler(async (req, res) => ok(res, await availabilityService.saveRule(req.body || {}, me(req)))));
router.delete('/admin/rules/:id', asyncHandler(async (req, res) => ok(res, await availabilityService.deleteRule(req.params.id, me(req)))));
router.patch('/admin/people/:id', asyncHandler(async (req, res) => ok(res, await availabilityService.updatePerson(req.params.id, req.body || {}, me(req)))));
router.post('/admin/people/sync', asyncHandler(async (req, res) => {
  const user = me(req);
  await availabilityService.assertAdmin(user);
  ok(res, await availabilityService.syncPeople());
}));
// QA 10-21 #1: look up any person's requests, past and present.
router.get('/admin/requests', asyncHandler(async (req, res) => ok(res, await availabilityService.requestHistory(me(req), {
  email: req.query.email ? String(req.query.email) : null,
  status: req.query.status ? String(req.query.status) : null,
  leaveTypeId: req.query.leaveTypeId ? Number(req.query.leaveTypeId) : null,
  from: req.query.from ? String(req.query.from) : null,
  to: req.query.to ? String(req.query.to) : null,
  workspaceId: wsOf(req),
}))));
router.get('/admin/balances', asyncHandler(async (req, res) => ok(res, await availabilityService.balanceReport(me(req), { year: req.query.year ? Number(req.query.year) : null, workspaceId: wsOf(req) }))));
router.post('/admin/balances/adjust', asyncHandler(async (req, res) => ok(res, await availabilityService.adjustBalance(req.body || {}, me(req)))));
router.post('/admin/balances/import', asyncHandler(async (req, res) => ok(res, await availabilityService.importBalancesCsv(me(req), req.body || {}))));
// QA 11-09 #1: when the automatic (15-minute) and the last manual import ran.
router.get('/admin/import/vacation-tracker/status', asyncHandler(async (req, res) => ok(res, await availabilityService.vtImportStatus(me(req)))));
router.post('/admin/import/vacation-tracker', asyncHandler(async (req, res) => ok(res, await availabilityService.importFromVacationTracker(me(req), req.body || {}))));
// QA 11-16: Accounting's shared calendar → Vacation Pulse (Off / Shadow / Live).
// QA 12-21 #4: the workspace on screen only (super admins too).
router.get('/admin/import/shared-calendar/status', asyncHandler(async (req, res) => ok(res, await availabilityService.calendarImportStatus(me(req), { workspaceId: wsOf(req) }))));
router.put('/admin/import/shared-calendar/mode', asyncHandler(async (req, res) => ok(res, await availabilityService.setCalendarImportMode(me(req), req.body || {}, { currentWorkspaceId: wsOf(req) }))));
// 26 Nov 2026: retire Vacation Tracker. The status is for Vacation Pulse
// admins; the switch (which also runs the one-time handover) is super admins
// only. Both checked in the service.
router.get('/settings/vacation-tracker', asyncHandler(async (req, res) => ok(res, await availabilityService.vtRetirementStatus(me(req)))));
router.post('/settings/retire-vacation-tracker', asyncHandler(async (req, res) => ok(res, await availabilityService.retireVacationTracker(me(req)))));
router.post('/admin/reproject',asyncHandler(async (req, res) => ok(res, await availabilityService.reprojectAll(me(req), req.body || {}))));

export default router;
