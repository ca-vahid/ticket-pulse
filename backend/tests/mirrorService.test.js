import { jest } from '@jest/globals';

const prismaMock = {
  mirrorJob: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticket: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  ticketThreadEntry: { findUnique: jest.fn(), update: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
  requester: { update: jest.fn() },
};
const clientMock = {
  createTicket: jest.fn(),
  updateTicket: jest.fn(),
  addNote: jest.fn(),
  updateConversation: jest.fn(),
  fetchTicketSafe: jest.fn(),
  fetchTicketConversations: jest.fn(),
  listCustomObjects: jest.fn(),
  listCustomObjectRecords: jest.fn(),
};
const settingsMock = {
  getFreshServiceConfigForWorkspace: jest.fn().mockResolvedValue({ domain: 'demo', apiKey: 'key' }),
  get: jest.fn().mockResolvedValue(null),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({
  default: { buffersForThreadEntry: jest.fn().mockResolvedValue([]) },
}));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({
  createFreshServiceClient: jest.fn(() => clientMock),
}));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({
  default: {},
  sseManager: { broadcast: jest.fn() },
}));
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
const emitTicketEventMock = jest.fn().mockResolvedValue({ status: 'completed' });
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: emitTicketEventMock },
  emitTicketEvent: emitTicketEventMock,
}));

const mirrorInFlight = await import('../src/utils/mirrorInFlight.js');
const { default: mirrorService, isSourceRejection } = await import('../src/services/mirrorService.js');

const baseTicket = {
  id: 501,
  workspaceId: 1,
  origin: 'ticketpulse',
  nativeNumber: 1042,
  freshserviceTicketId: null,
  subject: 'Projector flickers',
  description: '<p>flickers</p>',
  descriptionText: 'flickers',
  status: 'Open',
  priority: 3,
  groupId: null,
  createdAt: new Date(),
  workspace: {
    id: 1,
    freshserviceWorkspaceId: BigInt(10),
    tpSkillCustomField: 'lf_ticket_pulse_category',
    tpSubskillCustomField: 'lf_ticket_pulse_subcategory',
  },
  requester: { id: 40, email: 'rita@example.com', freshserviceId: null },
  assignedTech: null,
  internalCategory: { name: 'Devices & Hardware' },
  internalSubcategory: { name: 'Peripherals' },
};

beforeEach(async () => {
  const { clearTpSkillLookupCache } = await import('../src/services/freshServiceActionService.js');
  clearTpSkillLookupCache();
  jest.clearAllMocks();
  // The dev .env disables the mirror; the outbox worker itself is what we're
  // exercising here, so force-enable it for the drain path.
  process.env.NATIVE_TICKET_MIRROR_ENABLED = 'true';
  mirrorService._clients.clear();
  settingsMock.getFreshServiceConfigForWorkspace.mockResolvedValue({ domain: 'demo', apiKey: 'key' });
  prismaMock.mirrorJob.update.mockResolvedValue({});
  prismaMock.mirrorJob.updateMany.mockResolvedValue({ count: 1 }); // claim succeeds by default
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.requester.update.mockResolvedValue({});
  clientMock.addNote.mockResolvedValue({ conversation: { id: 777 } });
  // TP skill/subskill lookup fields resolve NAMES → FS custom-object record
  // display ids (sending the name makes FreshService store "none").
  clientMock.listCustomObjects.mockResolvedValue([
    { id: 1, title: 'Ticket Pulse Skills' },
    { id: 2, title: 'Ticket Pulse Subskills' },
  ]);
  clientMock.listCustomObjectRecords.mockImplementation((objectId) => {
    if (objectId === 1) return Promise.resolve([{ data: { name: 'Devices & Hardware', bo_display_id: 6001 } }]);
    if (objectId === 2) return Promise.resolve([{ data: { name: 'Peripherals', bo_display_id: 6002 } }]);
    return Promise.resolve([]);
  });
});

describe('mirrorService — inactive (sandbox) workspaces never reach FreshService', () => {
  // 14 Sep: 202 Simorgh sandbox tickets were mirrored into the real
  // FreshService because the per-workspace config falls back to the global
  // credentials; three came back into IT/Accounting as FS-born duplicates.
  test('a job for an inactive workspace is closed without a FreshService call; an active one proceeds', async () => {
    prismaMock.workspace = { findUnique: jest.fn(async ({ where }) => ({ isActive: where.id !== 7 })) };
    mirrorService._activeCache.clear();
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, id: 44700, workspaceId: 7 });

    const ok = await mirrorService._processJob({ id: 9, ticketId: 44700, workspaceId: 7, kind: 'create_ticket', attempts: 0, updatedAt: new Date() });
    expect(ok).toBe(false);
    expect(clientMock.createTicket).not.toHaveBeenCalled();
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 9 },
      data: expect.objectContaining({ status: 'done', lastError: expect.stringMatching(/inactive/) }),
    }));

    expect(await mirrorService._enqueue(7, 44700, 'create_ticket')).toBeNull();
    expect(prismaMock.mirrorJob.create).not.toHaveBeenCalled();
    prismaMock.mirrorJob.create.mockResolvedValueOnce({ id: 10 });
    expect(await mirrorService._enqueue(1, 501, 'create_ticket')).toEqual({ id: 10 });
    delete prismaMock.workspace;
    mirrorService._activeCache.clear();
  });
});

