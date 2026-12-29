import { celebrateClosed } from '../holiday/holidayState';
import axios from 'axios';
import { formatDateLocal } from '../utils/dateHelpers';
import { arePhotosEnabled, getDemoSeed, isDemoMode, maybeScrub, subscribeDemoMode } from '../utils/demoMode';
import { currentApiOrigin } from '../config/apiOrigin';

// The API host follows the page's host (config/apiOrigin.js): ticketpulse.bgcsi.com
// calls api.ticketpulse.bgcsi.com, everything else the build-time VITE_API_URL.
export const API_BASE_URL = `${currentApiOrigin()}/api`;
const AUTH_TOKEN_STORAGE_KEY = 'tp_authToken';

function readSessionStorage(key) {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeSessionStorage(key, value) {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, value);
    }
  } catch { /* sessionStorage unavailable */ }
}

function removeSessionStorage(key) {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(key);
    }
  } catch { /* sessionStorage unavailable */ }
}

// JWT token is tab-scoped: memory for speed, sessionStorage for page refreshes.
// It is intentionally not stored in localStorage.
let _authToken = readSessionStorage(AUTH_TOKEN_STORAGE_KEY);
let _workspaceId = null;

export function setAuthToken(token) {
  _authToken = token || null;
  if (_authToken) {
    writeSessionStorage(AUTH_TOKEN_STORAGE_KEY, _authToken);
  } else {
    removeSessionStorage(AUTH_TOKEN_STORAGE_KEY);
  }
}

export function clearAuthToken() {
  _authToken = null;
  removeSessionStorage(AUTH_TOKEN_STORAGE_KEY);
}

export function getAuthToken() {
  return _authToken;
}

export function setWorkspaceId(id) {
  _workspaceId = id;
  // Announce it: providers mounted OUTSIDE the workspace context (ThemeContext
  // seeds a per-user preference) wait for this instead of guessing at boot.
  if (typeof window !== 'undefined' && id) {
    window.dispatchEvent(new CustomEvent('tp:workspace-selected', { detail: { id } }));
  }
}

export function getWorkspaceId() {
  return _workspaceId;
}

// ---------------------------------------------------------------------------
// Silent auth-token refresh (QA 08-07 #14 — SSE resilience)
//
// AuthContext registers its silent-recovery routine (MSAL acquireTokenSilent →
// /auth/sso exchange) here so non-axios consumers — the SSE EventSource, which
// can't use the axios interceptors — can mint a fresh JWT before reconnecting
// instead of 401-looping on a dead token.
// ---------------------------------------------------------------------------
let _authTokenRefresher = null;
let _refreshInFlight = null;

// Timebox for one refresh attempt (Phase A1, relocated from R1): MSAL's
// acquireTokenSilent can hang indefinitely (iframe that never settles). If
// the attempt doesn't settle inside this window, callers get null and the
// in-flight slot clears itself so the NEXT refresh isn't poisoned by the
// stuck one.
export const AUTH_REFRESH_SETTLE_TIMEOUT_MS = 5000;

export function registerAuthTokenRefresher(refresher) {
  _authTokenRefresher = typeof refresher === 'function' ? refresher : null;
}

/**
 * Ask the registered refresher for a new session/JWT. Coalesces concurrent
 * callers into one attempt. Resolves with the fresh token (the refresher is
 * expected to call setAuthToken on success) or null if refresh isn't
 * possible / didn't settle within AUTH_REFRESH_SETTLE_TIMEOUT_MS. A stuck
 * attempt never blocks future refreshes: the shared slot self-clears on
 * timeout, and if the zombie attempt eventually succeeds it still stores the
 * token via setAuthToken for the next consumer.
 */
export async function refreshAuthToken() {
  if (!_authTokenRefresher) return null;
  if (!_refreshInFlight) {
    const attempt = Promise.resolve()
      .then(() => _authTokenRefresher())
      .then((ok) => (ok ? _authToken : null))
      .catch(() => null);
    let timeoutId = null;
    const timeout = new Promise((resolve) => {
      timeoutId = setTimeout(() => resolve(null), AUTH_REFRESH_SETTLE_TIMEOUT_MS);
    });
    _refreshInFlight = Promise.race([attempt, timeout]).finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
      _refreshInFlight = null;
    });
  }
  return _refreshInFlight;
}

/**
 * True when the stored JWT has an exp claim that has passed (or will pass
 * within `withinMs`) — or when there is NO token at all (Phase A1): a
 * brand-new tab holds only the httpOnly session cookie, so "no token" means
 * useSSE's pre-connect refresh path MUST run to mint one before connecting
 * (cookie-only EventSource connects are exactly the cross-site-cookie case
 * that 401-loops). A present-but-undecodable token, or one without exp, still
 * returns false.
 */
export function isAuthTokenExpiring(withinMs = 60000) {
  if (!_authToken) return true;
  try {
    const [, payload] = _authToken.split('.');
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (!decoded || typeof decoded.exp !== 'number') return false;
    return decoded.exp * 1000 - Date.now() < withinMs;
  } catch {
    return false;
  }
}

// Create axios instance
const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 30000,
});

// Create a separate instance for long-running operations like sync
const apiLongTimeout = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 900000,
});

const apiAnalytics = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 90000,
});

// Attach JWT + workspace headers to every request
const authRequestInterceptor = (reqConfig) => {
  if (_authToken && !reqConfig.headers.Authorization) {
    reqConfig.headers.Authorization = `Bearer ${_authToken}`;
  }
  if (_workspaceId && !reqConfig.headers['X-Workspace-Id']) {
    reqConfig.headers['X-Workspace-Id'] = String(_workspaceId);
  }
  return reqConfig;
};
api.interceptors.request.use(authRequestInterceptor);
apiLongTimeout.interceptors.request.use(authRequestInterceptor);
apiAnalytics.interceptors.request.use(authRequestInterceptor);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Analytics retries (Dec 2026 perf work): ONE retry, and only for a request
 * that never reached the server (a dropped connection). A timeout, a 502/
 * 503/504 or a cancelled request is never re-fired: the old 3x retry on a
 * 90 s timeout re-sent the heaviest query in the app to a database that was
 * already saturated, and kept it saturated after the person had left.
 */
export function shouldRetryAnalyticsRequest(error) {
  const config = error?.config || {};
  if (axios.isCancel(error) || error?.code === 'ERR_CANCELED') return false;
  if (error?.response) return false; // the server answered (incl. 502/503/504)
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return false; // timeout
  // Only idempotent requests may retry — a timed-out POST (e.g. report
  // generation) that gets re-fired duplicates its side effects.
  const idempotent = ['get', 'head', 'options'].includes(String(config.method || 'get').toLowerCase());
  return idempotent && error?.code === 'ERR_NETWORK' && (config._analyticsRetryCount || 0) < 1;
}

const analyticsRetryInterceptor = async (error) => {
  if (shouldRetryAnalyticsRequest(error)) {
    const config = error.config;
    config._analyticsRetryCount = (config._analyticsRetryCount || 0) + 1;
    await delay(1500);
    if (config.signal?.aborted) return Promise.reject(error);
    return apiAnalytics(config);
  }
  return Promise.reject(error);
};

/**
 * Interceptor discipline (Phase A1): only a genuine 401 — the CREDENTIALS are
 * bad — may trigger the AuthContext recovery loop via `auth:unauthorized`.
 * 403s are permission refusals for an authenticated user (role gates now
 * return AuthorizationError + a problem `code`): NO recovery, NO sign-out.
 */
export function shouldDispatchUnauthorized(status, requestUrl, config = {}) {
  if (status !== 401) return false;
  if (requestUrl.startsWith('/summit/public/')) return false;
  if (requestUrl.startsWith('/ticket-status/public/')) return false;
  if (requestUrl.startsWith('/urgent-ack/public/')) return false;
  if (['/auth/session', '/auth/logout', '/auth/sso', '/auth/dev-login'].includes(requestUrl)) return false;
  if (config._speculative) return false;
  return true;
}

// 403s surface QUIETLY, once per endpoint per tab session — a page that polls
// a forbidden endpoint must not spam the console (or any listener) forever.
const _forbiddenNotified = new Set();
export function noteForbidden(requestUrl, message, code) {
  const key = String(requestUrl || '').split('?')[0];
  if (_forbiddenNotified.has(key)) return false;
  _forbiddenNotified.add(key);
  // eslint-disable-next-line no-console
  console.warn(`You don't have access to ${key}${code ? ` (${code})` : ''}${message ? `: ${message}` : ''}`);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('api:forbidden', {
      detail: { url: key, message: message || null, code: code || null },
    }));
  }
  return true;
}

// Response interceptor for error handling
export const errorInterceptor = (error) => {
  if (error.response) {
    const status = error.response.status;
    const requestUrl = error.config?.url || '';

    if (shouldDispatchUnauthorized(status, requestUrl, error.config || {})) {
      window.dispatchEvent(new CustomEvent('auth:unauthorized', {
        detail: { url: requestUrl },
      }));
    } else if (status === 403) {
      noteForbidden(requestUrl, error.response.data?.message, error.response.data?.code);
    }

    // Server responded with error status
    const errorMessage = error.response.data?.message || error.message;
    const enhancedError = new Error(errorMessage);
    enhancedError.status = status;
    // Problem code from the backend (e.g. 'workspace_access_denied') so UIs
    // can branch on the specific refusal without string matching.
    if (error.response.data?.code) enhancedError.code = error.response.data.code;
    // The full problem body, for callers that need more than the code (e.g. the
    // `workspace` pointer on a ticket_in_other_workspace 404 — 14 Sep).
    if (error.response.data && typeof error.response.data === 'object') enhancedError.data = error.response.data;
    // Validation errors carry a details array (e.g. workflow definition
    // issues) — keep it so UIs can show the specific problems.
    if (error.response.data?.details) enhancedError.details = error.response.data.details;
    throw enhancedError;
  } else if (error.request) {
    // Request made but no response
    throw new Error('Network error. Please check your connection.');
  } else {
    // Something else happened
    throw new Error(error.message);
  }
};

// Demo mode: pass every response body through the scrubber when demo mode is
// on, so all components downstream see anonymized data without any per-call
// changes. No-op when demo mode is off.
const scrubResponseInterceptor = (response) => maybeScrub(response.data, isDemoMode());

api.interceptors.response.use(
  scrubResponseInterceptor,
  errorInterceptor,
);

apiLongTimeout.interceptors.response.use(
  scrubResponseInterceptor,
  errorInterceptor,
);

apiAnalytics.interceptors.response.use(
  scrubResponseInterceptor,
  analyticsRetryInterceptor,
);

apiAnalytics.interceptors.response.use(
  (response) => response,
  // A cancelled analytics request (tab/filter change, page left) stays a
  // cancellation — never reported as a network error.
  (error) => (axios.isCancel(error) ? Promise.reject(error) : errorInterceptor(error)),
);

/**
 * Authentication API
 */
export const authAPI = {
  ssoLogin: async (idToken) => {
    return await api.post('/auth/sso', { idToken });
  },

  devLogin: async (workspaceId = null) => {
    return await api.post('/auth/dev-login', workspaceId ? { workspaceId } : {});
  },

  logout: async () => {
    return await api.post('/auth/logout');
  },

  checkSession: async () => {
    return await api.get('/auth/session');
  },

  // View as (super admins): { mode: 'role', role, workspaceId } | { mode: 'person', email }.
  viewAs: async (body) => api.post('/auth/view-as', body),
  exitViewAs: async () => api.delete('/auth/view-as'),
};

/**
 * Dashboard API
 */
// Global noise filter state - read by all dashboard API calls
let _excludeNoise = localStorage.getItem('tp_excludeNoise') === 'true';

export function setGlobalExcludeNoise(value) {
  _excludeNoise = value;
  localStorage.setItem('tp_excludeNoise', value ? 'true' : 'false');
}

export function getGlobalExcludeNoise() {
  return _excludeNoise;
}

function applyNoiseParam(params) {
  if (_excludeNoise) params.excludeNoise = 'true';
  return params;
}

export const dashboardAPI = {
  getDashboard: async (timezone = 'America/Vancouver', date = null) => {
    const params = { timezone };
    if (date) {
      const dateStr = typeof date === 'string' ? date : formatDateLocal(date);
      params.date = dateStr;
    }
    // Photos: from the shared photo map, never awaited (perf Phase 2C).
    return withCachedPeoplePhotos(api.get('/dashboard', { params: applyNoiseParam(params) }));
  },

  getTechnician: async (id, timezone = 'America/Vancouver', date = null) => {
    const params = { timezone };
    if (date) {
      const dateStr = typeof date === 'string' ? date : formatDateLocal(date);
      params.date = dateStr;
    }
    return await api.get(`/dashboard/technician/${id}`, { params: applyNoiseParam(params) });
  },

  /**
   * Fetch the list of tickets this tech has bounced (rejected back to the queue).
   * Accepts either a preset window ('7d' | '30d' | 'all') OR a custom date
   * range via { start, end } (YYYY-MM-DD strings). Custom range takes precedence.
   */
  getTechnicianBounced: async (id, { window = '7d', start, end } = {}) => {
    const params = {};
    if (start && end) {
      params.start = start;
      params.end = end;
    } else {
      params.window = window;
    }
    return await api.get(`/dashboard/technician/${id}/bounced`, { params });
  },

  /** Fetch a ticket's full ownership timeline (episodes + FS events). */
  getTicketHistory: async (idOrFsId) => {
    return await api.get(`/dashboard/ticket/${idOrFsId}/history`);
  },

  getWeeklyStats: async (timezone = 'America/Vancouver', date = null) => {
    const params = { timezone };
    if (date) {
      const dateStr = typeof date === 'string' ? date : formatDateLocal(date);
      params.date = dateStr;
    }
    return await api.get('/dashboard/weekly-stats', { params: applyNoiseParam(params) });
  },

  getWeeklyDashboard: async (weekStart = null, timezone = 'America/Vancouver') => {
    const params = { timezone };
    if (weekStart) {
      const dateStr = typeof weekStart === 'string' ? weekStart : formatDateLocal(weekStart);
      params.weekStart = dateStr;
    }
    return withCachedPeoplePhotos(api.get('/dashboard/weekly', { params: applyNoiseParam(params) }));
  },

  getTechnicianWeekly: async (id, weekStart = null, timezone = 'America/Vancouver') => {
    const params = { timezone };
    if (weekStart) {
      const dateStr = typeof weekStart === 'string' ? weekStart : formatDateLocal(weekStart);
      params.weekStart = dateStr;
    }
    return await api.get(`/dashboard/technician/${id}/weekly`, { params: applyNoiseParam(params) });
  },

  getTechnicianMonthly: async (id, month = null, timezone = 'America/Vancouver') => {
    const params = { timezone };
    if (month) params.month = month; // "YYYY-MM"
    return await api.get(`/dashboard/technician/${id}/monthly`, { params: applyNoiseParam(params) });
  },

  /**
   * Fetch full timeline/coverage data for one or more technicians.
   * Used by Timeline Explorer. Specify exactly one of date/weekStart/month.
   *
   * @param {number[]} techIds  - array of technician IDs
   * @param {object}   period   - { type: 'daily'|'weekly'|'monthly', date?, weekStart?, month? }
   * @param {string}   timezone
   */
  getTimeline: async (techIds, period = {}, timezone = 'America/Vancouver') => {
    const params = { techIds: techIds.join(','), timezone };
    if (period.date)      params.date      = period.date;
    if (period.weekStart) params.weekStart  = period.weekStart;
    if (period.month)     params.month      = period.month;
    return withPeoplePhotos(api.get('/dashboard/timeline', { params: applyNoiseParam(params) }), 'technicians', mergeTimelinePhotos);
  },

  getTechnicianCSAT: async (id) => {
    return await api.get(`/dashboard/technician/${id}/csat`);
  },

  /**
   * Light list of active technicians (identity only, no tickets) for pickers.
   * Returns { technicians: [{ id, name, email, photoUrl, timezone, ... }] }.
   */
  getTechnicianList: async () => {
    return withPeoplePhotos(api.get('/dashboard/technicians'));
  },

  /**
   * Per-day handled counts for the agent page's activity heatmap.
   * Returns { days: [{ date: 'YYYY-MM-DD', count }] } (non-zero days only).
   */
  getTechnicianActivityCalendar: async (id, days = 365) => {
    return await api.get(`/dashboard/technician/${id}/activity-calendar`, { params: { days } });
  },

  getTechnicianFeedback: async (id) => {
    return await api.get(`/dashboard/technician/${id}/feedback`);
  },

  getMonthlyDashboard: async (monthStart = null, timezone = 'America/Vancouver') => {
    const params = { timezone };
    if (monthStart) {
      // monthStart should be first day of the month (YYYY-MM-DD)
      const dateStr = typeof monthStart === 'string' ? monthStart : formatDateLocal(monthStart);
      params.monthStart = dateStr;
    }
    return withCachedPeoplePhotos(api.get('/dashboard/monthly', { params: applyNoiseParam(params) }));
  },
};

/**
 * Settings API
 */
// QA 10-06 #7: after a custom field is created, changed or removed, open
// workflow condition builders fetch their field list again
// (ConditionGroupBuilder listens for this event).
const customFieldsChanged = (res) => {
  try { window.dispatchEvent(new CustomEvent('tp:condition-fields-changed')); } catch { /* no window */ }
  return res;
};

