import prisma from '../services/prisma.js';
import { recordAccessEvent, listAccessEvents, ACTIONS } from '../services/accessAuditService.js';
import express from 'express';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import { requireAuth, requireAdmin, requireGlobalAdmin, sessionUser } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { resolveUserAccess } from './auth.routes.js';
import workspaceRepository from '../services/workspaceRepository.js';
import settingsRepository from '../services/settingsRepository.js';
import availabilityService from '../services/availabilityService.js';
import llmConfigService from '../services/llmConfigService.js';
import noiseRuleService from '../services/noiseRuleService.js';
import scheduledSyncService from '../services/scheduledSyncService.js';
import { createFreshServiceClient } from '../integrations/freshservice.js';
import azureAdService from '../services/azureAdService.js';
import logger from '../utils/logger.js';
import { resolveTicketShortLink, RESERVED_WORKSPACE_SLUGS } from '../services/ticketShortLinkService.js';
import workspaceLinkNameService from '../services/workspaceLinkNameService.js';
import dashboardViewerService from '../services/dashboardViewerService.js';

const router = express.Router();

/** A workspace slug is the first part of its short ticket links, so it may not be a page name. */
function reservedSlugError(slug) {
  return RESERVED_WORKSPACE_SLUGS.includes(String(slug || '').trim().toLowerCase())
    ? `"${slug}" is the name of a page in Ticket Pulse; choose another short name for the workspace`
    : null;
}

router.use(requireAuth);

/**
 * GET /api/workspaces
 * List workspaces accessible to the current user.
 * Admins see all active workspaces; viewers see only granted ones.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.session?.user ?? req.user;
    const email = user?.email;
    const role = user?.role;

    let workspaces;
    if (role === 'admin') {
      workspaces = (await workspaceRepository.getAll()).map(ws => ({
        ...ws,
        role: 'admin',
      }));
    } else {
      // Union of access-row workspaces and technician workspaces (Phase A1
      // picker merge): a partial access grant must never hide the other
      // workspaces the user's technician profiles cover. Access role wins
      // the label; technician-only rows carry role 'agent'.
      workspaces = await workspaceRepository.getMergedWorkspaces(email);
    }
    // Short ticket links: each workspace's link name (/it/TP-10000).
    const linkNames = await workspaceLinkNameService.getLinkNames(workspaces).catch(() => ({}));
    workspaces = workspaces.map((ws) => ({ ...ws, linkName: linkNames[ws.id] || ws.slug }));

    res.json({ success: true, data: workspaces });
  }),
);

/**
 * Initialize a workspace with defaults (business hours, LLM, sync).
 * Noise rules intentionally start empty outside the IT workspace.
 */
async function initializeWorkspace(ws) {
  try {
    await availabilityService.initializeDefaultBusinessHours(ws.id);
  } catch (err) {
    logger.warn(`Failed to init business hours for workspace ${ws.id}:`, err.message);
  }
  try {
    await llmConfigService.initializeDefaultConfig(ws.id);
  } catch (err) {
    logger.warn(`Failed to init LLM config for workspace ${ws.id}:`, err.message);
  }
  try {
    await noiseRuleService.seedDefaults(ws.id);
  } catch (err) {
    logger.warn(`Failed to seed noise rules for workspace ${ws.id}:`, err.message);
  }
  try {
    await scheduledSyncService.startForWorkspace(ws);
    logger.info(`Started sync schedule for workspace "${ws.name}"`);
  } catch (err) {
    logger.warn(`Failed to start sync for workspace ${ws.id}:`, err.message);
  }
}

/**
 * GET /api/workspaces/discover
 * Fetch all workspaces from FreshService and cross-reference with DB.
 * Returns each workspace with status: active, inactive, or new.
 */
router.get(
  '/discover',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const fsConfig = await settingsRepository.getFreshServiceConfig();
    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey);

    const fsWorkspaces = await client.fetchWorkspaces();

    const dbWorkspaces = await workspaceRepository.getAll();
    const dbInactive = await workspaceRepository.getAllInactive();
    const dbMap = new Map();
    for (const ws of [...dbWorkspaces, ...dbInactive]) {
      dbMap.set(String(ws.freshserviceWorkspaceId), ws);
    }

    const linkNames = await workspaceLinkNameService.getLinkNames([...dbWorkspaces, ...dbInactive]).catch(() => ({}));
    const merged = fsWorkspaces.map(fsWs => {
      const fsId = String(fsWs.id);
      const dbWs = dbMap.get(fsId);

      let status = 'new';
      if (dbWs) {
        status = dbWs.isActive ? 'active' : 'inactive';
      }

      return {
        freshserviceId: fsWs.id,
        name: fsWs.name || `Workspace ${fsWs.id}`,
        description: fsWs.description || null,
        primary: fsWs.primary || false,
        status,
        dbWorkspace: dbWs ? { ...dbWs, linkName: linkNames[dbWs.id] || dbWs.slug } : null,
      };
    });

    res.json({ success: true, data: merged });
  }),
);