describe('mirrorService job processing', () => {
  // 6 Nov 2026: the copy replies from its group's FreshService support address (an Accounts
  // Receivable copy must not answer customers as Accounts Payable, the workspace default).
  test('create_ticket names the support address mapped to the ticket group; none mapped → left out', async () => {
    settingsMock.get.mockImplementation(async (key) => (key === 'fs_email_config_by_group_ws1' ? JSON.stringify({ 1000210021: 1000018224 }) : null));
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, groupId: 1000210021n });
    clientMock.createTicket.mockResolvedValue({ id: 90002, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90002 });
    await mirrorService._processJob({ id: 2, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket).toHaveBeenCalledWith(expect.objectContaining({ group_id: 1000210021, email_config_id: 1000018224 }));

    clientMock.createTicket.mockClear();
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, groupId: 1000209106n });
    await mirrorService._processJob({ id: 3, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket.mock.calls[0][0].email_config_id).toBeUndefined();
    settingsMock.get.mockResolvedValue(null);
  });

  test('a support address FreshService refuses never costs the copy: created again with the default', async () => {
    settingsMock.get.mockImplementation(async (key) => (key === 'fs_email_config_by_group_ws1' ? JSON.stringify({ 1000210021: 999 }) : null));
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, groupId: 1000210021n });
    const refusal = Object.assign(new Error('Validation failed (email_config_id: is invalid)'), { freshserviceStatus: 400, freshserviceDetail: { errors: [{ field: 'email_config_id', message: 'is invalid' }] } });
    clientMock.createTicket.mockReset();
    clientMock.createTicket.mockRejectedValueOnce(refusal).mockResolvedValueOnce({ id: 90003, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90003 });
    const ok = await mirrorService._processJob({ id: 4, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(ok).toBe(true);
    expect(clientMock.createTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.createTicket.mock.calls[0][0].email_config_id).toBe(999);
    expect(clientMock.createTicket.mock.calls[1][0].email_config_id).toBeUndefined();
    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringMatching(/refused support address 999/));
    settingsMock.get.mockResolvedValue(null);
  });

  test('create_ticket pushes the full snapshot, saves the FS id, backfills the requester', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket });
    clientMock.createTicket.mockResolvedValue({ id: 90001, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });

    const ok = await mirrorService._processJob({ id: 1, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });

    expect(ok).toBe(true);
    // Create WITHOUT the TP category custom fields — FreshService rejects those
    // lookup fields on create; they're set via a follow-up update below.
    expect(clientMock.createTicket).toHaveBeenCalledWith(expect.objectContaining({
      email: 'rita@example.com',
      subject: 'Projector flickers',
      status: 2,
      priority: 3,
      workspace_id: 10,
    }));
    expect(clientMock.createTicket).toHaveBeenCalledWith(expect.not.objectContaining({
      custom_fields: expect.anything(),
    }));
    // The follow-up update carries the RESOLVED custom-object record ids, not names.
    expect(clientMock.updateTicket).toHaveBeenCalledWith(90001, {
      custom_fields: {
        lf_ticket_pulse_category: 6001,
        lf_ticket_pulse_subcategory: 6002,
      },
    });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 501 },
      data: expect.objectContaining({
        freshserviceTicketId: BigInt(90001),
        mirrorState: 'mirrored',
      }),
    }));
    expect(prismaMock.requester.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 40 },
      data: { freshserviceId: BigInt(555001) },
    }));
    // Intro note marks the FS copy as a mirror
    expect(clientMock.addNote).toHaveBeenCalledWith(90001, expect.stringContaining('TP-1042'), { isPrivate: true });
  });

  test('update_fields before the FS copy exists fails and reschedules (ordering preserved)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: null });

    const ok = await mirrorService._processJob({ id: 2, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 });

    expect(ok).toBe(false);
    expect(clientMock.updateTicket).not.toHaveBeenCalled();
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', attempts: 1 }),
    }));
  });

  test('update_fields maps status labels to FS codes and clears responder when unassigned', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Resolved', assignedTech: null,
    });
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });

    const ok = await mirrorService._processJob({ id: 3, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 });

    expect(ok).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledWith(90001, expect.objectContaining({
      status: 4,
      responder_id: null,
    }));
  });

  test('update_fields omits due_by on statuses without an SLA timer (Pending/Resolved/Closed)', async () => {
    // TP-1504, 14 Sep: FS rejected the whole field sync — "due_by: It cannot
    // be set, when the status of the ticket doesn't have sla timer on" — so
    // the Pending status never reached the FreshService copy.
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Pending', dueBy: new Date('2026-09-14T20:05:45Z'), assignedTech: null,
    });
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });
    expect(await mirrorService._processJob({ id: 30, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    const sent = clientMock.updateTicket.mock.calls[0][1];
    expect(sent.status).toBe(3);
    expect(sent.due_by).toBeUndefined();
  });

  test('update_fields sends the group\'s support address, and a refusal re-sends the sync without it (6 Nov 2026)', async () => {
    settingsMock.get.mockImplementation(async (key) => (key === 'fs_email_config_by_group_ws1' ? JSON.stringify({ 1000210021: 1000018224 }) : null));
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', assignedTech: null, groupId: 1000210021n });
    const refusal = Object.assign(new Error('Validation failed (email_config_id: unexpected_field)'), { freshserviceDetail: { errors: [{ field: 'email_config_id', code: 'invalid_field' }] } });
    clientMock.updateTicket.mockReset();
    clientMock.updateTicket.mockRejectedValueOnce(refusal).mockResolvedValueOnce({ id: 90001 });
    expect(await mirrorService._processJob({ id: 32, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket.mock.calls[0][1].email_config_id).toBe(1000018224);
    expect(clientMock.updateTicket.mock.calls[1][1].email_config_id).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1].group_id).toBe(1000210021);
    settingsMock.get.mockResolvedValue(null);
  });

  test('update_fields: a copy FreshService now wants a department for gets one and the sync is re-sent (7 Oct 2026, job 3434)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', assignedTech: null,
    });
    const rejection = Object.assign(new Error('Validation failed (department_id: The value provided is of type Null.It should be of type Positive Integer)'), {
      freshserviceDetail: { description: 'Validation failed', errors: [{ field: 'department_id', message: 'The value provided is of type Null' }] },
    });
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValueOnce({ id: 90001 });
    const spy = jest.spyOn(mirrorService, 'resolveDepartmentId').mockResolvedValue(42);
    expect(await mirrorService._processJob({ id: 31, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.updateTicket.mock.calls[0][1].department_id).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1]).toEqual(expect.objectContaining({ department_id: 42 }));
    spy.mockRestore();
  });

  test('update_fields keeps due_by while Open, and retries without it if FS still objects', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', dueBy: new Date('2026-09-14T20:05:45Z'), assignedTech: null,
    });
    const rejection = Object.assign(new Error("Validation failed (due_by: It cannot be set, when the status of the ticket doesn't have sla timer on)"), {
      freshserviceDetail: { description: 'Validation failed', errors: [{ field: 'due_by', message: 'It cannot be set' }] },
    });
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValueOnce({ id: 90001 });
    expect(await mirrorService._processJob({ id: 31, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket.mock.calls[0][1].due_by).toBe('2026-09-14T20:05:45.000Z');
    expect(clientMock.updateTicket.mock.calls[1][1].due_by).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1].status).toBe(2);
  });

  test('public replies mirror as PUBLIC notes (no requester email), internal notes as private', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001) });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9001, isPrivate: false, actorName: 'Cora', bodyHtml: '<p>on it</p>', mirrorState: 'pending',
    });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});

    await mirrorService._processJob({ id: 4, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9001, attempts: 0 });
    expect(clientMock.addNote).toHaveBeenCalledWith(90001, expect.stringContaining('on it'), { isPrivate: false, attachments: [] });

    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9002, isPrivate: true, actorName: 'Cora', bodyText: 'internal', mirrorState: 'pending',
    });
    await mirrorService._processJob({ id: 5, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9002, attempts: 0 });
    expect(clientMock.addNote).toHaveBeenLastCalledWith(90001, expect.stringContaining('internal'), { isPrivate: true, attachments: [] });
  });

  // QA 11-16: a message can carry 20 files; what does not fit one FreshService request is named, not fatal.
  test('files beyond 15 MB in all are left off the FreshService copy and named in it', async () => {
    const { default: attachmentServiceMock } = await import('../src/services/attachmentService.js');
    attachmentServiceMock.buffersForThreadEntry.mockResolvedValueOnce([
      { filename: 'a.pdf', buffer: Buffer.alloc(8 * 1024 * 1024), contentType: 'application/pdf' },
      { filename: 'b <big>.mov', buffer: Buffer.alloc(9 * 1024 * 1024), contentType: 'video/quicktime' },
      { filename: 'c.png', buffer: Buffer.alloc(1024), contentType: 'image/png' },
    ]);
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001) });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9010, isPrivate: false, actorName: 'Cora', bodyHtml: '<p>see files</p>', mirrorState: 'pending',
    });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});
    await mirrorService._processJob({ id: 6, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9010, attempts: 0 });
    const [, body, opts] = clientMock.addNote.mock.calls.at(-1);
    expect(opts.attachments.map((a) => a.filename)).toEqual(['a.pdf', 'c.png']);
    expect(body).toContain('Not copied (too large for FreshService): b &lt;big&gt;.mov. Open them in Ticket Pulse.');
  });

  // FR 08-07 #8 — edited notes re-push onto their mirrored FS conversation.
  test('thread_entry_update re-pushes the edited body with the mirror prefix onto the FS conversation', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001) });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9002, isPrivate: true, actorName: 'Cora', bodyHtml: '<p>edited body</p>',
      externalEntryId: 'mirror-777', mirrorState: 'mirrored',
    });
    clientMock.updateConversation.mockResolvedValue({ conversation: { id: 777 } });

    const ok = await mirrorService._processJob({ id: 20, ticketId: 501, workspaceId: 1, kind: 'thread_entry_update', threadEntryId: 9002, attempts: 0 });

    expect(ok).toBe(true);
    expect(clientMock.updateConversation).toHaveBeenCalledWith(777, {
      body: expect.stringMatching(/<b>Cora<\/b>[\s\S]*internal note[\s\S]*\[Ticket Pulse mirror\][\s\S]*<p>edited body<\/p>/),
    });
  });

  test('thread_entry_update on a never-mirrored entry is a clean no-op (local edit only)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001) });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9003, isPrivate: true, actorName: 'Cora', bodyHtml: '<p>pending</p>',
      externalEntryId: null, mirrorState: 'pending',
    });

    const ok = await mirrorService._processJob({ id: 21, ticketId: 501, workspaceId: 1, kind: 'thread_entry_update', threadEntryId: 9003, attempts: 0 });

    expect(ok).toBe(true);
    expect(clientMock.updateConversation).not.toHaveBeenCalled();
  });

  test('enqueueThreadEntryUpdate creates a thread_entry_update outbox job', async () => {
    prismaMock.mirrorJob.create.mockResolvedValue({ id: 22 });
    await mirrorService.enqueueThreadEntryUpdate(1, 501, 9002);
    expect(prismaMock.mirrorJob.create).toHaveBeenCalledWith({
      data: { workspaceId: 1, ticketId: 501, kind: 'thread_entry_update', threadEntryId: 9002, payload: null },
    });
  });

  test('dead-letters after max attempts and flags the ticket mirrorState=error', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket });
    clientMock.createTicket.mockRejectedValue(new Error('FS is down'));

    const ok = await mirrorService._processJob({ id: 6, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 7 });

    expect(ok).toBe(false);
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'dead' }),
    }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mirrorState: 'error' }),
    }));
  });

  // QA 12-17 Q-B (review round 1): TP takes "ap/invoices@…"; FreshService may refuse it.
  test('FreshService refusing the requester address: no copy, one clear note, no 8 retries', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, requester: { ...baseTicket.requester, email: 'ap/invoices@example.com' } });
    const refusal = Object.assign(new Error('Validation failed'), { freshserviceStatus: 400, freshserviceDetail: { errors: [{ field: 'email', message: "It should be in the 'valid email address' format" }] } });
    clientMock.createTicket.mockReset();
    clientMock.createTicket.mockRejectedValue(refusal);
    const ok = await mirrorService._processJob({ id: 61, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(ok).toBe(false);
    expect(clientMock.createTicket).toHaveBeenCalledTimes(1);
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'dead' }) }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mirrorError: expect.stringMatching(/No FreshService copy: FreshService refused the requester address ap\/invoices@example\.com/) }),
    }));
  });

  // Watch 18 Dec 2026: jobs queued after a refused create waited forever and
  // overwrote the ticket's "No FreshService copy" note with "Awaiting …".
  test.each(['update_fields', 'attachment'])('a %s job after a refused create stops at once and keeps the clear note', async (kind) => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: null });
    const note = 'No FreshService copy: FreshService refused the requester address ap/invoices@example.com (Validation failed). The ticket carries on in Ticket Pulse.';
    prismaMock.mirrorJob.findFirst.mockResolvedValueOnce({ lastError: note });
    prismaMock.mirrorJob.update.mockClear();
    prismaMock.ticket.update.mockClear();
    const ok = await mirrorService._processJob({ id: 63, ticketId: 501, workspaceId: 1, kind, attempts: 0, payload: {} });
    expect(ok).toBe(false);
    expect(prismaMock.mirrorJob.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ticketId: 501, kind: 'create_ticket', status: 'dead' }),
    }));
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'dead', attempts: 1 }) }));
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ mirrorState: 'error', mirrorError: note }) }));
  });

  test('a field sync before the create has run still waits and retries (no refused create)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: null });
    prismaMock.mirrorJob.findFirst.mockResolvedValueOnce(null);
    prismaMock.mirrorJob.update.mockClear();
    const ok = await mirrorService._processJob({ id: 64, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0, payload: {} });
    expect(ok).toBe(false);
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', lastError: 'Awaiting FreshService copy (create_ticket has not completed)' }),
    }));
  });

  test('FreshService refusing an "Also for" address on create: the copy is made without the Cc list', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, ccEmails: ['r&d@example.com'] });
    const refusal = Object.assign(new Error('Validation failed'), { freshserviceDetail: { errors: [{ field: 'cc_emails', message: 'is invalid' }] } });
    clientMock.createTicket.mockReset();
    clientMock.createTicket.mockRejectedValueOnce(refusal).mockResolvedValueOnce({ id: 90007, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90007 });
    const ok = await mirrorService._processJob({ id: 62, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(ok).toBe(true);
    expect(clientMock.createTicket.mock.calls[0][0].cc_emails).toEqual(['r&d@example.com']);
    expect(clientMock.createTicket.mock.calls[1][0].cc_emails).toBeUndefined();
    // ...and the ticket says so, not only the log (review round 2)
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ mirrorState: 'mirrored', mirrorError: expect.stringContaining("FreshService refused these addresses in the copy's Cc: r&d@example.com") }),
    }));
  });

  test('a job whose claim is lost (another drain took it) is skipped without executing', async () => {
    prismaMock.mirrorJob.updateMany.mockResolvedValue({ count: 0 }); // competing drain claimed first
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket });

    const ok = await mirrorService._processJob({ id: 7, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });

    expect(ok).toBe(false);
    expect(clientMock.createTicket).not.toHaveBeenCalled(); // no duplicate FS ticket
    expect(prismaMock.mirrorJob.update).not.toHaveBeenCalled(); // job left to its owner
  });

  test('drain keeps per-ticket ordering: a failed job blocks later jobs for that ticket only', async () => {
    prismaMock.mirrorJob.findMany.mockResolvedValue([
      { id: 10, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 }, // fails (no FS id)
      { id: 11, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 1, attempts: 0 }, // must be skipped
      { id: 12, ticketId: 502, workspaceId: 1, kind: 'update_fields', attempts: 0 }, // other ticket proceeds
    ]);
    prismaMock.ticket.findUnique
      .mockResolvedValueOnce({ ...baseTicket, id: 501, freshserviceTicketId: null })
      .mockResolvedValueOnce({ ...baseTicket, id: 502, freshserviceTicketId: BigInt(90002) });
    clientMock.updateTicket.mockResolvedValue({});

    const result = await mirrorService.drain();

    expect(result.processed).toBe(2); // job 11 skipped
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(1);
    expect(clientMock.updateTicket).toHaveBeenCalledWith(90002, expect.any(Object));
  });

  test('enqueueFieldSync dedupes pending jobs per ticket', async () => {
    prismaMock.mirrorJob.findFirst.mockResolvedValue({ id: 99 });
    const job = await mirrorService.enqueueFieldSync(1, 501);
    expect(job).toEqual({ id: 99 });
    expect(prismaMock.mirrorJob.create).not.toHaveBeenCalled();
  });
});

