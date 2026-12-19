import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { ValidationError } from '../utils/errors.js';
import { MAX_RESOLVE, resolvePeople } from '../services/peopleResolveService.js';

/**
 * People (QA 12-18 Q1): names for the To / Cc addresses on the ticket page.
 * Mounted behind requireWorkspace + requireWorkspaceMemberOrAgent (agents and
 * workspace members of the selected workspace); everything is scoped to it.
 */
const router = express.Router();

router.post('/resolve', asyncHandler(async (req, res) => {
  const emails = req.body?.emails;
  if (!Array.isArray(emails)) throw new ValidationError('emails must be a list of addresses');
  if (emails.length > MAX_RESOLVE) throw new ValidationError(`At most ${MAX_RESOLVE} addresses at a time`);
  const rawTicketId = req.body?.ticketId;
  const ticketId = rawTicketId === null || rawTicketId === undefined ? null : Number(rawTicketId);
  const people = await resolvePeople({ workspaceId: req.workspaceId, emails, ticketId: Number.isInteger(ticketId) ? ticketId : null });
  res.json({ success: true, data: { people } });
}));

export default router;
