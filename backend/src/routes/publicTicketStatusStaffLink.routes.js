import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireAuth } from '../middleware/auth.js';
import { NotFoundError } from '../utils/errors.js';
import prisma from '../services/prisma.js';
import { hashPublicStatusToken, getPublicTicketStatusSettings } from '../services/publicTicketStatusService.js';
import { ticketPath } from '../utils/ticketLink.js';

/**
 * Q2 (18 Dec 2026): "Open in Ticket Pulse" on the public ticket-status page.
 *
 *   GET /api/ticket-status/:token/staff-link → { path }
 *
 * For a signed-in person who may open that ticket (the ticket page's rule: a
 * super admin, a workspace_access row, or an active technician of the
 * ticket's workspace; View as respected, because requireAuth runs the check
 * inside the viewed context). The token is resolved as the public page
 * resolves it (link enabled, not revoked, not expired, public status on).
 *
 * Every other answer is the SAME 404 — no session, no access, a bad, revoked
 * or expired token — so it never confirms that a ticket, a link or a staff
 * view exists. Nothing is counted as a view, and the public payload is not
 * touched. Mounted before requireAuth (a missing session must be a 404, not
 * the 401 that would start sign-in recovery).
 */
export const staffLinkRouter = express.Router();

const notFound = () => new NotFoundError('Not found');

/** requireAuth, with every refusal turned into the one 404. Quiet when there is no credential at all. */
function sessionOr404(req, res, next) {
  const hasCookieUser = Boolean(req.session?.user);
  const hasBearer = String(req.headers?.authorization || '').startsWith('Bearer ');
  if (!hasCookieUser && !hasBearer) return next(notFound());
  try {
    return requireAuth(req, res, (err) => next(err ? notFound() : undefined));
  } catch {
    return next(notFound());
  }
}

/** The ticket page's rule for a workspace. */
async function mayOpen(user, workspaceId) {
  if (user?.role === 'admin') return true;
  const email = String(user?.email || '').toLowerCase();
  if (!email) return false;
  const { default: workspaceRepository } = await import('../services/workspaceRepository.js');
  const [role, technician] = await Promise.all([
    workspaceRepository.getAccessRole(email, workspaceId).catch(() => null),
    prisma.technician.findFirst({
      where: { workspaceId: Number(workspaceId), isActive: true, email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    }).catch(() => null),
  ]);
  return Boolean(role || technician);
}

/** { path } for this person and token, or null. Never throws. */
export async function staffLinkFor(token, user) {
  try {
    const trimmed = String(token || '').trim();
    if (!trimmed || trimmed.length > 200) return null;
    const link = await prisma.publicTicketStatusLink.findUnique({ where: { tokenHash: hashPublicStatusToken(trimmed) } });
    if (!link || !link.enabled || link.revokedAt) return null;
    if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) return null;
    const settings = await getPublicTicketStatusSettings(link.workspaceId);
    if (!settings?.enabled) return null;
    if (!(await mayOpen(user, link.workspaceId))) return null;
    const ticket = await prisma.ticket.findFirst({
      where: { id: link.ticketId, workspaceId: link.workspaceId },
      select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
    });
    if (!ticket) return null;
    const path = ticketPath(ticket);
    if (!path) return null;
    // The long form names its workspace, so it opens there whatever is selected.
    return { path: path.startsWith('/tickets/') ? `${path}?ws=${ticket.workspaceId}` : path };
  } catch {
    return null;
  }
}

staffLinkRouter.get('/:token/staff-link', sessionOr404, asyncHandler(async (req, res) => {
  const user = req.session?.user ?? req.user ?? null;
  const out = await staffLinkFor(req.params.token, user);
  if (!out) throw notFound();
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: out });
}));

export default staffLinkRouter;
