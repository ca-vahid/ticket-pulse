import { jest } from '@jest/globals';
import { createFakePrisma, matches } from './helpers/fakePrismaStore.js';

/**
 * 17 Dec 2026 — the 72-hour "Pending Response" reminder stopped once
 * "Check who owes the next step" was switched on (a republish, 11 Dec), while
 * its sibling "close after 96 h of silence" (not republished) kept closing.
 *
 * Root cause: publishWorkflow stamped enabledAt = publishedAt on every
 * publish, also on a workflow that was already on, and enabledAt is the
 * backlog floor of the requester-silent STATUS clock. The republish moved the
 * reminder's floor to the publish moment: every ticket already waiting in
 * Pending Response fell out of its scan for good (and for the first 72 h
 * after the publish the status clock returned nothing at all).
 *
 * These tests run the real time-trigger worker with the real "who owes the
 * next step" service (followUpNudgeService) on a fake store; the model is
 * mocked at the provider gateway and the engine at emitTicketEvent (its
 * trigger step is the real nextStepGuardEffect). Invented people (Alex Kim,
 * Priya Nair) and example.com only.
 */
let db;
const prismaProxy = new Proxy({}, { get: (_t, prop) => db[prop] });
const gatewayMock = { sendJson: jest.fn() };
const emitMock = jest.fn();
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const alertMock = { sendFollowUpNudgeAlert: jest.fn() };
const proposalsMock = { create: jest.fn() };
const activityRows = [];
const activityMock = { create: jest.fn(async (row) => { activityRows.push(row); return { id: 9000 + activityRows.length, ...row }; }) };
const replyClockMock = jest.fn();
const statusClockMock = jest.fn();
const globalFloorMock = jest.fn();
const BASES = { open: 'Open', pending: 'Pending', 'pending response': 'Pending', resolved: 'Resolved', closed: 'Closed' };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaProxy }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: logger }));
jest.unstable_mockModule('../src/services/aiProviders/providerGateway.js', () => ({ default: gatewayMock }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ emitTicketEvent: emitMock, default: { emitTicketEvent: emitMock } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { addReply: jest.fn(), addPrivateNote: jest.fn() } }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: jest.fn(async () => null), set: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketProposedReplyService.js', () => ({ default: proposalsMock }));
jest.unstable_mockModule('../src/services/agentAlertService.js', () => ({ default: alertMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({
  default: {
    resolveBaseStatus: jest.fn(async (_ws, s) => BASES[String(s || '').toLowerCase()] || null),
    statusNamesForBase: jest.fn(async () => ['Pending Response']),
  },
}));
// The two scans are SQL; the doubles keep their contract: the reply clock
// leaves out stamps this workflow already ran for, the status clock only
// counts entries between the floor and the cutoff (sa.performed_at >= floor).
jest.unstable_mockModule('../src/services/ticketReplyClockService.js', () => ({
  default: {},
  requesterSilentCandidates: replyClockMock,
  requesterSilentStatusCandidates: statusClockMock,
  silenceStatusFallbackSince: globalFloorMock,
}));

const { default: timeTrigger, SCAN_HEALTH_KEY, emitSkipped } = await import('../src/services/notificationTimeTriggerService.js');
const { default: nudges } = await import('../src/services/followUpNudgeService.js');
const { nextStepGuardEffect } = await import('../src/services/nextStepGuardRules.js');
const { NotificationWorkflowWatchService, timeTriggerQuiet, TIME_TRIGGER_HEALTH_KEY } = await import('../src/services/notificationWorkflowWatchService.js');
const { publishWorkflow, timeTriggerScopeChanged } = await import('../src/services/notificationWorkflowRepository.js');

const H = 3600 * 1000;
const ago = (h) => new Date(Date.now() - h * H);

// ----------------------------------------------------------------- fixtures

// The published v9 trigger of IT's reminder (config as in production) and its sibling close.
const V9_TRIGGER = { clock: 'business_days', statuses: ['Pending Response'], statusBase: 'Pending', silentHours: 72, triggerType: 'ticket.requester_silent_for', nextStepCheck: 'live' };
const REPUBLISHED_AT = ago(6 * 24 - 4); // "11 Dec 04:38": six days ago
const reminderWf = (over = {}, trigger = {}) => ({
  id: 15907,
  workspaceId: 1,
  triggerType: 'ticket.requester_silent_for',
  isEnabled: true,
  archivedAt: null,
  publishedVersion: 9,
  enabledAt: REPUBLISHED_AT,
  lastPublishedAt: REPUBLISHED_AT,
  mockModeEnabled: false,
  publishedDefinition: {
    nodes: [
      { id: 'trigger', type: 'trigger', data: { ...V9_TRIGGER, ...trigger } },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      { id: 'template', type: 'template_render', data: { subject: '{{ ticket.mailSubject }}', text: 'Hi {{ requester.name }}, we are still waiting to hear back from you.' } },
      { id: 'send', type: 'send_email', data: {} },
    ],
  },
  ...over,
});
const closeWf = (over = {}) => ({
  id: 13955,
  workspaceId: 1,
  triggerType: 'ticket.requester_silent_for',
  isEnabled: true,
  archivedAt: null,
  publishedVersion: 5,
  enabledAt: ago(60 * 24),
  lastPublishedAt: ago(60 * 24),
  mockModeEnabled: false,
  publishedDefinition: {
    nodes: [
      { id: 'trigger', type: 'trigger', data: { clock: 'always', statuses: ['Pending Response'], statusBase: 'Pending', silentHours: 96, triggerType: 'ticket.requester_silent_for' } },
      { id: 'close', type: 'update_ticket', data: { setStatus: 'Closed', note: 'Closed automatically: no reply from the requester.' } },
      { id: 'done', type: 'stop', data: {} },
    ],
  },
  ...over,
});

const TICKET = (id) => ({
  id, workspaceId: 1, subject: `[TP-${5000 + id}] Docking station`, status: 'Pending Response', origin: 'ticketpulse', nativeNumber: 5000 + id,
  freshserviceTicketId: null, groupId: null, internalGroupId: null, assignedTechId: 7, isNoise: false, parkedUntil: null,
  requester: { name: 'Alex Kim', email: 'alex.kim@example.com' },
  assignedTech: { id: 7, name: 'Priya Nair', email: 'priya.nair@example.com', isActive: true, timezone: 'America/Vancouver' },
});

// Ticket 80: reply clock (our last public reply ~9 days ago promised an update, a note since).
const REPLY_AT = ago(209);
const replyThread = [
  { id: 11, ticketId: 80, eventType: 'reply', authorType: 'requester', incoming: true, isPrivate: false, actorName: 'Alex Kim', bodyText: 'My docking station keeps dropping the second screen.', occurredAt: ago(240), source: 'email_inbound' },
  { id: 12, ticketId: 80, eventType: 'reply', authorType: 'agent', incoming: false, isPrivate: false, actorName: 'Priya Nair', bodyText: 'Hi Alex, a replacement dock is on order; could you confirm the model number on its label?', occurredAt: REPLY_AT, source: 'ticketpulse_user' },
];
// Ticket 81: status clock — set to Pending Response two days BEFORE the republish.
const ENTERED_AT = ago(8 * 24);
const statusThread = [
  { id: 21, ticketId: 81, eventType: 'reply', authorType: 'requester', incoming: true, isPrivate: false, actorName: 'Alex Kim', bodyText: 'The VPN drops every hour.', occurredAt: ago(8 * 24 + 2), source: 'email_inbound' },
  { id: 22, ticketId: 81, eventType: 'note', authorType: 'agent', incoming: false, isPrivate: true, visibility: 'private', actorName: 'Priya Nair', bodyText: 'Called Alex, asked for the client log; waiting on him.', occurredAt: ago(8 * 24 + 1), source: 'ticketpulse_user' },
];
const statusRow81 = { id: 501, ticketId: 81, activityType: 'status_changed', performedBy: 'Priya Nair', performedAt: ENTERED_AT, details: { oldStatus: 'Open', newStatus: 'Pending Response' } };

const REPLY_CANDIDATE = { ticketId: 80, lastAgentEntryId: 12, lastAgentReplyAt: REPLY_AT, silentSince: REPLY_AT, clockFrom: 'agent_reply' };
const STATUS_ROWS = [{ ticketId: 81, statusActivityId: 501, statusEnteredAt: ENTERED_AT, silentSince: ENTERED_AT }];

/** JSON-path aware matching (Prisma's { details: { path, equals } } on Postgres). */
function jsonAware(row, where = {}) {
  for (const [k, cond] of Object.entries(where || {})) {
    if (cond === undefined) continue;
    if (k === 'AND') { if (!(Array.isArray(cond) ? cond : [cond]).every((w) => jsonAware(row, w))) return false; continue; }
    if (k === 'OR') { if (!cond.some((w) => jsonAware(row, w))) return false; continue; }
    if (cond && typeof cond === 'object' && Array.isArray(cond.path)) {
      if (cond.path.reduce((o, p) => (o === null || o === undefined ? undefined : o[p]), row[k]) !== cond.equals) return false;
      continue;
    }
    if (!matches(row, { [k]: cond })) return false;
  }
  return true;
}

function store({ tickets = [80, 81], thread = [...replyThread, ...statusThread], runs = [], workflows = [] } = {}) {
  const fake = createFakePrisma({
    ticket: tickets.map(TICKET),
    ticketThreadEntry: thread.map((e) => ({ ...e })),
    ticketActivity: [statusRow81],
    notificationWorkflow: workflows,
    notificationWorkflowRun: runs,
    businessHour: [],
    holiday: [],
    appSettings: [],
  });
  const activities = () => [...fake._rows('ticketActivity'), ...activityRows];
  fake.ticketActivity.findFirst = async ({ where } = {}) => {
    const hit = activities().filter((r) => jsonAware(r, where)).sort((a, b) => new Date(b.performedAt) - new Date(a.performedAt))[0];
    return hit ? { ...hit } : null;
  };
  fake.ticketActivity.findMany = async ({ where, take } = {}) => activities().filter((r) => jsonAware(r, where)).slice(0, take ?? 10000).map((r) => ({ ...r }));
  const threadFindFirst = fake.ticketThreadEntry.findFirst.bind(fake.ticketThreadEntry);
  fake.ticketThreadEntry.findFirst = async (args = {}) => {
    const hasPath = Object.values(args.where || {}).some((c) => c && typeof c === 'object' && Array.isArray(c.path));
    if (!hasPath) return threadFindFirst(args);
    return fake._rows('ticketThreadEntry').find((r) => jsonAware(r, args.where)) || null;
  };
  const create = fake.ticketThreadEntry.create.bind(fake.ticketThreadEntry);
  fake.ticketThreadEntry.create = async (args) => {
    const ext = args?.data?.externalEntryId;
    if (ext && fake._rows('ticketThreadEntry').some((r) => r.ticketId === args.data.ticketId && r.externalEntryId === ext)) {
      const err = new Error('Unique constraint failed'); err.code = 'P2002'; throw err;
    }
    return create(args);
  };
  return fake;
}

/** The engine, reduced to what matters here: one run per event; its trigger step is the real guard. */
function engineRun(workflowsById) {
  return async (type, ticketId, opts) => {
    const wf = db._rows('notificationWorkflow').find((w) => w.id === opts.onlyWorkflowId) || workflowsById[opts.onlyWorkflowId];
    const triggerData = wf.publishedDefinition.nodes.find((n) => n.type === 'trigger').data;
    const guard = nextStepGuardEffect(triggerData, { type, extra: opts.extra });
    db._rows('notificationWorkflowRun').push({ id: 7000 + db._rows('notificationWorkflowRun').length, workflowId: wf.id, ticketId, executionMode: 'live', dryRun: false, startedAt: new Date(), status: 'completed', dedupeKey: `notification-workflow:${wf.id}:${wf.publishedVersion}:${type}:${ticketId}:wf:1:${type}:${opts.dedupeStamp}`, note: guard?.stop ? 'Not sent: the team owes the next step' : null });
    return { status: 'completed', workflowCount: 1, results: [{ workflowId: wf.id, status: 'completed', state: guard ? { nextStepGuard: guard } : {} }] };
  };
}

const owes = (who, more = {}) => Promise.resolve({ parsed: { owes: who, promisedUpdate: who === 'team', workDone: false, confidence: 'high', reason: 'fixture', ...more } });
const emitsFor = (workflowId) => emitMock.mock.calls.filter((c) => c[2].onlyWorkflowId === workflowId);
const nudgeNotes = () => db._rows('ticketThreadEntry').filter((e) => String(e.externalEntryId || '').startsWith('nudge:'));

let GLOBAL_FLOOR;
beforeEach(() => {
  jest.clearAllMocks();
  activityRows.length = 0;
  nudges._memo.clear();
  nudges._logged.clear();
  timeTrigger._health?.clear();
  timeTrigger._errorLoggedAt?.clear();
  timeTrigger._healthPersistedAt = 0;
  timeTrigger._healthDirty = false;
  GLOBAL_FLOOR = ago(20 * 24); // the QA 11-30 backlog-guard moment, long before
  globalFloorMock.mockResolvedValue(GLOBAL_FLOOR);
  replyClockMock.mockResolvedValue([]);
  statusClockMock.mockImplementation(async (_ws, { cutoff, fallbackSince }) => STATUS_ROWS
    .filter((r) => r.statusEnteredAt >= new Date(fallbackSince) && r.statusEnteredAt <= cutoff)
    .filter((r) => !db._rows('notificationWorkflowRun').some((run) => String(run.dedupeKey).endsWith(`:silent:72h:status:${r.statusActivityId}`))));
  alertMock.sendFollowUpNudgeAlert.mockResolvedValue({ sent: true, channels: { teams: true, email: true } });
  proposalsMock.create.mockResolvedValue({ id: 61 });
  gatewayMock.sendJson.mockImplementation(() => owes('requester'));
});

const useWorkflows = (list, { runs = [] } = {}) => {
  db = store({ workflows: list, runs });
  emitMock.mockImplementation(engineRun(Object.fromEntries(list.map((w) => [w.id, w]))));
};
// A live run of the reminder five hours before the republish (its last run in production was 10 Dec 23:16).
const RUN_BEFORE_REPUBLISH = { id: 6001, workflowId: 15907, ticketId: 70, executionMode: 'live', dryRun: false, startedAt: new Date(REPUBLISHED_AT.getTime() - 5 * H), status: 'completed', dedupeKey: 'notification-workflow:15907:7:ticket.requester_silent_for:70:wf:1:x:silent:72h:900' };

const EDGES = [{ id: 'e1', source: 'trigger', target: 'recipients' }, { id: 'e2', source: 'recipients', target: 'template' }, { id: 'e3', source: 'template', target: 'send' }];
/** A reminder definition as the editor saves it; `trigger` patches the trigger node. */
const reminderDef = (trigger = {}) => {
  const nodes = reminderWf().publishedDefinition.nodes.map((n) => (n.type === 'trigger' ? { ...n, data: { ...n.data, ...trigger } } : n));
  return JSON.parse(JSON.stringify({ version: 2, nodes, edges: EDGES }));
};
// v7: the reminder before the switch existed (no nextStepCheck); v9: the switch on Live.
const V7 = reminderDef({ nextStepCheck: undefined });
const V9 = reminderDef();
const ENABLED_LONG_AGO = ago(60 * 24);

/** The reminder's row as production had it before the 11 Dec publishes, with a draft to publish. */
function publishable({ isEnabled = true, enabledAt = ENABLED_LONG_AGO, draft = V9, published = V7 } = {}) {
  const row = reminderWf({ isEnabled, enabledAt, lastPublishedAt: enabledAt, publishedVersion: 7, publishedDefinition: published, draftDefinition: draft });
  useWorkflows([row], { runs: [RUN_BEFORE_REPUBLISH] });
  const versionCreate = db.notificationWorkflowVersion.create.bind(db.notificationWorkflowVersion);
  db.notificationWorkflowVersion.create = async (args) => versionCreate({ data: { ...args.data, publishedAt: new Date() } });
  return row;
}

// ----------------------------------------------------------------- the root cause

describe('root cause: a republish moved the status-clock floor', () => {
  test('publishing v9 (the switch on Live) on a live reminder keeps enabledAt, so the ticket already waiting gets its reminder', async () => {
    publishable();
    const { workflow } = await publishWorkflow(1, 15907, {}, 'admin@example.com');
    expect(new Date(workflow.enabledAt)).toEqual(ENABLED_LONG_AGO);
    expect(workflow.publishedVersion).toBe(8);
    await timeTrigger.tick();
    // Floor = the later of the global moment and enabledAt: the global one here.
    expect(statusClockMock.mock.calls[0][1].fallbackSince).toEqual(GLOBAL_FLOOR);
    const sent = emitsFor(15907);
    expect(sent.map((c) => c[1])).toEqual([81]);
    expect(sent[0][2]).toMatchObject({ dedupeStamp: 'silent:72h:status:501', source: 'time_trigger', extra: { clockFrom: 'status_entered' } });
    expect(timeTrigger.scanHealth()[15907]).toMatchObject({ lastOk: true, due: 1, dispatched: 1 });
  });

  test('the floor is exactly enabledAt — no repair from run history: a row a pre-4.4.82 publish reset stays put until repaired by hand', async () => {
    // Production's 15907: enabledAt = the 11 Dec publish, live runs before it.
    useWorkflows([reminderWf()], { runs: [RUN_BEFORE_REPUBLISH] });
    await timeTrigger.tick();
    expect(statusClockMock.mock.calls[0][1].fallbackSince).toEqual(REPUBLISHED_AT);
    expect(emitsFor(15907)).toHaveLength(0);
    // The same for the 96 h close: its enabledAt is its floor, whatever ran before.
    jest.clearAllMocks();
    const closeEnabled = ago(15 * 24);
    useWorkflows([closeWf({ enabledAt: closeEnabled, lastPublishedAt: closeEnabled })], { runs: [{ ...RUN_BEFORE_REPUBLISH, workflowId: 13955, startedAt: ago(16 * 24) }] });
    await timeTrigger.tick();
    expect(statusClockMock.mock.calls[0][1].fallbackSince).toEqual(closeEnabled);
    // After the hand repair (enabledAt back before the republish) the waiting ticket is due again.
    jest.clearAllMocks();
    useWorkflows([reminderWf({ enabledAt: ENABLED_LONG_AGO })], { runs: [RUN_BEFORE_REPUBLISH] });
    await timeTrigger.tick();
    expect(emitsFor(15907).map((c) => c[1])).toEqual([81]);
  });

  test('off → publish-on: switching a workflow on by publishing stamps the publish, and its floor is the new switch-on', async () => {
    publishable({ isEnabled: false });
    const { workflow, version } = await publishWorkflow(1, 15907, {}, 'admin@example.com');
    expect(workflow.isEnabled).toBe(true);
    expect(new Date(workflow.enabledAt)).toEqual(new Date(version.publishedAt));
    await timeTrigger.tick();
    expect(statusClockMock.mock.calls[0][1].fallbackSince).toEqual(new Date(version.publishedAt));
    expect(emitsFor(15907)).toHaveLength(0);
  });

  test('a first publish (no enabledAt yet) stamps the publish', async () => {
    publishable({ enabledAt: null, published: null });
    const { workflow, version } = await publishWorkflow(1, 15907, {}, 'admin@example.com');
    expect(new Date(workflow.enabledAt)).toEqual(new Date(version.publishedAt));
  });
});

describe('a publish that changes the trigger\'s scope resets the floor', () => {
  test.each([
    ['same scope (only the next-step switch and the wording changed) → kept', V9, false],
    ['silentHours 72 → 48 → reset', reminderDef({ silentHours: 48 }), true],
    ['a status added → reset', reminderDef({ statuses: ['Pending Response', 'Awaiting Parts'] }), true],
    ['statusBase changed → reset', reminderDef({ statusBase: 'any' }), true],
  ])('%s', async (_label, draft, resets) => {
    publishable({ draft });
    const { workflow, version } = await publishWorkflow(1, 15907, {}, 'admin@example.com');
    expect(new Date(workflow.enabledAt)).toEqual(resets ? new Date(version.publishedAt) : ENABLED_LONG_AGO);
    await timeTrigger.tick();
    // A reset floor: the new scope never backfills the ticket the old one left alone.
    expect(emitsFor(15907).map((c) => c[1])).toEqual(resets ? [] : [81]);
  });

  test('timeTriggerScopeChanged: hours / statuses per trigger type; order, case and defaults do not count', () => {
    const def = (data) => ({ nodes: [{ id: 'trigger', type: 'trigger', data }] });
    const silent = 'ticket.requester_silent_for';
    expect(timeTriggerScopeChanged(def({ statuses: ['Pending Response', 'Pending'] }), def({ statuses: ['pending', 'Pending Response '], silentHours: 72 }), silent)).toBe(false);
    expect(timeTriggerScopeChanged(def({ silentHours: 72 }), def({ silentHours: 72, clock: 'business_days', nextStepCheck: 'live' }), silent)).toBe(false);
    expect(timeTriggerScopeChanged(def({}), def({ statusBase: 'Open' }), silent)).toBe(true);
    expect(timeTriggerScopeChanged(def({ agingHours: 24 }), def({ agingHours: 48 }), 'ticket.aging')).toBe(true);
    expect(timeTriggerScopeChanged(def({ unassignedHours: 4 }), def({}), 'ticket.unassigned_for')).toBe(false);
    expect(timeTriggerScopeChanged(def({ preBreachMinutes: 60 }), def({ preBreachMinutes: 30 }), 'ticket.sla_pre_breach')).toBe(true);
    expect(timeTriggerScopeChanged(null, def({ silentHours: 1 }), silent)).toBe(false); // first publish
    expect(timeTriggerScopeChanged(def({ x: 1 }), def({ x: 2 }), 'ticket.created')).toBe(false); // not a time trigger
  });
});

// ----------------------------------------------------------------- "who owes the next step", end to end

describe('Live: who owes the next step', () => {
  beforeEach(() => {
    replyClockMock.mockResolvedValue([REPLY_CANDIDATE]);
    statusClockMock.mockResolvedValue([]);
  });

  test('the requester owes the reply → the reminder runs as before (no hold, no nudge)', async () => {
    useWorkflows([reminderWf()], { runs: [RUN_BEFORE_REPUBLISH] });
    gatewayMock.sendJson.mockImplementation(() => owes('requester'));
    await timeTrigger.tick();
    const call = emitsFor(15907).find((c) => c[1] === 80);
    expect(call[2]).toMatchObject({ dedupeStamp: 'silent:72h:12', extra: { nextStep: { owes: 'requester', confidence: 'high', via: 'model' } } });
    expect(nextStepGuardEffect(V9_TRIGGER, { type: 'ticket.requester_silent_for', extra: call[2].extra })).toBeNull();
    expect(nudgeNotes()).toHaveLength(0);
    expect(activityRows).toHaveLength(0);
  });

  test('the team owes it → held AND recorded (nudge note, follow_up_nudge row, a run that says why); the 96 h close respects the hold', async () => {
    useWorkflows([reminderWf(), closeWf()], { runs: [RUN_BEFORE_REPUBLISH] });
    gatewayMock.sendJson.mockImplementation(() => owes('team'));
    await timeTrigger.tick();
    const call = emitsFor(15907).find((c) => c[1] === 80);
    const guard = nextStepGuardEffect(V9_TRIGGER, { type: 'ticket.requester_silent_for', extra: call[2].extra });
    expect(guard).toMatchObject({ mode: 'live', stop: true });
    const runRow = db._rows('notificationWorkflowRun').find((r) => r.workflowId === 15907 && r.ticketId === 80);
    expect(runRow.note).toBe('Not sent: the team owes the next step');
    expect(nudgeNotes()).toEqual([expect.objectContaining({ ticketId: 80, isPrivate: true, externalEntryId: 'nudge:reply:12' })]);
    expect(activityRows).toEqual([expect.objectContaining({ activityType: 'follow_up_nudge', details: expect.objectContaining({ cause: 'reminder_guard', mode: 'live', workflowId: 15907, stamp: 'silent:72h:12' }) })]);
    expect(alertMock.sendFollowUpNudgeAlert).toHaveBeenCalledTimes(1);
    // 13955 (96 h, closes) saw the same silence: it does not close ticket 80.
    expect(emitsFor(13955).map((c) => c[1])).not.toContain(80);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Requester-silent workflow 13955 does not close ticket 80: its reminder was held back'));

    // The next pass: not asked again, not nudged again, still not closed.
    const calls = gatewayMock.sendJson.mock.calls.length;
    nudges._memo.clear();
    await timeTrigger.tick();
    expect(gatewayMock.sendJson.mock.calls.length).toBe(calls);
    expect(nudgeNotes()).toHaveLength(1);
    expect(emitsFor(13955).map((c) => c[1])).not.toContain(80);
  });

  test('a check that errors fails OPEN — the reminder goes out as before, with a logged warning', async () => {
    useWorkflows([reminderWf()], { runs: [RUN_BEFORE_REPUBLISH] });
    gatewayMock.sendJson.mockRejectedValue(new Error('provider down'));
    await timeTrigger.tick();
    const call = emitsFor(15907).find((c) => c[1] === 80);
    expect(call).toBeDefined();
    expect(nextStepGuardEffect(V9_TRIGGER, { type: 'ticket.requester_silent_for', extra: call[2].extra })).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/Who-owes check could not answer for \d+ ticket\(s\) of workflow 15907 \(fallback ×\d+\); those reminders go out as before/));
    expect(nudgeNotes()).toHaveLength(0);
  });

  test('a batch that throws outright: reminders still go out, and the warning names the workflow', async () => {
    useWorkflows([reminderWf()], { runs: [RUN_BEFORE_REPUBLISH] });
    const spy = jest.spyOn(nudges, 'judgeBatch').mockRejectedValue(new Error('boom'));
    try {
      await timeTrigger.tick();
    } finally {
      spy.mockRestore();
    }
    expect(emitsFor(15907).map((c) => c[1])).toEqual([80]);
    expect(emitsFor(15907)[0][2].extra.nextStep).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Who-owes checks skipped for workflow 15907 (the reminders go out): boom'));
  });
});

describe('Shadow: runs exactly as before, plus a record', () => {
  beforeEach(() => {
    replyClockMock.mockResolvedValue([REPLY_CANDIDATE]);
    statusClockMock.mockResolvedValue([]);
  });

  test('the team owes it → the reminder still goes out, and the history says what Live would have done; the close is not held', async () => {
    useWorkflows([reminderWf({}, { nextStepCheck: 'shadow' })], { runs: [RUN_BEFORE_REPUBLISH] });
    gatewayMock.sendJson.mockImplementation(() => owes('team'));
    await timeTrigger.tick();
    const call = emitsFor(15907).find((c) => c[1] === 80);
    expect(nextStepGuardEffect({ ...V9_TRIGGER, nextStepCheck: 'shadow' }, { type: 'ticket.requester_silent_for', extra: call[2].extra })).toMatchObject({ mode: 'shadow', stop: false });
    expect(nudgeNotes()).toHaveLength(0);
    expect(activityRows).toEqual([expect.objectContaining({ details: expect.objectContaining({ cause: 'reminder_guard_shadow', mode: 'shadow', workflowId: 15907, stamp: 'silent:72h:12' }) })]);
    expect(await nudges.heldReminderSince(80, REPLY_AT)).toBe(false);
  });
});

// ----------------------------------------------------------------- scan errors + the quiet alarm

describe('a failing scan is never silent', () => {
  test('logged once per workflow per hour with its id, recorded, kept in app_settings', async () => {
    useWorkflows([reminderWf(), closeWf()]);
    replyClockMock.mockImplementation(async (_ws, { run }) => {
      if (run.workflowId === 15907) throw new Error('canceling statement due to statement timeout');
      return [];
    });
    await timeTrigger.tick();
    await timeTrigger.tick();
    const lines = logger.warn.mock.calls.map((c) => c[0]).filter((m) => /scan failed/.test(m));
    expect(lines).toEqual(['Time-trigger workflow 15907 (ticket.requester_silent_for, workspace 1) scan failed — it starts no runs until this is fixed: reply clock: canceling statement due to statement timeout']);
    expect(replyClockMock.mock.calls[0][1]).toMatchObject({ strict: true });
    expect(statusClockMock.mock.calls[0][1]).toMatchObject({ strict: true });
    const health = timeTrigger.scanHealth();
    expect(health[15907]).toMatchObject({ lastOk: false, lastError: 'reply clock: canceling statement due to statement timeout', errorCount: 2 });
    expect(health[13955]).toMatchObject({ lastOk: true });
    const saved = JSON.parse(db._rows('appSettings').find((r) => r.key === SCAN_HEALTH_KEY).value);
    expect(saved.workflows[15907]).toMatchObject({ lastOk: false, workflowId: 15907 });
    expect(SCAN_HEALTH_KEY).toBe(TIME_TRIGGER_HEALTH_KEY);
  });

  test('the two scans run independently: the status clock still runs when the reply clock fails, then the failure is thrown and recorded', async () => {
    useWorkflows([reminderWf({ enabledAt: ENABLED_LONG_AGO })]);
    replyClockMock.mockRejectedValue(new Error('pool timeout'));
    const out = await timeTrigger.tick();
    expect(emitsFor(15907).map((c) => c[1])).toEqual([81]);
    expect(out.dispatched).toBe(1);
    expect(timeTrigger.scanHealth()[15907]).toMatchObject({ lastOk: false, lastError: 'reply clock: pool timeout' });
    // Both failing: one error naming both.
    statusClockMock.mockRejectedValue(new Error('statement timeout'));
    timeTrigger._errorLoggedAt.clear();
    await timeTrigger.tick();
    expect(timeTrigger.scanHealth()[15907].lastError).toBe('reply clock: pool timeout; status clock: statement timeout');
  });

  test('a successful scan clears the hourly log gate: the next failure is logged straight away', async () => {
    useWorkflows([reminderWf()]);
    replyClockMock.mockRejectedValueOnce(new Error('first')).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('second'));
    await timeTrigger.tick();
    await timeTrigger.tick();
    await timeTrigger.tick();
    const lines = logger.warn.mock.calls.map((c) => c[0]).filter((m) => /scan failed/.test(m));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/reply clock: second$/);
  });

  test('scan health of workflows no longer scanned (archived, deleted) is pruned, and the pruned list is saved', async () => {
    useWorkflows([reminderWf(), closeWf()]);
    await timeTrigger.tick();
    expect(Object.keys(timeTrigger.scanHealth()).sort()).toEqual(['13955', '15907']);
    db._rows('notificationWorkflow').find((w) => w.id === 13955).archivedAt = new Date();
    await timeTrigger.tick();
    expect(Object.keys(timeTrigger.scanHealth())).toEqual(['15907']);
    const saved = JSON.parse(db._rows('appSettings').find((r) => r.key === SCAN_HEALTH_KEY).value);
    expect(Object.keys(saved.workflows)).toEqual(['15907']);
  });

  test('"due" for the quiet alarm counts only tickets whose event was not skipped on purpose', async () => {
    useWorkflows([reminderWf()]);
    replyClockMock.mockResolvedValue([REPLY_CANDIDATE]);
    statusClockMock.mockResolvedValue([]);
    emitMock.mockResolvedValue({ status: 'completed', workflowCount: 0, results: [] }); // routing chose no workflow
    await timeTrigger.tick();
    expect(timeTrigger.scanHealth()[15907]).toMatchObject({ due: 0, dispatched: 0 });
    expect(timeTrigger.scanHealth()[15907].lastDueAt).toBeUndefined();
    // A run that failed before it was written is not a skip: it is due, and nothing ran.
    nudges._memo.clear();
    emitMock.mockResolvedValue({ status: 'completed', workflowCount: 1, results: [{ workflowId: 15907, status: 'failed', error: 'boom' }] });
    await timeTrigger.tick();
    expect(timeTrigger.scanHealth()[15907]).toMatchObject({ due: 1 });
    expect(emitSkipped({ status: 'completed', workflowCount: 1, results: [{ status: 'skipped', reason: 'Stopped by …' }] })).toBe(true);
    expect(emitSkipped({ status: 'skipped', reason: 'Ticket not found' })).toBe(true);
    expect(emitSkipped({ status: 'completed', workflowCount: 1, results: [{ status: 'completed' }] })).toBe(false);
  });
});

