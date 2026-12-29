/**
 * FreshService switch, per workspace (plans/FRESHSERVICE_SWITCH_PLAN.md, 25 Nov 2026).
 *
 *   GET  /api/workspaces/freshservice-modes      super admins: { [workspaceId]: { mode, changedAt } }
 *   GET  /api/workspaces/:id/freshservice        workspace admins + super admins: mode, record,
 *                                                Shadow counts, preflight, the Off job, canWrite
 *   PUT  /api/workspaces/:id/freshservice        super admins: { mode: 'connected' | 'shadow' }
 *   POST /api/workspaces/:id/freshservice/off    super admins: { confirmName } → starts the Off job
 *   GET  /api/workspaces/:id/freshservice/off    workspace admins + super admins: the job's progress
 *
 * Turning Off is one guided step: the typed workspace name confirms it, the
 * preflight's blockers refuse it, then a background job adopts every open
 * FreshService-born ticket (fsAdoptionService) and only then sets the mode Off.
 * A failed adoption leaves the workspace as it was (nothing is switched off);
 * adoption is idempotent, so "Try again" is safe. One job per workspace.
 * Progress lives in the app setting `freshservice_switch_job_ws<N>`.
 *
 * Mounted at /workspaces BEFORE workspace.routes.js (routes/index.js). Like
 * the /:id/access routes, the admin gate is bound to the TARGET workspace.
 */
import express from 'express';
import prisma from '../services/prisma.js';
import settingsRepository from '../services/settingsRepository.js';
import { requireAuth, requireAdmin, requireGlobalAdmin, sessionUser } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAccessEvent, ACTIONS } from '../services/accessAuditService.js';
import { getMode, getModeRecord, getShadowReport, setMode } from '../services/fsModeService.js';
import autoCloseResolvedService from '../services/autoCloseResolvedService.js';
import logger from '../utils/logger.js';

const router = express.Router();

export const jobSettingKey = (ws) => `freshservice_switch_job_ws${Number(ws) || 0}`;
const RECENT_DAYS = 7;
const EMAIL_SOURCE = 1;
const PROGRESS_WRITE_MS = 1000;
// The stored job is also the lock across processes (a deploy overlaps two
// containers): a "running" record whose heartbeat is younger than this blocks
// a second start. The job refreshes its heartbeat while it runs.
export const HEARTBEAT_FRESH_MS = 2 * 60 * 1000;
const HEARTBEAT_EVERY_MS = 30 * 1000;

// Workspaces with an Off job claimed in THIS process: ws -> { token, promise }.
// The slot is claimed synchronously before the request's first await.
const runningJobs = new Map();
let tokenSeq = 0;

const adoption = () => import('../services/fsAdoptionService.js').then((m) => m.default || m);

/** Same rule as workspace.routes.js scopeToTargetWorkspace: the admin gate checks the TARGET workspace. */
function scopeToTarget(req, res, next) {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid workspace id' });
  }
  const user = sessionUser(req);
  if (user?.role !== 'admin') {
    const scopedRaw = req.headers['x-workspace-id'] ?? user?.selectedWorkspaceId ?? null;
    const scopedId = scopedRaw === null || scopedRaw === undefined || scopedRaw === '' ? null : Number(scopedRaw);
    if (scopedId !== null && !Number.isNaN(scopedId) && scopedId !== targetId) {
      return res.status(403).json({ success: false, message: 'You can only see FreshService settings for your current workspace', code: 'workspace_mismatch' });
    }
  }
  req.workspaceId = targetId;
  return next();
}

async function loadWorkspace(id) {
  const ws = await prisma.workspace.findUnique({ where: { id }, select: { id: true, name: true, freshserviceWorkspaceId: true, isActive: true } });
  if (!ws) return null;
  return { id: ws.id, name: ws.name, freshserviceWorkspaceId: ws.freshserviceWorkspaceId === null || ws.freshserviceWorkspaceId === undefined ? null : String(ws.freshserviceWorkspaceId), isActive: ws.isActive !== false };
}

function parseJob(raw) {
  if (!raw) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return obj && typeof obj === 'object' && obj.state ? obj : null;
  } catch { return null; }
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The honest end of a run that did not switch FreshService off: what did
 * happen (N adopted) and that FreshService is still on. Exported for tests.
 */
