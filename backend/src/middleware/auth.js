import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import { AuthenticationError, AuthorizationError, ServiceBusyError } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { runWithViewAs, viewAsRoleOverride } from '../services/viewAsContext.js';

// "View as a person": nothing is ever changed in somebody else's name. A few
// calls are reads sent as POST, and a few are background beacons that should
// fail silently instead of raising an error on every page.
// QA 12-21 review: the urgent ticket's view heartbeat is a beacon too (no 403 loop while viewing as).
const VIEW_AS_QUIET = /\/(usage\/batch|presence|sse\/telemetry|urgent-response\/tickets\/\d+\/viewing)(\/|$|\?)/;
// people/resolve (QA 12-18 Q1): the To / Cc names on the ticket page, a read.
const VIEW_AS_READS_BY_POST = /\/(preview|search|query|validate|dry-run|people\/resolve)(\/|$|\?)/;

/** Continue the request inside its "view as" context (or plainly when there is none). */
function continueAs(user, req, res, next) {
  const view = user?.viewAs;
  if (!view) return next();
  if (view.mode === 'person' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const url = req.originalUrl || req.url || '';
    if (VIEW_AS_QUIET.test(url)) return res.status(204).end();
    if (!VIEW_AS_READS_BY_POST.test(url)) {
      return next(new AuthorizationError(`You are viewing Ticket Pulse as ${view.label || 'someone else'}. Nothing can be changed in this view — exit it first.`, 'view_as_read_only'));
    }
  }
  return runWithViewAs(view, user.email, () => next());
}

// Lazy import to avoid circular dependency (workspaceRepository → prisma → ...)
let _wsRepo = null;
async function getWsRepo() {
  if (!_wsRepo) {
    const mod = await import('../services/workspaceRepository.js');
    _wsRepo = mod.default;
  }
  return _wsRepo;
}

/**
 * Permission constants for future use (ticket assignment, granular access).
 */
export const PERMISSIONS = {
  VIEW_DASHBOARD: 'view_dashboard',
  MANAGE_SETTINGS: 'manage_settings',
  ASSIGN_TICKETS: 'assign_tickets',
  MANAGE_WORKSPACE: 'manage_workspace',
};

/**
 * The authenticated identity for this request, regardless of transport:
 * session cookie (req.session.user) or Bearer JWT (req.user, set by
 * requireAuth). Session wins when both are present.
 *
 * Every identity read downstream of requireAuth should go through this (or
 * inline `req.session?.user ?? req.user`) — Bearer-only requests no longer
 * write req.session.user, so reading the session alone misses them.
 */
export function sessionUser(req) {
  return req.session?.user ?? req.user ?? null;
}

/**
 * Middleware to check if user is authenticated.
 * Checks session cookie first, then falls back to JWT in Authorization header.
 *
 * Bearer requests set req.user ONLY — they deliberately do NOT write
 * req.session.user. With saveUninitialized:false, writing the session on a
 * cookie-less Bearer request minted a brand-new session ROW in Postgres on
 * every single API call (cookie-blocking browsers = thousands of orphan rows).
 * Downstream readers use sessionUser(req) / `req.session?.user ?? req.user`.
 */
export function requireAuth(req, res, next) {
  if (req.session && req.session.user) {
    return continueAs(req.session.user, req, res, next);
  }

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    let decoded = null;
    try {
      const token = authHeader.substring(7);
      decoded = jwt.verify(token, config.session.secret, { algorithms: ['HS256'] });
    } catch {
      // Invalid or expired token — fall through to auth error
    }
    if (decoded) {
      req.user = {
        email: decoded.email,
        name: decoded.name,
        username: decoded.username || decoded.name,
        role: decoded.role,
        selectedWorkspaceId: decoded.selectedWorkspaceId,
        ...(decoded.viewAs ? { viewAs: decoded.viewAs } : {}),
      };
      return continueAs(req.user, req, res, next);
    }
  }

  logger.warn(`Unauthorized access attempt to ${req.path}`);
  throw new AuthenticationError('Authentication required');
}

/**
 * Middleware to check if user is reviewer or admin — allows access to
 * ticket assignment features (view queue, approve/reject, add notes).
 * Global admins always pass. Workspace admins and reviewers pass.
 *
 * Refusals are 403 AuthorizationError (NOT 401): the caller is authenticated,
 * they just lack the role — the frontend must not run auth recovery for this.
 */