describe('mirrorService.reconcile', () => {
  test('imports FS-side conversation entries, skips mirror-authored notes, flags drift', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([{
      ...baseTicket,
      freshserviceTicketId: BigInt(90001),
      status: 'Open',
      assignedTech: null,
    }]);
    clientMock.fetchTicketSafe.mockResolvedValue({ id: 90001, status: 4, responder_id: 12345 });
    clientMock.fetchTicketConversations.mockResolvedValue([
      { id: 1, body: '<p><b>[Ticket Pulse mirror]</b> intro</p>', body_text: '[Ticket Pulse mirror] intro', private: true },
      { id: 2, body: '<p>Requester replied in FS during the outage</p>', body_text: 'Requester replied in FS during the outage', incoming: true, private: false, from_email: 'rita@example.com', created_at: '2026-07-01T10:00:00Z' },
    ]);
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    prismaMock.ticketThreadEntry.create.mockResolvedValue({ id: 1 });

    const result = await mirrorService.reconcile(1);

    expect(result.imported).toBe(1); // mirror-marker entry skipped
    // The imported requester reply fires the workflow event with a stable
    // per-conversation stamp (QA 07-06 #4).
    await new Promise((r) => setTimeout(r, 10)); // emit rides a dynamic import
    expect(emitTicketEventMock).toHaveBeenCalledWith('ticket.reply_received', 501, expect.objectContaining({
      dedupeStamp: 'fs-conversation:2',
      source: 'freshservice_reconciliation',
    }));
    expect(result.conflicts).toBe(1); // status + assignee drift on the FS copy
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        externalEntryId: 'fs-conversation:2',
        source: 'freshservice_reconciliation',
        incoming: true,
        authorType: 'requester',
      }),
    }));
  });
});

