import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireWorkspace } from '../middleware/workspace.js';
import { AuthenticationError, AuthorizationError } from '../utils/errors.js';
import workspaceRepository from '../services/workspaceRepository.js';
import prisma from '../services/prisma.js';
import globalSearchService from '../services/globalSearchService.js';
import { getSearchSettings, setSearchSettings } from '../services/searchSettingsService.js';
import logger from '../utils/logger.js';

/**
 * Multi-entity search for the command palette (QA 08-04 #2, Phase 7).
 *
 * GET /api/search?q=&types=tickets,tasks,agents,requesters,departments
 *
 * Access model mirrors the native ticketing router (tickets.routes.js), which
 * is why this mounts BEFORE the global requireWorkspaceAccess chain: agents
 * have no workspace_access rows but are first-class palette users — an active
 * technician profile in the workspace grants access, same as /api/tickets.
 */
const router = express.Router();

router.use(requireWorkspace);

router.use(asyncHandler(async (req, _res, next) => {
  const user = (req.session?.user ?? req.user);
  const email = user?.email?.toLowerCase();
  if (!email) throw new AuthenticationError('Authentication required');
  if (user.role === 'admin') return next();

  const [workspaceRole, technician] = await Promise.all([
    workspaceRepository.getAccessRole(email, req.workspaceId),
    prisma.technician.findFirst({
      where: {
        workspaceId: req.workspaceId,
        isActive: true,
        email: { equals: email, mode: 'insensitive' },
      },
      select: { id: true },
    }),
  ]);
  if (!workspaceRole && !technician) {
    logger.warn(`Search access denied for ${email} in workspace ${req.workspaceId}`);
    // 403, not 401: the caller is authenticated — lacking membership must not
    // trigger the frontend's credential recovery/sign-out (Phase A1).
    throw new AuthorizationError('You do not have access to search in this workspace', 'workspace_access_denied');
  }
  return next();
}));

// Search settings per workspace: any member reads, only an admin saves.
router.get('/settings', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await getSearchSettings(req.workspaceId) });
}));

router.put('/settings', asyncHandler(async (req, res) => {
  const user = (req.session?.user ?? req.user);
  const email = String(user?.email || '').toLowerCase();
  const isAdmin = user?.role === 'admin' || (await workspaceRepository.getAccessRole(email, req.workspaceId)) === 'admin';
  if (!isAdmin) throw new AuthorizationError('Only a workspace admin can change search settings');
  const saved = await setSearchSettings(req.workspaceId, req.body || {}, email);
  res.json({ success: true, data: saved });
}));

router.get('/', asyncHandler(async (req, res) => {
  // Search v3 scope switch: ?scope=all searches every workspace the caller
  // may see (admins: all; others: workspace_access + technician profiles).
  let workspaceIds = null;
  if (String(req.query.scope || '') === 'all') {
    const user = (req.session?.user ?? req.user);
    const { resolveUserAccess } = await import('./auth.routes.js');
    const resolved = await resolveUserAccess(String(user?.email || '').toLowerCase(), user?.role);
    workspaceIds = (resolved?.availableWorkspaces || []).map((w) => Number(w.id)).filter(Number.isFinite);
    if (!workspaceIds.includes(Number(req.workspaceId))) workspaceIds.push(Number(req.workspaceId));
  }
  // Perf Phase 1 (D1): tickets default to open work + the last 12 months;
  // ?history=all is the results panel's "Search all history".
  // Results page paging: ?offset= (0..1000), ?limit= (1..50), ?ticketStatus=
  // open|closed|any. Sent only when present — the header dropdown sends none of
  // them and keeps its exact old behaviour. q is cut at 200 characters.
  const clamp = (raw, min, max) => {
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
  };
  const offset = req.query.offset === undefined ? undefined : clamp(req.query.offset, 0, 1000);
  const limit = req.query.limit === undefined ? undefined : clamp(req.query.limit, 1, 50);
  const ticketStatus = ['open', 'closed'].includes(String(req.query.ticketStatus || '')) ? String(req.query.ticketStatus) : undefined;
  const conversationSource = ['messages', 'descriptions'].includes(String(req.query.conversationSource || '')) ? String(req.query.conversationSource) : undefined;
  const result = await globalSearchService.search(req.workspaceId, {
    q: String(req.query.q ?? '').trim().slice(0, 200),
    types: req.query.types,
    history: String(req.query.history || '') === 'all' ? 'all' : 'recent',
    ...(workspaceIds ? { workspaceIds } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(ticketStatus ? { ticketStatus } : {}),
    ...(conversationSource ? { conversationSource } : {}),
    // Semantic search: the per-person rate limit on query embeddings.
    userKey: String((req.session?.user ?? req.user)?.email || '').toLowerCase() || null,
  });
  res.json({ success: true, data: result });
}));

export default router;
