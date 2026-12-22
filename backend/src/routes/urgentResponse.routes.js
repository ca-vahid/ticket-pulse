import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AuthorizationError, ValidationError } from '../utils/errors.js';
import { identityBeforeAuth, requireAdmin } from '../middleware/auth.js';
import { readAckToken } from '../services/urgentResponse/ackToken.js';
import settingsService from '../services/urgentResponse/settingsService.js';
import onCallService from '../services/urgentResponse/onCallService.js';
import workspaceCoordinatorService from '../services/workspaceCoordinatorService.js';
import { URGENT_RESPONSE_MODES } from '../services/urgentResponse/rules.js';
import ispInfoRoutes from './ispInfo.routes.js';

/**
 * Urgent response (plans/URGENT_RESPONSE_PLAN.md). Mounted at
 * /api/urgent-response behind requireAuth + requireWorkspace +
 * requireWorkspaceMemberOrAgent (see routes/index.js): agents have no
 * workspace_access row, and the on-call schedule and the cover requests are
 * theirs to read and answer.
 *
 *   GET  /status                          any member or agent — the mode, and whether an on-call order is saved
 *   GET  /on-call                         the schedule (weeks, days, faces, rotation order), who is on call now, me
 *   GET  /on-call/requests/mine           open cover requests waiting for my answer
 *   POST /on-call/requests/:id/respond    accept | decline (first accept wins)
 *   /isp/*                                Emergency ISP information — its own gate (ispInfo.routes.js)
 *   everything else                       workspace admins (requireAdmin)
 *
 * GET /settings also carries `groupCoordinators`: the groups with their own
 * coordinator / backup (edited in Settings → Groups, groupCoordinatorService),
 * and `workspaceCoordinators` (GET/PUT /coordinators, workspaceCoordinatorService).
 *
 * "Me" is the signed-in person's ACTIVE technician row in this workspace,
 * matched by e-mail — the same rule as the ticket routes (resolveTicketActor).
 * The engine (urgentResponseService) is imported lazily: it reaches into the
 * big ticket services, and this router must load without them.
 */
const router = express.Router();

const sessionUser = (req) => req.session?.user ?? req.user ?? null;
const engine = async () => (await import('../services/urgentResponse/urgentResponseService.js')).default;

async function myTechnician(req) {
  return settingsService.technicianForEmail(req.workspaceId, sessionUser(req)?.email);
}

/**
 * May this person change the rotation (the same rule as requireAdmin, asked
 * quietly: the page only uses it to show a link to Settings)? Never throws.
 */
async function canManage(req) {
  try {
    const user = sessionUser(req);
    if (user?.role === 'admin') return true;
    if (!user?.email || !req.workspaceId) return false;
    const { default: wsRepo } = await import('../services/workspaceRepository.js');
    return (await wsRepo.getAccessRole(user.email, req.workspaceId)) === 'admin';
  } catch {
    return false;
  }
}

function idParam(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError('That id is not valid');
  return id;
}

// ---- any member (agents included) -------------------------------------------

router.get('/status', asyncHandler(async (req, res) => {
  // The SAVED order only: a suggested one is not in force, so there is no schedule to show yet.
  const saved = await settingsService.getSettings(req.workspaceId, { suggest: false });
  res.json({
    success: true,
    data: {
      mode: URGENT_RESPONSE_MODES.includes(saved?.mode) ? saved.mode : 'off',
      onCall: Array.isArray(saved?.onCallOrder) && saved.onCallOrder.length > 0,
    },
  });
}));

router.get('/on-call', asyncHandler(async (req, res) => {
  const now = new Date();
  // The page draws faces, a calendar and the rotation: one read gives it all (one photo per person).
  const plan = await onCallService.board(req.workspaceId, { from: now, weeks: req.query.weeks || 12 });
  const current = await onCallService.current(req.workspaceId, now);
  const me = await myTechnician(req);
  const order = Array.isArray(plan.order) ? plan.order : [];
  res.json({
    success: true,
    data: {
      now,
      timezone: plan.timezone,
      handoverDay: plan.handoverDay,
      handoverTime: plan.handoverTime,
      current: {
        technician: current.technician ? { id: current.technician.id, name: current.technician.name } : null,
        scheduled: current.scheduled,
        cover: current.cover,
        until: current.until,
        onLeaveNoCover: current.onLeaveNoCover === true,
        week: current.week || null,
      },
      weeks: plan.weeks,
      order,
      people: plan.people || {},
      days: plan.days || [],
      holidays: plan.holidays || [],
      previous: plan.previous || null,
      next: plan.next || null,
      me: { technicianId: me?.id ?? null, inRotation: me ? order.includes(me.id) : false, canManage: await canManage(req) },
    },
  });
}));

router.get('/on-call/requests/mine', asyncHandler(async (req, res) => {
  const me = await myTechnician(req);
  const mine = me ? await onCallService.requestsFor(me.id, { workspaceId: req.workspaceId }) : [];
  // The dates of a request are told in the workspace zone, like the schedule.
  const timezone = mine.length ? await settingsService.timezone(req.workspaceId) : null;
  res.json({ success: true, data: mine.map((r) => ({ ...r, timezone })) });
}));