describe('mirrorService.reconcile — an EDITED FreshService note is re-imported (TP-1504, 14 Sep)', () => {
  test('body changed and FS updated_at newer → the held entry is updated in place, history kept', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([{ ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', assignedTech: null }]);
    clientMock.fetchTicketSafe.mockResolvedValue({ id: 90001, status: 2, responder_id: null });
    clientMock.fetchTicketConversations.mockResolvedValue([
      { id: 7, body: '<div>Isolated the laptop.<img src="https://attachment.freshservice.com/inline/attachment?token=b"><img src="https://attachment.freshservice.com/inline/attachment?token=c"></div>', body_text: 'Isolated the laptop.', private: true, user_id: 1001896785, created_at: '2026-09-14T16:21:38Z', updated_at: '2026-09-14T16:36:01Z' },
    ]);
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
      id: 3179552,
      bodyHtml: '<div><img src="https://attachment.freshservice.com/inline/attachment?token=a"></div>',
      bodyText: '',
      rawPayload: { fsUpdatedAt: '2026-09-14T16:21:38Z' },
    });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});

    const result = await mirrorService.reconcile(1);

    expect(result.imported).toBe(1);
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 3179552 },
      data: expect.objectContaining({
        bodyHtml: expect.stringContaining('token=c'),
        bodyText: 'Isolated the laptop.',
        rawPayload: expect.objectContaining({
          fsUpdatedAt: '2026-09-14T16:36:01Z',
          editedInFreshService: true,
          editHistory: [expect.objectContaining({ previousBodyHtml: expect.stringContaining('token=a') })],
        }),
      }),
    }));
  });

  test('unchanged note (same body) is left alone', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([{ ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', assignedTech: null }]);
    clientMock.fetchTicketSafe.mockResolvedValue({ id: 90001, status: 2, responder_id: null });
    clientMock.fetchTicketConversations.mockResolvedValue([
      { id: 8, body: '<p>same</p>', body_text: 'same', private: true, created_at: '2026-09-14T16:21:38Z', updated_at: '2026-09-14T16:40:00Z' },
    ]);
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ id: 1, bodyHtml: '<p>same</p>', bodyText: 'same', rawPayload: null });

    const result = await mirrorService.reconcile(1);
    expect(result.imported).toBe(0);
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
  });

  // Review of #813: our older copy may still hold codes (never backfilled in the sandboxes);
  // compared decoded, it is not "edited in FreshService" just for that.
  test('an older entry still holding &quot; codes is the same note, not an edit', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([{ ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Open', assignedTech: null }]);
    clientMock.fetchTicketSafe.mockResolvedValue({ id: 90001, status: 2, responder_id: null });
    clientMock.fetchTicketConversations.mockResolvedValue([
      { id: 9, body: '<p>Claim "acct"</p>', body_text: 'Claim &quot;acct&quot;', private: true, created_at: '2026-09-14T16:21:38Z', updated_at: '2026-09-14T16:40:00Z' },
    ]);
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ id: 2, bodyHtml: '<p>Claim "acct"</p>', bodyText: 'Claim &quot;acct&quot;', rawPayload: null });

    const result = await mirrorService.reconcile(1);
    expect(result.imported).toBe(0);
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
  });
});

