import { jest } from '@jest/globals';

/**
 * DS hand-over relay (Dec 2026), part F: {{ conversation.greetingNames }} —
 * "Hi Alice and Priya," naming everyone who WROTE on the ticket's e-mail
 * conversation: the requester first, then each other sender in the order they
 * first wrote. Never our agents or mailboxes, automated senders, the partner
 * team's address or (on a ticket handed over to it) its members.
 * Invented names and addresses only (ourco.example, personal.example).
 */

const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationWorkflow: { findUnique: jest.fn(), findFirst: jest.fn() },
  notificationWorkflowVersion: { findUnique: jest.fn() },
  notificationLlmToolPolicy: { findUnique: jest.fn() },
  notificationEmailSignature: { findUnique: jest.fn() },
  publicTicketStatusSettings: { upsert: jest.fn() },
  publicTicketStatusLink: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  customFieldDefinition: { findMany: jest.fn() },
  competencyCategory: { findMany: jest.fn(), findFirst: jest.fn() },
  ticketActivity: { create: jest.fn(), findMany: jest.fn() },
  mirrorJob: { findFirst: jest.fn(), create: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn(), findFirst: jest.fn() },
  notificationDelivery: { upsert: jest.fn(), findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
  mailboxConnection: { findMany: jest.fn() },
  requester: { findMany: jest.fn(), findUnique: jest.fn() },
  technician: { findMany: jest.fn() },
  workspaceAccess: { findMany: jest.fn() },
  workspace: { findUnique: jest.fn() },
  teamForward: { findMany: jest.fn() },
};
const settingsMock = { get: jest.fn(async () => null), set: jest.fn(), delete: jest.fn() };
const alsoForMock = { additionalRequesterCc: jest.fn().mockResolvedValue([]), isAlsoForNotifyEnabled: jest.fn().mockResolvedValue(false) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/alsoForNotifyService.js', () => ({ default: alsoForMock, ...alsoForMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { resolveAddress: jest.fn(), isConfigured: () => false } }));
jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({ processDelivery: jest.fn().mockResolvedValue({ success: true, status: 'sent' }) }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { executeDefinition } = await import('../src/services/notificationWorkflowEngine.js');
const {
  formatGreetingNames, greetingNamesFor, resolveConversationGreetingNames,
} = await import('../src/services/conversationGreetingService.js');
const { sampleEventContext, notificationVariableCatalog } = await import('../src/services/notificationWorkflowDefinition.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');

const IT = 'it@ourco.example';
const ALICE = 'alice.example@ourco.example';
const RAFA = 'rafael.example@personal.example';
const PRIYA = 'priya.example@ourco.example';
const BOB = 'bob.example@ourco.example';
const ADA = 'ada.agent@ourco.example';
const TEAM = 'helpdesk@solutions.example';

// Requester rows (display names) by address.
let people = {};
let entries = [];
let seq = 0;
const entry = (actorEmail, over = {}) => {
  seq += 1;
  return {
    id: seq, source: 'email_inbound', eventType: seq === 1 ? 'original_email' : 'reply', isPrivate: false, visibility: 'public',
    authorType: 'requester', actorEmail, actorName: null, occurredAt: new Date(Date.UTC(2026, 11, 1, 17, seq)), rawPayload: {}, ...over,
  };
};
const context = (over = {}) => ({
  event: { type: 'ticket.handed_over', source: 'test', occurredAt: '2026-12-06T10:00:00.000Z', dedupeStamp: `t-${Math.random()}` },
  workspace: { id: 1, name: 'IT', timezone: 'America/Vancouver' },
  ticket: { id: 880, workspaceId: 1, subject: 'Power app form fails', status: 'Closed', isNoise: false, handedOverTo: 'Example Solutions Team', ccEmails: [], toEmails: [IT] },
  requester: { name: 'Alice Example', email: ALICE },
  assignedAgent: null,
  previousAgent: null,
  ...over,
});
const names = (ctx = context()) => resolveConversationGreetingNames(ctx, { workspaceId: 1 });

beforeEach(() => {
  jest.clearAllMocks();
  invalidateOwnMailboxCache();
  teamForwardService.resetPartnerCache();
  seq = 0;
  people = {
    [ALICE]: 'Alice Example', [RAFA]: 'Rafael Example', [PRIYA]: 'Priya Example', [BOB]: 'Bob Example', [ADA]: 'Ada Agent',
  };
  entries = [entry(ALICE)];
  prismaMock.ticketThreadEntry.findMany.mockImplementation(async () => entries);
  prismaMock.requester.findMany.mockImplementation(async ({ where }) => where.email.in
    .filter((a) => people[a.toLowerCase()])
    .map((a) => ({ email: a.toLowerCase(), name: people[a.toLowerCase()] })));
  prismaMock.technician.findMany.mockImplementation(async ({ where }) => where.email.in.filter((a) => a.toLowerCase() === ADA).map((email) => ({ email })));
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 1, workspaceId: 1, address: IT }]);
  prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: TEAM, memberEmails: [RAFA] }]);
});