export function failureSentence(lead, adopted) {
  const n = Number(adopted) || 0;
  return n > 0
    ? `${lead} ${plural(n, 'ticket')} ${n === 1 ? 'was' : 'were'} adopted; FreshService is still on. Try again to finish.`
    : `${lead} Nothing was switched off; try again.`;
}

const heartbeatFresh = (job, now = Date.now()) => {
  const at = Date.parse(job?.heartbeatAt || job?.startedAt || '');
  return Number.isFinite(at) && now - at < HEARTBEAT_FRESH_MS;
};

async function readStoredJob(ws) {
  return parseJob(await settingsRepository.get(jobSettingKey(ws)).catch(() => null));
}

/** A job running here, or in another process with a fresh heartbeat. */
async function jobRunningAnywhere(ws) {
  if (runningJobs.has(Number(ws))) return true;
  const stored = await readStoredJob(ws);
  return stored?.state === 'running' && heartbeatFresh(stored);
}

/**
 * The stored job as people should read it:
 *  - the mode is Off → done, never failed (the switch happened);
 *  - "running" with no live owner (no slot here, stale heartbeat) → interrupted.
 */
export async function readJob(ws) {
  const job = await readStoredJob(ws);
  if (!job) return null;
  const mode = await getMode(ws).catch(() => null);
  if (mode === 'off' && job.state !== 'done') {
    return { ...job, state: 'done', step: 'done', error: undefined };
  }
  if (job.state === 'running' && !runningJobs.has(Number(ws)) && !heartbeatFresh(job)) {
    return { ...job, state: 'failed', error: failureSentence('The switch was interrupted (the server restarted).', job.adopted) };
  }
  return job;
}

async function writeJob(ws, job) {
  const stamped = job.state === 'running' ? { ...job, heartbeatAt: new Date().toISOString() } : job;
  await settingsRepository.set(jobSettingKey(ws), JSON.stringify(stamped)).catch((err) => {
    logger.warn(`FreshService switch: could not save progress for workspace ${ws}: ${err.message}`);
  });
}

/** "TP-1500" / "#900001" for the tickets a run could not adopt (never row ids). */
async function refsFor(ids) {
  const list = ids.filter((id) => Number.isInteger(Number(id))).map(Number);
  if (!list.length) return new Map();
  const rows = await prisma.ticket.findMany({
    where: { id: { in: list } },
    select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
  }).catch(() => []);
  return new Map((rows || []).map((t) => [t.id, t.origin === 'ticketpulse' && t.nativeNumber !== null && t.nativeNumber !== undefined
    ? `TP-${t.nativeNumber}`
    : t.freshserviceTicketId ? `#${String(t.freshserviceTicketId)}` : 'a ticket']));
}

/**
 * What Off needs, as facts plus one plain sentence per item.
 * state: 'ok' | 'warn' | 'block'. Only mail intake can block (no ingest
 * mailbox while FreshService-born mail arrived in the last 7 days).
 */