// Phase 8c: TP custom labels reach FreshService through their BASE status.
describe('mirrorService._fsStatusCode (base-mapped FS codes)', () => {
  const registryRows = [
    { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
    { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
    { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
    { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    { id: 5, workspaceId: 1, name: 'Needs Rework', baseStatus: 'Pending', sortOrder: 4, isSystem: false, isActive: true },
  ];

  afterEach(async () => {
    delete prismaMock.ticketStatusDefinition;
    const { invalidateStatusCache } = await import('../src/services/statusService.js');
    invalidateStatusCache();
  });

  test('canonical labels map directly; custom labels map via their registry base', async () => {
    prismaMock.ticketStatusDefinition = { findMany: jest.fn().mockResolvedValue(registryRows) };
    const { invalidateStatusCache } = await import('../src/services/statusService.js');
    invalidateStatusCache();

    expect(await mirrorService._fsStatusCode({ workspaceId: 1, status: 'Open' })).toBe(2);
    expect(await mirrorService._fsStatusCode({ workspaceId: 1, status: 'Closed' })).toBe(5);
    // "Needs Rework" is Pending-base → FS Pending(3).
    expect(await mirrorService._fsStatusCode({ workspaceId: 1, status: 'Needs Rework' })).toBe(3);
  });

  test('unmappable labels return null (callers omit the field — no silent Open)', async () => {
    expect(await mirrorService._fsStatusCode({ workspaceId: 1, status: 'Deleted' })).toBeNull();
    expect(await mirrorService._fsStatusCode({ workspaceId: 1, status: 'Spam' })).toBeNull();
  });
});

// Phase MR5 (QA 08-26 #3): the FS fallback copy carries the "Also for" list.
describe('mirrorService — "Also for" additional requesters → cc_emails (Phase MR5)', () => {
  test('create_ticket sends cc_emails (lowercased, deduped, requester excluded); none → key omitted', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, ccEmails: ['Manager@Example.com', 'assistant@example.com', 'manager@example.com', 'rita@example.com'],
    });
    clientMock.createTicket.mockResolvedValue({ id: 90001, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });

    expect(await mirrorService._processJob({ id: 11, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 })).toBe(true);
    expect(clientMock.createTicket).toHaveBeenCalledWith(expect.objectContaining({
      email: 'rita@example.com',
      cc_emails: ['manager@example.com', 'assistant@example.com'],
    }));

    jest.clearAllMocks();
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, ccEmails: [] });
    clientMock.createTicket.mockResolvedValue({ id: 90002, requester_id: 555001 });
    clientMock.updateTicket.mockResolvedValue({ id: 90002 });
    await mirrorService._processJob({ id: 12, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket).toHaveBeenCalledWith(expect.not.objectContaining({ cc_emails: expect.anything() }));
  });

  test('update_fields propagates the current list to the FS copy', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), ccEmails: ['assistant@example.com'],
    });
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });

    expect(await mirrorService._processJob({ id: 13, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledWith(90001, expect.objectContaining({ cc_emails: ['assistant@example.com'] }));
  });

  test('update_fields: an FS rejection of cc_emails specifically retries once without it (rest of the sync still lands)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), ccEmails: ['assistant@example.com'], status: 'Pending',
    });
    const rejection = new Error('Validation failed');
    rejection.freshserviceDetail = { errors: [{ field: 'cc_emails', message: 'Unexpected/invalid field in request' }] };
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValueOnce({ id: 90001 });

    expect(await mirrorService._processJob({ id: 14, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.updateTicket).toHaveBeenLastCalledWith(90001, expect.objectContaining({ status: 3 }));
    expect(clientMock.updateTicket.mock.calls[1][1].cc_emails).toBeUndefined();
    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('rejected cc_emails'));
  });

  test('update_fields: assignee not in the FS copy\'s group → the rest syncs without the assignee, and the ticket says why', async () => {
    // TP-1674/1678/1679/1680 (25 Sep): Sentinel alerts owned by Anton failed every field sync.
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), status: 'Pending', ccEmails: [],
      assignedTech: { id: 7, name: 'Anton Kuzmychev', freshserviceId: BigInt(5550001) },
    });
    const rejection = new Error("Validation failed (agent_group_id: Assigned agent isn't a member of the group.)");
    rejection.freshserviceDetail = { errors: [{ field: 'agent_group_id', message: "Assigned agent isn't a member of the group." }] };
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValueOnce({ id: 90001 });

    expect(await mirrorService._processJob({ id: 16, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.updateTicket.mock.calls[0][1].responder_id).toBe(5550001);
    expect(clientMock.updateTicket.mock.calls[1][1].responder_id).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1].status).toBe(3);
    const saved = prismaMock.ticket.update.mock.calls.at(-1)[0].data;
    expect(saved.mirrorState).toBe('mirrored');
    expect(saved.mirrorError).toMatch(/Anton Kuzmychev isn't in the FreshService group/);
  });

  test('update_fields: an other-teams assignee refused by the copy\'s group moves the copy to their own group', async () => {
    // TP-1739 (9 Oct): David Zapata, assigned in Ticket Pulse, stayed Susan Xu on the copy.
    const { _resetFsGroupCache } = await import('../src/services/fsHomeGroupService.js');
    _resetFsGroupCache();
    const tech = { id: 14, name: 'David Zapata', freshserviceId: BigInt(5550014), assignableOnly: true };
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, id: 914, freshserviceTicketId: BigInt(90914), status: 'Open', ccEmails: [], groupId: BigInt(111), assignedTech: tech, mirrorError: null,
    });
    clientMock.listGroups = jest.fn().mockResolvedValue([
      { id: 111, name: 'Everyone IT', members: [1, 2, 3] },
      { id: 222, name: 'Coreshack', members: [5550014, 5550015] },
    ]);
    const rejection = new Error("Validation failed (agent_group_id: Assigned agent isn't a member of the group.)");
    rejection.freshserviceDetail = { errors: [{ field: 'agent_group_id', message: "Assigned agent isn't a member of the group." }] };
    clientMock.updateTicket.mockReset();
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValue({ id: 90914 });

    expect(await mirrorService._processJob({ id: 91, ticketId: 914, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.updateTicket.mock.calls[0][1]).toMatchObject({ group_id: 111, responder_id: 5550014 });
    expect(clientMock.updateTicket.mock.calls[1][1]).toMatchObject({ group_id: 222, responder_id: 5550014 });
    const saved = prismaMock.ticket.update.mock.calls.at(-1)[0].data;
    expect(saved.mirrorError).toBeNull();
    // the Ticket Pulse ticket keeps its own group
    expect(saved.groupId).toBeUndefined();

    // Next sync goes straight to the remembered group: one call, no refusal.
    clientMock.updateTicket.mockClear();
    expect(await mirrorService._processJob({ id: 92, ticketId: 914, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(1);
    expect(clientMock.updateTicket.mock.calls[0][1]).toMatchObject({ group_id: 222, responder_id: 5550014 });
  });

  test('update_fields: an IT assignee refused by the copy\'s group never has the group changed', async () => {
    const { _resetFsGroupCache } = await import('../src/services/fsHomeGroupService.js');
    _resetFsGroupCache();
    const tech = { id: 15, name: 'It Person', freshserviceId: BigInt(5550020), assignableOnly: false };
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, id: 915, freshserviceTicketId: BigInt(90915), status: 'Open', ccEmails: [], assignedTech: tech, mirrorError: null,
    });
    clientMock.listGroups = jest.fn().mockResolvedValue([{ id: 333, name: 'Other', members: [5550020] }]);
    const rejection = new Error("Validation failed (agent_group_id: Assigned agent isn't a member of the group.)");
    rejection.freshserviceDetail = { errors: [{ field: 'agent_group_id', message: "Assigned agent isn't a member of the group." }] };
    clientMock.updateTicket.mockReset();
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValue({ id: 90915 });

    expect(await mirrorService._processJob({ id: 93, ticketId: 915, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
    expect(clientMock.listGroups).not.toHaveBeenCalled();
    expect(clientMock.updateTicket.mock.calls[1][1].responder_id).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1].group_id).toBeUndefined();
    expect(prismaMock.ticket.update.mock.calls.at(-1)[0].data.mirrorError).toMatch(/It Person isn't in the FreshService group/);
  });

  test('update_fields: a refused assignee is not re-asked on every sync, only after 6 h', async () => {
    // 26 Sep: 19 refused round trips an hour on four Sentinel tickets after the first fix.
    const { groupRefusalNote } = await import('../src/services/mirrorService.js');
    const tech = { id: 77, name: 'Refused Person', freshserviceId: BigInt(5550077) };
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, id: 777, freshserviceTicketId: BigInt(90077), status: 'Open', ccEmails: [], assignedTech: tech, mirrorError: null,
    });
    const rejection = new Error("Validation failed (agent_group_id: Assigned agent isn't a member of the group.)");
    rejection.freshserviceDetail = { errors: [{ field: 'agent_group_id', message: "Assigned agent isn't a member of the group." }] };
    clientMock.updateTicket.mockReset();
    clientMock.updateTicket.mockRejectedValueOnce(rejection).mockResolvedValue({ id: 90077 });
    const t0 = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      expect(await mirrorService._processJob({ id: 71, ticketId: 777, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
      expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);

      // Next sync: the ticket now carries the note → one call, no assignee.
      prismaMock.ticket.findUnique.mockResolvedValue({
        ...baseTicket, id: 777, freshserviceTicketId: BigInt(90077), status: 'Open', ccEmails: [], assignedTech: tech, mirrorError: groupRefusalNote(tech.name),
      });
      clientMock.updateTicket.mockClear();
      now.mockReturnValue(t0 + 60 * 60 * 1000);
      expect(await mirrorService._processJob({ id: 72, ticketId: 777, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
      expect(clientMock.updateTicket).toHaveBeenCalledTimes(1);
      expect(clientMock.updateTicket.mock.calls[0][1].responder_id).toBeUndefined();
      expect(prismaMock.ticket.update.mock.calls.at(-1)[0].data.mirrorError).toBe(groupRefusalNote(tech.name));

      // After 6 h it asks again (the person may have been added to the group).
      clientMock.updateTicket.mockClear();
      now.mockReturnValue(t0 + 7 * 60 * 60 * 1000);
      expect(await mirrorService._processJob({ id: 73, ticketId: 777, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(true);
      expect(clientMock.updateTicket.mock.calls[0][1].responder_id).toBe(5550077);
      expect(prismaMock.ticket.update.mock.calls.at(-1)[0].data.mirrorError).toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  test('update_fields: any OTHER FS error still fails the job (no blind retry)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      ...baseTicket, freshserviceTicketId: BigInt(90001), ccEmails: ['assistant@example.com'],
    });
    clientMock.updateTicket.mockRejectedValue(new Error('FS is down'));
    expect(await mirrorService._processJob({ id: 15, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 })).toBe(false);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(1);
  });
});

// IT intake plan (12 Oct 2026): the copy of a ticket that arrived on the team's front-door mailbox.
describe('the FreshService copy of front-door mail', () => {
  const { findInFlightCopy, _resetMirrorInFlight } = mirrorInFlight;
  beforeEach(() => {
    _resetMirrorInFlight();
    prismaMock.ticket.update.mockResolvedValue({});
    prismaMock.requester.update.mockResolvedValue({});
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });
    clientMock.addNote.mockResolvedValue({ conversation: { id: 1 } });
  });
  afterEach(() => { delete prismaMock.mailboxConnection; });

  test('every copy is tagged; only mail that came in on a helpdesk mailbox is copied as Email', async () => {
    prismaMock.mailboxConnection = { findFirst: jest.fn().mockResolvedValue({ id: 7 }) };
    clientMock.createTicket.mockResolvedValue({ id: 90001, requester_id: 555001 });
    // An agent-created ticket (source 103) stays Portal even where a helpdesk mailbox exists.
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 1900, source: 103 });
    await mirrorService._processJob({ id: 1, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket).toHaveBeenLastCalledWith(expect.objectContaining({ source: 2, tags: ['tp-copy', 'tp-1900'] }));
    // Mail on the front door: Email, so FreshService's "source is Email" branch runs.
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 1901, source: 1 });
    await mirrorService._processJob({ id: 2, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket).toHaveBeenLastCalledWith(expect.objectContaining({ source: 1, tags: ['tp-copy', 'tp-1901'] }));
    expect(prismaMock.mailboxConnection.findFirst.mock.calls[0][0].where).toMatchObject({ workspaceId: 1, intakeProfile: 'helpdesk', isEnabled: true });
    // Mail in a workspace with no helpdesk mailbox stays Portal, as before.
    prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
    await mirrorService._processJob({ id: 3, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(clientMock.createTicket).toHaveBeenLastCalledWith(expect.objectContaining({ source: 2 }));
  });

  test('while FreshService is creating the copy, the ingest can tell it is ours; a failed create leaves no mark', async () => {
    let during = null;
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 1902 });
    clientMock.createTicket.mockImplementation(async () => {
      during = findInFlightCopy({ workspaceId: 1, subject: 'Projector flickers', email: 'RITA@example.com' });
      return { id: 90002, requester_id: 555001 };
    });
    await mirrorService._processJob({ id: 4, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(during).toBe(501);
    // Still known for late callbacks after the number is saved.
    expect(findInFlightCopy({ workspaceId: 1, subject: ' projector  flickers ' })).toBe(501);
    expect(findInFlightCopy({ workspaceId: 2, subject: 'Projector flickers' })).toBeNull();
    expect(findInFlightCopy({ workspaceId: 1, subject: 'Projector flickers', email: 'someone.else@example.com' })).toBeNull();

    _resetMirrorInFlight();
    clientMock.createTicket.mockRejectedValue(new Error('FS is down'));
    await mirrorService._processJob({ id: 5, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
    expect(findInFlightCopy({ workspaceId: 1, subject: 'Projector flickers' })).toBeNull();
  });

  test("the requester's e-mailed answer is written as an incoming message from them, not as a reply we sent", async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), requester: { id: 40, email: 'rita@example.com', freshserviceId: BigInt(555001) } });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({ id: 9003, isPrivate: false, incoming: true, actorName: 'Rita Requester', bodyHtml: '<p>still broken</p>', mirrorState: 'pending' });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});
    await mirrorService._processJob({ id: 6, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9003, attempts: 0 });
    const [, body, opts] = clientMock.addNote.mock.calls[0];
    expect(opts).toEqual({ isPrivate: false, attachments: [], incoming: true, userId: 555001 });
    expect(body).toContain('<b>Rita Requester</b>');
    expect(body).toContain('reply received by e-mail');
    expect(body).not.toContain('already e-mailed to the requester');
  });

  test('answers typed inside the quote reach the copy as the same pairs, never the whole e-mail (20 Nov 2026)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), requester: { id: 40, email: 'rita@example.com', freshserviceId: BigInt(555001) } });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({
      id: 9007, isPrivate: false, incoming: true, actorName: 'Rita Requester', bodyHtml: '<p>Please see below.</p>', mirrorState: 'pending',
      rawPayload: { hasOriginalEmail: true, inlineAnswers: [{ context: 'Should all three folders go?', answer: 'All three', highlighted: true }] },
    });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});
    await mirrorService._processJob({ id: 10, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9007, attempts: 0 });
    const [, body] = clientMock.addNote.mock.calls[0];
    expect(body).toContain('<p>Please see below.</p><p><b>Answered inline</b></p><p><b>Should all three folders go?</b><br>All three</p>');
    expect(body).not.toContain('hasOriginalEmail');
  });

  test('QA 11-09 #3: a reply that keeps its closed ticket closed is written to FreshService as a note, not an incoming reply', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), requester: { id: 40, email: 'rita@example.com', freshserviceId: BigInt(555001) } });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({ id: 9005, isPrivate: false, incoming: true, actorName: 'Pat Manager', bodyHtml: '<p>thanks, noted</p>', mirrorState: 'pending', rawPayload: { keepClosed: true } });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});
    await mirrorService._processJob({ id: 7, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9005, attempts: 0 });
    const [, , opts] = clientMock.addNote.mock.calls[0];
    expect(opts.incoming).toBeUndefined();
    expect(opts.userId).toBeUndefined();
    expect(opts.isPrivate).toBe(false);
  });

  // The four Coreshack people work IT tickets in FreshService only; FreshService used to tell them itself.
  test('an assignee who works in FreshService only is notified by FreshService when the requester answers', async () => {
    prismaMock.technician = { findUnique: jest.fn().mockResolvedValue({ email: 'RLaird@example.com', assignableOnly: true }) };
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), assignedTechId: 48 });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({ id: 9004, isPrivate: false, incoming: true, actorName: 'Rita Requester', bodyHtml: '<p>any news?</p>', mirrorState: 'pending' });
    prismaMock.ticketThreadEntry.update.mockResolvedValue({});
    await mirrorService._processJob({ id: 7, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9004, attempts: 0 });
    expect(clientMock.addNote.mock.calls[0][2]).toMatchObject({ incoming: true, notifyEmails: ['rlaird@example.com'] });
    // Someone who uses Ticket Pulse gets Ticket Pulse's own e-mail, not a FreshService one.
    clientMock.addNote.mockClear();
    prismaMock.technician.findUnique.mockResolvedValue({ email: 'cora@example.com', assignableOnly: false });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({ id: 9005, isPrivate: false, incoming: true, actorName: 'Rita Requester', bodyHtml: '<p>again</p>', mirrorState: 'pending' });
    await mirrorService._processJob({ id: 8, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9005, attempts: 0 });
    expect(clientMock.addNote.mock.calls[0][2].notifyEmails).toBeUndefined();
    // A reply WE sent never notifies anyone through FreshService.
    clientMock.addNote.mockClear();
    prismaMock.technician.findUnique.mockResolvedValue({ email: 'rlaird@example.com', assignableOnly: true });
    prismaMock.ticketThreadEntry.findUnique.mockResolvedValue({ id: 9006, isPrivate: false, incoming: false, actorName: 'Cora', bodyHtml: '<p>on it</p>', mirrorState: 'pending' });
    await mirrorService._processJob({ id: 9, ticketId: 501, workspaceId: 1, kind: 'thread_entry', threadEntryId: 9006, attempts: 0 });
    expect(clientMock.addNote.mock.calls[0][2].notifyEmails).toBeUndefined();
    delete prismaMock.technician;
  });
});

