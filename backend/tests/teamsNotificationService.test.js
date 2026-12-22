import { jest } from '@jest/globals';

/**
 * Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md): preferences, the
 * never-yourself / mute / digest / away rules, coalescing, cards and card actions.
 */

const prismaMock = {
  notificationWorkspaceSetting: { findUnique: jest.fn(), upsert: jest.fn() },
  notificationPreference: { findUnique: jest.fn(), upsert: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  ticketNotificationMute: { findUnique: jest.fn(), upsert: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
  teamsDelivery: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  teamsConversation: { findUnique: jest.fn(), findFirst: jest.fn(), upsert: jest.fn(), update: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
  technicianLeave: { findMany: jest.fn().mockResolvedValue([]) },
  technicianNotificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  ticketThreadEntry: { findUnique: jest.fn() },
  ticketApproval: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  approvalCategory: { findUnique: jest.fn() },
  ticketAttachment: { findMany: jest.fn().mockResolvedValue([]) },
  workspace: { findUnique: jest.fn().mockResolvedValue({ nativeTicketingEnabled: true }) },
  group: { findFirst: jest.fn() },
  groupMember: { findMany: jest.fn() },
};
const botMock = {
  isTeamsConfigured: jest.fn(() => true),
  teamsConfig: jest.fn(() => ({ appId: 'app', tenantId: 'tenant' })),
  sendToConversation: jest.fn().mockResolvedValue('act-1'),
  cardActivity: jest.fn((card, o) => ({ type: 'message', card, ...o })),
  sendActivityFeed: jest.fn().mockResolvedValue(),
  findUser: jest.fn(),
  installForUser: jest.fn().mockResolvedValue('installed'),
  createPersonalConversation: jest.fn().mockResolvedValue({ conversationId: 'conv-1', serviceUrl: 'https://smba/' }),
  postToWorkflowWebhook: jest.fn().mockResolvedValue(),
  describeError: (e) => e.message,
  updateActivity: jest.fn().mockResolvedValue(),
};
const assignTicket = jest.fn().mockResolvedValue({});
const addPrivateNote = jest.fn().mockResolvedValue({});
const decideInApp = jest.fn().mockResolvedValue({});

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/integrations/teamsBotClient.js', () => ({ default: botMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { assignTicket, addPrivateNote, addReply: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketApprovalService.js', () => ({ default: { decideInApp } }));
const statusNamesForBase = jest.fn();
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase, resolveBaseStatus: jest.fn() } }));

const { default: svc, effectivePrefs, cleanPrefs, eventActor, EVENTS, approvalClosedStage, isOwnAppUrl } = await import('../src/services/teamsNotificationService.js');
const { ticketCard, approvalCard } = await import('../src/services/teamsCards.js');

const ctx = (type, extra = {}, over = {}) => ({
  event: { type, extra },
  workspace: { id: 1, timezone: 'America/Vancouver' },
  ticket: { id: 50, displayRef: '#244001', subject: 'VPN down', priority: 2, descriptionText: 'Cannot connect', status: 'Open', groupId: null, isNoise: false },
  requester: { name: 'Rita' },
  assignedAgent: { id: 7, name: 'Adrian Lo', email: 'adrian@x.io' },
  previousAgent: null,
  ...over,
});
const ADRIAN = { id: 7, name: 'Adrian Lo', email: 'adrian@x.io', timezone: 'America/Vancouver', workStartTime: null, workEndTime: null };

beforeEach(() => {
  jest.useRealTimers();
  svc.pending.clear();
  prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: true, defaults: null });
  prismaMock.notificationPreference.findUnique.mockResolvedValue(null);
  prismaMock.ticketNotificationMute.findUnique.mockResolvedValue(null);
  prismaMock.technician.findFirst.mockResolvedValue(ADRIAN);
  prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'adrian@x.io', conversationId: 'conv-1', serviceUrl: 'https://smba/', aadObjectId: 'aad-7' });
  prismaMock.teamsDelivery.create.mockClear();
  botMock.sendToConversation.mockClear();
});

describe('preferences', () => {
  test('own choice beats the workspace default, which beats the built-in default', () => {
    const p = effectivePrefs({ events: { status_changed: 'teams' }, options: { dailyDigest: true } }, { events: { assigned: 'digest' }, options: { respectAway: false } });
    expect(p.events.assigned).toBe('digest');
    expect(p.events.status_changed).toBe('teams');
    expect(p.events.group_unassigned).toBe('off');
    expect(p.options).toMatchObject({ dailyDigest: true, respectAway: false, urgentBypassesQuiet: true });
  });
  test('cleanPrefs drops unknown keys and bad values', () => {
    expect(cleanPrefs({ events: { assigned: 'teams', bogus: 'teams', reopened: 'loud' }, options: { digestTime: '25:00', groupMinPriority: 9, dailyDigest: true } }))
      .toEqual({ events: { assigned: 'teams' }, options: { groupMinPriority: 4, dailyDigest: true } });
  });
  // QA 10-15 #5: requester Teams chat from the urgency page is a personal opt-in.
  test('requesterTeamsChat is off by default and only the agent can turn it on', () => {
    expect(effectivePrefs(null, null).options.requesterTeamsChat).toBe(false);
    expect(effectivePrefs({ options: { requesterTeamsChat: true } }, null).options.requesterTeamsChat).toBe(false);
    expect(effectivePrefs({ options: {} }, { options: { requesterTeamsChat: true } }).options.requesterTeamsChat).toBe(true);
    expect(cleanPrefs({ options: { requesterTeamsChat: true } }, { personal: true }).options).toEqual({ requesterTeamsChat: true });
    expect(cleanPrefs({ options: { requesterTeamsChat: 'yes' } }, { personal: true }).options).toEqual({});
    expect(cleanPrefs({ options: { requesterTeamsChat: true } }).options).toEqual({});
  });
  test('saving my own choices keeps requesterTeamsChat; workspace defaults never store it', async () => {
    const techSpy = jest.spyOn(svc, '_tech').mockResolvedValue({ ...ADRIAN, workspaceId: 1 });
    const statusSpy = jest.spyOn(svc, 'myStatus').mockResolvedValue({ ok: true });
    prismaMock.notificationPreference.upsert.mockClear();
    await svc.saveMyPrefs('adrian@x.io', 1, { events: {}, options: { requesterTeamsChat: true, respectAway: true } });
    expect(prismaMock.notificationPreference.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ options: { requesterTeamsChat: true, respectAway: true } }),
    }));
    prismaMock.notificationWorkspaceSetting.upsert.mockClear();
    await svc.saveWorkspaceSettings(1, { defaults: { options: { requesterTeamsChat: true, dailyDigest: true } } });
    expect(prismaMock.notificationWorkspaceSetting.upsert.mock.calls[0][0].update.defaults.options).toEqual({ dailyDigest: true });
    techSpy.mockRestore();
    statusSpy.mockRestore();
  });
  test('every event has a label and a group', () => {
    for (const e of EVENTS) expect(e.label && e.group && ['teams', 'digest', 'off'].includes(e.mode)).toBeTruthy();
  });
  test('eventActor reads the actor from any event shape', () => {
    expect(eventActor(ctx('ticket.note_added', { byEmail: 'Adrian@X.io' })).email).toBe('adrian@x.io');
    expect(eventActor(ctx('ticket.status_changed', { actor: { email: 'a@b.c', technicianId: 3 } }))).toEqual({ email: 'a@b.c', technicianId: 3 });
  });
});