/**
 * POST /api/workspaces/activate
 * Activate a FreshService workspace: create DB record if needed,
 * initialize defaults, and start sync schedule.
 */
router.post(
  '/activate',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { freshserviceWorkspaceId, name, slug, defaultTimezone, syncIntervalMinutes } = req.body;

    if (!freshserviceWorkspaceId || !name) {
      return res.status(400).json({
        success: false,
        message: 'freshserviceWorkspaceId and name are required',
      });
    }

    const wsSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const slugError = reservedSlugError(wsSlug);
    if (slugError) return res.status(400).json({ success: false, message: slugError });

    let ws;
    const existing = await workspaceRepository.getByFreshserviceId(freshserviceWorkspaceId);

    if (existing) {
      ws = await workspaceRepository.update(existing.id, { isActive: true });
      logger.info(`Re-activated workspace: ${ws.name}`);
    } else {
      ws = await workspaceRepository.create({
        name,
        slug: wsSlug,
        freshserviceWorkspaceId,
        defaultTimezone: defaultTimezone || 'America/Vancouver',
        syncIntervalMinutes: syncIntervalMinutes || 5,
      });
      logger.info(`Created workspace: ${ws.name} (slug: ${ws.slug})`);
    }

    await initializeWorkspace(ws);

    res.status(201).json({ success: true, data: ws });
  }),
);

/**
 * POST /api/workspaces/native  { name, defaultTimezone?, internalDomains? }
 * "New workspace" (QA 11-24 #4): super admins only (global role admin; a
 * workspace admin gets 403 super_admin_required). Creates a Ticket Pulse-only
 * workspace — native ticketing on, no FreshService link — seeds statuses, a
 * default group and ticket types, gives the creator admin access and records
 * it in Access history. FreshService jobs skip it (utils/workspaceFsBinding.js).
 */
router.post(
  '/native',
  requireGlobalAdmin,
  asyncHandler(async (req, res) => {
    const { createNativeWorkspace } = await import('../services/workspaceCreationService.js');
    const actor = sessionUser(req);
    const { workspace, seeded, creatorGranted } = await createNativeWorkspace({
      name: req.body?.name,
      defaultTimezone: req.body?.defaultTimezone,
      internalDomains: req.body?.internalDomains,
      actorEmail: actor?.email || null,
    });
    await initializeWorkspace(workspace);
    await import('../services/holidayAutoloadService.js')
      .then(({ default: holidays }) => holidays.ensureHolidaysLoaded({ reason: 'workspace_created' }))
      .catch((err) => logger.warn(`Holidays not loaded for new workspace ${workspace.id}: ${err.message}`));
    await workspaceLinkNameService.refresh().catch(() => {});
    res.status(201).json({ success: true, data: { ...workspace, linkName: workspace.slug, seeded, creatorGranted } });
  }),
);

/**
 * GET /api/workspaces/users/search?q=<query>
 * Search Azure AD (GAL) for users by name or email prefix.
 * Used by the workspace access panel for autocomplete.
 */
router.get(
  '/users/search',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const q = (req.query.q || '').trim();
    if (q.length < 2) {
      return res.json({ success: true, data: [] });
    }
    if (!azureAdService.isConfigured()) {
      return res.status(400).json({ success: false, message: 'Azure AD is not configured' });
    }
    const results = await azureAdService.searchUsers(q, 8);
    res.json({ success: true, data: results });
  }),
);

/**
 * GET /api/workspaces/resolve-ticket?ref=TP-1876[&workspace=it]
 * Short ticket links (ticketpulse.bgcsaas.com/it/1876): every ticket matching the
 * reference in a workspace this user can open. Declared before /:id.
 */