// QA 11-24 item 10: the copy's source follows the Ticket Pulse source.
describe('the FreshService copy\'s source', () => {
  beforeEach(() => {
    mirrorInFlight._resetMirrorInFlight();
    jest.clearAllMocks();
    prismaMock.ticket.update.mockResolvedValue({});
    prismaMock.requester.update.mockResolvedValue({});
    clientMock.updateTicket.mockResolvedValue({ id: 90001 });
    clientMock.addNote.mockResolvedValue({ conversation: { id: 1 } });
    clientMock.createTicket.mockResolvedValue({ id: 90001, requester_id: 555001 });
  });
  afterEach(() => { delete prismaMock.mailboxConnection; });

  test('create: Phone as Phone, Walk-up as Walkup, Teams as Chat', async () => {
    for (const [tp, fs] of [[3, 3], [9, 9], [102, 4], [100, 2]]) {
      prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 2000 + tp, source: tp });
      await mirrorService._processJob({ id: tp, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 });
      expect(clientMock.createTicket).toHaveBeenLastCalledWith(expect.objectContaining({ source: fs }));
    }
  });

  test('create: a source FreshService refuses still makes the copy, as Portal', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 2010, source: 3 });
    const refused = Object.assign(new Error('Validation failed'), { freshserviceDetail: { errors: [{ field: 'source', message: 'It should be one of these values' }] } });
    clientMock.createTicket.mockRejectedValueOnce(refused).mockResolvedValueOnce({ id: 90003, requester_id: 555001 });
    expect(await mirrorService._processJob({ id: 20, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 })).toBe(true);
    expect(clientMock.createTicket.mock.calls.map(([p]) => p.source)).toEqual([3, 2]);
  });

  // Review 11-24: one FreshService error can refuse BOTH the source and the
  // support address; the one retry must repair both, or the copy still fails.
  test('create: one error naming source AND email_config_id → one retry as Portal with the default address', async () => {
    settingsMock.get.mockImplementation(async (key) => (key === 'fs_email_config_by_group_ws1' ? JSON.stringify({ 1000210021: 999 }) : null));
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 2011, source: 3, groupId: 1000210021n });
    const both = Object.assign(new Error('Validation failed'), {
      freshserviceStatus: 400,
      freshserviceDetail: { errors: [
        { field: 'source', message: 'It should be one of these values' },
        { field: 'email_config_id', message: 'is invalid' },
      ] },
    });
    clientMock.createTicket.mockReset();
    clientMock.createTicket.mockRejectedValueOnce(both).mockResolvedValueOnce({ id: 90004, requester_id: 555001 });
    expect(await mirrorService._processJob({ id: 23, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 })).toBe(true);
    expect(clientMock.createTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.createTicket.mock.calls[0][0]).toEqual(expect.objectContaining({ source: 3, email_config_id: 999 }));
    expect(clientMock.createTicket.mock.calls[1][0].source).toBe(2);
    expect(clientMock.createTicket.mock.calls[1][0].email_config_id).toBeUndefined();
    settingsMock.get.mockResolvedValue(null);
  });

  test('create: an error about something else (that happens to say "source") is not retried', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, nativeNumber: 2012, source: 3 });
    clientMock.createTicket.mockReset();
    clientMock.createTicket.mockRejectedValueOnce(new Error('Ticket Pulse is the source of truth; requester is not valid'));
    expect(await mirrorService._processJob({ id: 24, ticketId: 501, workspaceId: 1, kind: 'create_ticket', attempts: 0 })).toBe(false);
    expect(clientMock.createTicket).toHaveBeenCalledTimes(1);
  });

  test('update: one error naming source AND email_config_id → one re-send without both', async () => {
    settingsMock.get.mockImplementation(async (key) => (key === 'fs_email_config_by_group_ws1' ? JSON.stringify({ 1000210021: 999 }) : null));
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), source: 3, groupId: 1000210021n });
    const both = Object.assign(new Error('Validation failed'), { freshserviceDetail: { errors: [{ field: 'source' }, { field: 'email_config_id' }] } });
    clientMock.updateTicket.mockReset();
    clientMock.updateTicket.mockRejectedValueOnce(both).mockResolvedValue({ id: 90001 });
    expect(await mirrorService._processJob({ id: 25, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0, payload: { syncSource: true } })).toBe(true);
    expect(clientMock.updateTicket).toHaveBeenCalledTimes(2);
    expect(clientMock.updateTicket.mock.calls[1][1].source).toBeUndefined();
    expect(clientMock.updateTicket.mock.calls[1][1].email_config_id).toBeUndefined();
    settingsMock.get.mockResolvedValue(null);
  });

  test('the source-error match reads only a complaint about the source field', () => {
    const msg = (message) => isSourceRejection(new Error(message));
    // A source-field complaint, by field list or in words.
    expect(isSourceRejection({ freshserviceDetail: { errors: [{ field: 'source' }] } })).toBe(true);
    expect(msg('Validation failed (source: It should be one of these values)')).toBe(true);
    expect(msg('{"field":"source","message":"is invalid"}')).toBe(true);
    expect(msg('Invalid source')).toBe(true);
    expect(msg('Invalid value for source')).toBe(true);
    expect(msg('source is not allowed')).toBe(true);
    // Any other message that merely contains the word.
    expect(msg('Ticket Pulse is the source of truth; requester is not valid')).toBe(false);
    expect(msg('Resource not found')).toBe(false);
    expect(msg('The source ticket could not be found')).toBe(false);
    expect(msg('Invalid source_id')).toBe(false);
    expect(msg('open-source library error: email_config_id is invalid')).toBe(false);
    expect(isSourceRejection({ freshserviceDetail: { errors: [{ field: 'email_config_id' }] }, message: 'Validation failed' })).toBe(false);
  });

  test('update: the source is sent only when the job says it changed', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: BigInt(90001), source: 3 });
    await mirrorService._processJob({ id: 21, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0 });
    expect(clientMock.updateTicket.mock.calls.at(-1)[1].source).toBeUndefined();
    await mirrorService._processJob({ id: 22, ticketId: 501, workspaceId: 1, kind: 'update_fields', attempts: 0, payload: { syncSource: true } });
    expect(clientMock.updateTicket.mock.calls.at(-1)).toEqual([90001, expect.objectContaining({ source: 3 })]);
  });

  test('enqueueFieldSync marks a source change, on a new job or the pending one', async () => {
    prismaMock.mirrorJob.findFirst.mockResolvedValue(null);
    prismaMock.mirrorJob.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }));
    const created = await mirrorService.enqueueFieldSync(1, 501, { syncSource: true });
    expect(created).toEqual(expect.objectContaining({ kind: 'update_fields', payload: { syncSource: true } }));

    prismaMock.mirrorJob.findFirst.mockResolvedValue({ id: 99, payload: null });
    prismaMock.mirrorJob.update.mockResolvedValue({});
    await mirrorService.enqueueFieldSync(1, 501, { syncSource: true });
    expect(prismaMock.mirrorJob.update).toHaveBeenCalledWith({ where: { id: 99 }, data: { payload: { syncSource: true } } });
  });
});