describe('rules before a card is sent', () => {
  test('never about your own action', async () => {
    await svc._onTicketEvent(ctx('ticket.note_added', { byEmail: 'adrian@x.io', bodyText: 'mine' }));
    expect(svc.pending.size).toBe(0);
  });
  // QA 11-05b #3 (d): an agent's own Outlook reply — the mailbox ingest puts the
  // agent on the event (byEmail + actorTechnicianId), so they are never pinged
  // about it, even when they wrote from another address of theirs.
  test('never about your own Outlook reply (by e-mail, or by technician id from an alias)', async () => {
    await svc._onTicketEvent(ctx('ticket.public_reply_added', { byEmail: 'adrian@x.io', actorTechnicianId: 7, via: 'outlook', alreadyDelivered: true, bodyText: 'On my way' }));
    await svc._onTicketEvent(ctx('ticket.public_reply_added', { byEmail: 'a.lo@alias.x.io', actorTechnicianId: 7, via: 'outlook', alreadyDelivered: true, bodyText: 'On my way' }));
    expect(svc.pending.size).toBe(0);
    expect(eventActor(ctx('ticket.public_reply_added', { byEmail: 'A.Lo@Alias.x.io', actorTechnicianId: 7 }))).toEqual({ email: 'a.lo@alias.x.io', technicianId: 7 });
    // A teammate's Outlook reply on Adrian's ticket is still a teammate update.
    await svc._onTicketEvent(ctx('ticket.public_reply_added', { byEmail: 'sam@x.io', actorTechnicianId: 9, author: 'Sam', via: 'outlook', alreadyDelivered: true, bodyText: 'Sorted' }));
    expect(svc.pending.size).toBe(1);
    for (const v of svc.pending.values()) clearTimeout(v.timer);
    svc.pending.clear();
  });

  test("someone else's note on my ticket is queued once, then sent as one card", async () => {
    await svc._onTicketEvent(ctx('ticket.note_added', { byEmail: 'sam@x.io', author: 'Sam', bodyText: 'Checked the VPN logs' }));
    await svc._onTicketEvent(ctx('ticket.public_reply_added', { byEmail: 'sam@x.io', author: 'Sam', bodyText: 'Second' }));
    expect(svc.pending.size).toBe(1);
    const key = [...svc.pending.keys()][0];
    clearTimeout(svc.pending.get(key).timer);
    await svc._flush(key);
    expect(botMock.sendToConversation).toHaveBeenCalledTimes(1);
    const card = botMock.cardActivity.mock.calls.at(-1)[0];
    expect(JSON.stringify(card)).toContain('Checked the VPN logs');
    expect(prismaMock.teamsDelivery.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'sent', eventKey: 'teammate_update', ticketId: 50 }) }));
  });
  test('off means nothing, digest is held, mute is recorded as skipped', async () => {
    prismaMock.notificationPreference.findUnique.mockResolvedValueOnce({ events: { requester_replied: 'off' } });
    await svc._onTicketEvent(ctx('ticket.reply_received', {}));
    expect(svc.pending.size).toBe(0);
    expect(prismaMock.teamsDelivery.create).not.toHaveBeenCalled();

    prismaMock.notificationPreference.findUnique.mockResolvedValueOnce({ events: { requester_replied: 'digest' } });
    await svc._onTicketEvent(ctx('ticket.reply_received', {}));
    expect(prismaMock.teamsDelivery.create).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'digest' }) }));

    prismaMock.ticketNotificationMute.findUnique.mockResolvedValueOnce({ until: new Date(Date.now() + 3600e3) });
    await svc._onTicketEvent(ctx('ticket.reply_received', {}));
    expect(prismaMock.teamsDelivery.create).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'skipped', reason: 'muted' }) }));
    expect(svc.pending.size).toBe(0);
  });
  test('on leave = silent, but an SLA breach still comes through', async () => {
    prismaMock.technicianLeave.findMany.mockResolvedValue([{ category: 'OFF', isFullDay: true }]);
    await svc._onTicketEvent(ctx('ticket.reply_received', {}));
    expect(prismaMock.teamsDelivery.create).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ reason: 'on_leave' }) }));
    await svc._onTicketEvent(ctx('ticket.sla_breach', {}));
    expect(svc.pending.size).toBe(1);
    prismaMock.technicianLeave.findMany.mockResolvedValue([]);
    for (const v of svc.pending.values()) clearTimeout(v.timer);
  });
  test('_awayReason: a site visit is not on_leave; physio is (25 Nov 2026)', async () => {
    const tech = { id: 7, timezone: 'America/Vancouver' }; // no hours set: shift check skipped
    prismaMock.technicianLeave.findMany.mockResolvedValueOnce([{ category: 'OTHER', leaveTypeName: 'Site visit', isFullDay: true }]);
    expect(await svc._awayReason(tech, 1)).toBeNull();
    prismaMock.technicianLeave.findMany.mockResolvedValueOnce([{ category: 'OTHER', leaveTypeName: 'Physio', isFullDay: true }]);
    expect(await svc._awayReason(tech, 1)).toBe('on_leave');
  });
  test('_awayReason: every row of the day counts (QA 12-21: a site visit and its Travel window)', async () => {
    const tech = { id: 7, timezone: 'America/Vancouver' };
    prismaMock.technicianLeave.findMany.mockResolvedValueOnce([
      { category: 'OTHER', leaveTypeName: 'Site visit', isFullDay: true },
      { category: 'OTHER', leaveTypeName: 'Travel', isFullDay: false, startMinute: 0, endMinute: 1440 },
    ]);
    expect(await svc._awayReason(tech, 1)).toBe('on_leave');
    prismaMock.technicianLeave.findMany.mockResolvedValueOnce([
      { category: 'OTHER', leaveTypeName: 'Site visit', isFullDay: true },
      { category: 'OTHER', leaveTypeName: 'Travel', isFullDay: false, startMinute: 0, endMinute: 0 },
    ]);
    expect(await svc._awayReason(tech, 1)).toBeNull();
  });
  test('workspace switch off = nothing', async () => {
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: false });
    await svc._onTicketEvent(ctx('ticket.assigned', {}));
    expect(svc.pending.size).toBe(0);
  });
  test('system notes never notify', async () => {
    await svc._onTicketEvent(ctx('ticket.note_added', { systemNote: true, byEmail: 'bot@x.io' }));
    expect(svc.pending.size).toBe(0);
  });
  // 8 Dec 2026: a ticket back from the other team, given back to Adrian, sends
  // him the back-from-team alert — not a second, generic "assigned" card.
  test('the give-back after a return: no generic assigned card for the agent who gets the alert', async () => {
    await svc._onTicketEvent(ctx('ticket.assigned', { handBackAlertTo: 7, suppressRequesterMail: true }));
    expect(svc.pending.size).toBe(0);
    expect(prismaMock.teamsDelivery.create).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'skipped', reason: 'handback_alert', eventKey: 'assigned' }) }));
    // Any other assignment still gets its card.
    await svc._onTicketEvent(ctx('ticket.assigned', {}));
    expect(svc.pending.size).toBe(1);
    for (const v of svc.pending.values()) clearTimeout(v.timer);
    svc.pending.clear();
  });
});

