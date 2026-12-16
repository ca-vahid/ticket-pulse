import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireAdmin, requireReviewer } from '../middleware/auth.js';
import { ConflictError, ValidationError } from '../utils/errors.js';
import { END_KINDS, END_LEVELS, MODES, ROUTINE_LEVELS, RULE_FIELDS, DEFAULTS, LIMITS } from '../services/assignmentCrossTraining/rules.js';

/**
 * Cross-training (QA 12-15 item 2). Mounted at /api/assignment-cross-training
 * behind requireAuth + requireWorkspace.
 *
 *   GET  /?days=&weeks=   reviewers — settings (all rules), people, categories, the Shadow/Live report
 *                          (7 / 14 / 30 days) and the learners' progress (weekly)
 *   PUT  /settings        admins    — `{ rule }` adds (no id) or changes a rule, `{ removeRuleId }` removes one;
 *                          `expectedUpdatedAt` = the settings' updatedAt the page loaded
 *
 * The service is imported lazily so this router loads without the pipeline graph.
 */
const router = express.Router();

const sessionUser = (req) => req.session?.user ?? req.user ?? null;
const service = async () => (await import('../services/assignmentCrossTraining/crossTrainingService.js')).default;

/** The same rule as requireAdmin, asked quietly: the page uses it to show the editor. Never throws. */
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

const RULE_ID = /^r\d{1,6}$/;
const ruleIdOf = (v) => (typeof v === 'string' && RULE_ID.test(v) ? v : null);

router.get('/', requireReviewer, asyncHandler(async (req, res) => {
  const svc = await service();
  const [report, options, progress, manage] = await Promise.all([
    svc.results(req.workspaceId, { days: Number(req.query.days) || 14 }),
    svc.options(req.workspaceId),
    svc.progress(req.workspaceId, { weeks: Number(req.query.weeks) || 8 }),
    canManage(req),
  ]);
  res.json({
    success: true,
    data: {
      ...report, ...options, progress, canManage: manage,
      choices: { modes: MODES, routineLevels: ROUTINE_LEVELS, endKinds: END_KINDS, endLevels: END_LEVELS, defaults: DEFAULTS, limits: LIMITS },
    },
  });
}));

router.put('/settings', requireAdmin, asyncHandler(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  let patch;
  if (body.removeRuleId !== undefined) {
    if (!ruleIdOf(body.removeRuleId)) throw new ValidationError('That rule could not be read.');
    patch = { removeRuleId: body.removeRuleId };
  } else if (body.rule && typeof body.rule === 'object' && !Array.isArray(body.rule)) {
    const id = body.rule.id === undefined || body.rule.id === null ? null : ruleIdOf(body.rule.id);
    if (body.rule.id !== undefined && body.rule.id !== null && !id) throw new ValidationError('That rule could not be read.');
    const rule = {};
    for (const field of RULE_FIELDS) if (body.rule[field] !== undefined) rule[field] = body.rule[field];
    patch = { rule: { ...rule, ...(id ? { id } : {}) } };
  } else {
    throw new ValidationError('Nothing to change.');
  }
  const user = sessionUser(req) || {};
  const svc = await service();
  const expected = Object.prototype.hasOwnProperty.call(body, 'expectedUpdatedAt')
    ? (typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : null)
    : undefined;
  const out = await svc.saveSettings(req.workspaceId, patch, { by: user.name || user.email || null, expectedUpdatedAt: expected });
  if (out.conflict) throw new ConflictError(`${out.errors[0]}.`);
  if (out.errors.length) throw new ValidationError(`${out.errors.join('. ')}.`);
  res.json({ success: true, data: { settings: out.settings, changes: out.changes, ruleId: out.ruleId } });
}));

export default router;
