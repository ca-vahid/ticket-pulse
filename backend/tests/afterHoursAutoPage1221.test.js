import { jest } from '@jest/globals';

/**
 * QA 12-21 (Q1, Q2): a ticket the AI rates Urgent after hours pages the
 * after-hours contacts by itself (Urgent response → "Page on-call
 * automatically after hours") and goes to the on-call person; the requester's
 * later press says it was already paged. And an escalation never tries the
 * FreshService priority write-back where FreshService is off or the ticket has
 * no FreshService copy.
 */

const policyRow = {
  id: 9, workspaceId: 1, automaticEnabled: false, selfServiceEnabled: true, cooldownMinutes: 60, legacyChannels: [], legacyEmails: [], legacyPhones: [], recipients: [],
};
const db = {
  ticket: null, previous: null, held: null, events: null,
};
/** Review round 2: with `db.events` set, findFirst filters them like Postgres would (ticket, createdAt, status / OR). */
const cmpTime = (v) => (v instanceof Date ? v.getTime() : new Date(v).getTime());
function eventMatches(e, where = {}) {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return cond.some((c) => eventMatches(e, c));
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if (cond.in) return cond.in.includes(e[k]);
      if (cond.gte) return cmpTime(e[k]) >= cmpTime(cond.gte);
      return true;
    }
    return e[k] === cond;
  });
}

const prismaMock = {
  urgentEscalationPolicy: { upsert: jest.fn(async () => policyRow), findUnique: jest.fn() },
  urgentEscalationRecipient: {
    findMany: jest.fn(async () => [{
      workspaceId: 1,
      technicianId: 17,
      scope: 'base',
      technician: {
        id: 17,
        name: 'Alex Agent',
        email: 'alex@example.com',
        notificationPreference: {
          technicianId: 17, emailEnabled: true, smsEnabled: false, whatsappEnabled: false, phoneCallEnabled: false, phoneOverride: '+16045550100', phoneVerifiedAt: new Date('2026-05-29T18:00:00Z'),
        },
      },
    }]),
  },
  urgentEscalationEvent: {
    create: jest.fn(async ({ data }) => ({ id: 83, createdAt: new Date('2026-12-20T04:20:00Z'), ...data })),
    update: jest.fn(async () => ({})),
    findFirst: jest.fn(async ({ where } = {}) => (db.events ? (db.events.filter((e) => eventMatches(e, where)).at(-1) || null) : db.previous)),
  },
  assignmentPipelineRun: { findUnique: jest.fn() },
  notificationDelivery: { createMany: jest.fn(async ({ data }) => ({ count: data.length })) },
  ticket: {
    findUnique: jest.fn(async () => db.ticket),
    update: jest.fn(async () => ({})),
  },
  workspace: { findUnique: jest.fn(async () => ({ defaultTimezone: 'America/Vancouver' })) },
  mailboxHeldMessage: { findFirst: jest.fn(async () => db.held) },
  technician: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
  publicTicketStatusLink: { findUnique: jest.fn() },
  publicTicketStatusSettings: { findUnique: jest.fn(async () => null) },
  ticketPriorityEvent: { create: jest.fn(async () => ({ id: 1 })), findUnique: jest.fn(async () => ({ id: 1 })), update: jest.fn() },
  ticketActivity: { findFirst: jest.fn(), create: jest.fn() },
  notificationPreference: { findUnique: jest.fn() },
};

