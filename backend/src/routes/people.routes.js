import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { sessionUser } from '../middleware/auth.js';
import { ValidationError } from '../utils/errors.js';
import { MAX_RESOLVE, resolvePeople } from '../services/peopleResolveService.js';

/**
 * People (QA 12-18 Q1): names for the To / Cc addresses on the ticket page.
 * Mounted behind requireWorkspace + requireWorkspaceMemberOrAgent (agents and
 * workspace members of the selected workspace); everything is scoped to it.
 */
const router = express.Router();

// Review round 1: a light per-person limit (one ticket view is one call, so 120
// a minute (review round 2) is far above real use). The same fixed-window pattern as
// publicApprovalRateLimit in tickets.routes.js; no shared limiter module exists.
export const RESOLVE_RATE = Object.freeze({ max: 120, windowMs: 60 * 1000 });
const hits = new Map(); // person -> { count, resetAt }
export function _resetResolveRateLimit() { hits.clear(); }

export function resolveRateLimit(req, res, next) {
  const now = Date.now();
  const u = sessionUser(req);
  const key = String(u?.email || u?.name || req.ip || 'anon').toLowerCase();
  let entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + RESOLVE_RATE.windowMs };
    hits.set(key, entry);
  }
  entry.count += 1;
  if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  if (entry.count > RESOLVE_RATE.max) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ success: false, code: 'people_resolve_rate_limited', message: `Too many look-ups. Try again in ${retryAfter} seconds.` });
  }
  return next();
}

router.post('/resolve', resolveRateLimit, asyncHandler(async (req, res) => {
  const emails = req.body?.emails;
  if (!Array.isArray(emails)) throw new ValidationError('emails must be a list of addresses');
  if (emails.length > MAX_RESOLVE) throw new ValidationError(`At most ${MAX_RESOLVE} addresses at a time`);
  const rawTicketId = req.body?.ticketId;
  const ticketId = rawTicketId === null || rawTicketId === undefined ? null : Number(rawTicketId);
  const people = await resolvePeople({ workspaceId: req.workspaceId, emails, ticketId: Number.isInteger(ticketId) ? ticketId : null });
  res.json({ success: true, data: { people } });
}));

export default router;