// QA 11-10 #1: a Ticket Pulse-born ticket carries a Ticket Pulse group (internalGroupId),
// often with no FreshService group, so "my groups" found nobody.
describe('new unassigned ticket in my groups (QA 11-10 #1)', () => {
  const PRIYA = { id: 21, name: 'Priya Nair', email: 'priya@x.io', timezone: 'America/Vancouver', workStartTime: null, workEndTime: null };
  const created = (ticketOver = {}) => ctx('ticket.created', {}, {
    assignedAgent: null,
    ticket: { id: 60, displayRef: 'TP-900', subject: 'Invoice coding', priority: 2, status: 'Open', groupId: null, isNoise: false, ...ticketOver },
  });
  beforeEach(() => {
    prismaMock.ticket.findUnique = jest.fn().mockResolvedValue({ internalGroupId: 34 });
    prismaMock.group.findFirst.mockReset();
    prismaMock.groupMember.findMany.mockReset();
    prismaMock.technician.findMany.mockReset();
  });
  afterEach(() => { for (const v of svc.pending.values()) clearTimeout(v.timer); svc.pending.clear(); });

  test('members of the Ticket Pulse group are found when there is no FreshService group', async () => {
    prismaMock.group.findFirst.mockImplementation(async ({ where }) => (where.id === 34 ? { id: 34 } : null));
    prismaMock.groupMember.findMany.mockResolvedValue([{ technicianId: 21 }]);
    prismaMock.technician.findMany.mockResolvedValue([PRIYA]);
    const people = await svc._recipients('group', created(), 1);
    expect(people).toEqual([PRIYA]);
    expect(prismaMock.groupMember.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { groupId: { in: [34] }, workspaceId: 1 } }));
  });

  test('a FreshService group and a Ticket Pulse group both count, each person once', async () => {
    prismaMock.group.findFirst.mockImplementation(async ({ where }) => (where.freshserviceId === 1000555n ? { id: 12 } : (where.id === 34 ? { id: 34 } : null)));
    prismaMock.groupMember.findMany.mockResolvedValue([{ technicianId: 21 }, { technicianId: 21 }, { technicianId: 22 }]);
    prismaMock.technician.findMany.mockResolvedValue([PRIYA]);
    await svc._recipients('group', created({ groupId: '1000555' }), 1);
    expect(prismaMock.groupMember.findMany.mock.calls[0][0].where.groupId).toEqual({ in: [12, 34] });
    expect(prismaMock.technician.findMany.mock.calls[0][0].where.id).toEqual({ in: [21, 22] });
  });

  test('no group at all = nobody (no guessing)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ internalGroupId: null });
    expect(await svc._recipients('group', created(), 1)).toEqual([]);
    expect(prismaMock.groupMember.findMany).not.toHaveBeenCalled();
  });

  test('a workspace priority floor of "Any priority" lets a Medium ticket through; the built-in High floor does not', async () => {
    prismaMock.group.findFirst.mockImplementation(async ({ where }) => (where.id === 34 ? { id: 34 } : null));
    prismaMock.groupMember.findMany.mockResolvedValue([{ technicianId: 21 }]);
    prismaMock.technician.findMany.mockResolvedValue([PRIYA]);
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: true, defaults: { events: { group_unassigned: 'teams' }, options: {} } });
    await svc._onTicketEvent(created());
    expect(svc.pending.size).toBe(0);
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: true, defaults: { events: { group_unassigned: 'teams' }, options: { groupMinPriority: 1 } } });
    await svc._onTicketEvent(created());
    expect([...svc.pending.keys()]).toEqual(['priya@x.io|60']);
  });

  test('cleanPrefs keeps a workspace priority floor', () => {
    expect(cleanPrefs({ options: { groupMinPriority: 1 } }).options.groupMinPriority).toBe(1);
  });
});