export const settingsAPI = {
  getAll: async () => {
    return await api.get('/settings');
  },

  update: async (settings) => {
    return await api.put('/settings', { settings });
  },

  updateSingle: async (key, value) => {
    return await api.put(`/settings/${key}`, { value });
  },

  testConnection: async () => {
    return await api.post('/settings/test-connection');
  },

  testNotificationProvider: async (data) => {
    return await api.post('/settings/notification-providers/test', data);
  },

  getEmailHealth: async () => {
    return await api.get('/settings/email-health');
  },

  getSenderIdentity: async () => {
    return await api.get('/settings/sender-identity');
  },

  updateSenderIdentity: async (data) => {
    return await api.put('/settings/sender-identity', data);
  },

  // Reply greeting + sign-off (QA 09-18 #4), per workspace.
  getReplyGreeting: async () => {
    return await api.get('/settings/reply-greeting');
  },

  updateReplyGreeting: async (data) => {
    return await api.put('/settings/reply-greeting', data);
  },

  // Where the ticket number sits in mail subjects (3 Nov 2026), per workspace.
  getMailSubject: async () => {
    return await api.get('/settings/mail-subject');
  },

  updateMailSubject: async (data) => {
    return await api.put('/settings/mail-subject', data);
  },

  initialize: async () => {
    return await api.post('/settings/initialize');
  },

  getAdmins: async () => {
    return await api.get('/settings/admins');
  },

  updateAdmins: async (emails) => {
    return await api.put('/settings/admins', { emails });
  },

  getTechnicians: () => api.get('/settings/technicians'),
  // Profile photos (QA 09-22 #7): own photo, and an admin setting one for the roster.
  myPhoto: () => api.get('/photos/me'),
  uploadMyPhoto: (dataUrl) => api.put('/photos/me', { dataUrl }),
  revertMyPhoto: () => api.delete('/photos/me'),
  uploadTechnicianPhoto: (id, dataUrl) => api.put(`/photos/${id}`, { dataUrl }),
  revertTechnicianPhoto: (id) => api.delete(`/photos/${id}`),
  // Per-user email signatures — admin management (Mega 08-15 Phase D)
  getSignatures: () => api.get('/settings/signatures'),
  updateSignature: (email, data) => api.put(`/settings/signatures/${encodeURIComponent(email)}`, data),
  massApplySignatures: (data) => api.post('/settings/signatures/mass-apply', data),
  // Settings → Contacts (QA 11-26 item 2): this workspace's people outside the directory.
  getContacts: (q = '') => api.get('/settings/contacts', { params: q ? { q } : {} }),
  addContact: (data) => api.post('/settings/contacts', data),
  updateContact: (id, data) => api.patch(`/settings/contacts/${id}`, data),
  removeContact: (id) => api.delete(`/settings/contacts/${id}`),
  setTechnicianActive: (id, isActive) => api.put(`/settings/technicians/${id}/active`, { isActive }),
  // QA 09-25 item 6: can own tickets, not counted in team numbers.
  setTechnicianAssignableOnly: (id, assignableOnly) => api.put(`/settings/technicians/${id}/assignable-only`, { assignableOnly }),
  getTeamForwards: () => api.get('/settings/team-forwards'),
  saveTeamForwards: (items) => api.put('/settings/team-forwards', { items }),
  searchDirectory: (q) => api.get('/settings/directory/search', { params: { q } }),
  // FreshService exit: every FreshService member of this workspace becomes local (only once it is off).
  makeMembersLocal: () => api.post('/settings/technicians/make-local'),
  createLocalAgent: (data) => api.post('/settings/technicians', data),
  updateTechnician: (id, data) => api.patch(`/settings/technicians/${id}`, data),
  getGroups: () => api.get('/settings/groups'),
  createInternalGroup: (data) => api.post('/settings/groups', data),
  // Default internal group for new tickets (QA 08-06 #1); null clears it.
  setDefaultGroup: (groupId) => api.put('/settings/groups/default', { groupId }),
  updateGroup: (id, data) => api.patch(`/settings/groups/${id}`, data),
  getGroupMembers: (id) => api.get(`/settings/groups/${id}/members`),
  setGroupMembers: (id, technicianIds) => api.put(`/settings/groups/${id}/members`, { technicianIds }),
  // Group coordinator + backup (QA 10-14), used by Urgent response; null clears.
  setGroupCoordinator: (id, { coordinatorTechnicianId = null, backupTechnicianId = null } = {}) => api.put(`/settings/groups/${id}/coordinator`, { coordinatorTechnicianId, backupTechnicianId }),
  // Ticket tags — workspace palette admin (gap plan P1)
  getTicketTags: () => api.get('/settings/ticket-tags'),
  createTicketTag: (data) => api.post('/settings/ticket-tags', data),
  updateTicketTag: (id, data) => api.patch(`/settings/ticket-tags/${id}`, data),
  mergeTicketTag: (id, targetTagId) => api.post(`/settings/ticket-tags/${id}/merge`, { targetTagId }),
  deleteTicketTag: (id) => api.delete(`/settings/ticket-tags/${id}`),
  // Quick notes — canned internal notes per top category (QA 07-06 #12)
  getQuickNotes: () => api.get('/settings/quick-notes'),
  createQuickNote: (data) => api.post('/settings/quick-notes', data),
  updateQuickNote: (id, data) => api.patch(`/settings/quick-notes/${id}`, data),
  deleteQuickNote: (id) => api.delete(`/settings/quick-notes/${id}`),
  // Approval categories (per-workspace; managers via GAL)
  getApprovalCategories: () => api.get('/settings/approval-categories'),
  createApprovalCategory: (data) => api.post('/settings/approval-categories', data),
  updateApprovalCategory: (id, data) => api.patch(`/settings/approval-categories/${id}`, data),
  deleteApprovalCategory: (id) => api.delete(`/settings/approval-categories/${id}`),
  // Ticket ops (enterprise): SLA policies, macros, custom field definitions
  getSlaPolicies: () => api.get('/settings/sla-policies'),
  upsertSlaPolicy: (data) => api.put('/settings/sla-policies', data),
  deleteSlaPolicy: (priority, ticketTypeId = null) => api.delete(`/settings/sla-policies/${priority}`, {
    params: ticketTypeId ? { ticketTypeId } : {},
  }),
  // Calendar-aware SLA flag (weekends + holidays pause the clocks)
  getSlaCalendar: () => api.get('/settings/sla-calendar'),
  updateSlaCalendar: (slaCalendarAware, slaCalendarStyle) => api.put('/settings/sla-calendar', { slaCalendarAware, ...(slaCalendarStyle ? { slaCalendarStyle } : {}) }),
  // API resubmission matching (Phase PA): externalRef custom-field bridge key + deprecated heuristic flag
  getApiResubmission: () => api.get('/settings/api-resubmission'),
  updateApiResubmission: (data) => api.put('/settings/api-resubmission', data),
  // Ticket-type registry (per-workspace type catalogue)
  getTicketTypes: () => api.get('/settings/ticket-types'),
  createTicketType: (data) => api.post('/settings/ticket-types', data),
  updateTicketType: (id, data) => api.patch(`/settings/ticket-types/${id}`, data),
  retireTicketType: (id) => api.delete(`/settings/ticket-types/${id}`),
  syncTicketTypes: () => api.post('/settings/ticket-types/sync'),
  // Ticket-status registry (per-workspace status vocabulary, Phase 8a).
  // Admin-only; list includes retired rows for the Settings manager.
  getTicketStatuses: () => api.get('/ticket-statuses'),
  createTicketStatus: (data) => api.post('/ticket-statuses', data),
  updateTicketStatus: (id, data) => api.patch(`/ticket-statuses/${id}`, data),
  deactivateTicketStatus: (id) => api.post(`/ticket-statuses/${id}/deactivate`),
  reactivateTicketStatus: (id) => api.post(`/ticket-statuses/${id}/reactivate`),
  getMacros: () => api.get('/settings/macros'),
  createMacro: (data) => api.post('/settings/macros', data),
  updateMacro: (id, data) => api.patch(`/settings/macros/${id}`, data),
  deleteMacro: (id) => api.delete(`/settings/macros/${id}`),
  getTicketTemplates: () => api.get('/settings/ticket-templates'),
  createTicketTemplate: (data) => api.post('/settings/ticket-templates', data),
  updateTicketTemplate: (id, data) => api.patch(`/settings/ticket-templates/${id}`, data),
  deleteTicketTemplate: (id) => api.delete(`/settings/ticket-templates/${id}`),
  // New-ticket form config (Phase TF) — TP composer only; FS forms untouched.
  getTicketForm: () => api.get('/settings/ticket-form'),
  updateTicketForm: (data) => api.put('/settings/ticket-form', data),
  getCustomFields: () => api.get('/settings/custom-fields'),
  // QA 10-06 #7: a saved field reaches open workflow condition builders.
  createCustomField: (data) => api.post('/settings/custom-fields', data).then(customFieldsChanged),
  updateCustomField: (id, data) => api.patch(`/settings/custom-fields/${id}`, data).then(customFieldsChanged),
  deleteCustomField: (id) => api.delete(`/settings/custom-fields/${id}`).then(customFieldsChanged),
  getPublicTicketStatusSettings: (config = {}) => api.get('/settings/public-ticket-status', config),
  updatePublicTicketStatusSettings: (data, config = {}) => api.put('/settings/public-ticket-status', data, config),
  getFeedbackSettings: (config = {}) => api.get('/settings/feedback-settings', config),
  updateFeedbackSettings: (data, config = {}) => api.put('/settings/feedback-settings', data, config),
  listFeedbackSubmissions: (config = {}) => api.get('/settings/feedback-submissions', config),
  deleteFeedbackSubmission: (id, config = {}) => api.delete(`/settings/feedback-submissions/${id}`, config),
  getPublicTicketStatusTickets: (params = {}, config = {}) => api.get('/settings/public-ticket-status/tickets', { ...config, params }),
  previewPublicTicketStatus: (ticketId, config = {}) => api.get(`/settings/public-ticket-status/tickets/${ticketId}/preview`, config),
  ensurePublicTicketStatusLink: (ticketId, config = {}) => api.post(`/settings/public-ticket-status/tickets/${ticketId}/ensure-link`, undefined, config),
  resetPublicTicketStatusLink: (ticketId, config = {}) => api.post(`/settings/public-ticket-status/tickets/${ticketId}/reset-link`, undefined, config),
  revokePublicTicketStatusLink: (ticketId, config = {}) => api.post(`/settings/public-ticket-status/tickets/${ticketId}/revoke-link`, undefined, config),
  resetPublicTicketStatusLinkByNumber: (ticketNumber, config = {}) => api.post(`/settings/public-ticket-status/tickets/by-number/${encodeURIComponent(ticketNumber)}/reset-link`, undefined, config),
  revokePublicTicketStatusLinkByNumber: (ticketNumber, config = {}) => api.post(`/settings/public-ticket-status/tickets/by-number/${encodeURIComponent(ticketNumber)}/revoke-link`, undefined, config),
  getUrgentEscalationPolicy: (config = {}) => api.get('/settings/urgent-escalation', config),
  updateUrgentEscalationPolicy: (data, config = {}) => api.put('/settings/urgent-escalation', data, config),
  getUrgentEscalationCandidates: (config = {}) => api.get('/settings/urgent-escalation/candidates', config),
};

/**
 * Sync API
 */
// Site stats (Settings -> Site stats): super admins only, spans workspaces.
export const siteStatsAPI = {
  overview: async (params = {}) => (await api.get('/site-stats/overview', { params })).data,
  people: async (params = {}) => (await api.get('/site-stats/people', { params })).data,
  items: async (params = {}) => (await api.get('/site-stats/items', { params })).data,
};

export const aiUsageAPI = {
  report: async (params = {}) => {
    const response = await api.get('/ai-usage', { params });
    return response.data;
  },
  setUsdCadRate: async (rate) => {
    const response = await api.put('/ai-usage/usd-cad-rate', { rate });
    return response.data;
  },
};

/**
 * Realtime health API (realtime plan Phase 3) — admin summary of the sampled
 * client telemetry (transport downgrades, offline transitions).
 */
export const realtimeAPI = {
  getTelemetrySummary: async () => {
    return await api.get('/sse/telemetry/summary');
  },
};

export const syncAPI = {
  trigger: async () => {
    return await apiLongTimeout.post('/sync/trigger');
  },

  syncWeek: async ({ startDate, endDate }) => {
    return await apiLongTimeout.post('/sync/week', { startDate, endDate });
  },

  getStatus: async () => {
    return await api.get('/sync/status');
  },

  getLogs: async ({ limit = 50, offset = 0, status = null, startDate = null, endDate = null, search = null } = {}) => {
    const params = { limit, offset };
    if (status) params.status = status;
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;
    if (search) params.search = search;
    return await api.get('/sync/logs', { params });
  },

  getStats: async () => {
    return await api.get('/sync/stats');
  },

  // Sync liveness (realtime plan Phase 3): per-workspace last completed sync
  // vs scheduler cadence, ok/late/stale. Admin-only endpoint.
  getHealth: async () => {
    return await api.get('/sync/health');
  },

  startSchedule: async () => {
    return await api.post('/sync/start-schedule');
  },

  stopSchedule: async () => {
    return await api.post('/sync/stop-schedule');
  },

  resetSync: async () => {
    return await api.post('/sync/reset');
  },

  /**
   * Start a historical backfill with SSE progress.
   * Returns an EventSource that emits backfill-progress, backfill-complete, backfill-error events.
   */
  startBackfill: ({ startDate, endDate, skipExisting = true, activityConcurrency = 3 }) => {
    const url = `${API_BASE_URL}/sync/backfill`;
    const body = JSON.stringify({ startDate, endDate, skipExisting, activityConcurrency });

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
        ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
      },
      credentials: 'include',
      body,
    });
  },

  getBackfillStatus: async () => {
    return await api.get('/sync/backfill/status');
  },

  /** Get the currently-running BackfillRun row for the workspace (or null). */
  getCurrentBackfill: async () => {
    return await api.get('/sync/backfill/current');
  },

  /** Get past backfill runs (most recent first). */
  getBackfillHistory: async (limit = 20) => {
    return await api.get('/sync/backfill/history', { params: { limit } });
  },

  /** Request cancellation of a running backfill. */
  cancelBackfill: async (id) => {
    return await api.post(`/sync/backfill/${id}/cancel`);
  },
};

/**
 * JSON for plain replies; FormData (browser-set boundary) when files are
 * attached. `idempotencyKey` (Phase DR3) rides as the `Idempotency-Key`
 * header so a replayed POST returns the existing entry instead of a twin;
 * `subject` (Phase SN4) is the agent's reply-subject override (TP-born only).
 */
export function buildThreadPayload(body = {}) {
  const { files, cc, ccRemoved, idempotencyKey, subject, mentions, ...rest } = body;
  const mentionIds = Array.isArray(mentions) ? mentions.filter((id) => Number.isInteger(id) && id > 0) : [];
  const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {};
  const subjectField = typeof subject === 'string' && subject.trim() ? { subject: subject.trim() } : {};
  if (files && files.length > 0) {
    const form = new FormData();
    if (rest.bodyText) form.append('bodyText', rest.bodyText);
    if (rest.bodyHtml) form.append('bodyHtml', rest.bodyHtml);
    if (cc && cc.length) form.append('cc', cc.join(','));
    // Must be named explicitly: this branch appends a fixed field list, so an
    // omission here would silently drop the agent's Cc removals whenever the
    // reply happens to carry an attachment (QA 09-09 #6).
    if (ccRemoved && ccRemoved.length) form.append('ccRemoved', ccRemoved.join(','));
    if (subjectField.subject) form.append('subject', subjectField.subject);
    // @mentions: named explicitly too, or a note with a picture would lose them.
    if (mentionIds.length) form.append('mentions', mentionIds.join(','));
    // QA 11-24 #8: a reply to someone who is not the requester keeps its
    // addressee when it carries files (this branch lists fields one by one).
    if (rest.replyToEntryId !== undefined && rest.replyToEntryId !== null) form.append('replyToEntryId', String(rest.replyToEntryId));
    if (rest.replyToEmail) form.append('replyToEmail', rest.replyToEmail);
    for (const file of files) form.append('files', file);
    return [form, { headers: { 'Content-Type': undefined, ...headers }, timeout: 120000 }];
  }
  return [
    {
      ...rest,
      ...(cc && cc.length ? { cc } : {}),
      ...(ccRemoved && ccRemoved.length ? { ccRemoved } : {}),
      ...(mentionIds.length ? { mentions: mentionIds } : {}),
      ...subjectField,
    },
    Object.keys(headers).length ? { headers } : undefined,
  ];
}

// Perf Phase 1 (6 Dec 2026): technician photos (base64 data URLs) left
// /tickets/meta and the list rows. They come from GET /tickets/meta/photos,
// kept here per workspace for 10 minutes, and are merged back into the meta
// and list responses so every avatar consumer keeps reading `photoUrl`.
const PHOTO_MAP_TTL_MS = 10 * 60 * 1000;
const PHOTO_MAP_RETRY_MS = 60 * 1000;
const technicianPhotoCache = new Map(); // `${workspaceId}|${mode}` -> { map, at, ttl } | { pending }

/** Test hook. */
export function _resetTechnicianPhotoCache() {
  technicianPhotoCache.clear();
}

// Demo mode: the photo response is scrubbed by the response interceptor like
// any other (rows carry the name, so a person keeps the same fake face as on
// every other page). The cache key carries the demo state, seed and photo
// switch, and any demo-mode change empties it — a map fetched in one mode is
// never merged into a response scrubbed (or not) for another.
export function photoCacheMode() {
  if (!isDemoMode()) return 'real';
  return `demo:${getDemoSeed()}:${arePhotosEnabled() ? 'photos' : 'nophotos'}`;
}
try { subscribeDemoMode(() => technicianPhotoCache.clear()); } catch { /* no window (tests) */ }

export function technicianPhotoMap() {
  const key = `${String(_workspaceId ?? '')}|${photoCacheMode()}`;
  const hit = technicianPhotoCache.get(key);
  if (hit?.map && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.map);
  if (hit?.pending) return hit.pending;
  // ?ws= keys the browser's HTTP cache per workspace (the workspace itself
  // rides X-Workspace-Id; the server also sends Vary on it).
  const pending = api.get('/tickets/meta/photos', { params: { ws: _workspaceId ?? undefined } })
    .then((res) => {
      const map = new Map();
      for (const t of res?.data?.technicians || []) {
        const id = Number(t?.id);
        if (Number.isFinite(id) && t?.photoUrl) map.set(id, t.photoUrl);
      }
      technicianPhotoCache.set(key, { map, at: Date.now(), ttl: PHOTO_MAP_TTL_MS });
      return map;
    })
    .catch(() => {
      // Avatars fall back to initials; ask again in a minute, not on every call.
      const map = new Map();
      technicianPhotoCache.set(key, { map, at: Date.now(), ttl: PHOTO_MAP_RETRY_MS });
      return map;
    });
  technicianPhotoCache.set(key, { pending });
  return pending;
}

function fillPhoto(person, id, photos) {
  if (!person || person.photoUrl) return person;
  const url = photos.get(Number(id));
  return url ? { ...person, photoUrl: url } : person;
}

/** Puts photoUrl back on meta.technicians and meta.members (by technicianId). */
export function mergeMetaPhotos(res, photos) {
  const data = res?.data;
  if (!data || !photos?.size) return res;
  return {
    ...res,
    data: {
      ...data,
      ...(Array.isArray(data.technicians) ? { technicians: data.technicians.map((t) => fillPhoto(t, t?.id, photos)) } : {}),
      ...(Array.isArray(data.members) ? { members: data.members.map((m) => (m?.technicianId ? fillPhoto(m, m.technicianId, photos) : m)) } : {}),
    },
  };
}