router.post('/on-call/requests/:id/respond', asyncHandler(async (req, res) => {
  const answer = req.body?.answer;
  if (!['accept', 'decline'].includes(answer)) throw new ValidationError('Answer with "accept" or "decline"');
  const me = await myTechnician(req);
  if (!me) throw new ValidationError('Only technicians of this workspace can answer a cover request');
  res.json({ success: true, data: await onCallService.respond(idParam(req), me.id, answer, { workspaceId: req.workspaceId }) });
}));

// ---- the owner of an urgent ticket (QA 12-21) --------------------------------

/** "I'm on it" from the ticket page: the signed-in person must be the one it is with. */
router.post('/tickets/:id/ack', asyncHandler(async (req, res) => {
  const me = await myTechnician(req);
  if (!me) throw new AuthorizationError("Only the person it's assigned to can mark this", 'not_owner');
  const service = await engine();
  res.json({
    success: true,
    data: await service.acknowledge({
      ticketId: idParam(req), technicianId: me.id, via: 'page', workspaceId: req.workspaceId,
    }),
  });
}));

/** The owner's view heartbeat (optional sensor, off by default). Quietly does nothing for anyone else. */
router.post('/tickets/:id/viewing', asyncHandler(async (req, res) => {
  const me = await myTechnician(req);
  if (!me) return res.json({ success: true, data: { paused: false, reason: 'not_owner' } });
  const service = await engine();
  return res.json({ success: true, data: await service.ownerViewing({ ticketId: idParam(req), technicianId: me.id, workspaceId: req.workspaceId }) });
}));

// Emergency ISP information (QA 12-15 item 3): the On-call page's second tab.
// Its own gate (the rotation and admins read, admins edit), so it sits above requireAdmin.
router.use('/isp', ispInfoRoutes);

// ---- workspace admins ------------------------------------------------------------

router.use(requireAdmin);

router.get('/settings', asyncHandler(async (req, res) => {
  const settings = await settingsService.getSettings(req.workspaceId);
  const technicians = await settingsService.listTechnicians(req.workspaceId);
  const teamsEnabled = await settingsService.teamsEnabled(req.workspaceId);
  const timezone = await settingsService.timezone(req.workspaceId);
  // The Rules tab lists the groups that have their own coordinator (set in Settings → Groups).
  const groupCoordinators = await import('../services/groupCoordinatorService.js')
    .then(({ default: groups }) => groups.listWithNames(req.workspaceId))
    .catch(() => []);
  // The workspace coordinators (up to three and how they are used); the old single one when none is saved.
  const workspaceCoordinators = await workspaceCoordinatorService.getEffective(req.workspaceId, { legacyId: settings?.coordinatorTechnicianId ?? null })
    .catch(() => null);
  res.json({
    success: true,
    data: {
      settings, technicians, teamsEnabled, onCallOrderSuggested: settings.onCallOrderSuggested === true, timezone, groupCoordinators, workspaceCoordinators,
    },
  });
}));

router.put('/settings', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await settingsService.updateSettings(req.workspaceId, req.body || {}, sessionUser(req)) });
}));

/** The workspace coordinators: { technicianIds (0–3, in order), mode: 'first_available' | 'all' }. */
router.get('/coordinators', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await workspaceCoordinatorService.getEffective(req.workspaceId) });
}));

router.put('/coordinators', asyncHandler(async (req, res) => {
  const body = req.body || {};
  res.json({
    success: true,
    data: await workspaceCoordinatorService.set(req.workspaceId, { technicianIds: body.technicianIds, mode: body.mode }, sessionUser(req)),
  });
}));

router.get('/settings/changes', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await settingsService.listChanges(req.workspaceId, { limit: req.query.limit }) });
}));

/** What a draft of the settings would have done over the last days. Writes nothing. */
router.post('/preview', asyncHandler(async (req, res) => {
  const { days, ...draft } = req.body || {};
  const service = await engine();
  res.json({ success: true, data: await service.preview(req.workspaceId, draft.settings && typeof draft.settings === 'object' ? draft.settings : draft, { days: Number(days) || 30 }) });
}));

router.get('/actions', asyncHandler(async (req, res) => {
  const service = await engine();
  res.json({
    success: true,
    data: await service.listActions(req.workspaceId, {
      limit: req.query.limit, before: req.query.before, layer: req.query.layer || null, shadow: req.query.shadow ?? null,
    }),
  });
}));

router.get('/stats', asyncHandler(async (req, res) => {
  const service = await engine();
  res.json({ success: true, data: await service.stats(req.workspaceId, { days: req.query.days }) });
}));

router.post('/actions/:id/undo', asyncHandler(async (req, res) => {
  const service = await engine();
  // The id must be a row of THIS workspace before anything is moved back.
  const row = await service.getAction(req.workspaceId, idParam(req));
  res.json({ success: true, data: { action: await service.undo(row.id, sessionUser(req)) } });
}));

router.post('/on-call/covers', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await onCallService.createCover(req.workspaceId, req.body || {}, sessionUser(req)) });
}));