export async function buildPreflight(ws) {
  const since = new Date(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000);
  const [preview, mailboxes, ingestMailboxes, recentFsBorn, recentFsBornMail, ackWorkflow, reminderWorkflow, autoClose] = await Promise.all([
    adoption().then((svc) => svc.previewWorkspace(ws)).catch((err) => ({ error: err.message })),
    prisma.mailboxConnection.count({ where: { workspaceId: ws, isEnabled: true } }),
    prisma.mailboxConnection.count({ where: { workspaceId: ws, isEnabled: true, mode: { in: ['ingest', 'both'] } } }),
    prisma.ticket.count({ where: { workspaceId: ws, origin: 'freshservice', createdAt: { gte: since } } }),
    prisma.ticket.count({ where: { workspaceId: ws, origin: 'freshservice', source: EMAIL_SOURCE, createdAt: { gte: since } } }),
    prisma.notificationWorkflow.findFirst({
      where: { workspaceId: ws, isEnabled: true, archivedAt: null, triggerType: 'ticket.created' },
      select: { id: true, name: true, mockModeEnabled: true },
    }),
    prisma.notificationWorkflow.findFirst({
      where: { workspaceId: ws, isEnabled: true, archivedAt: null, triggerType: 'ticket.requester_silent_for' },
      select: { id: true, name: true, mockModeEnabled: true },
    }),
    autoCloseResolvedService.getSettings(ws).catch(() => ({ enabled: false })),
  ]);

  const openFsBorn = Number(preview?.openFsBorn) || 0;
  const uncachedAttachments = Number(preview?.uncachedAttachments) || 0;
  // Every item that is not OK says what happened (`text`) AND what to do
  // (`todo`). With a `link`, `todo` ends just before the link's label, which
  // the page renders as the link ("Set up the same in [Mail Workflows].").
  const items = [];

  // Mail intake: the one item that can block.
  if (ingestMailboxes > 0) {
    items.push({ key: 'mail_intake', state: 'ok', text: `Mail reaches Ticket Pulse directly: ${plural(ingestMailboxes, 'mailbox', 'mailboxes')} connected.`, link: 'ticket-mailboxes' });
  } else if (recentFsBornMail > 0) {
    items.push({
      key: 'mail_intake', state: 'block',
      text: `No mailbox is connected to Ticket Pulse, and ${plural(recentFsBornMail, 'e-mail')} arrived through FreshService in the last ${RECENT_DAYS} days; after Off they would stop becoming tickets.`,
      todo: 'Connect the team’s mailbox in', link: 'ticket-mailboxes',
    });
  } else {
    items.push({
      key: 'mail_intake', state: 'warn',
      text: `No mailbox is connected to Ticket Pulse. No e-mail came through FreshService in the last ${RECENT_DAYS} days, so nothing is lost yet.`,
      todo: 'Connect one for new mail in', link: 'ticket-mailboxes',
    });
  }

  // FreshService's own mail forwarding: if it keeps receiving the team's mail,
  // the same e-mails become tickets in both places after a switch back on.
  if (recentFsBornMail > 0) {
    items.push({
      key: 'fs_mail_forwarding', state: 'warn',
      text: 'FreshService is still receiving mail for this team.',
      todo: 'Turn off its mail forwarding before switching off, or the same e-mails will become tickets in both places if you ever switch back.',
    });
  }

  // Tickets still born in FreshService.
  items.push(recentFsBorn > 0
    ? {
      key: 'recent_intake', state: 'warn',
      text: `${plural(recentFsBorn, 'ticket')} arrived through FreshService in the last ${RECENT_DAYS} days.`,
      todo: 'Point whoever still sends requests to FreshService at the team’s mailbox; after Off they won’t reach Ticket Pulse.',
    }
    : { key: 'recent_intake', state: 'ok', text: `No tickets arrived through FreshService in the last ${RECENT_DAYS} days.` });

  // Adoption.
  if (preview?.error) {
    logger.warn(`FreshService switch: preview for workspace ${ws} failed: ${preview.error}`);
    items.push({
      key: 'adopt', state: 'warn',
      text: 'The open FreshService tickets could not be counted just now.',
      todo: 'Reload this page in a minute; the switch still adopts every open one.',
    });
  } else {
    items.push(openFsBorn > 0
      ? { key: 'adopt', state: 'ok', text: `${plural(openFsBorn, 'open FreshService ticket')} will be adopted: each becomes a Ticket Pulse ticket (TP-number), fully editable here.` }
      : { key: 'adopt', state: 'ok', text: 'No open FreshService tickets to adopt.' });
  }

  // Attachments only FreshService holds.
  items.push(uncachedAttachments > 0
    ? {
      key: 'attachments', state: 'warn',
      text: `${plural(uncachedAttachments, 'FreshService attachment')} on imported tickets ${uncachedAttachments === 1 ? 'is' : 'are'} not copied to Ticket Pulse yet (adopted tickets keep theirs).`,
      todo: 'Run the final FreshService import before the account ends, or they go with it.',
    }
    : { key: 'attachments', state: 'ok', text: 'Every FreshService attachment is already stored in Ticket Pulse.' });

  // What FreshService did for the requester, that Ticket Pulse now must.
  const wfItem = (key, wf, missingText, readyText) => {
    if (!wf) return { key, state: 'warn', text: missingText, todo: 'Set up the same in', link: 'notification-workflows' };
    if (wf.mockModeEnabled) {
      return {
        key, state: 'warn', text: `${readyText} "${wf.name}" is still in Shadow, so it won't send yet.`,
        todo: 'Take it out of Shadow in', link: 'notification-workflows', workflowId: wf.id,
      };
    }
    return { key, state: 'ok', text: `${readyText} "${wf.name}" is on.`, link: 'notification-workflows', workflowId: wf.id };
  };
  items.push(wfItem('ack_workflow', ackWorkflow,
    'FreshService sent the "we got your ticket" e-mail for you.',
    'Ticket Pulse acknowledges new tickets:'));
  items.push(wfItem('reminder_workflow', reminderWorkflow,
    'FreshService reminded requesters who went quiet.',
    'Ticket Pulse reminds quiet requesters:'));
  items.push(autoClose?.enabled
    ? { key: 'auto_close', state: 'ok', text: 'Ticket Pulse closes resolved tickets automatically.', link: 'ticket-ops' }
    : {
      key: 'auto_close', state: 'warn', text: 'FreshService closed resolved tickets for you.',
      todo: 'Turn on auto-close of resolved tickets in', link: 'ticket-ops',
    });

  return {
    openFsBorn,
    uncachedAttachments,
    sample: Array.isArray(preview?.sample) ? preview.sample.slice(0, 20) : [],
    mailboxes: { enabled: mailboxes, ingest: ingestMailboxes },
    recentFsBorn,
    recentFsBornMail,
    ackWorkflow: ackWorkflow ? { id: ackWorkflow.id, name: ackWorkflow.name, shadow: ackWorkflow.mockModeEnabled === true } : null,
    reminderWorkflow: reminderWorkflow ? { id: reminderWorkflow.id, name: reminderWorkflow.name, shadow: reminderWorkflow.mockModeEnabled === true } : null,
    autoCloseResolved: autoClose?.enabled === true,
    items,
    blockers: items.filter((i) => i.state === 'block').map(itemSentence),
    warnings: items.filter((i) => i.state === 'warn').map(itemSentence),
  };
}