/**
 * Perf Phase 2C: the same for any response listing people by `id` under
 * `data[key]` — the dashboard (daily/weekly/monthly), Timeline Explorer, the
 * technician picker list and the agent map no longer embed photos either.
 */
export function mergePeoplePhotos(res, photos, key = 'technicians') {
  const rows = res?.data?.[key];
  if (!Array.isArray(rows) || !photos?.size) return res;
  return {
    ...res,
    data: { ...res.data, [key]: rows.map((person) => fillPhoto(person, person?.id, photos)) },
  };
}

/** Run a people request and the (cached) photo map side by side, then merge. */
export async function withPeoplePhotos(request, key = 'technicians', merge = mergePeoplePhotos) {
  const [res, photos] = await Promise.all([request, technicianPhotoMap()]);
  return merge(res, photos, key);
}

/** The photo map if it is already cached and fresh for this workspace/mode, else null. */
export function cachedTechnicianPhotoMap() {
  const hit = technicianPhotoCache.get(`${String(_workspaceId ?? '')}|${photoCacheMode()}`);
  return hit?.map && Date.now() - hit.at < hit.ttl ? hit.map : null;
}

/**
 * The dashboard never waits on photos (perf Phase 2C review): rows come back
 * as soon as the server answers, merged only if the map is already cached;
 * otherwise the map is fetched in the background and the Dashboard page fills
 * avatars when it lands (useTechnicianPhotos).
 */
export async function withCachedPeoplePhotos(request, key = 'technicians') {
  const res = await request;
  const photos = cachedTechnicianPhotoMap();
  if (photos) return mergePeoplePhotos(res, photos, key);
  technicianPhotoMap().catch(() => {}); // warm it; never blocks or fails the rows
  return res;
}

/** Fill `photoUrl` on people rows from a photo map, at render time. Same input → same output object. */
const renderMergeCache = new WeakMap(); // rows → { photos, out }
export function withPhotosFromMap(rows, photos) {
  if (!Array.isArray(rows) || !photos?.size) return rows;
  const hit = renderMergeCache.get(rows);
  if (hit && hit.photos === photos) return hit.out;
  const out = rows.map((person) => fillPhoto(person, person?.id, photos));
  renderMergeCache.set(rows, { photos, out });
  return out;
}

/**
 * Timeline Explorer: the technicians, plus each ticket's ownership episodes
 * (`techPhotoUrl` by `techId`) — they used to carry one data URL per episode.
 */
export function mergeTimelinePhotos(res, photos) {
  const merged = mergePeoplePhotos(res, photos);
  const technicians = merged?.data?.technicians;
  if (!photos?.size || !Array.isArray(technicians)) return merged;
  const fillEpisode = (ep) => {
    if (!ep || ep.techPhotoUrl) return ep;
    const url = photos.get(Number(ep.techId));
    return url ? { ...ep, techPhotoUrl: url } : ep;
  };
  const fillTicket = (ticket) => (Array.isArray(ticket?.assignmentEpisodes)
    ? { ...ticket, assignmentEpisodes: ticket.assignmentEpisodes.map(fillEpisode) }
    : ticket);
  const fillDay = (day) => ({
    ...day,
    ...(Array.isArray(day?.tickets) ? { tickets: day.tickets.map(fillTicket) } : {}),
    ...(Array.isArray(day?.extendedTickets) ? { extendedTickets: day.extendedTickets.map(fillTicket) } : {}),
  });
  return {
    ...merged,
    data: {
      ...merged.data,
      technicians: technicians.map((tech) => (Array.isArray(tech?.avoidance?.days)
        ? { ...tech, avoidance: { ...tech.avoidance, days: tech.avoidance.days.map(fillDay) } }
        : tech)),
    },
  };
}

/** Puts photoUrl back on each list row's assignedTech. */
export function mergeListPhotos(res, photos) {
  const items = res?.data?.items;
  if (!Array.isArray(items) || !photos?.size) return res;
  return {
    ...res,
    data: {
      ...res.data,
      items: items.map((t) => (t?.assignedTech ? { ...t, assignedTech: fillPhoto(t.assignedTech, t.assignedTech.id, photos) } : t)),
    },
  };
}

/**
 * Native ticketing API (/api/tickets) — tickets born inside Ticket Pulse plus
 * read access to FS-born tickets. All methods return the {success, data} envelope.
 */