describe('Mail & alerts shows the workspace on screen (QA 11-10 #1)', () => {
  const rows = [{ id: 9, name: 'Robin Example', email: 'sam@x.io', workspaceId: 1, workspace: { id: 1, name: 'IT' } }];
  beforeEach(() => {
    prismaMock.technician.findMany.mockReset().mockResolvedValue(rows);
    prismaMock.workspace.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, name: where.id === 1 ? 'IT' : 'Project Accounting', nativeTicketingEnabled: true }));
    prismaMock.ticketNotificationMute.findMany.mockResolvedValue([]);
  });
  afterEach(() => { prismaMock.workspace.findUnique.mockReset().mockResolvedValue({ nativeTicketingEnabled: true }); });

  test('an agent in the workspace on screen sees that workspace, with no warning', async () => {
    const s = await svc.myStatus('sam@x.io', 1);
    expect(s.workspace).toEqual({ id: 1, name: 'IT' });
    expect(s.notAgentIn).toBeNull();
  });

  test('not an active agent there: shows their own workspace and says so, instead of refusing', async () => {
    const s = await svc.myStatus('sam@x.io', 5);
    expect(s.workspace).toEqual({ id: 1, name: 'IT' });
    expect(s.notAgentIn).toEqual({ id: 5, name: 'Project Accounting' });
  });

  test('no agent profile anywhere still refuses', async () => {
    prismaMock.technician.findMany.mockResolvedValue([]);
    await expect(svc.myStatus('nobody@x.io', 5)).rejects.toThrow(/No active technician profile/);
  });
});

describe('cards', () => {
  const t = { id: 50, workspaceId: 1, ref: '#244001', subject: 'VPN down', requesterName: 'Rita', priorityLabel: 'High', dueLabel: 'Oct 1', url: 'https://tp/tickets/50' };
  test('Take it only on unassigned tickets; note and reply only where Ticket Pulse can write', () => {
    const a = ticketCard({ ...t, isUnassigned: true, canWrite: false }, [{ eventKey: 'group_unassigned', text: 'x' }]);
    expect(a.actions.map((x) => x.title)).toEqual(['✋ Take it', 'Open ticket', '💤 Snooze 4 hours', '🔕 Mute this ticket']);
    const b = ticketCard({ ...t, isUnassigned: false, canWrite: true }, [{ eventKey: 'assigned', text: 'x' }]);
    expect(b.actions.map((x) => x.title)).toEqual(['Open ticket', 'Add note', 'Reply', '💤 Snooze 4 hours', '🔕 Mute this ticket']);
    // D2-a: banner with the linked subject and the state as icon + word on the right; facts panel next.
    const bannerCols = b.body[0].items[0].columns;
    expect(bannerCols[0].items[0].text).toBe('VPN down  ↗');
    expect(b.body[0].selectAction.url).toBe('https://tp/tickets/50');
    expect(bannerCols[1].items.map((i) => i.text)).toEqual(['🎫', 'Assigned']);
    expect(JSON.stringify(b.body[1])).toContain('CATEGORY');
  });
  test('approval card: nothing is decided in one click', () => {
    const a = { approvalId: 9, ticketId: 50, workspaceId: 1, categoryName: 'Laptop', decisionUrl: 'https://tp/approval/tok' };
    const ask = approvalCard(a);
    expect(ask.actions.filter((x) => x.verb).map((x) => x.verb)).toEqual(['approval.prepare', 'approval.prepare']);
    const confirm = approvalCard(a, { confirm: 'rejected' });
    expect(confirm.body.find((b) => b.type === 'Input.Text').isRequired).toBe(true);
    expect(confirm.actions[0].verb).toBe('approval.confirm');
  });
});

describe('card actions', () => {
  const invoke = (verb, data) => ({ type: 'invoke', name: 'adaptiveCard/action', from: { aadObjectId: 'aad-7' }, value: { action: { verb, data } } });
  beforeEach(() => {
    prismaMock.teamsConversation.findFirst.mockResolvedValue({ email: 'adrian@x.io' });
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 50, workspaceId: 1, subject: 'VPN down', priority: 3, freshserviceTicketId: 244001n, origin: 'freshservice', assignedTechId: null, requester: { name: 'Rita' }, workspace: { defaultTimezone: 'America/Vancouver' } });
  });
  test('Take it assigns the ticket to the person who pressed it', async () => {
    const res = await svc.handleActivity(invoke('take', { ticketId: 50, workspaceId: 1 }));
    expect(assignTicket).toHaveBeenCalledWith(50, 1, 7, expect.objectContaining({ email: 'adrian@x.io', technicianId: 7 }));
    expect(res.type).toBe('application/vnd.microsoft.card.adaptive');
    expect(JSON.stringify(res.value)).toContain('Taken by you');
  });
  test('Add note posts an internal note as that agent', async () => {
    const res = await svc.handleActivity(invoke('note', { ticketId: 50, workspaceId: 1, noteText: 'On it' }));
    expect(addPrivateNote).toHaveBeenCalledWith(50, 1, expect.objectContaining({ bodyText: 'On it' }), expect.objectContaining({ technicianId: 7 }));
    expect(JSON.stringify(res.value)).toContain('Note added');
  });
  test('approval confirm decides as the named approver only', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue({ id: 9, ticketId: 50, workspaceId: 1, approverEmail: 'adrian@x.io', status: 'pending', approvalCategoryId: null });
    botMock.findUser.mockResolvedValue({ displayName: 'Adrian Lo' });
    const res = await svc.handleActivity(invoke('approval.confirm', { approvalId: 9, ticketId: 50, workspaceId: 1, decision: 'approved', decisionNote: 'ok' }));
    expect(decideInApp).toHaveBeenCalledWith(50, 1, 9, 'approved', 'ok', expect.objectContaining({ email: 'adrian@x.io' }));
    expect(JSON.stringify(res.value)).toContain('You approved this');

    prismaMock.ticketApproval.findFirst.mockResolvedValue({ id: 9, ticketId: 50, workspaceId: 1, approverEmail: 'someone.else@x.io', status: 'pending' });
    decideInApp.mockClear();
    const refused = await svc.handleActivity(invoke('approval.confirm', { approvalId: 9, ticketId: 50, workspaceId: 1, decision: 'approved' }));
    expect(decideInApp).not.toHaveBeenCalled();
    expect(JSON.stringify(refused.value)).toContain('Only the named approver');
  });
});