// QA 10-13 #1 (TP-1885 -> FreshService #246790): the files of the e-mail that opened a ticket never reached the copy.
describe('the files of the opening e-mail on the FreshService copy', () => {
  const mirrored = { ...baseTicket, freshserviceTicketId: 246790n };
  let attachmentService;
  const blobs = new Map();
  beforeEach(async () => {
    ({ default: attachmentService } = await import('../src/services/attachmentService.js'));
    blobs.clear();
    attachmentService._container = () => ({
      getBlockBlobClient: (name) => ({
        downloadToBuffer: async () => { if (!blobs.has(name)) throw new Error('BlobNotFound'); return blobs.get(name); },
      }),
    });
    prismaMock.ticketAttachment = { findMany: jest.fn(), findFirst: jest.fn() };
    prismaMock.ticket.findUnique.mockResolvedValue({ ...mirrored });
    prismaMock.mirrorJob.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }));
  });
  afterEach(() => { delete prismaMock.ticketAttachment; });

  test('enqueueAttachments writes ONE job for all the files, and none for an empty list', async () => {
    await mirrorService.enqueueAttachments(1, 501, [70933, 70934, 70933, 'x']);
    expect(prismaMock.mirrorJob.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.mirrorJob.create.mock.calls[0][0].data).toMatchObject({ kind: 'attachment', ticketId: 501, payload: { attachmentIds: [70933, 70934] } });
    prismaMock.mirrorJob.create.mockClear();
    expect(await mirrorService.enqueueAttachments(1, 501, [])).toBeNull();
    expect(prismaMock.mirrorJob.create).not.toHaveBeenCalled();
  });

  test('one private note carries every file and says where the description refers to them', async () => {
    blobs.set('b/logo', Buffer.alloc(39593, 1));
    blobs.set('b/shot', Buffer.alloc(2941575, 2));
    prismaMock.ticketAttachment.findMany.mockResolvedValue([
      { id: 70933, ticketId: 501, fileName: 'picture-2-9jDAAA-image.png', contentType: 'image/png', sizeBytes: 39593, blobName: 'b/logo' },
      { id: 70934, ticketId: 501, fileName: 'picture-1-9jDAAA-image.png', contentType: 'image/png', sizeBytes: 2941575, blobName: 'b/shot' },
    ]);
    const ok = await mirrorService._processJob({ id: 7, ticketId: 501, workspaceId: 1, kind: 'attachment', attempts: 0, payload: { attachmentIds: [70933, 70934] } });
    expect(ok).toBe(true);
    expect(clientMock.addNote).toHaveBeenCalledTimes(1);
    const [fsId, body, opts] = clientMock.addNote.mock.calls[0];
    expect(fsId).toBe(246790);
    expect(body).toContain('picture-2-9jDAAA-image.png, picture-1-9jDAAA-image.png');
    expect(body).toContain('FreshService cannot show it inside the description');
    expect(opts.isPrivate).toBe(true);
    expect(opts.attachments.map((f) => f.filename)).toEqual(['picture-2-9jDAAA-image.png', 'picture-1-9jDAAA-image.png']);
    expect(prismaMock.ticketAttachment.findMany.mock.calls[0][0].where).toMatchObject({ ticketId: 501 });
  });

  test('more than FreshService takes in one request goes in several notes; a file too large or missing is named, not fatal', async () => {
    const eight = Buffer.alloc(8 * 1024 * 1024, 1);
    blobs.set('b/a', eight);
    blobs.set('b/b', eight);
    prismaMock.ticketAttachment.findMany.mockResolvedValue([
      { id: 1, ticketId: 501, fileName: 'a.png', contentType: 'image/png', sizeBytes: eight.length, blobName: 'b/a' },
      { id: 2, ticketId: 501, fileName: 'b.png', contentType: 'image/png', sizeBytes: eight.length, blobName: 'b/b' },
      { id: 3, ticketId: 501, fileName: 'huge.mov', contentType: 'video/quicktime', sizeBytes: 40 * 1024 * 1024, blobName: 'b/huge' },
      { id: 4, ticketId: 501, fileName: 'gone.png', contentType: 'image/png', sizeBytes: 10, blobName: 'b/gone' },
    ]);
    expect(await mirrorService._processJob({ id: 8, ticketId: 501, workspaceId: 1, kind: 'attachment', attempts: 0, payload: { attachmentIds: [1, 2, 3, 4] } })).toBe(true);
    expect(clientMock.addNote).toHaveBeenCalledTimes(2);
    expect(clientMock.addNote.mock.calls[0][2].attachments.map((f) => f.filename)).toEqual(['a.png']);
    expect(clientMock.addNote.mock.calls[1][2].attachments.map((f) => f.filename)).toEqual(['b.png']);
    expect(clientMock.addNote.mock.calls[0][1]).toContain('(1 of 2)');
    expect(clientMock.addNote.mock.calls[0][1]).toContain('Not copied');
    expect(clientMock.addNote.mock.calls[0][1]).toContain('huge.mov, gone.png');
  });

  test('before the copy exists the job waits; with every file deleted it finishes quietly', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...baseTicket, freshserviceTicketId: null });
    expect(await mirrorService._processJob({ id: 9, ticketId: 501, workspaceId: 1, kind: 'attachment', attempts: 0, payload: { attachmentIds: [1] } })).toBe(false);
    expect(clientMock.addNote).not.toHaveBeenCalled();
    prismaMock.ticket.findUnique.mockResolvedValue({ ...mirrored });
    prismaMock.ticketAttachment.findMany.mockResolvedValue([]);
    expect(await mirrorService._processJob({ id: 10, ticketId: 501, workspaceId: 1, kind: 'attachment', attempts: 0, payload: { attachmentIds: [1] } })).toBe(true);
    expect(clientMock.addNote).not.toHaveBeenCalled();
  });
});