export const ticketsAPI = {
  // Note: the shared response interceptor already unwraps to the
  // {success, data} envelope — return it directly like the other APIs.
  // `signal` (perf Phase 1) lets the queue cancel a superseded request.
  list: async (params = {}, { signal } = {}) => {
    const [res, photos] = await Promise.all([
      api.get('/tickets', { params, ...(signal ? { signal } : {}) }),
      technicianPhotoMap(),
    ]);
    return mergeListPhotos(res, photos);
  },

  // `reconcile:false` skips the live FreshService deletion/closure check — use
  // it for the lightweight peek preview so rapid stepping doesn't fire a FS API
  // call per ticket. `signal` lets callers cancel a stale in-flight request.
  get: async (id, { reconcile = true, signal } = {}) => {
    return await api.get(`/tickets/${id}`, {
      ...(reconcile ? {} : { params: { reconcile: 0 } }),
      ...(signal ? { signal } : {}),
    });
  },

  meta: async () => {
    const [res, photos] = await Promise.all([api.get('/tickets/meta'), technicianPhotoMap()]);
    return mergeMetaPhotos(res, photos);
  },

  // QA 12-17 #1: the zone ticket times read in, and why ({ zone, source, place, preference, profileZone }).
  myTimeZone: async () => await api.get('/tickets/me/time-zone', { _speculative: true }),

  // FreshService switch: "Adopt to edit" an imported FreshService ticket.
  adopt: async (id) => await api.post(`/tickets/${id}/adopt`),

  // QA 12-08 #5: the AI runs card and the read-only run view, scrubbed by the
  // server to the viewer's level ({ success, data, visibility: { level, full } }).
  getAiRuns: async (id) => await api.get(`/tickets/${id}/ai-runs`),
  getAiRun: async (id, runId) => await api.get(`/tickets/${id}/ai-runs/${runId}`),

  // QA 11-24 #1: job class → department table (defaults + admin override), read-only.
  getDepartmentMap: async () => {
    return await api.get('/tickets/department-map');
  },

  // "Also notify additional requesters" workspace toggle (Phase MR6).
  getAlsoForSettings: async () => await api.get('/tickets/also-for-settings'),
  updateAlsoForSettings: async (notifyAdditionalRequesters) => await api.put('/tickets/also-for-settings', { notifyAdditionalRequesters }),

  // "When a requester replies" workspace switches (13 Oct 2026): owner away → back to assignment; reply that is a new request → suggest a split.
  getRequesterReplySettings: async () => await api.get('/tickets/requester-reply-settings'),
  updateRequesterReplySettings: async (patch) => await api.put('/tickets/requester-reply-settings', patch),
  getAutoCloseSettings: async () => await api.get('/tickets/auto-close-settings'),
  updateAutoCloseSettings: async (patch) => await api.put('/tickets/auto-close-settings', patch),
  // Pinned notes (QA 12-07 #1): the workspace switch, and pin / unpin one internal note.
  getPinnedNotesSettings: async () => await api.get('/tickets/pinned-notes-settings'),
  updatePinnedNotesSettings: async (enabled) => await api.put('/tickets/pinned-notes-settings', { enabled }),
  pinNote: async (id, entryId) => await api.post(`/tickets/${id}/pinned-notes`, { entryId }),
  unpinNote: async (id, entryId) => await api.delete(`/tickets/${id}/pinned-notes/${entryId}`),
  // "This reply looks like a new request" on one ticket.
  getNewRequestSuggestion: async (id) => await api.get(`/tickets/${id}/new-request-suggestion`),
  splitNewRequest: async (id, eventId) => await api.post(`/tickets/${id}/new-request-suggestion/${eventId}/split`),
  dismissNewRequest: async (id, eventId) => await api.post(`/tickets/${id}/new-request-suggestion/${eventId}/dismiss`),

  // createdWithin: the list's date window ('7d' | '30d' | '90d'; omit = all time).
  stats: async (createdWithin = null) => {
    return await api.get('/tickets/stats', createdWithin ? { params: { createdWithin } } : undefined);
  },

  clone: async (id) => {
    return await api.post(`/tickets/${id}/clone`);
  },

  remove: async (id) => {
    return await api.delete(`/tickets/${id}`);
  },

  // Per-user UI preferences (workspace-scoped, allowlisted keys — Phase QC).
  // GET returns { key, value } with value:null when never customized.
  getQueuePreference: (key) => api.get(`/tickets/preferences/${encodeURIComponent(key)}`),
  setQueuePreference: (key, value) => api.put(`/tickets/preferences/${encodeURIComponent(key)}`, { value }),

  // Admin-chosen quick filter cards (Phase FC) — reads ride meta.queueCards.
  updateQueueCards: (cards) => api.put('/tickets/queue-cards', { cards }),
  // QA 09-23 #4: default status filter for the list ([] = every status).
  updateDefaultStatuses: (statuses) => api.put('/tickets/default-statuses', { statuses }),
  // QA 10-14 #1: views hidden from the Tickets rail in this workspace.
  updateHiddenViews: (views) => api.put('/tickets/hidden-views', { views }),

  // Saved filter views (per-user, workspace-scoped)
  listSavedViews: () => api.get('/tickets/saved-views'),
  createSavedView: (data) => api.post('/tickets/saved-views', data),
  updateSavedView: (id, data) => api.patch(`/tickets/saved-views/${id}`, data),
  deleteSavedView: (id) => api.delete(`/tickets/saved-views/${id}`),

  /** Download the current filtered queue as CSV (auth-aware). */
  exportCsv: async (params = {}) => {
    const response = await axios.get(`${API_BASE_URL}/tickets/export.csv`, {
      params,
      responseType: 'blob',
      withCredentials: true,
      headers: {
        ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
        ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
      },
    });
    const url = URL.createObjectURL(response.data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `tickets-export-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  create: async (payload) => {
    return await api.post('/tickets', payload);
  },

  update: async (id, payload) => {
    return await api.patch(`/tickets/${id}`, payload);
  },

  setStatus: async (id, status, extra = {}) => {
    // extra: { resolutionReason, resolutionNote } on a resolving change (Simorgh C4).
    const res = await api.post(`/tickets/${id}/status`, { status, ...extra });
    celebrateClosed(status);
    return res;
  },

  // extra: { handBack: { code, note } } when clearing the assignee (QA 09-25 item 3).
  assign: async (id, technicianId, extra = {}) => {
    return await api.post(`/tickets/${id}/assign`, { technicianId, ...extra });
  },

  // Reply/note bodies: plain JSON normally; multipart when files ride along.
  reply: async (id, body) => {
    const [payload, config] = buildThreadPayload(body);
    return await api.post(`/tickets/${id}/replies`, payload, config);
  },

  // @mentions (29 Oct 2026): tickets with a mention of me I have not opened yet.
  mentionsUnseenCount: async () => {
    return await api.get('/tickets/mentions/unseen-count');
  },

  note: async (id, body) => {
    const [payload, config] = buildThreadPayload(body);
    return await api.post(`/tickets/${id}/notes`, payload, config);
  },

  deleteNote: async (id, entryId) => {
    return await api.delete(`/tickets/${id}/notes/${entryId}`);
  },

  updateNote: async (id, entryId, body) => {
    return await api.patch(`/tickets/${id}/notes/${entryId}`, body);
  },

  retryMirror: async (id) => {
    return await api.post(`/tickets/${id}/mirror/retry`);
  },

  // --- Inline answers (20 Nov 2026): the original e-mail behind a reply ---
  // { entryId, html, text, truncated } — the whole mail as it arrived, kept beside what the person wrote.
  entryOriginal: async (id, entryId) => {
    return await api.get(`/tickets/${id}/entries/${entryId}/original`);
  },

  // Perf Phase 2D: "Load earlier messages" — { entries, page } older than the
  // cursor the page holds (ticket.threadPage.before).
  threadPage: async (id, before, { signal } = {}) => {
    return await api.get(`/tickets/${id}/thread`, { params: { before }, ...(signal ? { signal } : {}) });
  },
  // The whole e-mail behind a requester reply whose quoted history was trimmed ({ entryId, html }).
  entryFullMail: async (id, entryId) => {
    return await api.get(`/tickets/${id}/entries/${entryId}/full-mail`);
  },

  // AI-proposed replies (draft→approve)
  proposedReplies: async (id) => {
    return await api.get(`/tickets/${id}/proposed-replies`);
  },

  // AI thread summary (on-demand, read-only)
  summarize: async (id) => await apiLongTimeout.post(`/tickets/${id}/summarize`),

  // Composer writing help: one rewrite of the agent's own text. A suggestion only.
  composeAssist: async (id, { action, text }) => await apiLongTimeout.post(`/tickets/${id}/compose-assist`, { action, text }),
  // Composer drafts on the server (the person's own, per ticket). Best-effort: never an error banner.
  getDraft: async (id) => await api.get(`/tickets/${id}/draft`, { _speculative: true }),
  saveDraft: async (id, draft) => await api.put(`/tickets/${id}/draft`, draft, { _speculative: true }),
  deleteDraft: async (id) => await api.delete(`/tickets/${id}/draft`, { _speculative: true }),

  // Autofill intake (Mega 08-31 Phase AF): pasted text + up to 6 screenshots
  // → PROPOSED ticket fields (never auto-submitted). Multipart; the vision
  // round-trip can take a while, so it rides the long-timeout client.
  // 400 = over caps, 429 = per-actor rate limit, 503 = no AI provider.
  autofillExtract: async (text, images = [], notes = '') => {
    const form = new FormData();
    form.append('text', String(text || ''));
    // AF3: the technician's own notes — authoritative, sent as a separate field.
    if (notes && String(notes).trim()) form.append('notes', String(notes).trim());
    for (const file of images) form.append('images', file, file.name);
    return await apiLongTimeout.post('/tickets/autofill-extract', form, {
      // Let the browser set the multipart boundary.
      headers: { 'Content-Type': undefined },
    });
  },
  // Autofill v2: the intake runs linked to one ticket (via `intakeRunId` on
  // create) and, for admins, the workspace's last N runs.
  intakeRuns: async (ticketId) => await api.get(`/tickets/${ticketId}/intake-runs`),
  workspaceIntakeRuns: async (limit = 50) => await api.get('/tickets/intake-runs', { params: { limit } }),

  // Time tracking

  // Create-form presets
  createTemplates: async () => await api.get('/tickets/create-templates'),

  // Explicit ticket links + duplicate-close
  links: async (id) => await api.get(`/tickets/${id}/links`),
  externalReferences: async (id) => await api.get(`/tickets/${id}/external-references`),
  // relatedTicketRef accepts what users see: TP-1042, #231164, or a bare number.
  addLink: async (id, relatedTicketRef, kind = 'related_to') => await api.post(`/tickets/${id}/links`, { relatedTicketRef, kind }),
  removeLink: async (id, linkId) => await api.delete(`/tickets/${id}/links/${linkId}`),
  markDuplicateOf: async (id, targetRef) => await api.post(`/tickets/${id}/duplicate-of/${encodeURIComponent(targetRef)}`),
  // Undo a duplicate dismissal: unlink, revert the guard's run, reopen.
  notDuplicate: async (id) => await api.post(`/tickets/${id}/not-duplicate`),
  mergeTicket: async (id, targetTicketRef, notifyRequester = false) => await api.post(`/tickets/${id}/merge`, { targetTicketRef, notifyRequester }),
  // Related card (17 Oct 2026): merge `sourceId` INTO `targetTicketId`; an FS-born source can be deleted in FreshService in the same call.
  mergeInto: async (sourceId, targetTicketId, { deleteFsSource = false } = {}) => await api.post(`/tickets/${sourceId}/merge`, { targetTicketId, deleteFsSource }),
  // Multi-merge (QA 07-13 #1): primaryId survives; ticketIds fold into it.
  mergeMany: async (primaryId, ticketIds, notifyRequester = false) => await api.post(`/tickets/${primaryId}/merge-many`, { ticketIds, notifyRequester }),
  // Split (QA 09-08): the inverse of merge. `splittable` lists the messages a
  // split can carry; `split` creates the TP-born child and links it.
  // FR 09-09: what the active filters are hiding, for the "your filters are
  // hiding this" affordance on the tickets page.
  filterRelief: async (params) => await api.get('/tickets/filter-relief', { params }),
  splittable: async (id) => await api.get(`/tickets/${id}/splittable`),
  split: async (id, payload) => await api.post(`/tickets/${id}/split`, payload),

  // Parent / child tickets (QA 07-16 #4). Refs accept TP-1042 / #231164 / bare number.
  family: async (id) => await api.get(`/tickets/${id}/family`),
  setParent: async (id, parentTicketRef) => await api.post(`/tickets/${id}/parent`, { parentTicketRef }),
  removeParent: async (id) => await api.delete(`/tickets/${id}/parent`),
  addChild: async (id, childTicketRef) => await api.post(`/tickets/${id}/children`, { childTicketRef }),

  // Ticket tasks (QA 07-16 #3).
  tasks: async (id) => await api.get(`/tickets/${id}/tasks`),
  addTask: async (id, payload) => await api.post(`/tickets/${id}/tasks`, payload),
  updateTask: async (id, taskId, patch) => await api.patch(`/tickets/${id}/tasks/${taskId}`, patch),
  removeTask: async (id, taskId) => await api.delete(`/tickets/${id}/tasks/${taskId}`),

  // Macros (quick-action bundles)
  macros: async () => await api.get('/tickets/macros'),
  applyMacro: async (id, macroId) => await api.post(`/tickets/${id}/macros/${macroId}/apply`),
  // QA 11-05 #2: what a macro will do on this ticket, for the confirm.
  previewMacro: async (id, macroId) => await api.get(`/tickets/${id}/macros/${macroId}/preview`),
  // QA 11-09 #9: one macro on a bulk-bar selection (up to 50 ticket ids per call).
  // Apply runs ticket by ticket on the server, so it gets the long timeout.
  previewMacroBulk: async (macroId, ticketIds) => await api.post('/tickets/bulk-macros/preview', { macroId, ticketIds }),
  applyMacroBulk: async (macroId, ticketIds) => await apiLongTimeout.post('/tickets/bulk-macros/apply', { macroId, ticketIds }),

  // Tags (gap plan P1) — TP-side layer, both origins, never written to FS
  listTags: async () => await api.get('/tickets/tags'),
  setTags: async (id, tagIds) => await api.put(`/tickets/${id}/tags`, { tagIds }),

  // Bulk edit by query (gap plan P2.2) — long timeout: applies up to 500 tickets
  bulkByQuery: async (payload) => await apiLongTimeout.post('/tickets/bulk-by-query', payload),

  // Category↔group affinity (gap plan P2.3)
  categoryGroupLinks: async () => await api.get('/tickets/category-group-links'),
  setCategoryGroupLinks: async (links) => await api.put('/tickets/category-group-links', { links }),

  // Presence (gap plan 2 P4.1) — in-memory "also viewing", nothing stored
  // `composing` ('reply' | 'note' | null): what this person is writing, for "X is replying".
  presenceHeartbeat: async (id, leaving = false, composing = null) => await api.post(`/tickets/${id}/presence`, leaving ? { leaving: true } : (composing ? { composing } : {})),
  presenceSnapshot: async () => await api.get('/tickets/presence'),

  // Outbound webhooks (admin)
  listWebhooks: async () => await api.get('/tickets/webhook-subscriptions'),
  createWebhook: async ({ url, events, externalRefPrefix, matchTag }) => await api.post('/tickets/webhook-subscriptions', { url, events, ...(externalRefPrefix ? { externalRefPrefix } : {}), ...(matchTag ? { matchTag } : {}) }),
  updateWebhook: async (id, data) => await api.patch(`/tickets/webhook-subscriptions/${id}`, data),
  deleteWebhook: async (id) => await api.delete(`/tickets/webhook-subscriptions/${id}`),
  testWebhook: async (id) => await api.post(`/tickets/webhook-subscriptions/${id}/test`),
  listWebhookDeliveries: async (id) => await api.get(`/tickets/webhook-subscriptions/${id}/deliveries`),
  redeliverWebhook: async (deliveryId) => await api.post(`/tickets/webhook-deliveries/${deliveryId}/redeliver`),

  // Integration API keys (admin)
  listApiKeys: async () => await api.get('/tickets/api-keys'),
  getApiKeyScopes: async () => await api.get('/tickets/api-keys/scopes'),
  createApiKey: async (data) => await api.post('/tickets/api-keys', data),
  updateApiKey: async (keyId, data) => await api.patch(`/tickets/api-keys/${keyId}`, data),
  rotateApiKey: async (keyId) => await api.post(`/tickets/api-keys/${keyId}/rotate`),
  revokeApiKey: async (keyId) => await api.post(`/tickets/api-keys/${keyId}/revoke`),
  getApiKeyUsage: async (keyId) => await api.get(`/tickets/api-keys/${keyId}/usage`),
  deleteApiKey: async (keyId) => await api.delete(`/tickets/api-keys/${keyId}`),

  // OAuth2 clients (admin)
  listOauthClients: async () => await api.get('/tickets/oauth-clients'),
  createOauthClient: async (data) => await api.post('/tickets/oauth-clients', data),
  updateOauthClient: async (id, data) => await api.patch(`/tickets/oauth-clients/${id}`, data),
  oauthClientCategoryOptions: async () => await api.get('/tickets/oauth-clients/category-options'),
  rotateOauthClient: async (id) => await api.post(`/tickets/oauth-clients/${id}/rotate`),
  revokeOauthClient: async (id) => await api.post(`/tickets/oauth-clients/${id}/revoke`),
  deleteOauthClient: async (id) => await api.delete(`/tickets/oauth-clients/${id}`),

  // Custom fields
  customFieldDefinitions: async () => await api.get('/tickets/custom-fields/definitions'),
  setCustomFields: async (id, values) => await api.patch(`/tickets/${id}/custom-fields`, { values }),

  // Pinned workflow field cards (custom-fields activation Phase 1). Dismiss is
  // ticket-level and one-way — the card returns only if the workflow runs again.
  dismissPinnedCard: async (ticketId, cardId) => await api.post(`/tickets/${ticketId}/pinned-cards/${cardId}/dismiss`),

  sendProposedReply: async (id, proposalId, body = {}) => {
    return await api.post(`/tickets/${id}/proposed-replies/${proposalId}/send`, body);
  },

  // Auto-help suggestions need a one-tap reason (wrong_answer | not_needed | other).
  dismissProposedReply: async (id, proposalId, body = undefined) => {
    return await api.post(`/tickets/${id}/proposed-replies/${proposalId}/dismiss`, body);
  },

  requesterSearch: async (q) => {
    return await api.get('/tickets/requester-search', { params: { q } });
  },

  requesterPhoto: async (email) => {
    return await api.get('/tickets/requester-photo', { params: { email } });
  },

  requesterStats: async (requesterId) => {
    return await api.get('/tickets/requester-stats', { params: { requesterId } });
  },

  // Search v2: the requester page — person + service history in this workspace.
  requesterProfile: async (requesterId) => {
    return await api.get(`/tickets/requesters/${encodeURIComponent(requesterId)}`);
  },

  /** Fire the AI assignment pipeline for this ticket (semi-manual assign). */
  triage: async (id) => {
    return await api.post(`/tickets/${id}/triage`);
  },

  /** FS-born write-back: FreshService is updated (and verified) FIRST. */
  fsUpdate: async (id, changes) => {
    // FS write-backs run on the high-priority interactive FS lane with a
    // bounded queue wait, so the server answers (success or an honest 503
    // "busy — nothing changed") well inside 2 minutes. Category changes are
    // the slow path (custom-field lookup resolution = several FS calls).
    return await apiLongTimeout.post(`/tickets/${id}/fs-update`, changes, { timeout: 120000 });
  },

  /** FS-born delete: FreshService deletes it (to its trash) FIRST, then TP marks it Deleted. */
  fsDelete: async (id) => {
    return await apiLongTimeout.post(`/tickets/${id}/fs-delete`, {}, { timeout: 120000 });
  },

  /** Bulk delete (TP-born + FS-born), processed one at a time server-side; ≤25 ids per call. */
  bulkDelete: async (ids) => {
    return await apiLongTimeout.post('/tickets/bulk-delete', { ids }, { timeout: 120000 });
  },

  setNoise: async (id, { noise = true, resolve = false } = {}) => {
    return await api.post(`/tickets/${id}/noise`, { noise, resolve });
  },

  // Cached 10 min per ticket on the server; fresh=true right after a merge/link change.
  related: async (id, { fresh = false } = {}) => {
    return await api.get(`/tickets/${id}/related`, fresh ? { params: { fresh: 1 } } : undefined);
  },

  // Parked (plans/PARKED_BUILD_PLAN.md)
  getPark: async (id) => api.get(`/tickets/${id}/park`),
  park: async (id, data) => api.post(`/tickets/${id}/park`, data),
  // keepStatus: end the park but leave the status as it is (the board's
  // Parked → Pending drop, QA 12-18 #6). Default reopens, as the Unpark button.
  unpark: async (id, { keepStatus = false } = {}) => api.delete(`/tickets/${id}/park`, keepStatus ? { params: { keepStatus: '1' } } : undefined),
  parkSuggestion: async (id) => api.get(`/tickets/${id}/park-suggestion`),
  bulkPark: async (ids, data) => api.post('/tickets/bulk-park', { ids, ...data }),
  bulkUnpark: async (ids) => api.post('/tickets/bulk-park', { ids, unpark: true }),

  // Verified solutions (QA 09-22 #6)
  setSolution: async (id, { verified = true, note = null } = {}) => {
    return await api.post(`/tickets/${id}/solution`, { verified, note });
  },
  solutions: async (id) => {
    return await api.get(`/tickets/${id}/solutions`);
  },

  // QA 11-16: the composer's HTML rides as `noteHtml` (links survive) and files
  // go multipart, `to` then as one comma-separated field like a reply's Cc.
  // QA 11-24 #5: `includeAttachmentIds` = the ticket's own files to send along.
  // `includePrivateAttachments`: one of the ids is a file from an internal note
  // the agent ticked on purpose; the server refuses such files without it.
  forward: async (id, { to, note, noteHtml, files, includeAttachmentIds, includePrivateAttachments = false }) => {
    const ids = Array.isArray(includeAttachmentIds) ? includeAttachmentIds.filter((n) => Number.isInteger(n) && n > 0) : [];
    if (files && files.length > 0) {
      const form = new FormData();
      form.append('to', (to || []).join(','));
      if (note) form.append('note', note);
      if (noteHtml) form.append('noteHtml', noteHtml);
      if (ids.length) form.append('includeAttachmentIds', ids.join(','));
      if (ids.length && includePrivateAttachments === true) form.append('includePrivateAttachments', 'true');
      for (const file of files) form.append('files', file);
      return await api.post(`/tickets/${id}/forward`, form, { headers: { 'Content-Type': undefined }, timeout: 120000 });
    }
    const body = { to, note, ...(noteHtml ? { noteHtml } : {}) };
    // The ticket's files are read from storage server-side: give it time.
    if (ids.length) {
      return await api.post(`/tickets/${id}/forward`, {
        ...body, includeAttachmentIds: ids, ...(includePrivateAttachments === true ? { includePrivateAttachments: true } : {}),
      }, { timeout: 120000 });
    }
    return await api.post(`/tickets/${id}/forward`, body);
  },

  // DS hand-over (Nov 2026): forward to a hand-over team, tell the requester,
  // close. `includeAttachmentIds` omitted = the server picks the ticket's own
  // files; [] = none. The forward reads files from storage: give it time.
  handOver: async (id, { teamForwardId, note, includeAttachmentIds, includePrivateAttachments = false }) => {
    const body = { teamForwardId, note: note || '' };
    if (Array.isArray(includeAttachmentIds)) {
      body.includeAttachmentIds = includeAttachmentIds.filter((n) => Number.isInteger(n) && n > 0);
      if (body.includeAttachmentIds.length && includePrivateAttachments === true) body.includePrivateAttachments = true;
    }
    return await api.post(`/tickets/${id}/hand-over`, body, { timeout: 120000 });
  },

  // Reply templates (canned reply snippets)
  listTemplates: async () => {
    return await api.get('/tickets/templates');
  },

  // Quick notes — canned INTERNAL notes for the composer's note mode (QA 07-06 #12)
  listQuickNotes: async () => {
    return await api.get('/tickets/quick-notes');
  },

  createTemplate: async ({ name, bodyText, bodyHtml = null, categoryId = null }) => {
    return await api.post('/tickets/templates', { name, bodyText, bodyHtml, categoryId });
  },

  removeTemplate: async (templateId) => {
    return await api.delete(`/tickets/templates/${templateId}`);
  },

  // Category/group watch subscriptions
  listWatchSubscriptions: async () => {
    return await api.get('/tickets/watch-subscriptions');
  },

  setWatchSubscription: async ({ scopeType, categoryId = null, groupId = null, watch = true, notifyRequesterReply = false }) => {
    return await api.post('/tickets/watch-subscriptions', { scopeType, categoryId, groupId, watch, notifyRequesterReply });
  },

  // Scheduled tickets (created later through the normal create path)
  listScheduled: async () => {
    return await api.get('/tickets/scheduled');
  },

  // QA 12-21 #3: recurrenceWeek (1-4 or 'last') makes a monthly repeat "the Nth weekday".
  scheduleCreate: async (payload, scheduledForAt, { recurrence = 'none', endAt = null, recurrenceWeek = null } = {}) => {
    return await api.post('/tickets/scheduled', { payload, scheduledForAt, recurrence, endAt, ...(recurrenceWeek !== null ? { recurrenceWeek } : {}) });
  },

  activateScheduled: async (scheduledId) => {
    return await api.post(`/tickets/scheduled/${scheduledId}/activate`);
  },

  cancelScheduled: async (scheduledId) => {
    return await api.delete(`/tickets/scheduled/${scheduledId}`);
  },

  // Staged attachments on a schedule (gap plan 2 P2) — adopted at activation
  uploadScheduledAttachments: async (scheduledId, files) => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    return await apiLongTimeout.post(`/tickets/scheduled/${scheduledId}/attachments`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  // Attachments
  listAttachments: async (id) => {
    return await api.get(`/tickets/${id}/attachments`);
  },

  // onProgress(percent 0-100) fires as the file bytes upload (big attachments
  // can take a while, so the UI shows real progress instead of a bare spinner).
  uploadAttachments: async (id, files, onProgress) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    // Let the browser set the multipart boundary
    return await api.post(`/tickets/${id}/attachments`, form, {
      headers: { 'Content-Type': undefined },
      timeout: 120000,
      onUploadProgress: onProgress
        ? (e) => { if (e.total) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100))); }
        : undefined,
    });
  },

  removeAttachment: async (id, attachmentId) => {
    return await api.delete(`/tickets/${id}/attachments/${attachmentId}`);
  },

  /** Authenticated download: fetches the blob through the API and saves it. */
  // Fetch an attachment as an object URL (for inline preview, not forced download).
  // Caller is responsible for URL.revokeObjectURL when done.
  attachmentObjectUrl: async (id, attachmentId) => {
    const response = await axios.get(
      `${API_BASE_URL}/tickets/${id}/attachments/${attachmentId}/download`,
      {
        responseType: 'blob',
        withCredentials: true,
        headers: {
          ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
          ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
        },
      },
    );
    return { url: URL.createObjectURL(response.data), type: response.data.type || '' };
  },

  downloadAttachment: async (id, attachmentId, fileName) => {
    const response = await axios.get(
      `${API_BASE_URL}/tickets/${id}/attachments/${attachmentId}/download`,
      {
        responseType: 'blob',
        withCredentials: true,
        headers: {
          ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
          ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
        },
      },
    );
    const url = URL.createObjectURL(response.data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName || 'attachment';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  // Raw bytes of one attachment (QA 11-06 "Download all" zips them in the
  // browser). Same authenticated route as downloadAttachment; `signal` cancels.
  attachmentBytes: async (id, attachmentId, { signal } = {}) => {
    const response = await axios.get(
      `${API_BASE_URL}/tickets/${id}/attachments/${attachmentId}/download`,
      {
        responseType: 'arraybuffer',
        withCredentials: true,
        signal,
        timeout: 180000,
        headers: {
          ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
          ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
        },
      },
    );
    return response.data;
  },

  // Save a Blob the way downloadAttachment does (hidden anchor + object URL).
  saveBlob: (blob, fileName) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName || 'download';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  // QA 11-23 attachment names (4.4.08): put the original name back, or type
  // one. `{ action: 'revert' }` | `{ action: 'edit', name }` → { success, data: attachment }.
  renameAttachment: async (id, attachmentId, body) => {
    return await api.post(`/tickets/${id}/attachments/${attachmentId}/name`, body);
  },

  // Approvals
  requestApproval: async (id, payload) => {
    return await api.post(`/tickets/${id}/approvals`, payload);
  },
  // Assetron laptop picker + holds (24 Sep 2026)
  assetronStatus: async () => await api.get('/tickets/assetron/status'),
  assetronFilterOptions: async () => await api.get('/tickets/assetron/filter-options'),
  assetronAssets: async (params) => await api.get('/tickets/assetron/assets', { params }),
  // Device finder (approval redesign, 29 Sep 2026): every NEW device in one load.
  assetronDevices: async () => await api.get('/tickets/assetron/devices'),
  // Who a new laptop on this ticket is for, read off the ticket (22 Dec 2026).
  hardwareOwner: async (id) => await api.get(`/tickets/${id}/hardware-owner`),
  // Laptops coming back (22 Dec 2026).
  currentLaptops: async (email) => await api.post('/tickets/assetron/current-laptops', { email }),
  assetronLocations: async () => await api.get('/tickets/assetron/locations'),
  laptopReturn: async (id) => await api.get(`/tickets/${id}/laptop-return`),
  startLaptopReturn: async (id, body) => await api.post(`/tickets/${id}/laptop-return/start`, body),
  decideLaptopReturn: async (id, items) => await api.post(`/tickets/${id}/laptop-return/decisions`, { items }),
  skipLaptopReturn: async (id) => await api.post(`/tickets/${id}/laptop-return/skip`),
  assetronHolds: async (id) => await api.get(`/tickets/${id}/assetron-holds`),
  changeApprovalHardware: async (id, approvalId, hardware) => await api.put(`/tickets/${id}/approvals/${approvalId}/hardware`, hardware),

  decideApproval: async (id, approvalId, decision, note = null, extra = {}) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/decide`, { decision, note, ...extra });
  },

  // 26 Oct 2026: IT answers an approver's conditions; submit sends them back to the approver.
  answerApprovalConditions: async (id, approvalId, { answers, submit = false }) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/conditions`, { answers, submit });
  },

  // Approvals v3: the conversation on a request (questions / answers / comments / decisions).
  approvalMessages: async (id) => {
    return await api.get(`/tickets/${id}/approvals/messages`);
  },

  askApproval: async (id, approvalId, { kind = 'question', mode = 'requester', to, cc, bodyText, bodyHtml, mentions }) => {
    try {
      return await api.post(`/tickets/${id}/approvals/${approvalId}/messages`, { kind, mode, to, cc, bodyText, bodyHtml, ...(mentions?.length ? { mentions } : {}) });
    } catch (err) {
      // Until the v3 backend is live, a question to the requester still goes out the v2 way.
      if (err?.status === 404 && mode === 'requester' && bodyText) return await api.post(`/tickets/${id}/approvals/${approvalId}/clarify`, { note: bodyText });
      throw err;
    }
  },

  // An internal approval question goes to the requester instead (27 Oct 2026).
  askRequesterInstead: async (id, messageId) => {
    return await api.post(`/tickets/${id}/approvals/messages/${messageId}/ask-requester`, {});
  },

  answerApprovalMessage: async (id, messageId, { bodyText, bodyHtml }) => {
    return await api.post(`/tickets/${id}/approvals/messages/${messageId}/answer`, { bodyText, bodyHtml });
  },

  clarifyApproval: async (id, approvalId, note) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/clarify`, { note });
  },

  resubmitApproval: async (id, approvalId, { note = null } = {}) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/resubmit`, { note });
  },

  cancelApproval: async (id, approvalId) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/cancel`);
  },

  // Approvals v2: hand the request to the next tier / to one named person (final).
  escalateApproval: async (id, approvalId, { note }) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/escalate`, { note });
  },

  forwardApproval: async (id, approvalId, { toEmail, note }) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/forward`, { toEmail, note });
  },

  changeApprovalDecision: async (id, approvalId, decision, note = null) => {
    return await api.post(`/tickets/${id}/approvals/${approvalId}/change`, { decision, note });
  },

  deleteApproval: async (id, approvalId) => {
    return await api.delete(`/tickets/${id}/approvals/${approvalId}`);
  },

  // Cross-ticket approver inbox (Approvals page + nav badge)
  approvalInbox: async () => {
    const res = await api.get('/tickets/approvals/inbox');
    return res.data;
  },
  approvalInboxCount: async () => {
    const res = await api.get('/tickets/approvals/inbox/count');
    return res.data?.count || 0;
  },
  approvalsNeedingMyInfo: async () => {
    const res = await api.get('/tickets/approvals/mine');
    return res.data;
  },
  // Requests I asked about, parked until the answer arrives (27 Oct 2026)
  approvalsWaitingOnAnswer: async () => {
    const res = await api.get('/tickets/approvals/waiting');
    return res.data;
  },
  approvalsOverview: async (params = {}) => {
    const res = await api.get('/tickets/approvals/all', { params });
    return res.data;
  },
  // Approvers' questions waiting for MY answer, across tickets (QA 12-01 add-on).
  // GET /approvals/waiting-on-me → { success, data: { items: [...] } }
  approvalsWaitingOnMe: async () => {
    const res = await api.get('/approvals/waiting-on-me');
    const items = res?.data?.items;
    return Array.isArray(items) ? items : [];
  },

  // Mailbox connections (admin)
  listMailboxes: async () => {
    return await api.get('/tickets/mailboxes');
  },

  createMailbox: async (payload) => {
    return await api.post('/tickets/mailboxes', payload);
  },

  updateMailbox: async (id, payload) => {
    return await api.patch(`/tickets/mailboxes/${id}`, payload);
  },

  // "Also known as": addresses this mailbox's recent mail was often sent to (read-only).
  getMailboxAliasSuggestions: async (id) => await api.get(`/tickets/mailboxes/${id}/alias-suggestions`),

  removeMailbox: async (id) => {
    return await api.delete(`/tickets/mailboxes/${id}`);
  },

  testMailbox: async (id) => {
    return await api.post(`/tickets/mailboxes/${id}/test`);
  },

  // Re-check an inbox window through the ingest ladder (23 Sep 2026). dryRun reports; dryRun:false ingests.
  recheckMailbox: async (id, { since, dryRun = true } = {}) => {
    return await api.post(`/tickets/mailboxes/${id}/recheck`, { since, dryRun });
  },

  // Mailbox hold queue (Phase RL, RL-4): inbound mail parked for a human.
  // Staff-gated (admins + agents). Attach re-runs the reply ingest; create
  // runs the new-ticket path (optionally for a chosen requester address).
  getHeldMessage: async (id) => await api.get(`/tickets/mailboxes/held/${id}`),
  listHeldMessages: async (status = 'held') => {
    return await api.get('/tickets/mailboxes/held', { params: { status } });
  },

  // Held or skipped mail. `reopen: false` adds it to a closed ticket without reopening it.
  attachHeldMessage: async (id, ticketId, { reopen } = {}) => {
    return await api.post(`/tickets/mailboxes/held/${id}/attach`, { ticketId, ...(typeof reopen === 'boolean' ? { reopen } : {}) });
  },
  // Replies sent from a team mailbox in Outlook are filed on their ticket (on unless switched off; admins change it).
  getSelfSendFiling: async () => await api.get('/tickets/mailboxes/self-send-filing'),
  setSelfSendFiling: async (enabled) => await api.put('/tickets/mailboxes/self-send-filing', { enabled: Boolean(enabled) }),

  createTicketFromHeld: async (id, payload = {}) => {
    return await api.post(`/tickets/mailboxes/held/${id}/create`, payload);
  },

  discardHeldMessage: async (id) => {
    return await api.post(`/tickets/mailboxes/held/${id}/discard`);
  },

  // Alert bursts grouped by device (QA 10-26 #3): { groups, singles, total, mode }.
  listHeldGroups: async () => await api.get('/tickets/mailboxes/held/groups'),
  // One decision for many held mails: action 'attach' (with ticketId) or 'discard'.
  bulkHeldMessages: async (ids, action, ticketId = null) => {
    return await api.post('/tickets/mailboxes/held/bulk', { ids, action, ...(ticketId ? { ticketId } : {}) });
  },
  // Mail review (plans/MAIL_TRIAGE_PLAN.md): held e-mail with the AI's
  // suggestion. tab: waiting | done | log; the log takes outcome / confidence /
  // action filters and a `before` cursor (a decision id). Answers { data, meta }.
  mailReviewList: async ({ tab = 'waiting', limit, before, outcome, confidence, action } = {}) => {
    const params = { tab };
    for (const [k, v] of Object.entries({ limit, before, outcome, confidence, action })) {
      if (v !== undefined && v !== null && v !== '') params[k] = v;
    }
    return await api.get('/tickets/mail-review', { params });
  },
  mailReviewGet: async (heldId) => await api.get(`/tickets/mail-review/${heldId}`),
  // body: { action: 'attach'|'create'|'no_ticket', ticketId?, reopen?, requesterEmail?, decisionId? }
  mailReviewResolve: async (heldId, body) => await api.post(`/tickets/mail-review/${heldId}/resolve`, body),
  mailReviewBulkAccept: async (heldIds) => await api.post('/tickets/mail-review/bulk-accept', { heldIds }),
  // "Discard N as junk": only "Found in Junk" holds; the server skips the rest and says so.
  mailReviewDiscardJunk: async (heldIds) => await api.post('/tickets/mail-review/discard-junk', { heldIds }),
  // One conversation's held mail onto one ticket, oldest first (mail thread gaps, Dec 2026).
  mailReviewAttachConversation: async (heldIds, ticketId, reopen) => await api.post('/tickets/mail-review/conversation-attach', {
    heldIds, ticketId, ...(typeof reopen === 'boolean' ? { reopen } : {}),
  }),
  mailReviewUndo: async (heldId) => await api.post(`/tickets/mail-review/${heldId}/undo`),
  mailReviewRejudge: async (heldId) => await api.post(`/tickets/mail-review/${heldId}/rejudge`),
  mailReviewTicketSearch: async (q) => await api.get('/tickets/mail-review/ticket-search', { params: { q } }),
  // Settings → Ticket Mailboxes → Mail triage (workspace admins): { mode, guidance, monthlyCapUsd, stats }.
  getMailTriageSettings: async () => await api.get('/settings/mail-triage'),
  saveMailTriageSettings: async ({ mode, guidance, monthlyCapUsd }) => {
    return await api.put('/settings/mail-triage', { mode, guidance, monthlyCapUsd });
  },
  getBurstGrouping: async () => await api.get('/tickets/mailboxes/burst-grouping'),
  setBurstGrouping: async (mode) => await api.put('/tickets/mailboxes/burst-grouping', { mode }),
};