export function requireReviewer(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email;
  if (!email || !req.workspaceId) {
    logger.warn(`Reviewer access refused for ${req.path} (no email or workspaceId)`);
    return next(new AuthorizationError('Reviewer access required', 'reviewer_required'));
  }

  getWsRepo()
    .then(wsRepo => wsRepo.getAccessRole(email, req.workspaceId))
    .then(wsRole => {
      if (wsRole === 'admin' || wsRole === 'reviewer') return next();
      logger.warn(`Reviewer access refused for ${req.path} by ${email}`);
      next(new AuthorizationError('Reviewer access required', 'reviewer_required'));
    })
    .catch(err => {
      // A failed lookup (pool starved, DB timeout) is "busy", never a 403.
      logger.error('Error checking workspace reviewer role:', err.message);
      next(Object.assign(new ServiceBusyError('Busy, try again'), { code: 'service_busy' }));
    });
}

/**
 * Middleware to check if user is admin — either globally or for the
 * current workspace (live DB check via workspace_access.role).
 * Refusals are 403 AuthorizationError (authenticated but not permitted).
 */
export function requireAdmin(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email;
  if (!email || !req.workspaceId) {
    logger.warn(`Admin access refused for ${req.path} (no email or workspaceId)`);
    return next(new AuthorizationError('Admin access required', 'admin_required'));
  }

  getWsRepo()
    .then(wsRepo => wsRepo.getAccessRole(email, req.workspaceId))
    .then(wsRole => {
      if (wsRole === 'admin') return next();
      logger.warn(`Admin access refused for ${req.path} by ${email}`);
      next(new AuthorizationError('Admin access required', 'admin_required'));
    })
    .catch(err => {
      // The lookup failed (pool starved, DB timeout) — that is not a refusal.
      // Answer 503 "busy" instead of a false "Admin access required" 403.
      logger.error('Error checking workspace admin role:', err.message);
      next(Object.assign(new ServiceBusyError('Busy, try again'), { code: 'service_busy' }));
    });
}

/**
 * View tier for the watch-don't-touch pages (Dashboard, Technician detail,
 * Timeline, Analytics): admins, plus the 'readonly' observer grant — reads
 * only. Mirrors the frontend's canViewOps / ViewRoute. The observer role
 * shipped in 3.8.38 with the pages opened in the app but these mounts still on
 * requireAdmin, so an observer saw every panel fail with 403 (18 Sep 2026).
 * A non-GET from an observer is refused here as well as by
 * blockReadonlyWrites — this gate must not depend on the other one.
 */
export function requireAdminOrObserver(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email;
  if (!email || !req.workspaceId) {
    logger.warn(`Admin access refused for ${req.path} (no email or workspaceId)`);
    return next(new AuthorizationError('Admin access required', 'admin_required'));
  }

  const isRead = req.method === 'GET' || req.method === 'HEAD';
  getWsRepo()
    .then(wsRepo => wsRepo.getAccessRole(email, req.workspaceId))
    .then(wsRole => {
      if (wsRole === 'admin') return next();
      if (wsRole === 'readonly' && isRead) return next();
      logger.warn(`Admin access refused for ${req.path} by ${email}`);
      next(new AuthorizationError('Admin access required', 'admin_required'));
    })
    .catch(err => {
      // Same as requireAdmin: a failed lookup is "busy", never a 403.
      logger.error('Error checking workspace view role:', err.message);
      next(Object.assign(new ServiceBusyError('Busy, try again'), { code: 'service_busy' }));
    });
}

// Lazy import, same reason as getWsRepo (the service reaches prisma).
let _dashboardViewers = null;
async function getDashboardViewers() {
  if (!_dashboardViewers) {
    const mod = await import('../services/dashboardViewerService.js');
    _dashboardViewers = mod.default;
  }
  return _dashboardViewers;
}

/**
 * Dashboard tier (QA 11-19 item 2): requireAdminOrObserver, plus the agents an
 * admin listed under Settings → Members → "Can see the Dashboard" — reads only.
 * Mounted on /dashboard ABOVE requireWorkspaceAccess, because a listed agent
 * often has no workspace_access row. The grant is a technician row of this
 * workspace, so it never opens another workspace's Dashboard.
 *
 * Refusals are 403: workspace_access_denied when the caller has no role here
 * and no grant, admin_required when they have a role that does not cover it.
 */