router.get(
  '/resolve-ticket',
  asyncHandler(async (req, res) => {
    const result = await resolveTicketShortLink({
      ref: req.query.ref,
      workspace: req.query.workspace || null,
      user: sessionUser(req),
    });
    if (result.status === 'bad_ref') {
      return res.status(400).json({ success: false, message: 'Not a ticket number' });
    }
    if (result.status === 'unknown_workspace') {
      return res.json({ success: true, data: { matches: [], unknownWorkspace: true } });
    }
    res.json({ success: true, data: { matches: result.matches } });
  }),
);

/**
 * PUT /api/workspaces/:id/link-name { linkName } (admin): the short first part of
 * this workspace's ticket links. The slug (used by FreshService webhooks) is untouched.
 */
router.put(
  '/:id/link-name',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await workspaceLinkNameService.setLinkName(Number(req.params.id), req.body?.linkName);
    if (!result.ok) return res.status(400).json({ success: false, message: result.error });
    res.json({ success: true, data: { linkName: result.linkName } });
  }),
);

/**
 * GET /api/workspaces/:id
 */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const ws = await workspaceRepository.getById(Number(req.params.id));
    res.json({ success: true, data: ws });
  }),
);

/**
 * POST /api/workspaces
 * Create a new workspace (admin only). Initializes defaults and starts sync.
 */
router.post(
  '/',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { name, slug, freshserviceWorkspaceId, defaultTimezone, syncIntervalMinutes } = req.body;

    if (!name || !slug || !freshserviceWorkspaceId) {
      return res.status(400).json({
        success: false,
        message: 'name, slug, and freshserviceWorkspaceId are required',
      });
    }
    const slugError = reservedSlugError(slug);
    if (slugError) return res.status(400).json({ success: false, message: slugError });

    const ws = await workspaceRepository.create({
      name,
      slug,
      freshserviceWorkspaceId,
      defaultTimezone,
      syncIntervalMinutes,
    });

    logger.info(`Workspace created: ${name} (slug: ${slug})`);

    await initializeWorkspace(ws);

    res.status(201).json({ success: true, data: ws });
  }),
);

/**
 * PUT /api/workspaces/:id
 * Update workspace config (admin only).
 */
router.put(
  '/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const before = await workspaceRepository.getById(id).catch(() => null);
    if (req.body?.slug !== undefined) {
      const slugError = reservedSlugError(req.body.slug);
      if (slugError) return res.status(400).json({ success: false, message: slugError });
    }
    const ws = await workspaceRepository.update(id, req.body);
    // v3.8.91: a cadence change takes effect now, not at the next restart.
    const cadenceChanged = before && ws && (
      before.syncIntervalMinutes !== ws.syncIntervalMinutes
      || before.fastSyncIntervalMinutes !== ws.fastSyncIntervalMinutes
    );
    if (cadenceChanged && ws.isActive) {
      try {
        await scheduledSyncService.restart(ws.id);
        logger.info(`Workspace ${ws.name}: schedules restarted (full ${ws.syncIntervalMinutes}m, fast ${ws.fastSyncIntervalMinutes}m)`);
      } catch (err) {
        logger.warn(`Workspace ${ws.name}: schedule restart after cadence change failed (${err.message})`);
      }
    }
    res.json({ success: true, data: ws });
  }),
);

/**
 * POST /api/workspaces/select
 * Set the active workspace in the user's session.
 */