describe('disconnect (QA 10-01 #4)', () => {
  beforeEach(() => {
    botMock.uninstallForUser = jest.fn().mockResolvedValue('removed');
    botMock.installForUser.mockClear();
    prismaMock.teamsConversation.upsert.mockReset().mockResolvedValue({});
    prismaMock.teamsConversation.update.mockReset().mockImplementation(({ data }) => Promise.resolve({ email: 'adrian@x.io', conversationId: null, aadObjectId: 'aad-7', ...data }));
  });

  test('removes the app, clears the chat and marks the person disconnected', async () => {
    prismaMock.technician.findMany.mockResolvedValue([{ id: 7, email: 'Adrian@x.io' }]);
    const out = await svc.disconnectAgents(1, [7], 'boss@x.io');
    expect(botMock.uninstallForUser).toHaveBeenCalledWith('aad-7');
    expect(prismaMock.teamsConversation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: 'adrian@x.io' },
      update: expect.objectContaining({ conversationId: null, disconnectedBy: 'boss@x.io', disconnectedAt: expect.any(Date) }),
    }));
    expect(out).toEqual({ disconnected: 1, appRemoved: 1, failed: [] });
  });

  test('a Graph refusal still disconnects here and reports why the app stayed', async () => {
    prismaMock.technician.findMany.mockResolvedValue([{ id: 7, email: 'adrian@x.io' }]);
    botMock.uninstallForUser.mockRejectedValue(new Error('Forbidden'));
    const out = await svc.disconnectAgents(1, [7], 'boss@x.io');
    expect(out.disconnected).toBe(1);
    expect(out.failed[0].error).toContain('Forbidden');
  });

  test('a disconnected person gets nothing and the app is NOT re-installed (recorded as skipped)', async () => {
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'adrian@x.io', conversationId: null, aadObjectId: 'aad-7', disconnectedAt: new Date() });
    const sent = await svc._send('adrian@x.io', { type: 'AdaptiveCard' }, { summary: 'x', workspaceId: 1, technicianId: 7, eventKey: 'assigned' });
    expect(sent).toBeNull();
    expect(botMock.installForUser).not.toHaveBeenCalled();
    expect(botMock.sendToConversation).not.toHaveBeenCalled();
    expect(prismaMock.teamsDelivery.create).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'skipped', reason: 'disconnected' }) });
  });

  test('"Connect all" leaves disconnected people alone; the row\'s Connect reconnects them', async () => {
    prismaMock.technician.findMany.mockResolvedValue([{ id: 7, email: 'adrian@x.io' }]);
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'adrian@x.io', conversationId: null, aadObjectId: 'aad-7', disconnectedAt: new Date() });
    const all = await svc.installForAgents(1);
    expect(all).toMatchObject({ connected: 0, skippedDisconnected: 1, failed: [] });
    expect(botMock.installForUser).not.toHaveBeenCalled();

    const one = await svc.installForAgents(1, [7]);
    expect(one).toMatchObject({ connected: 1, skippedDisconnected: 0 });
    expect(prismaMock.teamsConversation.update).toHaveBeenCalledWith({ where: { email: 'adrian@x.io' }, data: { disconnectedAt: null, disconnectedBy: null } });
    expect(botMock.installForUser).toHaveBeenCalledWith('aad-7');
  });
});

describe("Reinstall: an admin's Connect checks the app is still there (14 Oct 2026)", () => {
  beforeEach(() => {
    botMock.installForUser.mockClear();
    botMock.createPersonalConversation.mockClear();
    prismaMock.teamsConversation.upsert.mockReset().mockImplementation(({ update }) => Promise.resolve({ email: 'adrian@x.io', ...update }));
    prismaMock.teamsConversation.update.mockReset().mockImplementation(({ data }) => Promise.resolve({ email: 'adrian@x.io', aadObjectId: 'aad-7', ...data }));
    prismaMock.technician.findMany.mockResolvedValue([{ id: 7, email: 'adrian@x.io' }]);
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'adrian@x.io', conversationId: 'conv-old', serviceUrl: 'https://smba/', aadObjectId: 'aad-7', disconnectedAt: null });
  });

  test('the app was removed: it is put back and a new chat is stored', async () => {
    botMock.isInstalledForUser = jest.fn().mockResolvedValue(false);
    const out = await svc.installForAgents(1, [7]);
    expect(botMock.isInstalledForUser).toHaveBeenCalledWith('aad-7');
    expect(prismaMock.teamsConversation.update).toHaveBeenCalledWith({ where: { email: 'adrian@x.io' }, data: { conversationId: null } });
    expect(botMock.installForUser).toHaveBeenCalledWith('aad-7');
    expect(prismaMock.teamsConversation.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ conversationId: 'conv-1' }) }));
    expect(out).toMatchObject({ connected: 1, reinstalled: 1, failed: [] });
  });

  test('the app is there: nothing is installed or changed', async () => {
    botMock.isInstalledForUser = jest.fn().mockResolvedValue(true);
    const out = await svc.installForAgents(1, [7]);
    expect(botMock.installForUser).not.toHaveBeenCalled();
    expect(prismaMock.teamsConversation.update).not.toHaveBeenCalled();
    expect(out).toMatchObject({ connected: 1, reinstalled: 0 });
  });

  test('"Connect all" and ordinary sends never ask Microsoft (no Graph call per message)', async () => {
    botMock.isInstalledForUser = jest.fn().mockResolvedValue(false);
    await svc.installForAgents(1);
    await svc.ensureConversation('adrian@x.io');
    expect(botMock.isInstalledForUser).not.toHaveBeenCalled();
    expect(botMock.installForUser).not.toHaveBeenCalled();
  });

  test('a failed check leaves the chat as it is', async () => {
    botMock.isInstalledForUser = jest.fn().mockRejectedValue(new Error('Graph 503'));
    const out = await svc.installForAgents(1, [7]);
    expect(botMock.installForUser).not.toHaveBeenCalled();
    expect(out).toMatchObject({ connected: 1, reinstalled: 0, failed: [] });
  });
});