export function requireDashboardView(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email;
  if (!email || !req.workspaceId) {
    logger.warn(`Dashboard access refused for ${req.path} (no email or workspaceId)`);
    return next(new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied'));
  }

  const isRead = req.method === 'GET' || req.method === 'HEAD';
  const decide = async () => {
    const wsRepo = await getWsRepo();
    const wsRole = await wsRepo.getAccessRole(email, req.workspaceId);
    if (wsRole === 'admin') return null;
    if (isRead && wsRole === 'readonly') return null;
    if (isRead) {
      const viewers = await getDashboardViewers();
      if (await viewers.isDashboardViewer(email, req.workspaceId)) return null;
    }
    logger.warn(`Dashboard access refused for ${req.method} ${req.path} by ${email}`);
    return wsRole
      ? new AuthorizationError('Admin access required', 'admin_required')
      : new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied');
  };
  decide().then(
    (refusal) => next(refusal || undefined),
    (err) => {
      logger.error('Error checking dashboard view access:', err.message);
      next(new AuthorizationError('Admin access required', 'admin_required'));
    },
  );
}

/**
 * The few extra reads the Dashboard page makes (category tree, holidays),
 * served to a LISTED dashboard viewer only. Everyone else — and every write —
 * continues down the normal chain untouched (`next('route')`), so their
 * existing gates still answer exactly as before.
 */
export function dashboardViewerReadsOnly(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next('route');
  const user = sessionUser(req);
  const email = user?.email;
  if (!email || user?.role === 'admin' || !req.workspaceId) return next('route');
  const decide = async () => {
    const wsRepo = await getWsRepo();
    const wsRole = await wsRepo.getAccessRole(email, req.workspaceId);
    if (wsRole === 'admin' || wsRole === 'readonly') return false;
    const viewers = await getDashboardViewers();
    return viewers.isDashboardViewer(email, req.workspaceId);
  };
  decide().then(
    (serve) => (serve ? next() : next('route')),
    () => next('route'),
  );
}

/**
 * GLOBAL admins only ("super admins") — workspace-scoped admins do NOT pass.
 * For cross-workspace surfaces like the AI usage/cost report, which exposes
 * every workspace's data regardless of which workspace is selected.
 * Refusals are 403 AuthorizationError (authenticated but not permitted).
 */
export function requireGlobalAdmin(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }
  logger.warn(`Global-admin access refused for ${req.path} by ${user?.email || 'anonymous'}`);
  return next(new AuthorizationError('Super admin access required', 'super_admin_required'));
}

/**
 * Middleware to verify the authenticated user has access to req.workspaceId.
 * Global admins are always allowed. Viewers must have a workspace_access row
 * (checked live against the DB, not the stale session cache).
 *
 * Refusals are 403 AuthorizationError with code 'workspace_access_denied'
 * (NOT 401) — global-'agent' users hitting gated endpoints with perfectly
 * valid credentials must never trigger the frontend's sign-out recovery.
 */
/**
 * Read-only role enforcement (Sep 2026): a 'readonly' workspace grant sees the
 * app but never mutates it. One server-side gate beats sprinkling role checks
 * through every router — any non-GET request from a readonly principal is
 * refused except a short allowlist of personal/benign actions:
 *   - their own approval decisions (approvals addressed to you are always
 *     actionable regardless of role — they're your decisions, not workspace
 *     mutations) and clarification requests
 *   - presence heartbeats, SSE long-poll, per-user preferences, auth/session
 * Unauthenticated (public-token) and API-key/OAuth requests have no session
 * user and pass through untouched (Assetron contract: /api/v1 principals have
 * no membership and must never be gated here).
 */
const READONLY_WRITE_ALLOWLIST = [
  /^\/auth(\/|$)/,
  /^\/sse(\/|$)/,
  /^\/user-preferences(\/|$)/,
  /\/presence$/,
  /\/approvals\/\d+\/(decide|clarify)$/,
  // Revoking your own personal API key (4.4.05) is always allowed.
  /^\/me\/api-keys\/\d+$/,
  // QA 12-21: the owner of an urgent ticket saying "I'm on it" (and the view heartbeat).
  /^\/urgent-response\/tickets\/\d+\/(ack|viewing)$/,
  /^\/urgent-ack\/public\//,
];

/** The signed-in person on a route that runs before requireAuth (cookie session, else a Bearer JWT). */
export function identityBeforeAuth(req) {
  return sessionUser(req) || bearerIdentity(req);
}

function bearerIdentity(req) {
  const header = req.headers?.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(header.substring(7), config.session.secret, { algorithms: ['HS256'] });
    return decoded?.email ? decoded : null;
  } catch {
    return null;
  }
}