router.post(
  '/select',
  asyncHandler(async (req, res) => {
    const { workspaceId } = req.body;
    if (!workspaceId) {
      return res.status(400).json({ success: false, message: 'workspaceId is required' });
    }

    const ws = await workspaceRepository.getById(Number(workspaceId));

    // Verify the user has access to this workspace (live DB check). An
    // access row OR an active technician profile qualifies — the merged
    // picker (Phase A1) offers technician workspaces, so select must too.
    const sessionOrTokenUser = req.session?.user ?? req.user;
    const userRole = sessionOrTokenUser?.role;
    if (userRole !== 'admin') {
      const email = sessionOrTokenUser?.email;
      const wsRole = email ? await workspaceRepository.getAccessRole(email, ws.id) : null;
      const isTechnician = !wsRole && email
        ? await workspaceRepository.hasActiveTechnician(email, ws.id)
        : false;
      if (!wsRole && !isTechnician) {
        return res.status(403).json({ success: false, message: 'You do not have access to this workspace', code: 'workspace_access_denied' });
      }
    }

    if (req.session?.user) {
      req.session.user.selectedWorkspaceId = ws.id;
      req.session.user.selectedWorkspaceName = ws.name;
      req.session.user.selectedWorkspaceSlug = ws.slug;
    }

    const user = req.session?.user || req.user || {};

    // Live role refresh (Mega 08-23 AC2): re-resolve the role from the DB
    // before re-signing, so the fresh JWT carries the CURRENT role — a grant
    // or revoke made since login takes effect here, not at the next re-login.
    let effectiveRole = user.role;
    try {
      const resolved = await resolveUserAccess(String(user.email || '').toLowerCase(), user.role);
      effectiveRole = resolved.role;
      if (req.session?.user) {
        req.session.user.role = resolved.role;
        req.session.user.availableWorkspaces = resolved.availableWorkspaces;
      }
    } catch (err) {
      logger.warn('Live access refresh failed on /workspaces/select (keeping session role):', err.message);
    }

    const authToken = jwt.sign(
      {
        email: user.email,
        name: user.name,
        username: user.username || user.name,
        role: effectiveRole,
        selectedWorkspaceId: ws.id,
        ...(user.viewAs ? { viewAs: user.viewAs } : {}),
      },
      config.session.secret,
      { algorithm: 'HS256', expiresIn: config.session.jwtExpiresIn },
    );

    logger.info(`User ${user.email} selected workspace: ${ws.name}`);
    res.json({ success: true, data: { workspace: ws }, authToken });
  }),
);

/**
 * The only roles a workspace_access row may hold. Everything else is a 400 —
 * the old handler upserted `role || 'viewer'` raw, so any string became a
 * "role" (Mega 08-23 AC1 hardening).
 */
const ALLOWED_ACCESS_ROLES = ['readonly', 'viewer', 'reviewer', 'admin'];

/**
 * Bind the admin gate for the /:id/access + /:id/members routes to the
 * TARGET workspace (Mega 08-23 AC1 security fix).
 *
 * These routes are mounted BEFORE requireWorkspace (routes/index.js), so
 * req.workspaceId was never set here: requireAdmin refused every
 * workspace-scoped admin outright, and — had the middleware run — it would
 * have checked the client-controllable x-workspace-id header while the
 * handler mutated req.params.id (cross-workspace privilege escalation).
 *
 * Fix: derive req.workspaceId from the route param itself, so requireAdmin
 * verifies the caller's admin role against the exact workspace being read or
 * mutated. If a non-global-admin request carries a DIFFERENT ambient
 * workspace scope (header or session selection), refuse it explicitly with
 * 403 workspace_mismatch. Global admins may operate on any workspace.
 */
function scopeToTargetWorkspace(req, res, next) {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid workspace id' });
  }

  const user = sessionUser(req);
  if (user?.role !== 'admin') {
    const scopedRaw = req.headers['x-workspace-id'] ?? user?.selectedWorkspaceId ?? null;
    const scopedId = scopedRaw === null || scopedRaw === undefined || scopedRaw === ''
      ? null
      : Number(scopedRaw);
    if (scopedId !== null && !Number.isNaN(scopedId) && scopedId !== targetId) {
      logger.warn(`Workspace access route refused: ${user?.email || 'unknown'} scoped to workspace ${scopedId} targeted workspace ${targetId}`);
      return res.status(403).json({
        success: false,
        message: 'You can only manage access for your current workspace',
        code: 'workspace_mismatch',
      });
    }
  }

  req.workspaceId = targetId; // requireAdmin checks the role against the TARGET
  return next();
}

/**
 * GET /api/workspaces/:id/access
 * List access grants for a workspace (workspace admin of THAT workspace, or
 * global admin).
 */
router.get(
  '/:id/access',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const list = await workspaceRepository.getAccessList(req.workspaceId);
    res.json({ success: true, data: list });
  }),
);

/**
 * GET /api/workspaces/:id/members
 * App-access ∪ active-technician union for the Members panel (Mega 08-23 AC3):
 * [{ email, name, photoUrl, technicianId?, accessRole }] where accessRole is
 * 'viewer'|'reviewer'|'admin' or null for technician-only people (no app
 * access yet — the Marcus case). Same admin gate as the grant routes.
 */