// 5 Oct 2026 (Vahid): an approval card in Teams follows the approval.
describe('approval cards follow the approval', () => {
  const AP = {
    id: 31, ticketId: 50, workspaceId: 1, status: 'approved', approverEmail: 'sam@x.io', approvalCategoryId: null, tier: 1,
    requestNote: null, decidedAt: new Date('2026-10-05T16:41:00Z'), decidedVia: 'app', createdAt: new Date('2026-10-05T15:00:00Z'), escalationLog: null,
  };
  const DELIVERY = { id: 9, email: 'sam@x.io', ticketId: 50, eventKey: 'approval_waiting', status: 'sent', activityId: 'act-31', conversationId: 'conv-s', reason: 'approval:31', createdAt: new Date('2026-10-05T15:00:05Z') };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    botMock.updateActivity.mockClear();
    prismaMock.teamsDelivery.findMany.mockResolvedValue([DELIVERY]);
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'sam@x.io', conversationId: 'conv-s', serviceUrl: 'https://smba/' });
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 50, subject: 'New laptop', nativeNumber: 1500, origin: 'ticketpulse', requester: { name: 'Rita' } });
    prismaMock.teamsDelivery.findFirst.mockResolvedValue(null);
  });

  test('the approval card is sent with the approval it is about', async () => {
    prismaMock.notificationPreference.findUnique.mockResolvedValue(null);
    await svc._notifyApproval({ approval: { ...AP, status: 'pending', approverEmail: 'adrian@x.io' }, ticket: { id: 50, workspaceId: 1, subject: 'New laptop' }, decisionUrl: 'https://tp/a', categoryName: 'Laptop' });
    expect(prismaMock.teamsDelivery.create).toHaveBeenCalledWith({ data: expect.objectContaining({ eventKey: 'approval_waiting', reason: 'approval:31' }) });
  });

  test('decided in Ticket Pulse → the Teams card is rewritten as decided, without buttons to decide', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([AP]);
    prismaMock.ticketApproval.findFirst.mockResolvedValue(AP);
    await expect(svc._refreshApprovalCards(50)).resolves.toBe(1);
    const [where, activity] = botMock.updateActivity.mock.calls[0];
    expect(where).toEqual({ serviceUrl: 'https://smba/', conversationId: 'conv-s', activityId: 'act-31' });
    const text = JSON.stringify(activity.card);
    expect(text).toContain('You approved this');
    expect(text).not.toContain('approval.prepare');
  });

  test('still waiting → the card is left alone', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ ...AP, status: 'pending', decidedAt: null }]);
    await expect(svc._refreshApprovalCards(50)).resolves.toBe(0);
    expect(botMock.updateActivity).not.toHaveBeenCalled();
  });

  test('withdrawn (row deleted) → "withdrawn" card', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([]);
    await svc._refreshApprovalCards(50);
    expect(JSON.stringify(botMock.updateActivity.mock.calls[0][1].card)).toContain('withdrawn');
  });

  test('cards sent before the approval id was recorded match the approver and send time', async () => {
    prismaMock.teamsDelivery.findMany.mockResolvedValue([{ ...DELIVERY, reason: null }]);
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ ...AP, approverEmail: 'other@x.io' }]);
    await expect(svc._refreshApprovalCards(50)).resolves.toBe(0);
    prismaMock.ticketApproval.findMany.mockResolvedValue([AP]);
    prismaMock.ticketApproval.findFirst.mockResolvedValue(AP);
    await expect(svc._refreshApprovalCards(50)).resolves.toBe(1);
  });

  test('25 Nov 2026: a card sent from the old address keeps its link, token and pictures', async () => {
    const old = 'https://ticketpulse.bgcsaas.com/approval/tok-old';
    const prevApi = process.env.PUBLIC_API_URL;
    process.env.PUBLIC_API_URL = 'https://api.example.test';
    prismaMock.ticketApproval.findFirst.mockResolvedValue({ ...AP, status: 'pending', requestNote: 'See [Image: a.png]' });
    prismaMock.ticketAttachment.findMany.mockResolvedValueOnce([{ id: 7, fileName: 'a.png', contentType: 'image/png', createdAt: new Date('2026-10-05T14:59:00Z') }]);
    try {
      const { model } = await svc._approvalModel(31, 50, 1, old);
      expect(model.decisionUrl).toBe(old);
      expect(model.noteImages).toEqual([{ name: 'a.png', url: 'https://api.example.test/api/ticket-approvals/public/tok-old/image/7' }]);
      // A link that is not ours still falls back to the generic page.
      const other = await svc._approvalModel(31, 50, 1, 'https://elsewhere.example/approval/tok');
      expect(other.model.decisionUrl).toMatch(/\/approvals$/);
      expect(other.model.noteImages).toEqual([]);
    } finally {
      if (prevApi === undefined) delete process.env.PUBLIC_API_URL; else process.env.PUBLIC_API_URL = prevApi;
    }
  });

  test('isOwnAppUrl accepts the configured base and both web addresses, nothing else', () => {
    expect(isOwnAppUrl('https://ticketpulse.bgcsi.com/approval/t', 'http://localhost:5173')).toBe(true);
    expect(isOwnAppUrl('https://ticketpulse.bgcsaas.com/approval/t', 'http://localhost:5173')).toBe(true);
    expect(isOwnAppUrl('https://tp.example/approval/t', 'https://tp.example/')).toBe(true);
    expect(isOwnAppUrl('https://ticketpulse.bgcsaas.com.evil.example/approval/t', 'http://localhost:5173')).toBe(false);
    expect(isOwnAppUrl('https://elsewhere.example/approval/t', 'http://localhost:5173')).toBe(false);
    expect(isOwnAppUrl(null)).toBe(false);
  });

  test('a failed Teams update is logged, never thrown', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([AP]);
    prismaMock.ticketApproval.findFirst.mockResolvedValue(AP);
    botMock.updateActivity.mockRejectedValueOnce(new Error('gone'));
    await expect(svc._refreshApprovalCards(50)).resolves.toBe(0);
    svc.refreshApprovalCards(50);
    await flush();
  });

  test('closed states read plainly', () => {
    expect(approvalClosedStage({ ...AP, status: 'pending' }, 'sam@x.io')).toBeNull();
    expect(approvalClosedStage({ ...AP, status: 'info_requested' }, 'sam@x.io')).toBeNull();
    expect(approvalClosedStage({ ...AP, status: 'rejected', decidedVia: 'link' }, 'sam@x.io')).toMatchObject({ done: 'rejected', headline: 'You declined this', detail: expect.stringContaining('from the e-mail link') });
    expect(approvalClosedStage({ ...AP, status: 'cancelled', decisionNote: 'Superseded — approved by Jane Doe' }, 'sam@x.io')).toMatchObject({ done: 'closed', headline: 'No longer needed', detail: 'Superseded — approved by Jane Doe' });
    expect(approvalClosedStage({ ...AP, status: 'forwarded', escalationLog: [{ kind: 'forwarded', toEmails: ['cfo@x.io'], byName: 'Sam' }] }, 'sam@x.io'))
      .toMatchObject({ word: 'Handed on', detail: 'Forwarded to cfo@x.io by Sam. Nothing is needed from you.' });
    expect(approvalClosedStage({ ...AP, conditionNote: 'Under 2k' }, 'sam@x.io').detail).toContain('Condition: Under 2k');
  });

  test('20 Nov 2026: closed because the ticket closed reads as no longer needed, never "You closed this"', () => {
    const stage = approvalClosedStage({ ...AP, status: 'closed', closeReason: 'not_needed', decidedVia: 'ticket_closed', decisionNote: 'Not needed any more: the ticket was closed without a decision.' }, AP.approverEmail);
    expect(stage).toMatchObject({ done: 'closed', headline: 'No longer needed' });
    expect(stage.detail).toMatch(/^The ticket was closed without a decision.*Nothing is needed from you\.$/);
    // A person's close keeps its own wording.
    expect(approvalClosedStage({ ...AP, status: 'closed', closeReason: 'not_needed', decidedVia: 'app' }, AP.approverEmail).headline).toBe('You closed this approval');
  });
});