const writebackMock = jest.fn();
const isOffHoursMock = jest.fn(() => true);
const urgentSettings = { getSettings: jest.fn() };
const assignOnCall = jest.fn();
const fsOff = jest.fn();
let availability = { isAfterHours: true, isBusinessHours: false, isHoliday: false };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/notificationProviders.js', () => ({
  getNotificationProviderStatus: jest.fn(async () => ({
    email: { provider: 'sendgrid', configured: true, missing: [] },
    sms: { provider: 'twilio', configured: true, missing: [] },
    whatsapp: { provider: 'twilio', configured: false, missing: [] },
    phone_call: { provider: 'twilio', configured: false, missing: [] },
  })),
}));
jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({ default: { processQueuedDeliveries: jest.fn(async () => ({})) } }));
jest.unstable_mockModule('../src/services/freshServiceActionService.js', () => ({ default: { executeDirectPriorityWriteback: writebackMock } }));
jest.unstable_mockModule('../src/services/notificationWorkflowPolicyService.js', () => ({
  getNotificationWorkflowPolicy: jest.fn(),
  getNotificationWorkflowSchedulePreview: jest.fn(),
  enrichEventContextWithNotificationPolicy: jest.fn(async (context) => ({ ...context, availability, notificationPolicy: {}, afterHoursSupport: {} })),
  isOffHoursPolicyActive: isOffHoursMock,
}));
jest.unstable_mockModule('../src/services/publicTicketStatusService.js', () => ({
  buildPublicTicketStatusUrl: (t) => `https://ticketpulse.example.com/ticket-status/${t}`,
  buildTicketEscalationUrl: (t) => `https://ticketpulse.example.com/ticket-escalation/${t}`,
  buildTicketUrgencyUrl: (t) => `https://ticketpulse.example.com/ticket-urgency/${t}`,
  hashPublicStatusToken: (t) => `hash:${t}`,
}));
jest.unstable_mockModule('../src/services/notificationPreferenceService.js', () => ({ default: { queueNotificationsForPriorityChange: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/urgentResponse/onCallService.js', () => ({ default: { current: jest.fn(async () => ({ configured: false })) } }));
jest.unstable_mockModule('../src/services/urgentResponse/settingsService.js', () => ({ default: urgentSettings, soft: (fn, fb = null) => Promise.resolve().then(fn).catch(() => fb) }));
jest.unstable_mockModule('../src/services/urgentResponse/urgentResponseService.js', () => ({ default: { assignOnCallAfterHours: assignOnCall } }));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ isFreshServiceOff: fsOff }));

const { default: service } = await import('../src/services/afterHoursUrgentEscalationService.js');

const run = (extra = {}) => ({
  id: 700,
  workspaceId: 1,
  recommendation: { assessedPriority: 'Urgent' },
  ticket: {
    id: 501, workspaceId: 1, freshserviceTicketId: null, subject: 'License server down', status: 'Open', priority: 4, assessedPriority: 'Urgent', assessedPriorityId: 4,
  },
  ...extra,
});
const ticketRow = (extra = {}) => ({ id: 501, isNoise: false, status: 'Open', requester: { email: 'rowan@example.com' }, ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  availability = { isAfterHours: true, isBusinessHours: false, isHoliday: false };
  isOffHoursMock.mockReturnValue(true);
  db.ticket = ticketRow();
  db.previous = null;
  db.held = null;
  db.events = null;
  urgentSettings.getSettings.mockResolvedValue({ mode: 'live', afterHoursAutoPage: true });
  assignOnCall.mockResolvedValue({ assigned: true, to: { id: 38, name: 'Nora Lind' }, shadow: false });
  writebackMock.mockResolvedValue({ success: true });
  fsOff.mockResolvedValue(false);
});

describe('Q1: an Urgent rating after hours pages on-call by itself', () => {
  test('pages the after-hours contacts once (ai_assessed / priority_assessment) and gives the ticket to on-call', async () => {
    const out = await service.queueForPriorityRun(run());
    expect(prismaMock.urgentEscalationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ticketId: 501, source: 'ai_assessed', triggeredBy: 'priority_assessment', status: 'running' }),
    });
    expect(prismaMock.notificationDelivery.createMany).toHaveBeenCalled();
    expect(assignOnCall).toHaveBeenCalledWith({ workspaceId: 1, ticketId: 501, eventId: 83 });
    expect(out).toMatchObject({ eventId: 83, assignedTo: 38 });
    expect(out.queued).toBeGreaterThan(0);
    expect(prismaMock.urgentEscalationEvent.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }));
  });

  test('once per ticket: a ticket paged before is not paged again', async () => {
    db.previous = { id: 82 };
    const out = await service.queueForPriorityRun(run());
    expect(out).toMatchObject({ queued: 0, skipped: 'already_paged' });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
    expect(assignOnCall).not.toHaveBeenCalled();
  });

  test('High never pages', async () => {
    const out = await service.queueForPriorityRun(run({ recommendation: { assessedPriority: 'High' } }));
    expect(out).toMatchObject({ queued: 0, skipped: 'not_urgent' });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
  });

  test('business hours: unchanged (nothing paged by this switch)', async () => {
    availability = { isAfterHours: false, isBusinessHours: true, isHoliday: false };
    isOffHoursMock.mockReturnValue(false);
    const out = await service.queueForPriorityRun(run());
    expect(out).toMatchObject({ queued: 0, skipped: 'not_after_hours' });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
  });

  test('Shadow records only: no page, the on-call assignment is only logged', async () => {
    urgentSettings.getSettings.mockResolvedValue({ mode: 'observe', afterHoursAutoPage: true });
    const out = await service.queueForPriorityRun(run());
    expect(out).toMatchObject({ queued: 0, skipped: 'shadow', shadow: true });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
    expect(prismaMock.notificationDelivery.createMany).not.toHaveBeenCalled();
    expect(assignOnCall).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 501, shadow: true }));
  });

  test('automated senders, noise and held mail never page', async () => {
    db.ticket = ticketRow({ requester: { email: 'no-reply@alerts.example.com' } });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'automated_sender' });
    db.ticket = ticketRow({ isNoise: true });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'noise' });
    db.ticket = ticketRow();
    db.held = { id: 3 };
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'held_mail' });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
  });

  test('switched off: the old automatic setting decides as before', async () => {
    urgentSettings.getSettings.mockResolvedValue({ mode: 'live', afterHoursAutoPage: false });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ queued: 0, skipped: 'disabled' });
  });

  test('the requester presses the button after the page: "already paged at …", no second page', async () => {
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue({
      id: 20,
      workspaceId: 1,
      ticketId: 501,
      tokenHash: 'hash:token-1',
      tokenPrefix: 'token-1',
      enabled: true,
      revokedAt: null,
      expiresAt: null,
      ticket: {
        id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, subject: 'License server down', status: 'Open', priority: 4, assessedPriority: 'Urgent', assessedPriorityId: 4,
        workspace: { id: 1, name: 'IT', slug: 'it', defaultTimezone: 'America/Vancouver' }, requester: { name: 'Rowan Requester', email: 'rowan@example.com' }, assignedTech: null,
      },
    });
    db.previous = { id: 83, source: 'ai_assessed', status: 'completed', createdAt: new Date('2026-12-20T04:20:00Z'), cooldownUntil: null };
    const out = await service.submitPublicSelfEscalation('token-1', { ip: '127.0.0.1', userAgent: 'jest' });
    expect(out.status).toBe('already_escalated');
    expect(out.escalation.sentAt).toBe('2026-12-20T04:20:00.000Z');
    expect(out.escalation.sentAtLocal).toMatch(/9:20 PM/);
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
    expect(prismaMock.urgentEscalationEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ source: { in: ['self_service', 'ai_assessed'] } }),
    }));
  });
});