/**
 * Same per-user preference store, for app-chrome preferences (Phase DM-A:
 * 'ui.theme'). Marked speculative: a stray 401 (the theme seed racing
 * sign-in) must never trip the AuthContext recovery loop.
 */
/** Alert correlation (20 Sep 2026): pair rules + storm grouping for machine alerts. */
export const alertCorrelationAPI = {
  listRules: () => api.get('/alert-correlation/rules'),
  starter: () => api.get('/alert-correlation/starter'),
  createRule: (data) => api.post('/alert-correlation/rules', data),
  installStarter: () => api.post('/alert-correlation/rules/starter'),
  updateRule: (id, data) => api.put(`/alert-correlation/rules/${id}`, data),
  deleteRule: (id) => api.delete(`/alert-correlation/rules/${id}`),
  preview: (days) => api.post('/alert-correlation/preview', { days }),
  apply: (days) => api.post('/alert-correlation/apply', { days }),
  suggestions: (days) => api.get('/alert-correlation/suggestions', { params: { days } }),
  getBundling: () => api.get('/alert-correlation/bundling'),
  updateBundling: (patch) => api.put('/alert-correlation/bundling', patch),
  activity: (days) => api.get('/alert-correlation/activity', { params: { days } }),
};

/**
 * Knowledge + Auto-help (plans/AUTO_HELP_PLAN.md, P0 shadow mode): articles,
 * playbooks, the waiting queue and run activity. Writes need canManage
 * (returned by getSettings); the server refuses approve/auto modes in P0.
 */
export const knowledgeAPI = {
  getSettings: () => api.get('/knowledge/settings'),
  updateSettings: (data) => api.put('/knowledge/settings', data),
  categories: () => api.get('/knowledge/categories'),
  listArticles: (params = {}) => api.get('/knowledge/articles', { params }),
  articlesOverview: () => api.get('/knowledge/articles-overview'),
  getArticle: (id) => api.get(`/knowledge/articles/${id}`),
  createArticle: (data) => api.post('/knowledge/articles', data),
  updateArticle: (id, data) => api.put(`/knowledge/articles/${id}`, data),
  deleteArticle: (id) => api.delete(`/knowledge/articles/${id}`),
  verifyArticle: (id) => api.post(`/knowledge/articles/${id}/verify`),
  // Library (plans/KNOWLEDGE_SIMPLIFY_PLAN.md, phase 2): the category tree,
  // an article's history, "something is wrong", and the ticket's Knowledge panel.
  library: () => api.get('/knowledge/library'),
  articleVersions: (id) => api.get(`/knowledge/articles/${id}/versions`),
  articleVersion: (id, version) => api.get(`/knowledge/articles/${id}/versions/${version}`),
  restoreArticleVersion: (id, version) => api.post(`/knowledge/articles/${id}/versions/${version}/restore`),
  flagArticle: (id, data) => api.post(`/knowledge/articles/${id}/flag`, data),
  ticketKnowledge: (ticketId) => api.get(`/knowledge/tickets/${ticketId}/knowledge`, { _speculative: true }),
  // Inbox and contribution (plans/KNOWLEDGE_SIMPLIFY_PLAN.md, phase 3).
  home: () => api.get('/knowledge/home'),
  inbox: (params = {}) => api.get('/knowledge/inbox', { params }),
  suggestion: (id) => api.get(`/knowledge/suggestions/${id}`),
  proposeSuggestion: (data) => api.post('/knowledge/suggestions', data),
  acceptSuggestion: (id, data = {}) => api.post(`/knowledge/suggestions/${id}/accept`, data),
  dismissSuggestion: (id, data = {}) => api.post(`/knowledge/suggestions/${id}/dismiss`, data),
  snoozeSuggestion: (id, data = {}) => api.post(`/knowledge/suggestions/${id}/snooze`, data),
  ticketCapture: (ticketId) => api.get(`/knowledge/tickets/${ticketId}/capture`, { _speculative: true }),
  captureTicket: (ticketId, data) => apiLongTimeout.post(`/knowledge/tickets/${ticketId}/capture`, data, { timeout: 120000 }),
  tidy: (data) => apiLongTimeout.post('/knowledge/tidy', data, { timeout: 90000 }),
  // The nightly review, the coverage map and calibration (phases 4 and 5).
  coverage: () => api.get('/knowledge/coverage'),
  steward: () => api.get('/knowledge/steward'),
  runSteward: () => apiLongTimeout.post('/knowledge/steward/run', {}, { timeout: 120000 }),
  calibration: () => api.get('/knowledge/calibration'),
  // Search results page passes { limit, from: 'search', commit: 1, signal }.
  search: (q, { signal, commit, ...params } = {}) => api.get('/knowledge/search', {
    params: { ...params, ...(commit ? { commit: 1 } : {}), q },
    ...(signal ? { signal } : {}),
  }),
  listPlaybooks: () => api.get('/knowledge/playbooks'),
  getPlaybook: (id) => api.get(`/knowledge/playbooks/${id}`),
  createPlaybook: (data) => api.post('/knowledge/playbooks', data),
  updatePlaybook: (id, data) => api.put(`/knowledge/playbooks/${id}`, data),
  deletePlaybook: (id) => api.delete(`/knowledge/playbooks/${id}`),
  playbookReadiness: (id) => api.get(`/knowledge/playbooks/${id}/readiness`),
  // Knowledge v2 (MEGA 09-28 §6): "effect before saving" — the draft body's
  // 30-day scope delta vs the saved version, before the AI's fit check.
  // → { days, inScope, draftTakes, savedTakes, gained:[{id,ref,subject}], lost:[…], aiFitCheckNotRun }
  previewPlaybookMatch: (id, data) => (id
    ? api.post(`/knowledge/playbooks/${id}/preview-match`, data)
    : api.post('/knowledge/playbooks/preview-match', data)),
  // Article topics type-ahead → [{ topic, count }] (top 15).
  topics: (q = '') => api.get('/knowledge/topics', { params: { q }, _speculative: true }),
  // "Preview answer": the newest drafted test run, or a labelled sample (no model call).
  playbookPreview: (id) => api.get(`/knowledge/playbooks/${id}/preview`),
  // Synchronous model run (≤45 s budget server-side) — long client timeout.
  testPlaybook: (id, ticketRef) => apiLongTimeout.post(`/knowledge/playbooks/${id}/test`, { ticketRef }, { timeout: 90000 }),
  listRuns: (params = {}) => api.get('/knowledge/runs', { params }),
  getRun: (id) => api.get(`/knowledge/runs/${id}`),
  sendRunToMe: (id) => api.post(`/knowledge/runs/${id}/send-to-me`),
  approvals: () => api.get('/knowledge/approvals'),
  // Knowledge → Settings → Prompts (30 Sep 2026).
  listPrompts: () => api.get('/knowledge/prompts'),
  getPrompt: (id) => api.get(`/knowledge/prompts/${id}`),
  previewPrompt: (key, body) => api.post('/knowledge/prompts/preview', { key, body }),
  createPrompt: (data) => api.post('/knowledge/prompts', data),
  publishPrompt: (id) => api.post(`/knowledge/prompts/${id}/publish`),
  restorePrompt: (id) => api.post(`/knowledge/prompts/${id}/restore`),
  useDefaultPrompt: (key) => api.post(`/knowledge/prompts/use-default/${key}`),
  deletePrompt: (id) => api.delete(`/knowledge/prompts/${id}`),
  reviewRun: (id, data) => api.post(`/knowledge/runs/${id}/review`, data),
  runsSummary: (params = {}) => api.get('/knowledge/runs-summary', { params }),
  ticketAutoHelp: (ticketId) => api.get(`/knowledge/tickets/${ticketId}/auto-help`, { _speculative: true }),
  waiting: () => api.get('/knowledge/waiting'),
  // Knowledge → Answering: the dial per category (knowledge-first).
  answering: () => api.get('/knowledge/answering'),
  updateAnswering: (categoryId, data) => api.put(`/knowledge/answering/${categoryId}`, data),
};

/**
 * Knowledge that grows (Auto-help P1, plans/AUTO_HELP_P1_PLAN.md §4-§5): gaps,
 * articles drafted from solved tickets, the review digest and playbook
 * backtests. Drafting waits on a model call.
 */
export const knowledgeGrowthAPI = {
  gaps: (params = {}) => api.get('/knowledge/gaps', { params }),
  // QA 12-18 #1: the workspace's own categories/subcategories, tickets vs published articles (90 days).
  categoryCoverage: (params = {}) => api.get('/knowledge/gaps/categories', { params }),
  draftFromTickets: (data) => apiLongTimeout.post('/knowledge/drafts', data, { timeout: 120000 }),
  draftFromTicket: (ticketId) => apiLongTimeout.post(`/knowledge/drafts/from-ticket/${ticketId}`, {}, { timeout: 120000 }),
  getSettings: () => api.get('/knowledge/growth-settings'),
  updateSettings: (data) => api.put('/knowledge/growth-settings', data),
  reviewDigest: () => api.get('/knowledge/review-digest', { _speculative: true }),
  backtestEstimate: (playbookId, n) => api.get(`/knowledge/playbooks/${playbookId}/backtest`, { params: { n } }),
  startBacktest: (playbookId, n) => api.post(`/knowledge/playbooks/${playbookId}/backtest`, { n, confirm: true }),
  backtestStatus: () => api.get('/knowledge/backtest'),
  cancelBacktest: () => api.delete('/knowledge/backtest'),
  backtestResults: (playbookId) => api.get(`/knowledge/playbooks/${playbookId}/backtest-results`),
};

/** Knowledge -> Settings -> Confluence (QA 10-23 #4). The API never returns the token. */
export const knowledgeConfluenceAPI = {
  get: () => api.get('/knowledge/confluence'),
  runs: () => api.get('/knowledge/confluence/runs'),
  saveConnection: (data) => api.put('/knowledge/confluence/connection', data),
  clearConnection: () => api.delete('/knowledge/confluence/connection'),
  test: () => apiLongTimeout.post('/knowledge/confluence/test', {}, { timeout: 60000 }),
  spaces: () => apiLongTimeout.get('/knowledge/confluence/spaces', { timeout: 60000 }),
  // Reads whole page trees (and, with withModel, one model call per space): give it time.
  analyze: (data) => apiLongTimeout.post('/knowledge/confluence/analyze', data, { timeout: 300000 }),
  saveSelection: (data) => api.put('/knowledge/confluence/selection', data),
  setNightly: (enabled) => api.put('/knowledge/confluence/nightly', { enabled }),
  importNow: () => api.post('/knowledge/confluence/import', {}),
  importStatus: () => api.get('/knowledge/confluence/import/status'),
};

export const uiPreferencesAPI = {
  get: (key) => api.get(`/tickets/preferences/${encodeURIComponent(key)}`, { _speculative: true }),
  set: (key, value) => api.put(`/tickets/preferences/${encodeURIComponent(key)}`, { value }, { _speculative: true }),
};

/**
 * Multi-entity search (command palette): one query fanned out across
 * tickets / tasks / agents / requesters / departments, each section capped
 * server-side. `types` narrows to a comma-separated subset; omit for all.
 */
export const searchAPI = {
  // Search v3: `types` may include 'conversations' (opt-in full-text over
  // bodies); `scope: 'all'` searches every workspace the caller may see.
  // Perf Phase 1: `history: 'all'` is "Search all history" (tickets default to
  // open + the last 12 months, D1); `signal` cancels a superseded keystroke.
  global: async (q, types, { scope, history, signal } = {}) => {
    return await api.get('/search', {
      params: {
        q,
        ...(types ? { types } : {}),
        ...(scope === 'all' ? { scope: 'all' } : {}),
        ...(history === 'all' ? { history: 'all' } : {}),
      },
      ...(signal ? { signal } : {}),
    });
  },
  // Search results page: ONE section per request (`types` is a single area),
  // paged with offset/limit (limit <= 50, offset <= 1000).
  area: async ({ q, types, scope, history, offset, limit, ticketStatus, conversationSource } = {}, { signal } = {}) => {
    return await api.get('/search', {
      params: {
        q,
        types,
        ...(scope === 'all' ? { scope: 'all' } : {}),
        ...(history === 'all' ? { history: 'all' } : {}),
        ...(offset ? { offset } : {}),
        ...(limit ? { limit } : {}),
        ...(ticketStatus ? { ticketStatus } : {}),
        ...(conversationSource ? { conversationSource } : {}),
      },
      ...(signal ? { signal } : {}),
    });
  },
  getSettings: async () => await api.get('/search/settings'),
  updateSettings: async (body) => await api.put('/search/settings', body),
};