// 7 Oct 2026: Vahid's digest read "200 open, 200 overdue". The numbers were
// counted from a list capped at 200, and "open" matched Closed and Deleted
// tickets that had no resolved/closed date.
describe('daily digest counts', () => {
  const past = new Date(Date.now() - 3 * 86400_000);
  const ROWS = Array.from({ length: 10 }, (_, i) => ({ id: 900 + i, subject: `Ticket ${i}`, dueBy: past, priority: 2, freshserviceTicketId: BigInt(245000 + i), nativeNumber: null, origin: 'freshservice' }));

  beforeEach(() => {
    prismaMock.technician.findMany.mockResolvedValue([
      { id: 59, name: 'Vahid Haeri', workspaceId: 1, timezone: 'America/Vancouver' },
      { id: 901914, name: 'Vahid Haeri', workspaceId: 2, timezone: 'America/Vancouver' },
    ]);
    statusNamesForBase.mockImplementation(async (ws) => (ws === 1 ? ['Open', 'Pending', 'Pending Response'] : ['Open', 'Pending']));
    prismaMock.ticket.findMany.mockImplementation(async (args) => (args.select?.subject ? ROWS : [{ dueBy: new Date() }]));
    prismaMock.ticket.count.mockImplementation(async ({ where }) => (where.dueBy ? 4 : 14));
    prismaMock.teamsDelivery.findMany.mockResolvedValue([]);
    prismaMock.ticket.count.mockClear();
    prismaMock.ticket.findMany.mockClear();
  });

  test('open means an open or pending status in each workspace, never "no closed date"', async () => {
    await svc._digestCardFor('vhaeri@x.io');
    const where = prismaMock.ticket.count.mock.calls[0][0].where;
    expect(where).toEqual({
      OR: [
        { workspaceId: 1, assignedTechId: { in: [59] }, status: { in: ['Open', 'Pending', 'Pending Response'] } },
        { workspaceId: 2, assignedTechId: { in: [901914] }, status: { in: ['Open', 'Pending'] } },
      ],
      isNoise: false,
    });
    expect(JSON.stringify(where)).not.toContain('resolvedAt');
  });

  test('the three numbers are real counts, the list shows ten, and "more" follows the open count', async () => {
    const card = await svc._digestCardFor('vhaeri@x.io');
    const text = JSON.stringify(card);
    expect(text).toContain('"text":"14"');
    expect(text).toContain('"text":"4"');
    expect(text).toContain('"text":"1"');
    expect(text).toContain('and 4 more');
    expect(prismaMock.ticket.findMany.mock.calls[0][0].take).toBe(10);
  });

  test('a status registry that cannot be read falls back to Open and Pending', async () => {
    statusNamesForBase.mockRejectedValue(new Error('registry down'));
    await svc._digestCardFor('vhaeri@x.io');
    expect(prismaMock.ticket.count.mock.calls[0][0].where.OR[0].status).toEqual({ in: ['Open', 'Pending'] });
  });
});