/** Where a preflight link points, in words (the page renders it as the link). */
export const PREFLIGHT_LINK_LABELS = Object.freeze({
  'ticket-mailboxes': 'Ticket Mailboxes',
  'notification-workflows': 'Mail Workflows',
  'ticket-ops': 'Ticket Ops',
});

/** One plain sentence for an item: what happened, then what to do (for API refusals and logs). */
export function itemSentence(item) {
  if (!item?.todo) return item?.text || '';
  const label = item.link ? PREFLIGHT_LINK_LABELS[item.link] : null;
  return `${item.text} ${item.todo}${label ? ` ${label}.` : ''}`;
}

/**
 * People's names for the e-mails a record stores (changedBy, history[].by):
 * a Ticket Pulse technician's display name; unknown e-mails stay unresolved
 * and the page falls back to the e-mail's local part.
 */
async function namesFor(emails) {
  const list = [...new Set(emails.filter(Boolean).map((e) => String(e).toLowerCase()))];
  if (!list.length) return new Map();
  const rows = await prisma.technician.findMany({
    where: { OR: list.map((e) => ({ email: { equals: e, mode: 'insensitive' } })) },
    select: { name: true, email: true },
  }).catch(() => []);
  const map = new Map();
  for (const r of rows || []) {
    const key = String(r.email || '').toLowerCase();
    if (r.name && !map.has(key)) map.set(key, r.name);
  }
  return map;
}

async function publicRecord(record) {
  if (!record) return null;
  const history = Array.isArray(record.history) ? record.history : [];
  const names = await namesFor([record.changedBy, ...history.map((h) => h?.by)]);
  const nameOf = (email) => (email ? names.get(String(email).toLowerCase()) || null : null);
  return {
    mode: record.mode,
    changedBy: record.changedBy || null,
    changedByName: nameOf(record.changedBy),
    changedAt: record.changedAt || null,
    note: record.note || null,
    adoptedCount: record.adoptedCount ?? null,
    adoptedAt: record.adoptedAt || null,
    history: history.map((h) => ({ ...h, byName: nameOf(h?.by) })),
  };
}

/**
 * The Off job: adopt every open FreshService-born ticket, then set Off.
 * Exported for tests (the route starts it without awaiting).
 */