router.get(
  '/:id/members',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const members = await workspaceRepository.getWorkspaceMembers(req.workspaceId);
    // A super admin sees everything whatever this list says: mark them so the
    // page can say so instead of offering a role that changes nothing.
    let superAdmins = new Set();
    try {
      const auth = await import('./auth.routes.js');
      superAdmins = new Set(await auth.getAdminEmails());
    } catch { /* the list is a hint for the page, never a reason to fail it */ }
    const flagged = Array.isArray(members)
      ? members.map((m) => ({ ...m, isSuperAdmin: superAdmins.has(String(m?.email || '').toLowerCase()) }))
      : members;
    res.json({ success: true, data: flagged });
  }),
);

/**
 * GET /api/workspaces/:id/dashboard-viewers
 * Dashboard view grant (QA 11-19 item 2): the technician ids an admin let open
 * the Dashboard read-only. Same admin gate as the access routes.
 */
router.get(
  '/:id/dashboard-viewers',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const technicianIds = await dashboardViewerService.getViewerIds(req.workspaceId);
    res.json({ success: true, data: { technicianIds } });
  }),
);

/**
 * PUT /api/workspaces/:id/dashboard-viewers/:technicianId  { enabled: boolean }
 * Turn "Can see the Dashboard" on or off for one member of THAT workspace.
 * Admin only. It changes nothing else the person can do.
 */
router.put(
  '/:id/dashboard-viewers/:technicianId',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const technicianIds = await dashboardViewerService.setDashboardViewer(
      req.workspaceId,
      req.params.technicianId,
      req.body?.enabled,
    );
    logger.info('Dashboard view grant changed', {
      actor: sessionUser(req)?.email || null,
      workspaceId: req.workspaceId,
      technicianId: Number(req.params.technicianId),
      enabled: req.body?.enabled === true,
    });
    const tech = await Promise.resolve()
      .then(() => prisma.technician.findFirst({ where: { id: Number(req.params.technicianId), workspaceId: req.workspaceId }, select: { name: true, email: true } }))
      .catch(() => null);
    await recordAccessEvent({
      workspaceId: req.workspaceId, actorEmail: sessionUser(req)?.email, action: ACTIONS.DASHBOARD_VIEW_CHANGED,
      targetEmail: tech?.email || null, targetLabel: tech?.name || `technician ${req.params.technicianId}`,
      newValue: req.body?.enabled === true ? 'on' : 'off',
    });
    res.json({ success: true, data: { technicianIds } });
  }),
);

/**
 * PUT /api/workspaces/:id/category-system  { mode: 'modern' | 'legacy' }
 * QA 12-01 #1: switch THIS workspace between the modern category system (the
 * Ticket Pulse category tree for analytics, classification and competencies)
 * and the legacy one. Admins of that workspace (and super admins); another
 * workspace's id is refused by scopeToTargetWorkspace. A workspace named in
 * the env lists is locked to modern (409 category_system_locked). It never
 * starts FreshService category write-back. Audited as category_system_changed.
 */
router.put(
  '/:id/category-system',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const mode = req.body?.mode;
    if (!['modern', 'legacy'].includes(mode)) {
      return res.status(400).json({ success: false, message: 'mode must be modern or legacy', code: 'invalid_mode' });
    }
    const svc = await import('../services/categorySystemSettingService.js');
    const before = svc.getCategorySystem(req.workspaceId);
    if (before.source === 'env') {
      return res.status(409).json({
        success: false,
        message: 'This workspace\'s category system is set by the server configuration and cannot be changed here.',
        code: 'category_system_locked',
        data: { mode: before.mode, source: before.source, canChange: false },
      });
    }
    const ws = await Promise.resolve()
      .then(() => prisma.workspace.findUnique({ where: { id: req.workspaceId }, select: { id: true, name: true } }))
      .catch(() => null);
    if (!ws) return res.status(404).json({ success: false, message: 'Workspace not found' });
    const actorEmail = sessionUser(req)?.email || null;
    const record = await svc.writeCategorySystemMode(req.workspaceId, mode, { changedBy: actorEmail });
    if (before.mode !== mode || before.source !== 'setting') {
      await recordAccessEvent({
        workspaceId: req.workspaceId, actorEmail, action: ACTIONS.CATEGORY_SYSTEM_CHANGED,
        targetLabel: ws.name, oldValue: before.mode, newValue: mode,
        details: { source: before.source },
      });
    }
    const after = svc.getCategorySystem(req.workspaceId);
    res.json({
      success: true,
      data: { mode: after.mode, source: after.source, canChange: after.source !== 'env', changedBy: record.changedBy, changedAt: record.changedAt },
    });
  }),
);