// QA 10-08 #3: the message a Mail Workflow asks for (send_teams_message).
describe('workflow messages', () => {
  const send = (extra = {}) => svc.sendWorkflowMessage({
    workspaceId: 1, emails: ['adrian@x.io', 'outsider@x.io'], title: 'Nobody has picked up TP-77', body: 'Unassigned for 4 hours.\n\nRequester: Kim.', ticketId: 77, ticketRef: 'TP-77', refKey: 'wf:500:teams', ...extra,
  });
  beforeEach(() => {
    botMock.isTeamsConfigured.mockReturnValue(true);
    prismaMock.technician.findMany.mockResolvedValue([{ id: 7, email: 'adrian@x.io' }]);
    prismaMock.teamsDelivery.findFirst.mockResolvedValue(null);
    botMock.sendToConversation.mockResolvedValue('act-9');
    botMock.installForUser.mockClear();
  });

  test('only active team members of the workspace are messaged; anyone else is recorded as skipped and never gets the app', async () => {
    const out = await send();
    expect(out).toMatchObject({ sent: 1, skipped: 1, failed: 0, off: null });
    expect(botMock.sendToConversation).toHaveBeenCalledTimes(1);
    expect(botMock.installForUser).not.toHaveBeenCalled();
    const rows = prismaMock.teamsDelivery.create.mock.calls.map((c) => c[0].data);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: 'adrian@x.io', eventKey: 'workflow', status: 'sent', reason: 'wf:500:teams', ticketId: 77 }),
      expect.objectContaining({ email: 'outsider@x.io', eventKey: 'workflow', status: 'skipped', reason: 'not_a_team_member' }),
    ]));
    // The card carries the title, the text and a link to the ticket.
    const card = JSON.stringify(botMock.cardActivity.mock.calls.at(-1)[0]);
    expect(card).toMatch(/Nobody has picked up TP-77/);
    expect(card).toMatch(/Unassigned for 4 hours/);
    expect(card).toMatch(/Open TP-77/);
    expect(card).toMatch(/\/tickets\/77/);
  });

  test('the workspace switch and the bot configuration are respected', async () => {
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ workspaceId: 1, teamsEnabled: false });
    expect(await send()).toMatchObject({ sent: 0, off: expect.stringMatching(/switched off for this workspace/) });
    botMock.isTeamsConfigured.mockReturnValue(false);
    expect((await send()).off).toMatch(/not configured/);
    expect(botMock.sendToConversation).not.toHaveBeenCalled();
  });

  test('one person gets one message per workflow step, even if the step runs again', async () => {
    prismaMock.teamsDelivery.findFirst.mockResolvedValue({ id: 1 });
    expect(await send({ emails: ['adrian@x.io'] })).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
    expect(botMock.sendToConversation).not.toHaveBeenCalled();
  });

  test('a person who cannot be reached is counted and recorded; the reason never carries an address', async () => {
    botMock.sendToConversation.mockRejectedValue(new Error('Bot blocked by policy for adrian@x.io'));
    const out = await send({ emails: ['adrian@x.io'] });
    expect(out).toMatchObject({ sent: 0, failed: 1, firstError: 'Bot blocked by policy for a person' });
    expect(prismaMock.teamsDelivery.create.mock.calls.at(-1)[0].data).toMatchObject({ status: 'failed', eventKey: 'workflow' });
  });

  test('somebody an admin disconnected is skipped, not re-installed', async () => {
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'adrian@x.io', disconnectedAt: new Date() });
    expect(await send({ emails: ['adrian@x.io'] })).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
  });
});

describe('My alerts by Teams (alertReadiness / sendAgentAlert)', () => {
  const tech = { id: 21, email: 'Sam.Okafor@example.com' };

  test('readiness: off when Teams is off for the workspace, connected when a chat exists', async () => {
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValueOnce({ teamsEnabled: false });
    expect(await svc.alertReadiness(1, tech.email)).toEqual({ available: false, connected: false });

    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValueOnce({ teamsEnabled: true });
    prismaMock.teamsConversation.findUnique.mockResolvedValueOnce({ conversationId: 'conv-9', disconnectedAt: null });
    expect(await svc.alertReadiness(1, tech.email)).toEqual({ available: true, connected: true });

    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValueOnce({ teamsEnabled: true });
    prismaMock.teamsConversation.findUnique.mockResolvedValueOnce(null);
    expect(await svc.alertReadiness(1, tech.email)).toEqual({ available: true, connected: false });
  });

  test('sends one card to a connected agent and never installs the app for one who is not', async () => {
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ teamsEnabled: true });
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'sam.okafor@example.com', conversationId: 'conv-9', aadObjectId: 'aad-9', disconnectedAt: null });
    botMock.sendToConversation.mockClear();
    const out = await svc.sendAgentAlert({ workspaceId: 1, technician: tech, title: '2 new tickets in Devices', lines: ['[TP-41](https://tp.example.com/x) — Laptop'] });
    expect(out).toEqual({ sent: true, via: 'teams' });
    expect(botMock.sendToConversation).toHaveBeenCalledTimes(1);

    prismaMock.teamsConversation.findUnique.mockResolvedValue(null);
    botMock.installForUser.mockClear();
    const off = await svc.sendAgentAlert({ workspaceId: 1, technician: tech, title: 'x', lines: [] });
    expect(off).toEqual({ sent: false, reason: 'teams_not_connected' });
    expect(botMock.installForUser).not.toHaveBeenCalled();
  });

  test('a send failure comes back as a result, never a throw', async () => {
    prismaMock.notificationWorkspaceSetting.findUnique.mockResolvedValue({ teamsEnabled: true });
    prismaMock.teamsConversation.findUnique.mockResolvedValue({ email: 'sam.okafor@example.com', conversationId: 'conv-9', disconnectedAt: null });
    botMock.sendToConversation.mockRejectedValueOnce(new Error('throttled'));
    const out = await svc.sendAgentAlert({ workspaceId: 1, technician: tech, title: 'x', lines: ['a'] });
    expect(out).toEqual(expect.objectContaining({ sent: false, error: 'throttled' }));
  });
});