export async function runOffJob(ws, { actorEmail, workspaceName }) {
  const startedAt = new Date().toISOString();
  let job = { state: 'running', step: 'adopt', total: 0, done: 0, adopted: 0, failedCount: 0, failed: [], startedAt, finishedAt: null, actorEmail: actorEmail || null };
  let pendingWrite = Promise.resolve(); // progress + heartbeat writes, in order
  let finished = false;
  // Heartbeat: the stored record is the cross-process lock, so it must look alive.
  const heartbeat = setInterval(() => {
    if (finished) return;
    const snapshot = { ...job };
    pendingWrite = pendingWrite.then(() => (finished ? null : writeJob(ws, snapshot)));
  }, HEARTBEAT_EVERY_MS);
  heartbeat.unref?.();
  const stop = async () => { finished = true; clearInterval(heartbeat); await pendingWrite; };
  try {
    const svc = await adoption();
    const preview = await svc.previewWorkspace(ws).catch(() => null);
    job.total = Number(preview?.openFsBorn) || 0;
    await writeJob(ws, job);

    let lastWrite = 0;
    const onProgress = (p = {}, maybeTotal) => {
      // fsAdoptionService reports { done, total, adopted, failed (a count) } per ticket.
      if (typeof p === 'number') { job.done = p; job.adopted = p; if (Number.isFinite(Number(maybeTotal))) job.total = Number(maybeTotal); }
      else {
        if (Number.isFinite(Number(p.done))) job.done = Number(p.done);
        if (Number.isFinite(Number(p.adopted))) job.adopted = Number(p.adopted);
        if (Number.isFinite(Number(p.total))) job.total = Number(p.total);
        if (Number.isFinite(Number(p.failed))) job.failedCount = Number(p.failed);
        else if (Array.isArray(p.failed)) job.failed = p.failed;
      }
      if (Date.now() - lastWrite >= PROGRESS_WRITE_MS) {
        lastWrite = Date.now();
        const snapshot = { ...job };
        pendingWrite = pendingWrite.then(() => writeJob(ws, snapshot));
      }
    };
    const result = await svc.adoptWorkspace(ws, { actorEmail, onProgress });
    await pendingWrite; // a late progress write must never land over the final state
    const countOf = (v) => (Array.isArray(v) ? v.length : (Number(v) || 0));
    // People read references, never row ids or raw error text (that goes to the log).
    const failedRefs = async (raw) => {
      const refs = await refsFor(raw.map((f) => f?.id));
      for (const f of raw) logger.warn(`FreshService switch: ticket ${f?.id} (workspace ${ws}) not adopted: ${f?.error || 'unknown error'}`);
      return raw.map((f) => ({ ref: refs.get(Number(f?.id)) || 'a ticket' }));
    };
    job.adopted = countOf(result?.adopted);
    job.failed = await failedRefs(Array.isArray(result?.failed) ? result.failed : []);
    job.failedCount = job.failed.length;
    job.total = Math.max(job.total, Number(result?.total) || 0, job.adopted + job.failed.length);
    job.done = job.total;

    if (job.failed.length > 0) {
      await recordAccessEvent({
        workspaceId: ws, actorEmail, action: ACTIONS.FRESHSERVICE_TICKETS_ADOPTED,
        targetLabel: workspaceName || null, newValue: String(job.adopted),
        details: { adopted: job.adopted, failed: job.failed.length, reason: 'switch_off', switchedOff: false },
      });
      const shown = job.failed.slice(0, 5).map((f) => f.ref).join(', ');
      const lead = `${plural(job.failed.length, 'ticket')} could not be adopted (${shown}${job.failed.length > 5 ? ', …' : ''}).`;
      await stop();
      job = { ...job, state: 'failed', step: 'adopt', finishedAt: new Date().toISOString(), error: failureSentence(lead, job.adopted) };
      await writeJob(ws, job);
      logger.warn(`FreshService switch: workspace ${ws} not switched off, ${job.failed.length} adoption(s) failed`);
      return job;
    }

    job.step = 'switch';
    await writeJob(ws, { ...job });
    const before = await getModeRecord(ws).catch(() => ({ mode: 'connected' }));
    await setMode(ws, 'off', { actorEmail, extra: { adoptedCount: job.adopted, adoptedAt: new Date().toISOString() } });
    await recordAccessEvent({
      workspaceId: ws, actorEmail, action: ACTIONS.FRESHSERVICE_MODE_CHANGED,
      targetLabel: workspaceName || null, oldValue: before?.mode || 'connected', newValue: 'off',
      details: { adoptedCount: job.adopted },
    });

    // Second pass: tickets that arrived from FreshService while the first pass
    // ran (it can take minutes, still connected). Sync has stopped now, so this
    // list is final. A failure here leaves those few as imported history that
    // an agent can adopt; FreshService stays off.
    job.adoptedBeforeOff = job.adopted;
    job.adoptedAfterOff = 0;
    job.lateFailed = [];
    try {
      const late = await svc.adoptWorkspace(ws, { actorEmail });
      job.adoptedAfterOff = countOf(late?.adopted);
      job.lateFailed = await failedRefs(Array.isArray(late?.failed) ? late.failed : []);
    } catch (err) {
      logger.warn(`FreshService switch: workspace ${ws} second adoption pass failed: ${err.message}`);
      job.lateError = true;
    }
    job.adopted += job.adoptedAfterOff;
    job.total += job.adoptedAfterOff + job.lateFailed.length;
    job.done = job.total;
    const failedTotal = job.lateFailed.length;
    if (job.adopted > 0 || failedTotal > 0) {
      await recordAccessEvent({
        workspaceId: ws, actorEmail, action: ACTIONS.FRESHSERVICE_TICKETS_ADOPTED,
        targetLabel: workspaceName || null, newValue: String(job.adopted),
        details: {
          adopted: job.adopted, failed: failedTotal, reason: 'switch_off', switchedOff: true,
          adoptedBeforeOff: job.adoptedBeforeOff, adoptedAfterOff: job.adoptedAfterOff,
        },
      });
    }
    await stop();
    const lateNote = failedTotal > 0
      ? `${plural(failedTotal, 'ticket')} that arrived during the switch could not be adopted (${job.lateFailed.slice(0, 5).map((f) => f.ref).join(', ')}); open ${failedTotal === 1 ? 'it' : 'them'} and choose Adopt to edit.`
      : job.lateError ? 'Tickets that arrived during the switch could not be checked; open any FreshService ticket and choose Adopt to edit.' : null;
    job = { ...job, state: 'done', step: 'done', finishedAt: new Date().toISOString(), ...(lateNote ? { note: lateNote } : {}) };
    await writeJob(ws, job);
    logger.info(`FreshService switch: workspace ${ws} is Off (${job.adopted} adopted, ${job.adoptedAfterOff} after Off) by ${actorEmail || 'unknown'}`);
    return job;
  } catch (err) {
    await stop();
    job = { ...job, state: 'failed', finishedAt: new Date().toISOString(), error: failureSentence('The switch stopped before it finished.', job.adopted) };
    await writeJob(ws, job);
    logger.warn(`FreshService switch: workspace ${ws} Off job failed: ${err.message}`);
    return job;
  }
}