describe('Q2: the escalation skips the FreshService write-back where it cannot apply', () => {
  test('no FreshService copy: skipped, never "missing_fs_ticket_id"', async () => {
    expect(await service._priorityWriteback(1, { id: 501, freshserviceTicketId: null }, 'urgent-self-escalation')).toEqual({ success: true, skipped: true, reason: 'no_fs_ticket_id' });
    expect(writebackMock).not.toHaveBeenCalled();
  });

  test('FreshService switched off for the workspace: skipped', async () => {
    fsOff.mockResolvedValue(true);
    expect(await service._priorityWriteback(1, { id: 501, freshserviceTicketId: 219999n }, 'urgent-self-escalation')).toEqual({ success: true, skipped: true, reason: 'freshservice_off' });
    expect(writebackMock).not.toHaveBeenCalled();
  });

  test('FreshService on and a copy: written back as before', async () => {
    await service._priorityWriteback(1, { id: 501, freshserviceTicketId: 219999n }, 'urgent-self-escalation');
    expect(writebackMock).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 1, ticketId: 501, priorityId: 4 }));
  });

  test('the requester press on a Ticket Pulse ticket in a FreshService-off workspace completes (no write-back error)', async () => {
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue({
      id: 21,
      workspaceId: 1,
      ticketId: 502,
      tokenHash: 'hash:token-2',
      tokenPrefix: 'token-2',
      enabled: true,
      revokedAt: null,
      expiresAt: null,
      ticket: {
        id: 502, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 2002, freshserviceTicketId: null, subject: 'Server room alarm', status: 'Open', priority: 2, assessedPriority: 'Medium', assessedPriorityId: 2,
        workspace: { id: 1, name: 'IT', slug: 'it', defaultTimezone: 'America/Vancouver' }, requester: { name: 'Rowan Requester', email: 'rowan@example.com' }, assignedTech: null,
      },
    });
    db.previous = null;
    const out = await service.submitPublicSelfEscalation('token-2', { ip: '127.0.0.1', userAgent: 'jest' });
    expect(out.status).toBe('submitted');
    expect(writebackMock).not.toHaveBeenCalled();
    expect(prismaMock.urgentEscalationEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'completed', priorityWritebackStatus: 'skipped', priorityWritebackError: null }),
    }));
  });
});