/**
 * Public approval magic-link API (no auth — the token is the credential).
 *
 * GET  /ticket-approvals/public/:token → { approval, ticket, approvers, meta }
 *   approval: { id, status ('pending'|'info_requested'|'approved'|'rejected'|'cancelled'),
 *     approverEmail, approverName, requestedByEmail, requestedByName,
 *     requestedByPhotoUrl|null, requestNote, requestNoteHtml|null, createdAt,
 *     expiresAt, decidedAt, decidedVia ('link'|'app'), decisionNote,
 *     decisionNoteHtml|null, category:{name,description}|null,
 *     clarificationLog:[{question, askedBy, askedAt, answer|null, answeredBy|null, answeredAt|null}],
 *     supersededBy:{name,decidedAt}|null, cancelledReason|null }
 *   ticket: { id, displayRef, subject, status, priority (1-4), priorityLabel,
 *     ticketType|null, categoryPath|null, createdAt, dueBy|null,
 *     descriptionHtml|null, descriptionText,
 *     requester:{name,email|null,title|null,department|null,location|null,photoUrl|null},
 *     workspace:{name,slug}, appTicketUrl, publicStatusUrl|null }
 *   approvers: [{ name, status ('pending'|'approved'|'rejected'|'cancelled'|'superseded'), isYou, decidedAt|null }]
 *   meta: { viewedAt }
 *   Errors: 404 = unknown token; 400 (message mentions "expired") = past expiresAt.
 * POST /ticket-approvals/public/:token/decide { decision:'approved'|'rejected'|'clarify', note?, noteHtml? }
 *   → { status, decidedAt, approverName }. Rejecting requires a note (400 "Add a reason for rejecting").
 */
export const publicApprovalAPI = {
  get: async (token) => {
    const response = await api.get(`/ticket-approvals/public/${encodeURIComponent(token)}`);
    return response;
  },

  decide: async (token, decision, note = null, noteHtml = null, extra = {}) => {
    const response = await api.post(`/ticket-approvals/public/${encodeURIComponent(token)}/decide`, { decision, note, noteHtml, ...extra });
    return response;
  },

  // Approvals v3: a question / note from the link page, with an audience.
  postMessage: async (token, { kind = 'question', mode = 'requester', to, cc, bodyText, bodyHtml }) => {
    try {
      return await api.post(`/ticket-approvals/public/${encodeURIComponent(token)}/messages`, { kind, mode, to, cc, bodyText, bodyHtml });
    } catch (err) {
      // Until the v3 backend is live, a question to the requester still goes out the v2 way (decision='clarify').
      if (err?.status === 404 && mode === 'requester' && bodyText) return await api.post(`/ticket-approvals/public/${encodeURIComponent(token)}/decide`, { decision: 'clarify', note: bodyText, noteHtml: bodyHtml });
      throw err;
    }
  },

  // Approvals v3: the requester's / agent's reply link (no login).
  replyView: async (token) => {
    const response = await api.get(`/ticket-approvals/reply/${encodeURIComponent(token)}`);
    return response;
  },

  replySend: async (token, { bodyText, bodyHtml }) => {
    const response = await api.post(`/ticket-approvals/reply/${encodeURIComponent(token)}`, { bodyText, bodyHtml });
    return response;
  },

  // Approvals v2: escalate to the next tier or forward to one person (final approver).
  handoff: async (token, { mode, note, toEmail = null }) => {
    const response = await api.post(`/ticket-approvals/public/${encodeURIComponent(token)}/handoff`, { mode, note, toEmail });
    return response;
  },

  // Approver asks the agent a question (decision='clarify'): the request moves to
  // `info_requested`, the agent answers by email, and the approver can still decide.
  clarify: async (token, note, noteHtml = null) => {
    const response = await api.post(`/ticket-approvals/public/${encodeURIComponent(token)}/decide`, { decision: 'clarify', note, noteHtml });
    return response;
  },
};

/**
 * SSE API
 */
export const sseAPI = {
  getEventSource: () => {
    const params = new URLSearchParams();
    if (_authToken) params.set('token', _authToken);
    if (_workspaceId) params.set('workspaceId', String(_workspaceId));
    const qs = params.toString();
    const url = qs ? `${API_BASE_URL}/sse/events?${qs}` : `${API_BASE_URL}/sse/events`;
    return new EventSource(url, { withCredentials: true });
  },

  getStatus: async () => {
    return await api.get('/sse/status');
  },
};

/**
 * Visuals API
 */
export const visualsAPI = {
  getAgents: async ({ includeInactive = false } = {}) => {
    const params = includeInactive ? { includeInactive: 'true' } : {};
    // Photos from the shared photo map (perf Phase 2C), not inside the rows.
    return withPeoplePhotos(api.get('/visuals/agents', { params }), 'agents');
  },

  updateAgentLocation: async (agentId, location) => {
    return await api.patch(`/visuals/agents/${agentId}/location`, { location });
  },

  batchUpdateVisibility: async (selectedIds, managerId) => {
    return await api.post('/visuals/agents/batch-visibility', { selectedIds, managerId });
  },

  updateAgentSchedule: async (agentId, { workStartTime, workEndTime, timezone } = {}) => {
    const body = { workStartTime, workEndTime };
    if (timezone) body.timezone = timezone;
    return await api.patch(`/visuals/agents/${agentId}/schedule`, body);
  },
};

/**
 * Noise Rules API
 */
export const noiseRulesAPI = {
  getAll: async () => {
    return await api.get('/noise-rules');
  },

  getStats: async () => {
    return await api.get('/noise-rules/stats');
  },
  // QA 09-05 (option 4): what happened AFTER each AI noise verdict, so a wrong
  // verdict is a measurement instead of an inference.
  verdictAccuracy: async (days = 180) => {
    return await api.get('/noise-rules/verdict-accuracy', { params: { days } });
  },
  // QA 09-05 (option 2): the workspace's own definition of noise. Stored on the
  // assignment config; exposed here so the Noise Rules panel talks to one API.
  guidance: async () => {
    return await api.get('/assignment/config');
  },
  saveGuidance: async (noiseGuidance) => {
    return await api.put('/assignment/config', { noiseGuidance });
  },
  // QA 09-04 (F): what the rules closed, and what the sender guard held back.
  activity: async (days = 30) => {
    return await api.get('/noise-rules/activity', { params: { days } });
  },

  create: async (rule) => {
    return await api.post('/noise-rules', rule);
  },

  update: async (id, data) => {
    return await api.put(`/noise-rules/${id}`, data);
  },

  delete: async (id) => {
    return await api.delete(`/noise-rules/${id}`);
  },

  test: async (pattern) => {
    return await api.post('/noise-rules/test', { pattern });
  },

  backfill: async () => {
    return await apiLongTimeout.post('/noise-rules/backfill');
  },

  seed: async () => {
    return await api.post('/noise-rules/seed');
  },
};

/**
 * Workspace API
 */
export const workspaceAPI = {
  getAll: async () => {
    return await api.get('/workspaces');
  },

  getById: async (id) => {
    return await api.get(`/workspaces/${id}`);
  },

  // The short first part of this workspace's ticket links (/it/TP-10000). Admin only.
  setLinkName: async (id, linkName) => {
    return await api.put(`/workspaces/${id}/link-name`, { linkName });
  },

  // Short ticket links (/it/1876, /TP-1876): every ticket the reference opens for this user.
  resolveTicket: async (ref, workspace = null) => {
    const params = new URLSearchParams({ ref: String(ref) });
    if (workspace) params.set('workspace', String(workspace));
    return await api.get(`/workspaces/resolve-ticket?${params.toString()}`);
  },

  select: async (workspaceId) => {
    return await api.post('/workspaces/select', { workspaceId });
  },

  create: async (data) => {
    return await api.post('/workspaces', data);
  },

  // QA 11-24 #4: a Ticket Pulse-only workspace (super admins). { name, defaultTimezone, internalDomains }
  createNative: async (data) => {
    return await api.post('/workspaces/native', data);
  },

  // FreshService switch (25 Nov 2026): Connected / Shadow / Off per workspace.
  getFreshServiceModes: async () => await api.get('/workspaces/freshservice-modes'),
  getFreshService: async (workspaceId) => await api.get(`/workspaces/${workspaceId}/freshservice`),
  setFreshServiceMode: async (workspaceId, mode) => await api.put(`/workspaces/${workspaceId}/freshservice`, { mode }),
  startFreshServiceOff: async (workspaceId, confirmName) => await api.post(`/workspaces/${workspaceId}/freshservice/off`, { confirmName }),
  getFreshServiceOff: async (workspaceId) => await api.get(`/workspaces/${workspaceId}/freshservice/off`),

  // QA 12-01 #1: the workspace's category system, 'modern' (multi-level) or 'legacy'. Workspace admins.
  setCategorySystem: async (workspaceId, mode) => await api.put(`/workspaces/${workspaceId}/category-system`, { mode }),

  update: async (id, data) => {
    return await api.put(`/workspaces/${id}`, data);
  },

  discover: async () => {
    return await api.get('/workspaces/discover');
  },

  activate: async (data) => {
    return await api.post('/workspaces/activate', data);
  },

  getAccess: async (workspaceId) => {
    return await api.get(`/workspaces/${workspaceId}/access`);
  },

  // App-access ∪ active-technician union for the Members panel (Mega 08-23
  // AC3): [{ email, name, photoUrl, technicianId?, accessRole|null }].
  getMembers: async (workspaceId) => {
    return await api.get(`/workspaces/${workspaceId}/members`);
  },

  grantAccess: async (workspaceId, email, role = 'viewer') => {
    return await api.post(`/workspaces/${workspaceId}/access`, { email, role });
  },

  // Access history (20 Nov 2026): role, admin-list and API credential changes.
  getAccessHistory: async (workspaceId, params = {}) => {
    return await api.get(`/workspaces/${workspaceId}/access-history`, { params });
  },

  revokeAccess: async (workspaceId, email) => {
    return await api.delete(`/workspaces/${workspaceId}/access/${encodeURIComponent(email)}`);
  },

  searchUsers: async (query) => {
    return await api.get('/workspaces/users/search', { params: { q: query } });
  },
};

/**
 * Vacation Tracker API
 */
export const vacationTrackerAPI = {
  getConfig: () => api.get('/vacation-tracker/config'),
  updateConfig: (data) => api.put('/vacation-tracker/config', data),
  testConnection: (apiKey) => api.post('/vacation-tracker/config/test', { apiKey }),
  testConnectionV2: (apiKey) => api.post('/vacation-tracker/config/test-v2', { apiKey }),

  getLeaveTypes: () => api.get('/vacation-tracker/leave-types'),
  syncLeaveTypes: () => api.post('/vacation-tracker/leave-types/sync'),
  updateLeaveTypeMappings: (mappings) => api.put('/vacation-tracker/leave-types', { mappings }),

  getUsers: () => api.get('/vacation-tracker/users'),
  syncUsers: () => api.post('/vacation-tracker/users/sync'),
  matchUser: (id, technicianId) => api.put(`/vacation-tracker/users/${id}/match`, { technicianId }),

  triggerSync: () => api.post('/vacation-tracker/sync'),
  getSyncStatus: () => api.get('/vacation-tracker/sync/status'),
};

/**
 * Shared mailbox calendar leave API
 */
export const calendarLeaveAPI = {
  getConfig: () => api.get('/calendar-leave/config'),
  updateConfig: (data) => api.put('/calendar-leave/config', data),
  seedDefaults: () => api.post('/calendar-leave/seed-defaults'),
  getRules: () => api.get('/calendar-leave/rules'),
  saveRule: (rule) => rule.id
    ? api.put(`/calendar-leave/rules/${rule.id}`, rule)
    : api.post('/calendar-leave/rules', rule),
  deleteRule: (id) => api.delete(`/calendar-leave/rules/${id}`),
  getAliases: () => api.get('/calendar-leave/aliases'),
  saveAlias: (alias) => api.post('/calendar-leave/aliases', alias),
  deleteAlias: (id) => api.delete(`/calendar-leave/aliases/${id}`),
  getReviewRows: (params = {}) => api.get('/calendar-leave/review', { params }),
  getReviewSummary: () => api.get('/calendar-leave/review-summary'),
  saveReviewDecision: (data) => api.post('/calendar-leave/review-decision', data),
  preview: (data) => apiLongTimeout.post('/calendar-leave/preview', data),
  sync: (data) => apiLongTimeout.post('/calendar-leave/sync', data),
};

/**
 * Assignment Pipeline API
 */
/** Hand-back reasons (QA 09-25 item 3): the review list and per-ticket reasons. */
export const handBacksAPI = {
  list: async (params = {}) => await api.get('/hand-backs', { params }),
  forTicket: async (ticketId) => await api.get(`/hand-backs/ticket/${ticketId}`),
  // QA 12-18 #5: how this workspace asks for a hand-back reason.
  getSettings: async () => await api.get('/hand-backs/settings'),
  saveSettings: async (body) => await api.put('/hand-backs/settings', body),
  // The dialog's behaviour for the signed-in person (any member or agent).
  policy: async () => await api.get('/tickets/hand-back-policy'),
};

export const assignmentAPI = {
  getConfig: () => api.get('/assignment/config'),
  updateConfig: (data) => api.put('/assignment/config', data),
  getGroups: () => api.get('/assignment/groups'),
  getWebhookConfig: () => api.get('/assignment/webhook-config'),
  updateWebhookConfig: (data) => api.put('/assignment/webhook-config', data),
  rotateWebhookSecret: () => api.post('/assignment/webhook-config/rotate'),
  testWebhookConfig: () => api.post('/assignment/webhook-config/test'),

  getQueuedRuns: () => api.get('/assignment/queued'),
  pruneQueuedRuns: () => api.post('/assignment/queued/prune'),
  getQueueStatus: () => api.get('/assignment/queue-status'),
  runNow: (id) => api.post(`/assignment/runs/${id}/run-now`),
  // Returns the relative SSE path for streaming a queued run's promoted execution.
  // Pass to readSSEStream / LivePipelineView.streamPath. POST with stream=true.
  runNowStreamPath: (id) => `/assignment/runs/${id}/run-now?stream=true`,
  getQueue: (params) => api.get('/assignment/queue', { params }),
  getRuns: (params) => api.get('/assignment/runs', { params }),
  // MEGA 11-14 Part B: suggestions left from before the queue settled itself.
  // GET → { data: { count } }; POST → { data: { settled, remaining } } (idempotent).
  getSettledBacklog: () => api.get('/assignment/settled-backlog'),
  clearSettledBacklog: () => api.post('/assignment/settled-backlog/clear'),
  getPriorityAlertAudit: (params) => api.get('/assignment/audit/priority-alerts', { params }),
  getRun: (id) => api.get(`/assignment/runs/${id}`),
  getLatestRunForTicket: (ticketId) => api.get(`/assignment/ticket/${ticketId}/latest-run`),
  getTicketRuns: (ticketId) => api.get(`/assignment/ticket/${ticketId}/runs`),
  decide: (id, data) => api.post(`/assignment/runs/${id}/decide`, data),
  reassignRun: (id, data) => api.post(`/assignment/runs/${id}/reassign`, data),
  // Correction feedback loop: record why a manual reassign overrode the AI pick.
  recordOverrideReason: (ticketId, data) => api.post(`/assignment/ticket/${ticketId}/override-reason`, data),
  deleteRun: (id) => api.delete(`/assignment/runs/${id}`),
  dismissRun: (id) => api.post(`/assignment/runs/${id}/dismiss`),
  bulkDeleteRuns: (data) => api.post('/assignment/runs/bulk-delete', data),
  syncRun: (id, force) => api.post(`/assignment/runs/${id}/sync${force ? '?force=true' : ''}`),
  syncPreview: (id) => api.post(`/assignment/runs/${id}/sync-preview`),
  getRunFreshness: (id) => api.get(`/assignment/runs/${id}/freshness`),
  rerunPipeline: (id) => api.post(`/assignment/runs/${id}/rerun`),
  reopenAndRoute: (id) => api.post(`/assignment/runs/${id}/reopen-and-route`),
  triggerPipeline: (ticketId) => api.post(`/assignment/trigger/${ticketId}`),
  priorityAssessmentBackfill: (data = {}) => api.post('/assignment/priority-assessment/backfill', data),
  syncNow: (data = {}) => apiLongTimeout.post('/assignment/sync-now', data),
  getRecentTickets: (params) => api.get('/assignment/recent-tickets', { params }),

  emailTest: (mailbox) => api.post('/assignment/email/test', { mailbox }),
  emailStatus: () => api.get('/assignment/email/status'),
  emailPollNow: () => api.post('/assignment/email/poll-now'),

  getPrompts: () => api.get('/assignment/prompts'),
  getPrompt: (id) => api.get(`/assignment/prompts/${id}`),
  createPrompt: (data) => api.post('/assignment/prompts', data),
  publishPrompt: (id) => api.post(`/assignment/prompts/${id}/publish`),
  restorePrompt: (id) => api.post(`/assignment/prompts/${id}/restore`),
  deletePrompt: (id) => api.delete(`/assignment/prompts/${id}`),

  getTools: () => api.get('/assignment/tools'),

  getFreshServiceDomain: () => api.get('/assignment/freshservice-domain'),
  getCompetencyTechnicians: () => api.get('/assignment/competencies/technicians'),
  // Learned skills review (QA 10-09 item 12): skills the system added from closed tickets.
  getLearnedSkills: () => api.get('/assignment/competencies/learned'),
  keepLearnedSkills: (ids) => api.post('/assignment/competencies/learned/keep', { ids }),
  removeLearnedSkills: (ids) => api.post('/assignment/competencies/learned/remove', { ids }),
  setLearnedSkillLevel: (id, level) => api.put(`/assignment/competencies/learned/${id}/level`, { level }),
  analyzeCompetency: (techId) => api.post(`/assignment/competencies/analyze/${techId}`),
  getCompetencyRuns: (params) => api.get('/assignment/competencies/runs', { params }),
  getCompetencyRun: (id) => api.get(`/assignment/competencies/runs/${id}`),
  rollbackCompetencyRun: (id) => api.post(`/assignment/competencies/runs/${id}/rollback`),
  cancelCompetencyRun: (id) => api.post(`/assignment/competencies/runs/${id}/cancel`),
  getCompetencyPrompts: () => api.get('/assignment/competency-prompts'),
  getCompetencyPrompt: (id) => api.get(`/assignment/competency-prompts/${id}`),
  createCompetencyPrompt: (data) => api.post('/assignment/competency-prompts', data),
  publishCompetencyPrompt: (id) => api.post(`/assignment/competency-prompts/${id}/publish`),
  restoreCompetencyPrompt: (id) => api.post(`/assignment/competency-prompts/${id}/restore`),
  getCompetencyTools: () => api.get('/assignment/competency-tools'),
  getCompetencyRequests: (params = {}) => api.get('/assignment/competency-requests', { params }),
  decideCompetencyRequest: (id, data) => api.post(`/assignment/competency-requests/${id}/decision`, data),
  decideCompetencyRequestGroup: (groupId, data) => api.post(`/assignment/competency-requests/groups/${encodeURIComponent(groupId)}/decision`, data),
  detectDuplicateCategories: () => api.get('/assignment/competencies/duplicates'),
  mergeCategories: (data) => api.post('/assignment/competencies/merge', data),
  getSkillDraft: () => api.get('/assignment/skills/draft'),
  discardSkillDraft: () => api.delete('/assignment/skills/draft'),
  saveSkillDraft: (data) => api.post('/assignment/skills/draft', data),
  importSummitSkills: () => api.post('/assignment/skills/import-summit'),
  publishSkillDraft: () => api.post('/assignment/skills/publish'),
  getSkillMappings: () => api.get('/assignment/skills/mappings'),
  updateSkillMappings: (mappings) => api.put('/assignment/skills/mappings', { mappings }),
  getFreshserviceSkillFields: () => api.get('/assignment/skills/freshservice-fields'),
  getFreshserviceSkillDrift: () => api.get('/assignment/skills/freshservice-drift'),
  syncFreshserviceSkillObjects: (data = {}) => api.post('/assignment/skills/freshservice-sync', data),
  reclassifyTickets: (data = {}) => apiLongTimeout.post('/assignment/tickets/reclassify', data),
  getReclassificationRuns: (params = {}) => api.get('/assignment/tickets/reclassify/runs', { params }),
  rollbackReclassificationRun: (id) => api.post(`/assignment/tickets/reclassify/runs/${id}/rollback`),
  getCompetencies: () => api.get('/assignment/competencies'),
  getCategorySuggestions: () => api.get('/assignment/competencies/category-suggestions'),
  reviewCategorySuggestion: (id, data) => api.post(`/assignment/competencies/category-suggestions/${id}/review`, data),
  createCategory: (data) => api.post('/assignment/competencies/categories', data),
  updateCategory: (id, data) => api.put(`/assignment/competencies/categories/${id}`, data),
  deleteCategory: (id) => api.delete(`/assignment/competencies/categories/${id}`),
  getTechCompetencies: (techId) => api.get(`/assignment/competencies/technician/${techId}`),
  updateTechCompetencies: (techId, competencies) =>
    api.put(`/assignment/competencies/technician/${techId}`, { competencies }),

  getDailyReviewRuns: (params) => api.get('/assignment/daily-review/runs', { params }),
  getDailyReviewRun: (id) => api.get(`/assignment/daily-review/runs/${id}`),
  getDailyReviewRecommendations: (params) => api.get('/assignment/daily-review/recommendations', { params }),
  updateDailyReviewRecommendationStatus: (id, data) => api.post(`/assignment/daily-review/recommendations/${id}/status`, data),
  bulkUpdateDailyReviewRecommendationStatus: (data) => api.post('/assignment/daily-review/recommendations/bulk-status', data),
  cancelDailyReviewRun: (id) => api.post(`/assignment/daily-review/runs/${id}/cancel`),
  deleteDailyReviewRun: (id) => api.delete(`/assignment/daily-review/runs/${id}`),
  rerunDailyReviewRun: (id) => api.post(`/assignment/daily-review/runs/${id}/rerun`),
  generateDailyReviewBriefing: (id, data = {}) => apiLongTimeout.post(`/assignment/daily-review/runs/${id}/meeting-briefing`, data),
  runDailyReview: (data) => api.post('/assignment/daily-review', data),
  getDailyReviewRunProgress: (id) => api.get(`/assignment/daily-review/runs/${id}/progress`),
  startDailyReviewConsolidation: () => api.post('/assignment/daily-review/consolidations'),
  getDailyReviewConsolidationActive: () => api.get('/assignment/daily-review/consolidations/active'),
  getDailyReviewConsolidationRun: (id) => api.get(`/assignment/daily-review/consolidations/runs/${id}`),
  getDailyReviewConsolidationRuns: (params) => api.get('/assignment/daily-review/consolidations/runs', { params }),
  cancelDailyReviewConsolidation: (id) => api.post(`/assignment/daily-review/consolidations/runs/${id}/cancel`),
  deleteDailyReviewConsolidation: (id) => api.delete(`/assignment/daily-review/consolidations/runs/${id}`),
  updateDailyReviewConsolidationItem: (id, data) => api.put(`/assignment/daily-review/consolidations/items/${id}`, data),
  applyDailyReviewConsolidation: (id, data) => api.post(`/assignment/daily-review/consolidations/runs/${id}/apply`, data),
};

