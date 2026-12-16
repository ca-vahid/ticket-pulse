import express from 'express';
import multer from 'multer';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AuthorizationError, ValidationError } from '../utils/errors.js';
import ispInfoService, { cleanExtraSecrets } from '../services/ispInfo/ispInfoService.js';

/**
 * Emergency ISP information (QA 12-15 item 3). Mounted inside the urgent
 * response router at /api/urgent-response/isp — behind requireAuth +
 * requireWorkspace + requireWorkspaceMemberOrAgent — and gated here:
 *
 *   GET  /access                    anyone: { canRead, canEdit, count (readers only) }
 *   GET  /sites                     readers: every site (redacted again on the way out)
 *   GET  /sites/:id/history         readers: who changed what, when
 *   POST /import                    editors: Confluence export as multipart `file` (.md / .txt) or JSON { text };
 *                                   dryRun defaults to TRUE (preview only); dryRun=false writes.
 *                                   extraSecrets [{ siteSlug?, section?, field }] = more names to treat as
 *                                   secret for this import; overwriteEdited = also replace sites edited here;
 *                                   fields scrubbed before are applied too unless listed in forgetSecrets
 *   POST /sites/:id/scrub           editors: { field, section? } — remove that field's values from the
 *                                   site and from every history row of it
 *   PUT  /sites/:id/sections/:sid   editors: replace one section ('new' adds one); a credential is refused
 *   PUT  /sites/:id/details         editors: owner, next review date
 *   POST /sites/:id/verify          editors: "Mark as verified"
 *
 * Readers: workspace / global admins, the people in the saved on-call
 * rotation, and anyone holding an on-call cover that is on now or to come.
 * Editors: admins. A failed access lookup answers 503 (try again), not 403.
 */
const router = express.Router();

const sessionUser = (req) => req.session?.user ?? req.user ?? null;
const TEXT_TYPES = new Set(['text/markdown', 'text/x-markdown', 'text/plain']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  // The Confluence export only: Markdown or plain text, by type or by name (.md / .markdown / .txt).
  fileFilter: (_req, file, cb) => {
    const okName = /\.(?:md|markdown|txt)$/i.test(file.originalname || '');
    const okType = TEXT_TYPES.has(String(file.mimetype || '').toLowerCase());
    if (okName || okType) cb(null, true);
    else cb(new ValidationError('Upload the Confluence export as a .md or .txt file'));
  },
});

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
const isTrue = (v) => v === true || v === 'true' || v === '1' || v === 1;

router.post('/import', gate('edit'), upload.single('file'), asyncHandler(async (req, res) => {
  const text = req.file ? req.file.buffer.toString('utf8') : (typeof req.body?.text === 'string' ? req.body.text : null);
  if (!text) throw new ValidationError('Choose the Confluence export file (Markdown or text)');
  const dryRunRaw = req.body?.dryRun ?? req.query.dryRun;
  // A preview unless the caller says, in so many words, to write.
  const dryRun = !isFalse(dryRunRaw);
  const options = {
    extraSecrets: cleanExtraSecrets(req.body?.extraSecrets),
    // Remembered scrubs apply to every import unless an admin unticks them here.
    forgetSecrets: cleanExtraSecrets(req.body?.forgetSecrets),
    overwriteEdited: isTrue(req.body?.overwriteEdited ?? req.query.overwriteEdited),
  };
  const data = dryRun
    ? { ...(await ispInfoService.preview(req.workspaceId, text, options)), dryRun: true }
    : { ...(await ispInfoService.importText(req.workspaceId, text, sessionUser(req), options)), dryRun: false };
  res.json({ success: true, data });
}));

router.post('/sites/:id/scrub', gate('edit'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await ispInfoService.scrub(req.workspaceId, req.params.id, { field: req.body?.field, section: req.body?.section || null }, sessionUser(req)) });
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