describe('QA 12-21 review round 1', () => {
  const link = (ticketId = 501) => ({
    id: 20,
    workspaceId: 1,
    ticketId,
    tokenHash: 'hash:token-1',
    tokenPrefix: 'token-1',
    enabled: true,
    revokedAt: null,
    expiresAt: null,
    ticket: {
      id: ticketId, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, subject: 'License server down', status: 'Open', priority: 2, assessedPriority: 'Medium', assessedPriorityId: 2,
      workspace: { id: 1, name: 'IT', slug: 'it', defaultTimezone: 'America/Vancouver' }, requester: { name: 'Rowan Requester', email: 'rowan@example.com' }, assignedTech: null,
    },
  });

  test('the AI page and the requester press page the same people (base + self_extra)', async () => {
    await service.queueForPriorityRun(run());
    const aiScopes = prismaMock.urgentEscalationRecipient.findMany.mock.calls.at(-1)[0].where.scope.in;
    prismaMock.urgentEscalationRecipient.findMany.mockClear();
    db.previous = null;
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(link(502));
    await service.submitPublicSelfEscalation('token-1', { ip: '127.0.0.1', userAgent: 'jest' });
    const pressScopes = prismaMock.urgentEscalationRecipient.findMany.mock.calls.at(-1)[0].where.scope.in;
    expect([...aiScopes]).toEqual(['base', 'self_extra']);
    expect([...pressScopes]).toEqual([...aiScopes]);
  });

  test('the on-call person\'s text carries their "I\'m on it" link; nobody else\'s does', async () => {
    assignOnCall.mockResolvedValue({ assigned: true, to: { id: 17, name: 'Alex Agent' }, shadow: false, ackSms: " I'm on it: https://ticketpulse.example.com/ack/x-y-z-s-ABCDEFGHIJKLMNOP" });
    await service.queueForPriorityRun(run());
    const rows = prismaMock.notificationDelivery.createMany.mock.calls[0][0].data;
    const sms = rows.find((r) => r.channel === 'sms' && r.technicianId === 17);
    const mail = rows.find((r) => r.channel === 'email' && r.technicianId === 17);
    expect(sms.payload.message).toMatch(/I'm on it: https:\/\/ticketpulse\.example\.com\/ack\/x-y-z-s-ABCDEFGHIJKLMNOP$/);
    expect(mail.payload.message).not.toMatch(/I'm on it/);
  });

  test('Live with the switch on: a ticket that must not page never falls through to the older "automatic" setting', async () => {
    prismaMock.urgentEscalationPolicy.upsert.mockResolvedValue({ ...policyRow, automaticEnabled: true });
    db.ticket = ticketRow({ isNoise: true });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ queued: 0, skipped: 'noise' });
    db.ticket = ticketRow();
    db.previous = { id: 82 };
    expect(await service.queueForPriorityRun(run())).toMatchObject({ queued: 0, skipped: 'already_paged' });
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
    prismaMock.urgentEscalationPolicy.upsert.mockResolvedValue(policyRow);
  });

  test('Shadow logs the would-be page, then the older Live "automatic" page still goes out', async () => {
    prismaMock.urgentEscalationPolicy.upsert.mockResolvedValue({ ...policyRow, automaticEnabled: true });
    urgentSettings.getSettings.mockResolvedValue({ mode: 'observe', afterHoursAutoPage: true });
    await service.queueForPriorityRun(run());
    expect(assignOnCall).toHaveBeenCalledWith(expect.objectContaining({ shadow: true }));
    expect(prismaMock.urgentEscalationEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: 'automatic', triggeredBy: 'priority_assessment_after_hours' }) });
    prismaMock.urgentEscalationPolicy.upsert.mockResolvedValue(policyRow);
  });

  test('alert occurrences and integration intake are machines too', async () => {
    db.ticket = ticketRow({ origin: 'ticketpulse', source: 106 });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'automated_source' });
    db.ticket = ticketRow({ origin: 'ticketpulse', source: 103, externalRef: 'alert:fingerprint-1' });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'automated_source' });
    db.ticket = ticketRow({ origin: 'ticketpulse', source: 1 });
    expect(await service.queueForPriorityRun(run())).toMatchObject({ eventId: 83 });
  });

  test('a requester press while the AI page is still running says it was already sent', async () => {
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(link());
    db.previous = { id: 83, source: 'ai_assessed', status: 'running', createdAt: new Date(Date.now() - 60 * 1000), cooldownUntil: null };
    const out = await service.submitPublicSelfEscalation('token-1', { ip: '127.0.0.1', userAgent: 'jest' });
    expect(out.status).toBe('already_escalated');
    expect(prismaMock.urgentEscalationEvent.create).not.toHaveBeenCalled();
  });

  test('two runs finishing together page once (lock and re-check)', async () => {
    let release;
    assignOnCall.mockImplementationOnce(() => new Promise((r) => { release = () => r({ assigned: true, to: { id: 38 } }); }));
    const first = service.queueForPriorityRun(run());
    await new Promise((r) => setTimeout(r, 10));
    const second = await service.queueForPriorityRun(run());
    expect(second).toMatchObject({ queued: 0, skipped: 'already_paging' });
    release();
    await first;
    expect(prismaMock.urgentEscalationEvent.create).toHaveBeenCalledTimes(1);
  });
});
describe('QA 12-21 review round 2', () => {
  const ago = (min) => new Date(Date.now() - min * 60000);

  test('a ticket paged longer ago than the cooldown is paged again', async () => {
    db.events = [{ id: 70, ticketId: 501, source: 'ai_assessed', status: 'completed', createdAt: ago(90) }];
    expect(await service.queueForPriorityRun(run())).toMatchObject({ eventId: 83 });
    db.events = [{ id: 71, ticketId: 501, source: 'ai_assessed', status: 'completed', createdAt: ago(30) }];
    expect(await service.queueForPriorityRun(run())).toMatchObject({ queued: 0, skipped: 'already_paged' });
  });

  test('a page that reached nobody, or failed, never blocks; a running one only for 5 minutes', async () => {
    db.events = [
      { id: 72, ticketId: 501, source: 'ai_assessed', status: 'no_recipients', createdAt: ago(10) },
      { id: 73, ticketId: 501, source: 'ai_assessed', status: 'failed', createdAt: ago(8) },
      { id: 74, ticketId: 501, source: 'ai_assessed', status: 'running', createdAt: ago(7) },
    ];
    expect(await service.queueForPriorityRun(run())).toMatchObject({ eventId: 83 });
    db.events = [{ id: 75, ticketId: 501, source: 'ai_assessed', status: 'running', createdAt: ago(2) }];
    expect(await service.queueForPriorityRun(run())).toMatchObject({ skipped: 'already_paged' });
  });

  test('a page that throws half-way is marked failed and logged, never left running', async () => {
    const { default: logger } = await import('../src/utils/logger.js');
    assignOnCall.mockRejectedValueOnce(new Error('on-call lookup blew up'));
    const out = await service.queueForPriorityRun(run());
    expect(out).toMatchObject({ queued: 0, skipped: 'error', eventId: 83 });
    expect(prismaMock.urgentEscalationEvent.update).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 83 }, data: expect.objectContaining({ status: 'failed' }) }));
    expect(logger.warn).toHaveBeenCalledWith('Urgent escalation: the after-hours auto page failed', expect.objectContaining({ eventId: 83 }));
  });
});