/** For tests: wait for a workspace's running job. */
export function _jobPromise(ws) { return runningJobs.get(Number(ws))?.promise || null; }

// ------------------------------------------------------------------ routes

router.get('/freshservice-modes', requireAuth, requireGlobalAdmin, asyncHandler(async (_req, res) => {
  const rows = await prisma.workspace.findMany({ where: { isActive: true }, select: { id: true } });
  const out = {};
  for (const r of rows) {
    const mode = await getMode(r.id);
    const record = mode === 'never_connected' ? null : await getModeRecord(r.id).catch(() => null);
    out[r.id] = { mode, changedAt: record?.changedAt || null };
  }
  res.json({ success: true, data: out });
}));

router.get('/:id/freshservice', requireAuth, scopeToTarget, requireAdmin, asyncHandler(async (req, res) => {
  const ws = await loadWorkspace(req.workspaceId);
  if (!ws) return res.status(404).json({ success: false, message: 'Workspace not found' });
  const canWrite = sessionUser(req)?.role === 'admin';
  const mode = await getMode(ws.id);
  if (mode === 'never_connected') {
    return res.json({ success: true, data: { workspace: ws, mode, record: null, shadow: null, preflight: null, job: null, canWrite: false } });
  }
  const [record, shadow, preflight, job] = await Promise.all([
    getModeRecord(ws.id),
    getShadowReport(ws.id).catch(() => ({ since: null, counts: {}, total: 0 })),
    mode === 'off' ? Promise.resolve(null) : buildPreflight(ws.id),
    readJob(ws.id),
  ]);
  res.json({ success: true, data: { workspace: ws, mode, record: await publicRecord(record), shadow, preflight, job, canWrite } });
}));