router.delete('/on-call/covers/:id', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await onCallService.cancelCover(req.workspaceId, idParam(req), sessionUser(req)) });
}));

router.post('/on-call/requests', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await onCallService.createRequest(req.workspaceId, req.body || {}, sessionUser(req)) });
}));

router.post('/on-call/requests/:id/cancel', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await onCallService.cancelRequest(req.workspaceId, idParam(req), sessionUser(req)) });
}));

export default router;

// ---- "I'm on it" links (QA 12-21), mounted at /api/urgent-ack/public before requireAuth ----
//
//   GET  /:token   what the page shows (the ticket, whose it is, whether it can still be marked)
//   POST /:token   mark it (a press, never a GET: mail scanners open links)
//
// Review round 1: an e-mail or Teams link needs the owner signed in (no
// session = "sign in first"); a text link works without signing in but expires
// at the incident's next deadline (at most an hour). A signed-in somebody else,
// or a ticket that has moved on, gets "Only the person it's assigned to can mark this".

export const urgentAckPublicRouter = express.Router();

const TOKEN_WORDS = {
  malformed: 'This link is not complete. Open the ticket in Ticket Pulse instead.',
  bad_signature: 'This link is not valid. Open the ticket in Ticket Pulse instead.',
  expired: 'This link has expired. Open the ticket in Ticket Pulse instead.',
};
const SIGN_IN_WORDS = 'Sign in to Ticket Pulse to mark it — only the person it is assigned to can.';
const NOT_OWNER_WORDS = "Only the person it's assigned to can mark this";

async function ackTicketView(ticketId) {
  const { default: prisma } = await import('../services/prisma.js');
  const { ticketDisplayRef } = await import('../utils/ticketOrigin.js');
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true, subject: true, assignedTechId: true,
      assignedTech: { select: { name: true } },
    },
  }).catch(() => null);
  if (!ticket) return null;
  return {
    id: ticket.id,
    workspaceId: ticket.workspaceId,
    ref: ticketDisplayRef(ticket),
    subject: ticket.subject || null,
    assignedTechId: ticket.assignedTechId,
    ownerFirstName: String(ticket.assignedTech?.name || '').trim().split(/\s+/)[0] || null,
  };
}

/**
 * Who is pressing: 'none' (not signed in), 'owner' (the signed-in person is the
 * token's technician in the ticket's workspace) or 'other'.
 */
async function presser(req, ticket, technicianId) {
  const email = identityBeforeAuth(req)?.email;
  if (!email || !ticket) return 'none';
  const me = await settingsService.technicianForEmail(ticket.workspaceId, email).catch(() => null);
  return me && me.id === technicianId ? 'owner' : 'other';
}

const needsSignIn = (channel) => channel === 'email' || channel === 'teams';

urgentAckPublicRouter.get('/:token', asyncHandler(async (req, res) => {
  const read = readAckToken(req.params.token);
  if (!read.ok) return res.json({ success: true, data: { state: 'invalid', message: TOKEN_WORDS[read.reason] || TOKEN_WORDS.bad_signature } });
  const ticket = await ackTicketView(read.ticketId);
  if (!ticket) return res.json({ success: true, data: { state: 'invalid', message: TOKEN_WORDS.bad_signature } });
  const shown = { ref: ticket.ref, subject: ticket.subject };
  const who = await presser(req, ticket, read.technicianId);
  if (ticket.assignedTechId !== read.technicianId || who === 'other') {
    return res.json({ success: true, data: { state: 'not_owner', message: `${NOT_OWNER_WORDS}.`, ticket: shown } });
  }
  if (needsSignIn(read.channel) && who === 'none') {
    return res.json({ success: true, data: { state: 'sign_in', message: SIGN_IN_WORDS, ticket: shown, channel: read.channel } });
  }
  return res.json({
    success: true, data: { state: 'ready', ticket: { ...shown, ownerFirstName: ticket.ownerFirstName }, channel: read.channel, expiresAt: read.expiresAt },
  });
}));

urgentAckPublicRouter.post('/:token', asyncHandler(async (req, res) => {
  const read = readAckToken(req.params.token);
  if (!read.ok) return res.status(410).json({ success: false, code: `ack_${read.reason}`, message: TOKEN_WORDS[read.reason] || TOKEN_WORDS.bad_signature });
  const ticket = await ackTicketView(read.ticketId);
  const who = await presser(req, ticket, read.technicianId);
  if (who === 'other') throw new AuthorizationError(NOT_OWNER_WORDS, 'not_owner');
  if (needsSignIn(read.channel) && who === 'none') {
    return res.status(401).json({ success: false, code: 'sign_in_required', message: SIGN_IN_WORDS });
  }
  const service = await engine();
  const result = await service.acknowledge({
    ticketId: read.ticketId,
    technicianId: read.technicianId,
    via: read.channel,
    jti: read.jti,
    userAgent: read.channel === 'sms' ? String(req.headers['user-agent'] || '').slice(0, 300) : null,
  });
  return res.json({ success: true, data: { ...result, state: result.acknowledged ? 'done' : 'nothing' } });
}));