/**
 * GET /api/workspaces/:id/access-history?limit=&before=&person=
 * Access history (20 Nov 2026): role changes, admin-list changes and API key /
 * OAuth client changes, newest first. Admins of THAT workspace; super admins
 * also see the app-wide admin-list changes.
 */
router.get(
  '/:id/access-history',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const includeGlobal = sessionUser(req)?.role === 'admin';
    const data = await listAccessEvents(req.workspaceId, {
      includeGlobal, limit: req.query.limit, before: req.query.before, person: req.query.person,
    });
    res.json({ success: true, data });
  }),
);

/**
 * POST /api/workspaces/:id/access
 * Grant or change a user's access (workspace admin of THAT workspace, or
 * global admin). Ceiling: only GLOBAL admins may grant the admin role or
 * change an existing admin's role — a workspace admin manages up to reviewer.
 */
router.post(
  '/:id/access',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { email, role } = req.body;
    if (!email || !String(email).trim()) {
      return res.status(400).json({ success: false, message: 'email is required' });
    }

    const targetEmail = String(email).trim().toLowerCase();
    const requestedRole = role || 'viewer';
    if (!ALLOWED_ACCESS_ROLES.includes(requestedRole)) {
      return res.status(400).json({
        success: false,
        message: `role must be one of: ${ALLOWED_ACCESS_ROLES.join(', ')}`,
      });
    }

    const actor = sessionUser(req);
    const isGlobalAdmin = actor?.role === 'admin';
    const existingRole = await workspaceRepository.getAccessRole(targetEmail, req.workspaceId);
    if (!isGlobalAdmin && (requestedRole === 'admin' || existingRole === 'admin')) {
      return res.status(403).json({
        success: false,
        message: 'Only a global admin can grant the admin role or change an existing admin',
        code: 'super_admin_required',
      });
    }

    const access = await workspaceRepository.grantAccess(targetEmail, req.workspaceId, requestedRole);

    logger.info('Workspace access granted', {
      actor: actor?.email || null,
      target: targetEmail,
      workspaceId: req.workspaceId,
      oldRole: existingRole || null,
      newRole: requestedRole,
    });
    if (existingRole !== requestedRole) {
      await recordAccessEvent({
        workspaceId: req.workspaceId, actorEmail: actor?.email, action: existingRole ? ACTIONS.ROLE_CHANGED : ACTIONS.ROLE_GRANTED,
        targetEmail, oldValue: existingRole || null, newValue: requestedRole,
      });
    }
    res.json({ success: true, data: access });
  }),
);

/**
 * DELETE /api/workspaces/:id/access/:email
 * Revoke access (workspace admin of THAT workspace, or global admin).
 * Revoking an existing ADMIN grant requires a global admin — a workspace
 * admin must not be able to remove their peers or themselves from the tier
 * above their ceiling.
 */
router.delete(
  '/:id/access/:email',
  scopeToTargetWorkspace,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const targetEmail = String(req.params.email || '').trim().toLowerCase();
    const actor = sessionUser(req);
    const isGlobalAdmin = actor?.role === 'admin';

    const existingRole = await workspaceRepository.getAccessRole(targetEmail, req.workspaceId);
    if (!existingRole) {
      return res.status(404).json({ success: false, message: 'Access record not found' });
    }
    if (existingRole === 'admin' && !isGlobalAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only a global admin can revoke an admin grant',
        code: 'super_admin_required',
      });
    }

    const removed = await workspaceRepository.revokeAccess(targetEmail, req.workspaceId);
    if (!removed) {
      return res.status(404).json({ success: false, message: 'Access record not found' });
    }

    logger.info('Workspace access revoked', {
      actor: actor?.email || null,
      target: targetEmail,
      workspaceId: req.workspaceId,
      oldRole: existingRole,
      newRole: null,
    });
    await recordAccessEvent({
      workspaceId: req.workspaceId, actorEmail: actor?.email, action: ACTIONS.ACCESS_REVOKED,
      targetEmail, oldValue: existingRole, newValue: null,
    });
    // Offboarding (4.4.05): removing someone's access revokes their personal
    // API keys in this workspace and takes them off the API access list.
    // Never fails the revoke itself.
    await import('../services/personalApiKeyService.js')
      .then(({ offboardEmail }) => offboardEmail(req.workspaceId, targetEmail, { reason: 'offboarded', actorEmail: actor?.email || null }))
      .catch(() => {});
    res.json({ success: true, message: 'Access revoked' });
  }),
);

export default router;