describe('wording', () => {
  test('1, 2, 3–4 names, 5 or more is "everyone", none is the fallback', () => {
    expect(formatGreetingNames(['Alice'])).toBe('Alice');
    expect(formatGreetingNames(['Alice', 'Priya'])).toBe('Alice and Priya');
    expect(formatGreetingNames(['Alice', 'Priya', 'Bob'])).toBe('Alice, Priya and Bob');
    expect(formatGreetingNames(['Alice', 'Priya', 'Bob', 'Dana'])).toBe('Alice, Priya, Bob and Dana');
    expect(formatGreetingNames(['A1', 'B1', 'C1', 'D1', 'E1'])).toBe('everyone');
    expect(formatGreetingNames([], 'Alice')).toBe('Alice');
    expect(formatGreetingNames([])).toBe('there');
  });
});

describe('who is named', () => {
  test('requester only', async () => {
    expect(await names()).toBe('Alice');
  });

  test('requester + one Cc\'d person who wrote; people only copied are not named', async () => {
    entries = [entry(ALICE, { rawPayload: { cc_emails: [PRIYA, BOB] } }), entry(PRIYA)];
    expect(await names()).toBe('Alice and Priya');
  });

  test('the problem case: Rafael (the team the ticket went to) replies-all, Priya replies-all → "Alice and Priya"', async () => {
    entries = [entry(ALICE), entry(RAFA, { rawPayload: { cc_emails: [BOB] } }), entry(PRIYA)];
    expect(await names()).toBe('Alice and Priya');
  });

  test('a team member on a ticket NOT handed over to their team is a person like anyone', async () => {
    entries = [entry(ALICE), entry(RAFA)];
    expect(await names(context({ ticket: { ...context().ticket, handedOverTo: null } }))).toBe('Alice and Rafael');
  });

  test('the team\'s shared address wrote too: never named', async () => {
    people[TEAM] = 'Solutions Desk';
    entries = [entry(ALICE), entry(TEAM, { actorName: 'Solutions Desk' }), entry(PRIYA)];
    expect(await names()).toBe('Alice and Priya');
    people[TEAM] = 'Sol Helper'; // even if the row looks like a person
    expect(await names()).toBe('Alice and Priya');
  });

  test('our agent (their reply) and our mailbox (any +tag) are not named', async () => {
    entries = [
      entry(ALICE),
      entry(ADA, { source: 'ticketpulse_user', authorType: 'agent' }),
      entry('it+tp3101@ourco.example', { actorName: 'Ivy Inbox' }),
      entry(PRIYA),
    ];
    expect(await names()).toBe('Alice and Priya');
  });

  test('automated senders and our own system entries are not named', async () => {
    entries = [
      entry(ALICE),
      entry('no-reply@vendor.example', { actorName: 'Nora Robot' }),
      entry('billing-noreply@vendor.example', { actorName: 'Nick Robot' }),
      entry('MAILER-DAEMON@ourco.example', { actorName: 'Mail Daemon' }),
      entry(BOB, { authorType: 'system', rawPayload: { kind: 'workflow_email' } }),
      entry(PRIYA),
    ];
    expect(await names()).toBe('Alice and Priya');
  });

  test('someone who replied twice counts once; a case-different address is the same person', async () => {
    entries = [entry(ALICE), entry(PRIYA), entry(PRIYA.toUpperCase()), entry(ALICE.replace('alice', 'Alice')), entry(PRIYA)];
    expect(await names()).toBe('Alice and Priya');
  });

  test('the same person from a second address (same full name) counts once', async () => {
    people['priya@ourco.example'] = 'Priya Example';
    entries = [entry(ALICE), entry(PRIYA), entry('priya@ourco.example')];
    expect(await names()).toBe('Alice and Priya');
  });

  test('two different people with one first name get their last initial', async () => {
    people['david.smith@ourco.example'] = 'David Smith';
    people['david.moore@ourco.example'] = 'Moore, David';
    entries = [entry(ALICE), entry('david.smith@ourco.example'), entry('david.moore@ourco.example')];
    expect(await names()).toBe('Alice, David S. and David M.');
  });

  test('five or more people: "everyone"', async () => {
    for (const n of ['Cara', 'Dana', 'Erin', 'Finn']) people[`${n.toLowerCase()}.example@ourco.example`] = `${n} Example`;
    entries = [entry(ALICE), ...['cara', 'dana', 'erin', 'finn'].map((n) => entry(`${n}.example@ourco.example`))];
    expect(await names()).toBe('everyone');
    entries = entries.slice(0, 4);
    expect(await names()).toBe('Alice, Cara, Dana and Erin');
  });

  test('ordered by when each first wrote; the requester first even when someone wrote before them', async () => {
    entries = [entry(BOB), entry(PRIYA), entry(ALICE), entry(BOB)];
    expect(await names()).toBe('Alice, Bob and Priya');
  });

  test('a shared-mailbox requester with no first name: the people who wrote are greeted', async () => {
    const ap = 'accounts.payable@ourco.example';
    people[ap] = 'Accounts Payable Team';
    entries = [entry(ap), entry(PRIYA)];
    expect(await names(context({ requester: { name: 'Accounts Payable Team', email: ap } }))).toBe('Priya');
    // Nobody usable at all: the requester greeting name, which here is "there".
    entries = [entry(ap)];
    expect(await names(context({ requester: { name: 'Accounts Payable Team', email: ap } }))).toBe('there');
  });

  test('the sender\'s own name is used when there is no requester row', async () => {
    entries = [entry(ALICE), entry('kim.example@elsewhere.example', { actorName: 'Kim Example' })];
    expect(await names()).toBe('Alice and Kim');
  });

  test('preview (sample context) and failures never throw: the requester greeting name', async () => {
    expect(await names(context({ event: { type: 'ticket.handed_over', source: 'preview' } }))).toBe('Alice');
    expect(prismaMock.ticketThreadEntry.findMany).not.toHaveBeenCalled();
    prismaMock.ticketThreadEntry.findMany.mockRejectedValue(new Error('db down'));
    expect(await names()).toBe('Alice');
    expect(await resolveConversationGreetingNames(null)).toBe('there');
    expect(await resolveConversationGreetingNames({ requester: { greetingName: 'Sam' } })).toBe('Sam');
  });

  // Review, 6 Dec 2026.
  test('only ACTIVE technicians are left out: an inactive technician row who wrote is named', async () => {
    const SAM = 'sam.senior@ourco.example';
    people[SAM] = 'Sam Senior';
    const techRows = [{ email: ADA, isActive: true }, { email: SAM, isActive: false }];
    prismaMock.technician.findMany.mockImplementation(async ({ where }) => techRows
      .filter((t) => where.email.in.map((a) => a.toLowerCase()).includes(t.email) && (where.isActive === undefined || t.isActive === where.isActive))
      .map(({ email }) => ({ email })));
    entries = [entry(ALICE), entry(ADA, { source: 'ticketpulse_user', authorType: 'agent' }), entry(SAM)];
    expect(await names()).toBe('Alice and Sam');
  });

  test('a team member who is the requester is still greeted', async () => {
    entries = [entry(RAFA), entry(PRIYA)];
    expect(await names(context({ requester: { name: 'Rafael Example', email: RAFA } }))).toBe('Rafael and Priya');
  });

  test('the teams cannot be read: fails closed to the requester\'s greeting name', async () => {
    prismaMock.teamForward.findMany.mockRejectedValue(new Error('db down'));
    entries = [entry(ALICE), entry(RAFA), entry(PRIYA)];
    expect(await names()).toBe('Alice');
  });

  test('no team rows at all is not an error', async () => {
    prismaMock.teamForward.findMany.mockResolvedValue([]);
    entries = [entry(ALICE), entry(PRIYA)];
    expect(await names()).toBe('Alice and Priya');
  });

  test('a first name carrying markup or & is not used', () => {
    expect(greetingNamesFor([
      { requester: true, email: ALICE, name: 'Ann&<b>Lee</b> Example' },
      { email: PRIYA, name: 'Priya Example' },
      { email: 'dee@ourco.example', name: "D'Arcy Example" },
    ])).toEqual(['Priya', "D'Arcy"]);
  });
});