export const aiProviderAPI = {
  getModels: (params = {}) => api.get('/ai-providers/models', { params }),
  getSettings: () => api.get('/ai-providers/settings'),
  updateSettings: (settings) => api.put('/ai-providers/settings', { settings }),
  getHealth: (params = {}) => api.get('/ai-providers/health', { params }),
  testProvider: (data) => api.post('/ai-providers/test', data),
};

export const notificationWorkflowAPI = {
  list: () => api.get('/notification-workflows'),
  health: () => api.get('/notification-workflows/health'),
  listTemplates: () => api.get('/notification-workflows/templates'),
  installTemplate: (key) => api.post(`/notification-workflows/templates/${key}/install`),
  runForTicket: (id, ticketId) => api.post(`/notification-workflows/${id}/run-for-ticket/${ticketId}`),
  variables: () => api.get('/notification-workflows/variables'),
  conditionFields: () => api.get('/notification-workflows/condition-fields'),
  getSignature: () => api.get('/notification-workflows/signature'),
  updateSignature: (data) => api.put('/notification-workflows/signature', data),
  getEmailBlocks: () => api.get('/notification-workflows/email-blocks'),
  createEmailBlock: (data) => api.post('/notification-workflows/email-blocks', data),
  updateEmailBlock: (id, data) => api.put(`/notification-workflows/email-blocks/${id}`, data),
  deleteEmailBlock: (id) => api.delete(`/notification-workflows/email-blocks/${id}`),
  setDefaultEmailBlock: (id) => api.post(`/notification-workflows/email-blocks/${id}/default`),
  getAfterHoursPolicy: () => api.get('/notification-workflows/after-hours-policy'),
  updateAfterHoursPolicy: (data) => api.put('/notification-workflows/after-hours-policy', data),
  previewAfterHoursPolicy: (data = {}) => api.post('/notification-workflows/after-hours-policy/preview', data),
  getLlmToolCatalog: () => api.get('/notification-workflows/llm-tools/catalog'),
  getLlmToolPolicy: () => api.get('/notification-workflows/llm-tools/policy'),
  updateLlmToolPolicy: (data) => api.put('/notification-workflows/llm-tools/policy', data),
  previewLlmContext: (data) => apiLongTimeout.post('/notification-workflows/llm-tools/context-preview', data),
  testLlmTools: (data) => apiLongTimeout.post('/notification-workflows/llm-tools/test-run', data),
  get: (id) => api.get(`/notification-workflows/${id}`),
  saveDraft: (id, data) => api.put(`/notification-workflows/${id}/draft`, data),
  publish: (id, data = {}) => api.post(`/notification-workflows/${id}/publish`, data),
  setEnabled: (id, enabled) => api.put(`/notification-workflows/${id}/enabled`, { enabled }),
  setMockMode: (id, enabled) => api.put(`/notification-workflows/${id}/mock-mode`, { enabled }),
  getPreviewTickets: (params = {}) => api.get('/notification-workflows/preview-tickets', { params }),
  getPreviewLive: (params = {}) => api.get('/notification-workflows/preview-live', { params }),
  getRoutingMetadata: (params = {}) => api.get('/notification-workflows/routing/metadata', { params }),
  previewRouting: (data) => api.post('/notification-workflows/routing/preview', data),
  test: (data) => apiLongTimeout.post('/notification-workflows/test', data),
  // MEGA 11-14 (Part A): reopen on a requester reply.
  replyCandidates: (ticketId) => api.get('/notification-workflows/reply-candidates', { params: { ticketId } }),
  reopenCheck: () => api.get('/notification-workflows/reopen-check'),
  // "Copy me on workflow e-mails" (16 Nov 2026): observers Bcc'd on every workflow e-mail.
  getObservers: () => api.get('/notification-workflows/observers'),
  setObservers: (observers) => api.put('/notification-workflows/observers', { observers }),
  // Machine senders (16 Nov 2026): addresses that never get a workflow e-mail.
  getMachineSenders: () => api.get('/notification-workflows/machine-senders'),
  setMachineSenders: (entries) => api.put('/notification-workflows/machine-senders', { entries }),
  checkMachineSender: (address) => api.get('/notification-workflows/machine-senders/check', { params: { address } }),
  getReopenUpgrade: (id) => api.get(`/notification-workflows/${id}/reopen-upgrade`),
  applyReopenUpgrade: (id) => api.post(`/notification-workflows/${id}/reopen-upgrade`),
  sendTestEmail: (data) => api.post('/notification-workflows/test-email', data),
  sendAuditTestEmail: (auditId) => api.post(`/notification-workflows/audits/${encodeURIComponent(auditId)}/send-test-email`),
  getAuditRunEmail: (auditId) => api.get(`/notification-workflows/audits/${encodeURIComponent(auditId)}/rendered-email`),
  getAudit: (auditId) => api.get(`/notification-workflows/audits/${encodeURIComponent(auditId)}`),
  getAuditRuns: (params = {}) => api.get('/notification-workflows/runs', { params }),
  getAuditDepartments: () => api.get('/notification-workflows/runs/departments'),
  createVariant: (data) => api.post('/notification-workflows', data),
  duplicateVariant: (id, data = {}) => api.post(`/notification-workflows/${id}/duplicate`, data),
  updateRouting: (id, data) => api.put(`/notification-workflows/${id}/routing`, data),
  changeTrigger: (id, triggerType) => api.put(`/notification-workflows/${id}/trigger`, { triggerType }),
  setArchived: (id, archived) => api.put(`/notification-workflows/${id}/archive`, { archived }),
  deleteArchived: (id) => api.delete(`/notification-workflows/${id}`),
  getRuns: (id, params = {}) => api.get(`/notification-workflows/${id}/runs`, { params }),
  retryDelivery: (id) => api.post(`/notification-workflows/deliveries/${id}/retry`),
};

/**
 * Agent self-service API
 */
// Settings → Teams (workspace admins).
export const teamsAdminAPI = {
  status: () => api.get('/teams-notifications/status'),
  saveSettings: (data) => api.put('/teams-notifications/settings', data),
  install: (data = {}) => api.post('/teams-notifications/install', data),
  // QA 10-01 #4: removes the app for these agents and stops every send.
  disconnect: (technicianIds) => api.post('/teams-notifications/disconnect', { technicianIds }),
  // Static copy of backend/teams-app/ticket-pulse-teams.zip (manifest + icons only).
  packageUrl: () => '/downloads/ticket-pulse-teams.zip',
  // Ask Ticket Pulse in Teams: mode, pilot people, monthly AI limit; the Shadow log (super admins).
  getAssistant: () => api.get('/teams-notifications/assistant'),
  saveAssistant: (data) => api.put('/teams-notifications/assistant', data),
  assistantTurns: (params = {}) => api.get('/teams-notifications/assistant/turns', { params }),
};

export const agentAPI = {
  getMyCompetencies: (params = {}) => api.get('/agent/competencies', { params }),
  submitCompetencyChange: (data) => api.post('/agent/competencies/changes', data),
  submitCompetencyChangesBulk: (data) => api.post('/agent/competencies/changes/bulk', data),
  cancelCompetencyChange: (id) => api.delete(`/agent/competencies/changes/${id}`),
  getNotificationPreferences: (params = {}) => api.get('/agent/notifications/preferences', { params }),
  saveNotificationPreferences: (data) => api.put('/agent/notifications/preferences', data),
  // My email signature (works for agents AND coordinators — requireAuth only)
  getMySignature: (params = {}) => api.get('/agent/signature', { params }),
  saveMySignature: (data) => api.put('/agent/signature', data),
  requestPhoneVerification: (data) => api.post('/agent/notifications/phone-verification', data),
  confirmPhoneVerification: (data) => api.post('/agent/notifications/phone-verification/confirm', data),
  // Custom agent alerts
  getAlerts: (params = {}) => api.get('/agent/alerts', { params }),
  getAlertOptions: (params = {}) => api.get('/agent/alerts-options', { params }),
  createAlert: (data) => api.post('/agent/alerts', data),
  updateAlert: (id, data) => api.patch(`/agent/alerts/${id}`, data),
  deleteAlert: (id, params = {}) => api.delete(`/agent/alerts/${id}`, { params }),
  saveAlertQuietHours: (data) => api.put('/agent/alerts-quiet-hours', data),
  // Notifications on this device (web push)
  getPush: () => api.get('/agent/push'),
  subscribePush: (data) => api.post('/agent/push/subscribe', data),
  unsubscribePush: (data) => api.post('/agent/push/unsubscribe', data),
  sendPushTest: () => api.post('/agent/push/test', {}),
  // Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md)
  getTeams: (params = {}) => api.get('/agent/teams', { params }),
  saveTeamsPreferences: (data) => api.put('/agent/teams/preferences', data),
  connectTeams: (data = {}) => api.post('/agent/teams/connect', data),
  sendTeamsTest: (data = {}) => api.post('/agent/teams/test', data),
  unmuteTeamsTicket: (ticketId, params = {}) => api.delete(`/agent/teams/mutes/${ticketId}`, { params }),
  // "Ask Ticket Pulse in Teams (advanced)": my switch + my own questions.
  getTeamsAssistant: () => api.get('/agent/teams/assistant'),
  saveTeamsAssistant: (data) => api.put('/agent/teams/assistant', data),
  getSummitWorkshop: () => api.get('/agent/summit-2026/workshop'),
  voteSummitCategory: (data) => api.post('/agent/summit-2026/votes', data),
  getSummitWorkshopEventSource: () => new EventSource(`${API_BASE_URL}/agent/summit-2026/workshop/events${_authToken ? `?token=${encodeURIComponent(_authToken)}` : ''}`, { withCredentials: true }),
  getSummitFeedback: () => api.get('/agent/summit-2026/feedback'),
  submitSummitFeedback: (data) => api.post('/agent/summit-2026/feedback/items', data),
  voteSummitFeedback: (itemId, data) => api.post(`/agent/summit-2026/feedback/items/${encodeURIComponent(itemId)}/vote`, data),
  commentSummitFeedback: (itemId, data) => api.post(`/agent/summit-2026/feedback/items/${encodeURIComponent(itemId)}/comments`, data),
  getSummitEventSource: () => new EventSource(`${API_BASE_URL}/agent/summit-2026/events${_authToken ? `?token=${encodeURIComponent(_authToken)}` : ''}`, { withCredentials: true }),
};

/**
 * Analytics API
 */
export const analyticsAPI = {
  getCategories: () => apiAnalytics.get('/analytics/categories'),
  getOverview: (params = {}, config = {}) => apiAnalytics.get('/analytics/overview', { params, ...config }),
  getDemandFlow: (params = {}, config = {}) => apiAnalytics.get('/analytics/demand-flow', { params, ...config }),
  getCategoryIntelligence: (params = {}, config = {}) => apiAnalytics.get('/analytics/category-intelligence', { params, ...config }),
  getTeamBalance: (params = {}, config = {}) => apiAnalytics.get('/analytics/team-balance', { params, ...config }),
  getQuality: (params = {}, config = {}) => apiAnalytics.get('/analytics/quality', { params, ...config }),
  getAutomationOps: (params = {}, config = {}) => apiAnalytics.get('/analytics/automation-ops', { params, ...config }),
  // Automation Ops, first section (QA 10-13 #16): the AI's pick against who did the ticket.
  getAiPickAccuracy: (params = {}, config = {}) => apiAnalytics.get('/analytics/ai-pick-accuracy', { params, ...config }),
  getAiPickAccuracyExport: (params = {}, config = {}) => apiAnalytics.get('/analytics/ai-pick-accuracy/export', { params, ...config }),
  // Demand (QA 11-24 #2): tickets created in range by the requester's department / city.
  getTicketsByDepartment: (params = {}, config = {}) => apiAnalytics.get('/analytics/tickets-by-department', { params, ...config }),
  getInsights: (params = {}, config = {}) => apiAnalytics.get('/analytics/insights', { params, ...config }),
  // Reports (feedback 07-14): saved snapshots; generation runs the LLM (10-20s)
  listReports: () => apiAnalytics.get('/analytics/reports'),
  getReport: (id) => apiAnalytics.get(`/analytics/reports/${id}`),
  generateReport: (payload) => apiAnalytics.post('/analytics/reports', payload, { timeout: 90000 }),
  renameReport: (id, title) => apiAnalytics.patch(`/analytics/reports/${id}`, { title }),
  deleteReport: (id) => apiAnalytics.delete(`/analytics/reports/${id}`),
};

/**
 * IT Summit category workshop API
 */