export function blockReadonlyWrites(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  // This gate runs before requireAuth, so a cookie-blocked browser has no
  // req.user yet: read its token here, or its read-only role would never be
  // enforced (found in the QA 10-08 second look). API keys are not JWTs signed
  // with the session secret and stay untouched.
  const user = sessionUser(req) || bearerIdentity(req);
  if (!user?.email || user.role === 'admin') return next();
  const rawWs = req.headers['x-workspace-id'] ?? user.selectedWorkspaceId ?? req.query.workspaceId;
  const wsId = Number(rawWs);
  if (!Number.isFinite(wsId) || wsId <= 0) return next();
  if (READONLY_WRITE_ALLOWLIST.some((re) => re.test(req.path))) return next();
  // This gate runs before requireAuth, outside the "view as" context: a
  // read-only role being tried on is answered here directly.
  const tried = viewAsRoleOverride(user.viewAs, user.email, user.email, wsId);
  if (tried !== undefined) {
    if (tried === 'readonly') return next(new AuthorizationError('Your access is read-only — this action needs a Standard role or higher', 'read_only_role'));
    return next();
  }
  getWsRepo()
    .then((wsRepo) => wsRepo.getAccessRole(user.email, wsId))
    .then((wsRole) => {
      if (wsRole === 'readonly') {
        logger.info(`Read-only role blocked ${req.method} ${req.path} for ${user.email}`);
        return next(new AuthorizationError('Your access is read-only — this action needs a Standard role or higher', 'read_only_role'));
      }
      next();
    })
    // A role-lookup error must not take writes down for everyone else.
    .catch(() => next());
}

export function requireWorkspaceAccess(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email;
  if (!email || !req.workspaceId) {
    logger.warn('Workspace access denied: no email or workspaceId');
    return next(new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied'));
  }

  getWsRepo()
    .then(wsRepo => wsRepo.getAccessRole(email, req.workspaceId))
    .then(wsRole => {
      if (wsRole) return next();
      logger.warn(`Workspace access denied for ${email} to workspace ${req.workspaceId}`);
      next(new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied'));
    })
    .catch(err => {
      logger.error('Error checking workspace access (DB):', err.message);
      // DB error is not an access denial — let the request through and let
      // downstream handlers deal with it, rather than locking users out
      next();
    });
}

/**
 * Agent-allowed tier (Mega 08-15 Phase A1): passes everyone
 * requireWorkspaceAccess passes, PLUS global-'agent' users who are active
 * technicians in the workspace. Used for the small READ-ONLY set the ticket
 * queue needs (/sse, GET /settings/ticket-types) — same membership model as
 * the native ticketing router (tickets.routes.js resolveTicketActor).
 * Settings writes and analytics stay behind requireWorkspaceAccess/+admin.
 */
export function requireWorkspaceMemberOrAgent(req, res, next) {
  const user = sessionUser(req);
  if (user?.role === 'admin') {
    return next();
  }

  const email = user?.email?.toLowerCase();
  if (!email || !req.workspaceId) {
    logger.warn('Workspace member/agent access denied: no email or workspaceId');
    return next(new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied'));
  }

  getWsRepo()
    .then(wsRepo => Promise.all([
      wsRepo.getAccessRole(email, req.workspaceId),
      wsRepo.hasActiveTechnician(email, req.workspaceId),
    ]))
    .then(([wsRole, isTechnician]) => {
      if (wsRole || isTechnician) return next();
      logger.warn(`Workspace member/agent access denied for ${email} to workspace ${req.workspaceId}`);
      next(new AuthorizationError('You do not have access to this workspace', 'workspace_access_denied'));
    })
    .catch(err => {
      logger.error('Error checking workspace member/agent access (DB):', err.message);
      // Mirror requireWorkspaceAccess: a DB error is not an access denial.
      next();
    });
}

/**
 * Build a re-validation check for a LONG-LIVED stream (realtime plan Phase 3).
 *
 * requireAuth validates credentials once at connect time, but an SSE stream
 * can outlive them by hours: the session row may be destroyed (logout) or the
 * Bearer JWT may expire while the socket stays open. The SSE route captures
 * this closure at connect and calls it periodically; `false` means the stream
 * must be dropped (with a `reauth` event so the client reconnects with fresh
 * credentials).
 *
 * Must be called AFTER requireAuth on the same request.
 */
export function createStreamReauthCheck(req) {
  if (req.session?.user) {
    const session = req.session;
    // Session transport: re-read the row from the store. A destroyed session
    // (logout, expiry sweep) errors or comes back user-less.
    return () => new Promise((resolve) => {
      if (typeof session.reload !== 'function') {
        return resolve(Boolean(session.user));
      }
      try {
        session.reload((err) => resolve(!err && Boolean(session.user)));
      } catch {
        resolve(false);
      }
    });
  }

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    // Bearer transport: re-verify the SAME token the stream connected with —
    // once it passes its exp the stream must re-handshake with a fresh one.
    return () => {
      try {
        jwt.verify(token, config.session.secret, { algorithms: ['HS256'] });
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    };
  }

  return () => Promise.resolve(false);
}

/**
 * Optional auth middleware - doesn't throw error if not authenticated
 */
export function optionalAuth(req, res, next) {
  next();
}