describe('through the real template render path', () => {
  const workflow = { id: 79, workspaceId: 1, triggerType: 'ticket.handed_over', publishedVersion: 1, versions: [] };
  const definition = {
    version: 2,
    metadata: {},
    nodes: [
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.handed_over' } },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only', subject: 'Now with the team', html: '<p>Hi {{ conversation.greetingNames }},</p><p>It is with the team.</p>', text: 'Hi {{ conversation.greetingNames }},\n\nIt is with the team.',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false } },
    ],
    edges: [
      { id: 'e1', source: 'trigger', target: 'recipients' },
      { id: 'e2', source: 'recipients', target: 'template' },
      { id: 'e3', source: 'template', target: 'send' },
    ],
  };

  beforeEach(() => {
    let stepId = 100;
    prismaMock.notificationWorkflowRun.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, ...data }));
    prismaMock.notificationWorkflowRun.update.mockResolvedValue({});
    prismaMock.notificationWorkflowStepRun.create.mockImplementation(({ data }) => Promise.resolve({ id: stepId += 1, ...data }));
    prismaMock.notificationWorkflowStepRun.update.mockResolvedValue({});
    prismaMock.notificationLlmToolPolicy.findUnique.mockResolvedValue(null);
    prismaMock.publicTicketStatusSettings.upsert.mockResolvedValue({ enabled: false });
    prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(null);
    prismaMock.ticket.findFirst.mockResolvedValue({ id: 880, workspaceId: 1 });
    prismaMock.ticket.findMany.mockResolvedValue([]);
    prismaMock.ticket.findUnique.mockResolvedValue(null);
    prismaMock.ticket.update.mockResolvedValue({});
    prismaMock.ticketActivity.findMany.mockResolvedValue([]);
    prismaMock.mirrorJob.findFirst.mockResolvedValue({ id: 1 });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    prismaMock.notificationEmailSignature.findUnique.mockResolvedValue(null);
    prismaMock.notificationDelivery.findUnique.mockResolvedValue(null);
    prismaMock.notificationDelivery.update.mockResolvedValue({});
    prismaMock.notificationDelivery.create.mockImplementation(({ data }) => Promise.resolve({ id: 700, ...data }));
    prismaMock.customFieldDefinition.findMany.mockResolvedValue([]);
    prismaMock.workspaceAccess.findMany.mockResolvedValue([]);
    prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  });
  const sent = () => prismaMock.notificationDelivery.create.mock.calls[0]?.[0]?.data;

  test('"Hi Alice and Priya," in the HTML and the text', async () => {
    entries = [entry(ALICE), entry(RAFA), entry(PRIYA)];
    await executeDefinition({ workflow, definition, eventContext: context(), executionMode: 'live' });
    expect(sent().htmlBody).toContain('<p>Hi Alice and Priya,</p>');
    expect(sent().textBody).toContain('Hi Alice and Priya,');
  });

  test('a name with markup or & never reaches the HTML raw; an apostrophe reads right', async () => {
    people[PRIYA] = 'Jo&<i>an</i> Example';
    people['dee@ourco.example'] = "D'Arcy Example";
    entries = [entry(ALICE), entry(PRIYA), entry('dee@ourco.example')];
    await executeDefinition({ workflow, definition, eventContext: context(), executionMode: 'live' });
    expect(sent().htmlBody).not.toMatch(/<i>|Jo&/);
    expect(sent().textBody).toContain("Hi Alice and D'Arcy,");
  });

  test('a workflow that does not use the variable reads no thread for it', async () => {
    const plain = JSON.parse(JSON.stringify(definition));
    plain.nodes[2].data.html = '<p>Hi {{ requester.greetingName }},</p>';
    plain.nodes[2].data.text = 'Hi {{ requester.greetingName }},';
    await executeDefinition({ workflow, definition: plain, eventContext: context(), executionMode: 'live' });
    expect(prismaMock.ticketThreadEntry.findMany.mock.calls.some(([q]) => q?.where?.isPrivate === false && q?.select?.actorEmail)).toBe(false);
  });

  test('Preview with the sample context: a sensible name, no thread read', async () => {
    await executeDefinition({ workflow, definition, eventContext: sampleEventContext('ticket.handed_over'), executionMode: 'live' });
    expect(sent().textBody).toContain('Hi Requester,');
    expect(prismaMock.ticketThreadEntry.findMany.mock.calls.some(([q]) => q?.select?.actorName)).toBe(false);
  });

  test('the catalogue entry', () => {
    const row = notificationVariableCatalog().find((v) => v.path === 'conversation.greetingNames');
    expect(row).toMatchObject({ label: 'Everyone who wrote on the conversation (first names)', example: 'Alice and Priya', token: '{{ conversation.greetingNames }}' });
  });
});