export const summitAPI = {
  getWorkshop: () => api.get('/summit/workshop'),
  getWorkshopEventSource: () => new EventSource(`${API_BASE_URL}/summit/workshop/events${_authToken ? `?token=${encodeURIComponent(_authToken)}` : ''}`, { withCredentials: true }),
  getFeedback: () => api.get('/summit/workshop/feedback'),
  submitFeedback: (data) => api.post('/summit/workshop/feedback/items', data),
  voteFeedback: (itemId, data) => api.post(`/summit/workshop/feedback/items/${encodeURIComponent(itemId)}/vote`, data),
  commentFeedback: (itemId, data) => api.post(`/summit/workshop/feedback/items/${encodeURIComponent(itemId)}/comments`, data),
  updateFeedbackItem: (itemId, data) => api.put(`/summit/workshop/feedback/items/${encodeURIComponent(itemId)}`, data),
  deleteFeedbackItem: (itemId) => api.delete(`/summit/workshop/feedback/items/${encodeURIComponent(itemId)}`),
  deleteFeedbackComment: (commentItemId) => api.delete(`/summit/workshop/feedback/comments/${encodeURIComponent(commentItemId)}`),
  resetFeedback: () => api.post('/summit/workshop/feedback/reset'),
  saveState: (state, { label = 'Manual save', snapshotType = 'manual' } = {}) =>
    api.put('/summit/workshop/state', { state, label, snapshotType }),
  restoreSnapshot: (id) => api.post(`/summit/workshop/snapshots/${id}/restore`),
  enableVoting: (durationMinutes = 120, regenerate = false) => api.post('/summit/workshop/voting', { durationMinutes, regenerate }),
  extendVoting: (extensionMinutes = 30) => api.post('/summit/workshop/voting/extend', { extensionMinutes }),
  resetParticipantVotes: (id) => api.post(`/summit/workshop/participants/${id}/reset`),
  resetStaleParticipants: () => api.post('/summit/workshop/participants/reset-stale'),
  getPublicWorkshop: (token, participantKey = null) => api.get(`/summit/public/${token}`, {
    params: participantKey ? { participantKey } : undefined,
  }),
  getPublicReport: (token) => api.get(`/summit/public/${token}/report`),
  joinPublicWorkshop: (token, data) => api.post(`/summit/public/${token}/join`, data),
  submitVote: (token, data) => api.post(`/summit/public/${token}/votes`, data),
  submitPublicFeedback: (token, data) => api.post(`/summit/public/${token}/feedback/items`, data),
  votePublicFeedback: (token, itemId, data) => api.post(`/summit/public/${token}/feedback/items/${encodeURIComponent(itemId)}/vote`, data),
  commentPublicFeedback: (token, itemId, data) => api.post(`/summit/public/${token}/feedback/items/${encodeURIComponent(itemId)}/comments`, data),
  getPublicEventSource: (token) => new EventSource(`${API_BASE_URL}/summit/public/${token}/events`, { withCredentials: true }),
};

export const publicTicketStatusAPI = {
  get: (token) => api.get(`/ticket-status/public/${encodeURIComponent(token)}`),
  // Q2 (18 Dec 2026): the ticket's page in Ticket Pulse for a signed-in person
  // with access → { data: { path } }; anyone else gets a 404 (the page shows nothing).
  staffLink: (token) => api.get(`/ticket-status/${encodeURIComponent(token)}/staff-link`),
};

export const publicTicketEscalationAPI = {
  get: (token) => api.get(`/ticket-status/public/${encodeURIComponent(token)}/escalation`),
  submit: (token) => api.post(`/ticket-status/public/${encodeURIComponent(token)}/escalation`),
};

// QA 12-21: the "I'm on it" link from an urgent alert (the signed token is the credential).
export const publicUrgentAckAPI = {
  get: (token) => api.get(`/urgent-ack/public/${encodeURIComponent(token)}`),
  submit: (token) => api.post(`/urgent-ack/public/${encodeURIComponent(token)}`),
};

export const publicTicketUrgencyAPI = {
  get: (token) => api.get(`/ticket-status/public/${encodeURIComponent(token)}/urgency`),
  submit: (token) => api.post(`/ticket-status/public/${encodeURIComponent(token)}/urgency`),
  startTeamsChat: (token) => api.post(`/ticket-status/public/${encodeURIComponent(token)}/urgency/teams-chat`),
};

export const publicTicketFeedbackAPI = {
  get: (token) => api.get(`/ticket-status/public/${encodeURIComponent(token)}/feedback`),
  submit: (token, body) => api.post(`/ticket-status/public/${encodeURIComponent(token)}/feedback`, body),
};

/**
 * Backup & Restore API (Settings → Sync & Data → Backup & Restore).
 * Snapshots are versioned config / config+data exports; restores always go
 * through a server-computed dry-run diff before anything is written.
 */
export const backupAPI = {
  list: () => api.get('/backup/snapshots'),
  create: ({ scope, tier }) => api.post('/backup/snapshots', { scope, tier }),
  remove: (id) => api.delete(`/backup/snapshots/${id}`),
  dryRun: (id, body) => api.post(`/backup/snapshots/${id}/dry-run`, body),
  restore: (id, body) => api.post(`/backup/snapshots/${id}/restore`, body),

  /** Full URL to a snapshot archive on the backend host (the SPA origin doesn't serve /api). */
  downloadUrl: (id) => `${API_BASE_URL}/backup/snapshots/${id}/download`,

  /** Auth-aware download (same approach as ticketsAPI.exportCsv). */
  download: async (id, fileName = `tp-snapshot-${id}.zip`) => {
    const response = await axios.get(`${API_BASE_URL}/backup/snapshots/${id}/download`, {
      responseType: 'blob',
      withCredentials: true,
      headers: {
        ...(_authToken ? { Authorization: `Bearer ${_authToken}` } : {}),
        ...(_workspaceId ? { 'X-Workspace-Id': String(_workspaceId) } : {}),
      },
    });
    const url = URL.createObjectURL(response.data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  getSchedules: () => api.get('/backup/schedules'),
  saveSchedule: (schedule) => (schedule.id
    ? api.patch(`/backup/schedules/${schedule.id}`, schedule)
    : api.post('/backup/schedules', schedule)),
  deleteSchedule: (id) => api.delete(`/backup/schedules/${id}`),
};

/**
 * Health check
 */
export const healthCheck = async () => {
  return await api.get('/health');
};

export default api;

/**
 * QA 10-01 #3: the Autofill draft the Teams bot made for this person
 * (/tickets/new?autofill=<token>). 404 = not theirs / unknown, 410 = expired
 * or discarded, 409 = still being read.
 */
export const teamsAutofillAPI = {
  get: async (token) => await api.get(`/teams-autofill/${encodeURIComponent(token)}`),
};

/**
 * Onboarding / Offboarding (HR lifecycle, plans/HR_LIFECYCLE_PLAN.md).
 * /status is open to members; everything else is workspace-admin only.
 */
export const hrLifecycleAPI = {
  status: () => api.get('/hr-lifecycle/status'),
  getSettings: () => api.get('/hr-lifecycle/settings'),
  updateSettings: (data) => api.put('/hr-lifecycle/settings', data),
  settingsChanges: (params = {}) => api.get('/hr-lifecycle/settings/changes', { params }),
  families: (params = {}) => api.get('/hr-lifecycle/families', { params }),
  family: (id) => api.get(`/hr-lifecycle/families/${id}`),
  switchToAfterTheFact: (id) => api.post(`/hr-lifecycle/families/${id}/after-the-fact`),
  events: (params = {}) => api.get('/hr-lifecycle/events', { params }),
  preview: (ref) => api.post('/hr-lifecycle/preview', { ref }),
  candidates: () => api.get('/hr-lifecycle/candidates'),
  organise: (ticketId) => api.post('/hr-lifecycle/organise', { ticketId }),
  rerouteFamily: (id) => api.post(`/hr-lifecycle/families/${id}/reroute`),
  parkFamily: (id) => api.post(`/hr-lifecycle/families/${id}/park`),
};

/**
 * Urgent response (plans/URGENT_RESPONSE_PLAN.md): an Urgent ticket always has
 * an owner who is at work. /status, the on-call schedule and a person's own
 * cover requests are open to members; everything else is workspace-admin only.
 * Responses are { success, data }.
 */
// Assignment spread (QA 10-13 item 17): Assignment Review, Spread tab.
export const assignmentSpreadAPI = {
  get: (days = 30) => api.get('/assignment-spread', { params: { days } }),
  saveSettings: (patch) => api.put('/assignment-spread/settings', patch),
};

// Level match (26 Oct 2026): Assignment Review → Level match.
export const assignmentLevelMatchAPI = {
  get: (days = 14) => api.get('/assignment-level-match', { params: { days } }),
  saveSettings: (patch) => api.put('/assignment-level-match/settings', patch),
};

// QA 11-23 priority
// Assignment Review → Raised by requester: tickets the AI rated Medium or Low
// that the requester raised from their status link. Coordinator or higher.
export const priorityRaisesAPI = {
  list: (days = 7) => api.get('/assignment/priority-raises', { params: { days } }),
};

// QA 11-17 item 1 — Time-zone fit: the switch beside Level match.
export const assignmentTimezoneFitAPI = {
  get: (days = 14) => api.get('/assignment-level-match/timezone-fit', { params: { days } }),
  saveSettings: (patch) => api.put('/assignment-level-match/timezone-fit', patch),
};

// Ticket shares (QA 10-16 item 4, proof of concept): Assignment Review → Shares.
export const assignmentSharesAPI = {
  // QA 11-26: per rule. ruleId omitted = the first rule; 'new' = a rule not saved yet.
  get: (days = 14, ruleId) => api.get('/assignment-shares', { params: ruleId ? { days, ruleId } : { days } }),
  preview: (draft) => api.post('/assignment-shares/preview', draft),
  saveSettings: (settings) => api.put('/assignment-shares/settings', settings),
};

// Cross-training (QA 12-15 item 2): Assignment Review → Cross-training.
export const assignmentCrossTrainingAPI = {
  get: (days = 14, weeks = 8) => api.get('/assignment-cross-training', { params: { days, weeks } }),
  // { rule } adds (no id) or changes a rule; { removeRuleId } removes one. expectedUpdatedAt = what the page loaded.
  saveSettings: (body) => api.put('/assignment-cross-training/settings', body),
};

// Ticket grouping (plans/TICKET_GROUPING_PLAN.md): the Grouped view of Tickets.
export const ticketGroupingAPI = {
  get: (days = 14) => api.get('/ticket-grouping', { params: { days } }),
  undo: (id) => api.post(`/ticket-grouping/events/${id}/undo`),
  accept: (id) => api.post(`/ticket-grouping/events/${id}/accept`),
  dismiss: (id) => api.post(`/ticket-grouping/events/${id}/dismiss`),
  saveSettings: (body) => api.put('/ticket-grouping/settings', body),
  updateSender: (id, body) => api.patch(`/ticket-grouping/senders/${id}`, body),
};

// QA 12-18 Q1: names for the To / Cc addresses on the ticket page (at most 50 per call).
export const peopleAPI = {
  resolve: (emails, ticketId = null) => api.post('/people/resolve', { emails, ...(ticketId ? { ticketId } : {}) }),
};

export const urgentResponseAPI = {
  getStatus: () => api.get('/urgent-response/status'),
  getSettings: () => api.get('/urgent-response/settings'),
  updateSettings: (patch) => api.put('/urgent-response/settings', patch),
  getChanges: (limit = 50) => api.get('/urgent-response/settings/changes', { params: { limit } }),
  // Workspace coordinators (QA 10-15): { technicianIds (up to three, in order), mode: 'first_available' | 'all' }.
  getCoordinators: () => api.get('/urgent-response/coordinators'),
  updateCoordinators: (body) => api.put('/urgent-response/coordinators', body),
  preview: (draft) => api.post('/urgent-response/preview', draft),
  getActions: (params = {}) => api.get('/urgent-response/actions', { params }),
  getStats: (days = 30) => api.get('/urgent-response/stats', { params: { days } }),
  undoAction: (id) => api.post(`/urgent-response/actions/${id}/undo`),
  // QA 12-21: the owner of an urgent ticket says "I'm on it"; the optional view heartbeat.
  acknowledge: (ticketId) => api.post(`/urgent-response/tickets/${ticketId}/ack`),
  viewing: (ticketId) => api.post(`/urgent-response/tickets/${ticketId}/viewing`),
  // The page asks for the default (12 weeks); Settings shows 8.
  getOnCall: (weeks = null) => api.get('/urgent-response/on-call', weeks ? { params: { weeks } } : undefined),
  createCover: (body) => api.post('/urgent-response/on-call/covers', body),
  cancelCover: (id) => api.delete(`/urgent-response/on-call/covers/${id}`),
  createCoverRequest: (body) => api.post('/urgent-response/on-call/requests', body),
  cancelCoverRequest: (id) => api.post(`/urgent-response/on-call/requests/${id}/cancel`),
  myCoverRequests: () => api.get('/urgent-response/on-call/requests/mine'),
  respondCoverRequest: (id, answer) => api.post(`/urgent-response/on-call/requests/${id}/respond`, { answer }),
};

/**
 * Availability (native Vacation Tracker replacement): time away, WFH and site
 * visits. Everyone books and sees the team calendar; approvers decide; the
 * /admin/* routes are Availability-admin only. Responses are { success, data }.
 */
export const availabilityAPI = {
  me: () => api.get('/availability/me'),
  myRequests: (params = {}) => api.get('/availability/requests/mine', { params }),
  preview: (data) => api.post('/availability/requests/preview', data),
  createRequest: (data) => api.post('/availability/requests', data),
  // Nov 2026: change a request that is still waiting; the rules run again.
  updateRequest: (id, data) => api.patch(`/availability/requests/${id}`, data),
  approvalCount: () => api.get('/availability/approvals/count'),
  getRequest: (id) => api.get(`/availability/requests/${id}`),
  cancelRequest: (id, reason) => api.post(`/availability/requests/${id}/cancel`, { reason }),
  calendar: (params = {}) => api.get('/availability/calendar', { params }),
  outToday: () => api.get('/availability/out-today'),
  roster: () => api.get('/availability/roster'),
  upcomingHolidays: (limit = 4) => api.get('/availability/holidays/upcoming', { params: { limit } }),
  approvals: () => api.get('/availability/approvals'),
  decide: (id, action, note) => api.post(`/availability/requests/${id}/decision`, { action, note }),

  adminConfig: () => api.get('/availability/admin/config'),
  // QA 10-21 #1: anyone's requests, past and present (admins).
  requestHistory: (params = {}) => api.get('/availability/admin/requests', { params }),
  updateSettings: (data) => api.patch('/availability/admin/settings', data),
  saveOffice: (data) => api.post('/availability/admin/offices', data),
  saveLeaveType: (data) => api.post('/availability/admin/leave-types', data),
  // 26 Nov 2026: one shared type on or off for one workspace; and who changed which setting.
  setLeaveTypeWorkspace: (leaveTypeId, workspaceId, enabled) => api.put(`/availability/admin/leave-types/${leaveTypeId}/workspaces/${workspaceId}`, { enabled }),
  settingsChanges: (params = {}) => api.get('/availability/admin/changes', { params }),
  saveGroup: (data) => api.post('/availability/admin/groups', data),
  deleteGroup: (id) => api.delete(`/availability/admin/groups/${id}`),
  saveRule: (data) => api.post('/availability/admin/rules', data),
  deleteRule: (id) => api.delete(`/availability/admin/rules/${id}`),
  updatePerson: (id, data) => api.patch(`/availability/admin/people/${id}`, data),
  syncPeople: () => api.post('/availability/admin/people/sync'),
  balances: (params = {}) => api.get('/availability/admin/balances', { params }),
  adjustBalance: (data) => api.post('/availability/admin/balances/adjust', data),
  importBalances: (data) => apiLongTimeout.post('/availability/admin/balances/import', data),
  importVacationTracker: (data) => apiLongTimeout.post('/availability/admin/import/vacation-tracker', data),
  vtImportStatus: () => api.get('/availability/admin/import/vacation-tracker/status'),
  calendarImportStatus: () => api.get('/availability/admin/import/shared-calendar/status'),
  setCalendarImportMode: (data) => api.put('/availability/admin/import/shared-calendar/mode', data),
  reproject: (data = {}) => apiLongTimeout.post('/availability/admin/reproject', data),
  // 26 Nov 2026: retire Vacation Tracker (super admins; the handover can take a while).
  vtRetirementStatus: () => api.get('/availability/settings/vacation-tracker'),
  retireVacationTracker: () => apiLongTimeout.post('/availability/settings/retire-vacation-tracker', {}),
};

// ---- QA 11-19 item 2 — Dashboard view grant ---------------------------------
// An admin lets one agent open the Dashboard read-only (Settings → Members).
// mine(): may the signed-in person open the Dashboard in this workspace?
//   → { success, data: { dashboard, viaGrant } }
// list/set: admin only → { success, data: { technicianIds } }
export const dashboardViewersAPI = {
  mine: () => api.get('/dashboard-access'),
  list: (workspaceId) => api.get(`/workspaces/${workspaceId}/dashboard-viewers`),
  set: (workspaceId, technicianId, enabled) => api.put(`/workspaces/${workspaceId}/dashboard-viewers/${technicianId}`, { enabled }),
};

// ---- 22 Nov 2026 — reply box warning: does the requester read replies? -------
// get(ticketId) → { success, data: { kind: 'unattended' | 'machine_sender' | null,
//   unattended, machineSender } }. Open to agents; a hint, never a refusal.
export const replyWarningAPI = {
  get: (ticketId) => api.get(`/tickets/${ticketId}/reply-warning`),
};

// Personal API keys (4.4.05)
// A key owned by one person in one workspace; every call runs as them.
// Workspace rides the usual X-Workspace-Id header.
// Owner:
//   mine()            → { success, data: { enabled, canCreate, reason, maxKeys, keys: [Key] } }
//   create(body)      body { name, abilities, expiresInDays, ipAllowlist } → { success, data: { key, secret } }
//   rotate(id)        → { success, data: { key, secret } }
//   revoke(id)        → { success }
//   guide()           → { success, data: { markdown, filename } }
// Admin (workspace admin or super admin):
//   list()            → { success, data: { enabled, keys: [Key & { owner: { name, email } }] } }
//   users()           → { success, data: { technicianIds } }
//   setUsers(ids)     → { success, data: { technicianIds, revokedKeyIds } }   (whole list)
//   changeUsers({ add, remove, technicianIds }) → same reply; only these people
//     change. `technicianIds` (the page's whole list) rides along as a fallback
//     for a backend that only knows the whole-list PUT; one that knows deltas
//     should apply add/remove and ignore it.
//   setDisabled(id,b) → { success, data: Key }
//   adminRevoke(id)   → { success }
export const personalApiKeysAPI = {
  mine: () => api.get('/me/api-keys'),
  create: (body) => api.post('/me/api-keys', body),
  rotate: (id) => api.post(`/me/api-keys/${id}/rotate`),
  revoke: (id) => api.delete(`/me/api-keys/${id}`),
  guide: () => api.get('/me/api-keys/guide'),
  list: () => api.get('/admin/personal-api-keys'),
  users: () => api.get('/admin/personal-api-keys/users'),
  setUsers: (technicianIds) => api.put('/admin/personal-api-keys/users', { technicianIds }),
  changeUsers: ({ add = [], remove = [], technicianIds }) => api.put('/admin/personal-api-keys/users', {
    add, remove, ...(Array.isArray(technicianIds) ? { technicianIds } : {}),
  }),
  setDisabled: (id, disabled) => api.patch(`/admin/personal-api-keys/${id}`, { disabled }),
  adminRevoke: (id) => api.delete(`/admin/personal-api-keys/${id}`),
};
