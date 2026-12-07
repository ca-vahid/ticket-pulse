import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import analyticsService from '../services/analyticsService.js';
import { requestAbortSignal, isAbortError } from '../utils/requestAbort.js';
import { ServiceBusyError } from '../utils/errors.js';

const router = express.Router();
const STATEMENT_TIMEOUT = /canceling statement due to statement timeout|57014/i;

/**
 * A read whose computation stops when the browser goes away (left the page,
 * switched tab or filter): the service checks the signal between its query
 * stages, bails out, and caches nothing partial — so someone leaving the page
 * no longer leaves a 12-month compute running for nobody.
 */
function analyticsRead(compute) {
  return asyncHandler(async (req, res) => {
    const signal = requestAbortSignal(req, res);
    try {
      const data = await compute(req, { signal });
      if (signal.aborted) return;
      res.json({ success: true, data });
    } catch (error) {
      if (signal.aborted && isAbortError(error)) {
        // Nobody is listening; end quietly instead of logging an error.
        if (!res.headersSent && !res.writableEnded) res.status(499).end();
        return;
      }
      // The analytics pool's 30 s statement_timeout ended a read (Postgres
      // 57014): an overloaded moment, not a crash.
      if (STATEMENT_TIMEOUT.test(String(error?.message || '')) || error?.meta?.code === '57014') {
        throw new ServiceBusyError('Analytics took too long for this range — try again in a minute, or pick a shorter range');
      }
      throw error;
    }
  });
}

router.get('/categories', asyncHandler(async (req, res) => {
  const data = await analyticsService.getCategoryMetadata(req.workspaceId);
  res.json({ success: true, data });
}));

router.get('/overview', analyticsRead((req, opts) => analyticsService.getOverview(req.workspaceId, req.query, opts)));

router.get('/demand-flow', analyticsRead((req, opts) => analyticsService.getDemandFlow(req.workspaceId, req.query, opts)));

// Demand → Tickets by department (QA 11-24 #2): created-in-range counts by the
// requester's department, and by city. Deterministic; no AI.
router.get('/tickets-by-department', analyticsRead((req, opts) => analyticsService.getTicketsByDepartment(req.workspaceId, req.query, opts)));

router.get('/category-intelligence', analyticsRead((req, opts) => analyticsService.getCategoryIntelligence(req.workspaceId, req.query, opts)));

router.get('/team-balance', analyticsRead((req, opts) => analyticsService.getTeamBalance(req.workspaceId, req.query, opts)));

router.get('/quality', analyticsRead((req, opts) => analyticsService.getQuality(req.workspaceId, req.query, opts)));

router.get('/automation-ops', analyticsRead((req, opts) => analyticsService.getAutomationOps(req.workspaceId, req.query, opts)));

// How often the AI's pick stands (QA 10-13 item 16): the first section of
// Automation Ops. Its own endpoint so the section loads on its own and the
// per-ticket rows travel only when the CSV is asked for.
router.get('/ai-pick-accuracy', analyticsRead((req, opts) => analyticsService.getAiPickAccuracy(req.workspaceId, req.query, opts)));

router.get('/ai-pick-accuracy/export', analyticsRead((req, opts) => analyticsService.getAiPickAccuracyExport(req.workspaceId, req.query, opts)));

router.get('/insights', analyticsRead((req, opts) => analyticsService.getInsights(req.workspaceId, req.query, opts)));

// ---- Reports (feedback 07-14): saved snapshots — deterministic dataset +
// clearly-labeled AI narrative for weekly meetings.
router.get('/reports', asyncHandler(async (req, res) => {
  const { default: reportService } = await import('../services/reportService.js');
  res.json({ success: true, data: await reportService.list(req.workspaceId) });
}));

router.post('/reports', asyncHandler(async (req, res) => {
  const { default: reportService } = await import('../services/reportService.js');
  const row = await reportService.generate(req.workspaceId, {
    scope: req.body?.scope,
    rangeDays: req.body?.rangeDays,
    title: req.body?.title,
  }, (req.session?.user ?? req.user) || null);
  res.status(201).json({ success: true, data: row });
}));

router.get('/reports/:id', asyncHandler(async (req, res) => {
  const { default: reportService } = await import('../services/reportService.js');
  res.json({ success: true, data: await reportService.get(req.params.id, req.workspaceId) });
}));

router.patch('/reports/:id', asyncHandler(async (req, res) => {
  const { default: reportService } = await import('../services/reportService.js');
  res.json({ success: true, data: await reportService.rename(req.params.id, req.workspaceId, req.body?.title) });
}));

router.delete('/reports/:id', asyncHandler(async (req, res) => {
  const { default: reportService } = await import('../services/reportService.js');
  res.json({ success: true, data: await reportService.remove(req.params.id, req.workspaceId) });
}));

export default router;