describe('workflow watch: a time trigger that went quiet', () => {
  const NOW = new Date('2026-12-17T18:00:00Z');
  const hrs = (h) => new Date(NOW.getTime() - h * H);

  test('timeTriggerQuiet: no run for 48 h while tickets were due (or the scan keeps failing)', () => {
    expect(timeTriggerQuiet({ health: { lastDueAt: hrs(1), due: 3, lastOk: true }, lastRunAt: hrs(160), now: NOW })).toEqual({ quietSince: hrs(160).toISOString(), due: 3, error: null });
    expect(timeTriggerQuiet({ health: { lastDueAt: hrs(1), due: 3 }, lastRunAt: hrs(20), now: NOW })).toBeNull(); // ran recently
    expect(timeTriggerQuiet({ health: { lastDueAt: hrs(100), due: 3 }, lastRunAt: hrs(160), now: NOW })).toBeNull(); // nothing due lately
    expect(timeTriggerQuiet({ health: { lastOk: false, lastErrorAt: hrs(1), lastError: 'timeout' }, lastRunAt: null, enabledAt: hrs(100), now: NOW })).toMatchObject({ due: 0, error: 'timeout' });
    expect(timeTriggerQuiet({ health: null, lastRunAt: hrs(160), now: NOW })).toBeNull();
  });

  test('signalsForWorkspace flags it (time_trigger_quiet), from the worker\'s saved scan and the last live run', async () => {
    db = createFakePrisma({
      notificationWorkflow: [
        { id: 15907, workspaceId: 1, name: 'Pending Response reminder', archivedAt: null, isEnabled: true, mockModeEnabled: false, triggerType: 'ticket.requester_silent_for', enabledAt: hrs(150), publishedDefinition: { nodes: [] } },
        { id: 13955, workspaceId: 1, name: 'Close after 96 h', archivedAt: null, isEnabled: true, mockModeEnabled: false, triggerType: 'ticket.requester_silent_for', enabledAt: hrs(1500), publishedDefinition: { nodes: [] } },
      ],
      appSettings: [{ key: TIME_TRIGGER_HEALTH_KEY, value: JSON.stringify({ at: hrs(0.5), workflows: { 15907: { lastDueAt: hrs(0.5), due: 4, lastOk: true }, 13955: { lastDueAt: hrs(0.5), due: 1, lastOk: true } } }) }],
    });
    db.notificationWorkflowRun.groupBy = jest.fn(async ({ by, _max }) => (by[0] === 'workflowId' && _max
      ? [{ workflowId: 15907, _max: { startedAt: hrs(162) } }, { workflowId: 13955, _max: { startedAt: hrs(3) } }]
      : []));
    db.notificationDelivery.findMany = async () => [];
    const watch = new NotificationWorkflowWatchService();
    const out = await watch.signalsForWorkspace(1, { now: NOW });
    expect(out[15907]).toEqual([expect.objectContaining({ code: 'time_trigger_quiet', due: 4, message: 'No run for 6 days although 4 tickets were due at its last check.' })]);
    expect(out[13955]).toBeUndefined();
  });

  test('went_quiet leaves out runs the next-step guard halted (Live, the team owes it)', async () => {
    const liveTrigger = { nodes: [{ id: 'trigger', type: 'trigger', data: { ...V9_TRIGGER } }] };
    db = createFakePrisma({
      notificationWorkflow: [
        { id: 15907, workspaceId: 1, name: 'Reminder (Live check)', archivedAt: null, isEnabled: true, mockModeEnabled: false, triggerType: 'ticket.requester_silent_for', enabledAt: hrs(1500), publishedDefinition: liveTrigger },
        { id: 21, workspaceId: 1, name: 'Ticket assigned', archivedAt: null, isEnabled: true, mockModeEnabled: false, triggerType: 'ticket.assigned', enabledAt: hrs(1500), publishedDefinition: { nodes: [] } },
      ],
    });
    db.notificationWorkflowRun.groupBy = jest.fn(async ({ where }) => {
      if (where.AND) {
        // Only workflows whose trigger is on Live are asked about, by the stored event's answer.
        expect(where.workflowId.in).toEqual([15907]);
        expect(where.AND).toEqual([
          { eventContext: { path: ['event', 'extra', 'nextStep', 'owes'], equals: 'team' } },
          { eventContext: { path: ['event', 'extra', 'nextStep', 'confidence'], equals: 'high' } },
        ]);
        return [{ workflowId: 15907, _count: { _all: 9 } }];
      }
      return [{ workflowId: 15907, _count: { _all: 9 } }, { workflowId: 21, _count: { _all: 9 } }];
    });
    const sent = (id) => Array.from({ length: 8 }, (_, i) => ({ createdAt: hrs(30 + i * 10), workflowRun: { workflowId: id } }));
    db.notificationDelivery.findMany = async () => [...sent(15907), ...sent(21)];
    const out = await new NotificationWorkflowWatchService().signalsForWorkspace(1, { now: NOW });
    expect(out[15907]).toBeUndefined(); // nine runs, all held on purpose
    expect(out[21]).toEqual([expect.objectContaining({ code: 'went_quiet', runs24h: 9 })]);
  });
});
