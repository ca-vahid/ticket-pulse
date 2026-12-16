import express from 'express';
import multer from 'multer';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AuthorizationError, ValidationError } from '../utils/errors.js';
import ispInfoService from '../services/ispInfo/ispInfoService.js';

/**
 * Emergency ISP information (QA 12-15 item 3). Mounted inside the urgent
 * response router at /api/urgent-response/isp — behind requireAuth +
 * requireWorkspace + requireWorkspaceMemberOrAgent — and gated here:
 *
 *   GET  /access                    anyone: { canRead, canEdit, count (readers only) }
 *   GET  /sites                     readers: every site (redacted again on the way out)
 *   GET  /sites/:id/history         readers: who changed what, when
 *   POST /import                    editors: Confluence export as multipart `file` or JSON { text };
 *                                   dryRun defaults to TRUE (preview only); dryRun=false writes
 *   PUT  /sites/:id/sections/:sid   editors: replace one section ('new' adds one); a credential is refused
 *   PUT  /sites/:id/details         editors: owner, next review date
 *   POST /sites/:id/verify          editors: "Mark as verified"
 *
 * Readers: workspace / global admins, the people in the saved on-call
 * rotation, and whoever is on call right now. Editors: admins.
 */
const router = express.Router();

const sessionUser = (req) => req.session?.user ?? req.user ?? null;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

function gate(need) {
  return asyncHandler(async (req, _res, next) => {
    const access = await ispInfoService.access(req.workspaceId, sessionUser(req));
    req.ispAccess = access;
    if (need === 'edit' ? access.canEdit : access.canRead) return next();
    throw new AuthorizationError(
      need === 'edit' ? 'Only workspace admins can change the ISP information' : 'The ISP information is open to the on-call rotation and admins',
      need === 'edit' ? 'isp_edit_denied' : 'isp_read_denied',
    );
  });
}

router.get('/access', asyncHandler(async (req, res) => {
  const access = await ispInfoService.access(req.workspaceId, sessionUser(req));
  const count = access.canRead ? await ispInfoService.count(req.workspaceId) : null;
  res.json({ success: true, data: { canRead: access.canRead, canEdit: access.canEdit, reason: access.reason, count } });
}));

router.get('/sites', gate('read'), asyncHandler(async (req, res) => {
  const sites = await ispInfoService.list(req.workspaceId);
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: { sites, canEdit: req.ispAccess.canEdit } });
}));

router.get('/sites/:id/history', gate('read'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await ispInfoService.history(req.workspaceId, req.params.id, { limit: req.query.limit }) });
}));

const isFalse = (v) => v === false || v === 'false' || v === '0' || v === 0;

router.post('/import', gate('edit'), upload.single('file'), asyncHandler(async (req, res) => {
  const text = req.file ? req.file.buffer.toString('utf8') : (typeof req.body?.text === 'string' ? req.body.text : null);
  if (!text) throw new ValidationError('Choose the Confluence export file (Markdown or text)');
  const dryRunRaw = req.body?.dryRun ?? req.query.dryRun;
  // A preview unless the caller says, in so many words, to write.
  const dryRun = !isFalse(dryRunRaw);
  const data = dryRun
    ? { ...(await ispInfoService.preview(req.workspaceId, text)), dryRun: true }
    : { ...(await ispInfoService.importText(req.workspaceId, text, sessionUser(req))), dryRun: false };
  res.json({ success: true, data });
}));

router.put('/sites/:id/sections/:sectionId', gate('edit'), asyncHandler(async (req, res) => {
  const sectionId = String(req.params.sectionId || '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(sectionId)) throw new ValidationError('That section id is not valid');
  res.json({ success: true, data: await ispInfoService.updateSection(req.workspaceId, req.params.id, sectionId, req.body?.section ?? req.body, sessionUser(req)) });
}));

router.put('/sites/:id/details', gate('edit'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await ispInfoService.updateDetails(req.workspaceId, req.params.id, req.body || {}, sessionUser(req)) });
}));

router.post('/sites/:id/verify', gate('edit'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await ispInfoService.verify(req.workspaceId, req.params.id, sessionUser(req)) });
}));

export default router;