router.put('/:id/freshservice', requireAuth, scopeToTarget, requireGlobalAdmin, asyncHandler(async (req, res) => {
  const next = req.body?.mode;
  if (!['connected', 'shadow'].includes(next)) {
    return res.status(400).json({ success: false, message: 'mode must be connected or shadow (Off has its own guided step)', code: 'invalid_mode' });
  }
  const ws = await loadWorkspace(req.workspaceId);
  if (!ws) return res.status(404).json({ success: false, message: 'Workspace not found' });
  const before = await getMode(ws.id);
  if (before === 'never_connected') {
    return res.status(409).json({ success: false, message: 'This workspace was never connected to FreshService; there is nothing to switch.', code: 'never_connected' });
  }
  if (await jobRunningAnywhere(ws.id)) {
    return res.status(409).json({ success: false, message: 'FreshService is being switched off for this workspace; wait for it to finish.', code: 'switch_running' });
  }
  const actorEmail = sessionUser(req)?.email || null;
  // Back on: the sync owns the people FreshService knows again (they may have been made local meanwhile).
  if (before === 'off' && next !== 'off') {
    const { default: technicianRepository } = await import('../services/technicianRepository.js');
    const back = await technicianRepository.returnMembersToFreshService(ws.id);
    if (back) logger.info(`FreshService back on: ${back} member(s) of workspace ${ws.id} are FreshService members again`);
  }
  const record = before === next ? await getModeRecord(ws.id) : await setMode(ws.id, next, { actorEmail });
  if (before !== next) {
    await recordAccessEvent({
      workspaceId: ws.id, actorEmail, action: ACTIONS.FRESHSERVICE_MODE_CHANGED,
      targetLabel: ws.name, oldValue: before, newValue: next,
    });
  }
  res.json({ success: true, data: { mode: next, record: await publicRecord(record) } });
}));

router.get('/:id/freshservice/off', requireAuth, scopeToTarget, requireAdmin, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await readJob(req.workspaceId) });
}));

const SWITCH_RUNNING = { success: false, message: 'FreshService is already being switched off for this workspace.', code: 'switch_running' };

router.post('/:id/freshservice/off', requireAuth, scopeToTarget, requireGlobalAdmin, asyncHandler(async (req, res) => {
  const wsId = req.workspaceId;
  // Claim this workspace's slot BEFORE the first await, so two requests in the
  // same process can never both pass; every refusal below releases it.
  if (runningJobs.has(wsId)) return res.status(409).json(SWITCH_RUNNING);
  tokenSeq += 1;
  const token = `${process.pid}-${Date.now()}-${tokenSeq}`;
  const slot = { token, promise: null };
  runningJobs.set(wsId, slot);
  const release = () => { if (runningJobs.get(wsId) === slot) runningJobs.delete(wsId); };
  let started = false;
  try {
    const ws = await loadWorkspace(wsId);
    if (!ws) return res.status(404).json({ success: false, message: 'Workspace not found' });
    const mode = await getMode(ws.id);
    if (mode === 'never_connected') {
      return res.status(409).json({ success: false, message: 'This workspace was never connected to FreshService; there is nothing to switch off.', code: 'never_connected' });
    }
    if (mode === 'off') {
      return res.status(409).json({ success: false, message: 'FreshService is already off for this workspace.', code: 'already_off' });
    }
    const typed = String(req.body?.confirmName ?? '').trim().toLowerCase();
    if (!typed || typed !== String(ws.name).trim().toLowerCase()) {
      return res.status(400).json({ success: false, message: `Type the workspace name, "${ws.name}", to confirm.`, code: 'confirm_name_mismatch' });
    }
    // Another process (a deploy overlap) may own a run: the stored record is the lock.
    const stored = await readStoredJob(ws.id);
    if (stored?.state === 'running' && heartbeatFresh(stored)) {
      return res.status(409).json({ ...SWITCH_RUNNING, data: stored });
    }
    const preflight = await buildPreflight(ws.id);
    if (preflight.blockers.length) {
      return res.status(409).json({ success: false, message: preflight.blockers[0], code: 'preflight_blocked', data: { blockers: preflight.blockers } });
    }
    const actorEmail = sessionUser(req)?.email || null;
    const initial = { state: 'running', step: 'check', total: preflight.openFsBorn, done: 0, adopted: 0, failedCount: 0, failed: [], startedAt: new Date().toISOString(), finishedAt: null, actorEmail, token };
    await writeJob(ws.id, initial);
    slot.promise = runOffJob(ws.id, { actorEmail, workspaceName: ws.name }).finally(release);
    started = true;
    logger.info(`FreshService switch: ${actorEmail || 'unknown'} started turning FreshService off for workspace ${ws.id} (${preflight.openFsBorn} to adopt)`);
    return res.status(202).json({ success: true, data: initial });
  } finally {
    if (!started) release();
  }
}));

export default router;
