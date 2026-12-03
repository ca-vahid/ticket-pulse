/**
 * Held mail, 2 Dec 2026:
 *  1. The burst guard lets a look-alike mail through when it carries a reference
 *     number (invoice, order, PO) none of the run's earlier mails carried: an
 *     invoicing platform sends one "New Invoice from <vendor>" per invoice. At
 *     most 10 such passes per subject per cycle, never for automatic mail.
 *  2. A repeat reminder for an invoice that already has a ticket, from that
 *     ticket's sender, answering a message on that ticket: shadow (default)
 *     records the verdict on the held row; live adds it through Mail review's
 *     "Add to ticket" when the sender's domain passed DMARC.
 * Invented names, example domains and made-up numbers only.
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  ticketThreadEntryOriginal: { create: jest.fn() },
  approvalMessage: { findFirst: jest.fn() },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  requester: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  notificationDelivery: { findFirst: jest.fn() },
  workspace: { findUnique: jest.fn() },
  mailboxHeldMessage: { findMany: jest.fn(), findFirst: jest.fn() },
};
const settings = new Map();
const settingsMock = { get: jest.fn(async (key) => (settings.has(key) ? settings.get(key) : null)), set: jest.fn(), delete: jest.fn() };
const holdMock = { holdMessage: jest.fn(), isKnownMessageId: jest.fn(), recordSkipped: jest.fn(), attach: jest.fn() };
const graphMock = { isConfigured: jest.fn(() => true), getInboxMessagesForIngest: jest.fn(), getMessageAttachments: jest.fn(async () => ({ files: [], skipped: [] })) };
const ticketServiceMock = { createTicket: jest.fn() };
const mirrorServiceMock = { enqueueThreadEntry: jest.fn(), enqueueFieldSync: jest.fn(), getInteractiveClient: jest.fn(async () => null) };
const activityMock = { create: jest.fn() };
const lifecycleMock = { emitTicketEvent: jest.fn(async () => ({ status: 'ok' })) };
const statusMock = {
  resolveBaseStatus: jest.fn(async (_ws, name) => (/closed/i.test(name) ? 'Closed' : /resolved|done/i.test(name) ? 'Resolved' : 'Open')),
  statusNamesForBase: jest.fn(async () => ['Open', 'Pending']),
};
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: { link: jest.fn() } }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: { isConfigured: () => false, upload: jest.fn(), buffersForThreadEntry: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({ default: { answer: jest.fn() }, plusAddressApprovalKey: () => null }));
jest.unstable_mockModule('../src/services/fsHelpdeskAddressService.js', () => ({
  fsHelpdeskAddresses: jest.fn(async () => new Set()), isFreshserviceTenantAddress: () => false, freshserviceWillIngest: async () => false,
}));
jest.unstable_mockModule('../src/services/fsTicketPrefixService.js', () => ({ fsTicketPrefixes: async () => [], default: {} }));
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => ({ ownMailboxAddresses: async () => ['ar-tickets@example.com', 'it-tickets@example.com'] }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: statusMock }));
jest.unstable_mockModule('../src/services/requesterReplyCopyService.js', () => ({ default: {}, copyAgentsOnRequesterReply: jest.fn(async () => ({ sent: true })) }));
jest.unstable_mockModule('../src/services/watcherNotificationService.js', () => ({ default: { notify: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock, emitTicketEvent: lifecycleMock.emitTicketEvent }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/mailboxHoldService.js', () => ({ default: holdMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
const neverNoiseMock = { evaluateNeverNoise: jest.fn(async () => ({ vetoed: false, ruleId: null, ruleName: null })) };
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: neverNoiseMock }));

const { default: ingest, sameInvoiceAttachKey, sameInvoiceAttachMode } = await import('../src/services/mailboxIngestService.js');
const {
  mailReferences, mailReferenceSet, referencesInText, referenceBodyHead, distinctReference, sharedReferences, automaticMailReason,
  senderAuthentication, sameInvoiceThreadVerdict, pickSameInvoiceTicket,
} = await import('../src/utils/mailReferences.js');

const MAILBOX = 'ar-tickets@example.com';
const front = { id: 6, workspaceId: 2, address: MAILBOX, intakeProfile: 'helpdesk', newTicketPolicy: 'create', agentCcIntake: true };
const AGENT = { id: 41, name: 'Alex Rivera', email: 'alex.rivera@example.com' };
const PLATFORM = 'notices@invoicing.example.net';
const BILLER = 'billing@biller.example.org';
const THREAD_ROOT = '<thread-root-1@biller.example.org>';
const DMARC_PASS = 'mx.example.com; spf=pass smtp.mailfrom=biller.example.org; dkim=pass; dmarc=pass action=none header.from=biller.example.org; compauth=pass reason=100';

let seq = 0;
const mail = (over = {}) => {
  seq += 1;
  return {
    id: `msg-${seq}`, subject: 'Hello', from: PLATFORM, fromName: 'Invoicing Platform', to: [MAILBOX], cc: [],
    receivedAt: new Date(), bodyHtml: null, bodyText: 'Hello.', bodyPreview: 'Hello.',
    internetMessageId: `<m-${seq}@mail.example.net>`, inReplyTo: null, references: null, ...over,
  };
};
const invoice = (number, over = {}) => mail({
  subject: 'New Invoice from Example Supplies',
  bodyText: `Invoice details for INV-${number} CA$10.00. Due in 30 days.`,
  bodyPreview: `Invoice details for INV-${number}.`,
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  ingest._heldMessageIds.clear();
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
  prismaMock.ticketThreadEntryOriginal.create.mockResolvedValue({});
  prismaMock.approvalMessage.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.findUnique.mockResolvedValue(null);
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  prismaMock.requester.findUnique.mockResolvedValue(null);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['example.com'] });
  prismaMock.technician.findFirst.mockImplementation(async ({ where }) => (String(where?.email?.equals || '').toLowerCase() === AGENT.email ? AGENT : null));
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.mailboxHeldMessage.findMany.mockResolvedValue([]);
  prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(null);
  holdMock.holdMessage.mockResolvedValue({ id: 31 });
  holdMock.attach.mockResolvedValue({ held: { id: 31 }, ticket: { id: 950 } });
  holdMock.isKnownMessageId.mockResolvedValue(false);
  holdMock.recordSkipped.mockResolvedValue({ id: 77 });
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  ticketServiceMock.createTicket.mockImplementation(async () => ({ id: 700 + seq, displayRef: `TP-${2000 + seq}`, workspaceId: 2 }));
});

// ---------------------------------------------------------------------------
describe('reference numbers (utils/mailReferences.js)', () => {
  test('the shapes an invoice, order or PO number comes in', () => {
    expect(referencesInText('Invoice details for INV-100001 CA$10.00')).toEqual(['INV100001']);
    expect(referencesInText('Invoice #100002 is attached')).toEqual(['100002']);
    expect(referencesInText('Re: invoice no. 100003 overdue')).toEqual(['100003']);
    expect(referencesInText('Invoice number: A-100004')).toEqual(['A100004']);
    expect(referencesInText('Travel Invoice: ABC-X100005 | A. Traveller')).toEqual(['ABCX100005']);
    expect(referencesInText('You have an invoice waiting (nº 300003)')).toEqual(['300003']);
    expect(referencesInText('Order #100008 shipped')).toEqual(['100008']);
    expect(referencesInText('PO 100007 and po-100006')).toEqual(['PO100007', 'PO100006']);
    expect(referencesInText('Purchase order 100009')).toEqual(['100009']);
  });

  test('invoice numbers are told apart from order and PO numbers', () => {
    expect(mailReferenceSet({ subject: 'Invoice INV-200002', bodyText: 'PO 200003 and Order #200004. Receipt #200005.' }))
      .toEqual({ all: ['INV200002', 'PO200003', '200004', '200005'], invoice: ['INV200002'] });
    expect(mailReferenceSet({ subject: 'Reminder (nº 300003)', bodyText: '' }).invoice).toEqual(['300003']);
  });

  test('not references: short numbers, years, months, dates, amounts, words that only start like a keyword', () => {
    expect(referencesInText('Invoice 123 for CA$1,250.00')).toEqual([]);
    expect(referencesInText('Invoice 2026 summary')).toEqual([]);
    expect(referencesInText('Invoice 2026-11 statement')).toEqual([]);
    expect(referencesInText('Order 2026-12-01 confirmed')).toEqual([]);
    expect(referencesInText('Invoice 20261201 run')).toEqual([]);
    expect(referencesInText('Invoice 1234.56 due, order no. 5678,90 paid')).toEqual([]);
    expect(referencesInText('Investment 45678 and Ordering 99887 and Report 12345')).toEqual([]);
    expect(referencesInText('New Invoice from Example Supplies')).toEqual([]);
  });

  test('a mail reads its subject and the first ~2 KB of its body (HTML as text)', () => {
    expect(mailReferences({ subject: 'Invoice INV-500123', bodyText: 'Invoice #500123 attached. Order #660011.' })).toEqual(['INV500123', '500123', '660011']);
    expect(mailReferences({ subject: 'Hi', bodyHtml: '<table><tr><td>Invoice No.</td><td>778899</td></tr></table>' })).toEqual(['778899']);
    expect(mailReferences({ subject: 'Hi', bodyHtml: '<head><title>Invoice 112233</title></head><header>Invoice #445566</header>' })).toEqual(['445566']);
    expect(mailReferences({ subject: 'Hi', bodyText: `${'x'.repeat(3000)} Invoice #445566` })).toEqual([]);
  });

  test('hostile HTML stays fast: unclosed blocks and tags, and very long bodies', () => {
    const started = Date.now();
    referenceBodyHead({ bodyHtml: `<script>${'<'.repeat(400000)}` });
    referenceBodyHead({ bodyHtml: '<p'.repeat(200000) });
    referenceBodyHead({ bodyHtml: `${'<style>a{}</style>'.repeat(20000)}Invoice #445566` });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(referenceBodyHead({ bodyHtml: '<p>Invoice #445566</p><script>var x = 1;' })).toContain('Invoice #445566');
  });

  test('burst comparison is by digits; distinctReference only when none was seen', () => {
    expect(sharedReferences(['INV100001'], ['100001'])).toEqual(['INV100001']);
    expect(distinctReference(['INV100001'], ['INV100002'])).toBe('INV100001');
    expect(distinctReference(['INV100001'], ['INV100001'])).toBeNull();
    expect(distinctReference([], ['INV100001'])).toBeNull();
  });

  test('automatic mail and sender authentication', () => {
    expect(automaticMailReason({ autoSubmitted: 'auto-generated' })).toBe('auto_submitted');
    expect(automaticMailReason({ autoSubmitted: 'no' })).toBeNull();
    expect(automaticMailReason({ precedence: 'bulk' })).toBe('precedence');
    expect(automaticMailReason({ precedence: 'auto_reply' })).toBe('precedence');
    expect(automaticMailReason({ subject: 'Automatic reply: away' })).toBe('autoreply_subject');
    expect(automaticMailReason({ subject: 'New Invoice from Example Supplies' })).toBeNull();
    expect(senderAuthentication(DMARC_PASS)).toBe('pass');
    expect(senderAuthentication('mx.example.com; spf=fail; dmarc=fail action=quarantine; compauth=fail')).toBe('fail');
    expect(senderAuthentication('mx.example.com; dmarc=none; compauth=pass reason=105')).toBe('pass');
    expect(senderAuthentication(null)).toBe('missing');
  });
});

// ---------------------------------------------------------------------------
describe('the verdict per ticket, and one ticket only', () => {
  const TICKET = { id: 950, workspaceId: 2, status: 'Open' };
  const base = {
    workspaceId: 2, ticket: TICKET, baseStatus: 'Open', endedAt: null, sender: BILLER, senderIsOurs: false, ticketSenders: [BILLER],
    mailInvoiceRefs: ['INV100001'], ticketRefs: ['INV100001'], threadIds: [THREAD_ROOT], ticketMessageIds: [THREAD_ROOT],
  };

  test('passes with every fact in place', () => {
    expect(sameInvoiceThreadVerdict(base)).toEqual({ attach: true, why: 'same_invoice_same_thread', refs: ['INV100001'], evidence: 'message_on_ticket', quiet: false });
  });

  test('numbers compare as whole tokens; every invoice number must be on the ticket; an order number alone never counts', () => {
    expect(sameInvoiceThreadVerdict({ ...base, ticketRefs: ['PO100001'] })).toMatchObject({ attach: false, why: 'invoice_reference_not_on_ticket' });
    expect(sameInvoiceThreadVerdict({ ...base, mailInvoiceRefs: ['INV100001', 'INV100002'] })).toMatchObject({ attach: false, why: 'invoice_reference_not_on_ticket' });
    expect(sameInvoiceThreadVerdict({ ...base, mailInvoiceRefs: [] })).toMatchObject({ attach: false, why: 'no_invoice_reference' });
  });

  test('thread evidence is an exact message id on the ticket, nothing else', () => {
    expect(sameInvoiceThreadVerdict({ ...base, ticketMessageIds: ['<other@biller.example.org>'] })).toMatchObject({ attach: false, why: 'no_threading_evidence' });
    expect(sameInvoiceThreadVerdict({ ...base, threadIds: [] })).toMatchObject({ attach: false, why: 'no_threading_evidence' });
  });

  test('closed: quietly within 30 days, never after; base status decides', () => {
    const week = new Date(Date.now() - 7 * 86400000);
    expect(sameInvoiceThreadVerdict({ ...base, ticket: { ...TICKET, status: 'Done' }, baseStatus: 'Resolved', endedAt: week })).toMatchObject({ attach: true, quiet: true });
    expect(sameInvoiceThreadVerdict({ ...base, baseStatus: 'Closed', endedAt: new Date(Date.now() - 40 * 86400000) })).toMatchObject({ attach: false, why: 'closed_long_ago' });
  });

  test('other workspace, deleted, merged, our own sender, a different sender: never', () => {
    expect(sameInvoiceThreadVerdict({ ...base, ticket: { ...TICKET, workspaceId: 3 } })).toMatchObject({ why: 'other_workspace' });
    expect(sameInvoiceThreadVerdict({ ...base, ticket: { ...TICKET, status: 'Deleted' } })).toMatchObject({ why: 'ticket_gone' });
    expect(sameInvoiceThreadVerdict({ ...base, merged: true })).toMatchObject({ why: 'ticket_gone' });
    expect(sameInvoiceThreadVerdict({ ...base, senderIsOurs: true })).toMatchObject({ why: 'our_own_sender' });
    expect(sameInvoiceThreadVerdict({ ...base, sender: 'someone@example.org' })).toMatchObject({ why: 'other_sender' });
  });

  test('pickSameInvoiceTicket: exactly one passing ticket, else none', () => {
    const yes = { attach: true, refs: ['INV100001'], evidence: 'message_on_ticket', quiet: false };
    expect(pickSameInvoiceTicket([{ ticketId: 1, verdict: yes }, { ticketId: 2, verdict: { attach: false, why: 'other_sender' } }])).toMatchObject({ attach: true, ticketId: 1 });
    expect(pickSameInvoiceTicket([{ ticketId: 1, verdict: yes }, { ticketId: 2, verdict: yes }])).toEqual({ attach: false, why: 'several_tickets_pass', ticketIds: [1, 2] });
    expect(pickSameInvoiceTicket([])).toEqual({ attach: false, why: 'no_candidate' });
  });
});

// ---------------------------------------------------------------------------
describe('1. burst guard: distinct invoices are not a burst', () => {
  test('seven same-subject mails with seven different invoice numbers in a few minutes: seven tickets, none held', async () => {
    const senderCreates = new Map();
    const outcomes = [];
    for (let i = 1; i <= 7; i += 1) outcomes.push(await ingest.processEmail(front, invoice(`10000${i}`), senderCreates));
    expect(outcomes).toEqual(Array(7).fill('created'));
    expect(holdMock.holdMessage).not.toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('burst guard: distinct reference INV100004, not a duplicate'));
  });

  test('five identical mails with no number: held from the 4th, as before', async () => {
    const senderCreates = new Map();
    const outcomes = [];
    for (let i = 0; i < 5; i += 1) outcomes.push(await ingest.processEmail(front, mail({ subject: 'Backup job failed', bodyText: 'The nightly job failed.' }), senderCreates));
    expect(outcomes).toEqual(['created', 'created', 'created', 'held', 'held']);
    expect(holdMock.holdMessage.mock.calls[0][2]).toMatchObject({ reason: 'sender_burst', decision: { rule: 'sender_burst', details: { kind: 'same_subject', cap: 3 } } });
  });

  test('a sender a never_noise rule vouches for is never held as a burst (outage backup alerts)', async () => {
    neverNoiseMock.evaluateNeverNoise.mockResolvedValue({ vetoed: true, ruleId: 9, ruleName: 'Monitoring backup' });
    try {
      const senderCreates = new Map();
      const outcomes = [];
      for (let i = 0; i < 5; i += 1) outcomes.push(await ingest.processEmail(front, mail({ subject: 'Backup job failed', bodyText: 'The nightly job failed.' }), senderCreates));
      expect(outcomes).toEqual(Array(5).fill('created'));
      expect(holdMock.holdMessage).not.toHaveBeenCalled();
      expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('never-noise rule "Monitoring backup"'));
    } finally {
      neverNoiseMock.evaluateNeverNoise.mockResolvedValue({ vetoed: false, ruleId: null, ruleName: null });
    }
  });

  test('a failed never-noise lookup keeps the burst hold', async () => {
    neverNoiseMock.evaluateNeverNoise.mockRejectedValueOnce(new Error('db down'));
    const senderCreates = new Map();
    const outcomes = [];
    for (let i = 0; i < 4; i += 1) outcomes.push(await ingest.processEmail(front, mail({ subject: 'Backup job failed', bodyText: 'The nightly job failed.' }), senderCreates));
    expect(outcomes).toEqual(['created', 'created', 'created', 'held']);
  });

  test('repeats of the same invoice number are still a burst', async () => {
    const senderCreates = new Map();
    const outcomes = [];
    for (let i = 0; i < 5; i += 1) outcomes.push(await ingest.processEmail(front, invoice('500123'), senderCreates));
    expect(outcomes).toEqual(['created', 'created', 'created', 'held', 'held']);
  });

  test('after three distinct invoices, a repeat of the first is held and a new one passes', async () => {
    const senderCreates = new Map();
    for (const n of ['610001', '610002', '610003']) expect(await ingest.processEmail(front, invoice(n), senderCreates)).toBe('created');
    expect(await ingest.processEmail(front, invoice('610001'), senderCreates)).toBe('held');
    expect(await ingest.processEmail(front, invoice('610004'), senderCreates)).toBe('created');
  });

  test('at most 10 distinct-reference passes per subject per cycle', async () => {
    const senderCreates = new Map();
    const outcomes = [];
    for (let i = 0; i < 15; i += 1) outcomes.push(await ingest.processEmail(front, invoice(String(700001 + i)), senderCreates));
    expect(outcomes).toEqual([...Array(13).fill('created'), 'held', 'held']);
    expect(holdMock.holdMessage.mock.calls[0][2]).toMatchObject({ reason: 'sender_burst', decision: { details: { kind: 'same_subject' } } });
  });

  test('mail marked automatic (Auto-Submitted, Precedence bulk) never gets the pass', async () => {
    for (const marks of [{ autoSubmitted: 'auto-generated' }, { precedence: 'bulk' }]) {
      holdMock.holdMessage.mockClear();
      const senderCreates = new Map();
      const outcomes = [];
      for (let i = 0; i < 5; i += 1) outcomes.push(await ingest.processEmail(front, invoice(String(800001 + i), marks), senderCreates));
      expect(outcomes).toEqual(['created', 'created', 'created', 'held', 'held']);
    }
  });
});

// ---------------------------------------------------------------------------
describe('2. a repeat reminder answering a message on its ticket', () => {
  const OPEN = {
    id: 950, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 3100, status: 'Open', subject: 'You have received a new invoice (nº 300003)',
    descriptionText: 'Invoice nº 300003 from Example Catering, CA$40.00', requesterId: 5, ccEmails: [], createdAt: new Date(Date.now() - 3 * 86400000),
    category: null, internalCategory: null, requester: { id: 5, email: BILLER, name: 'Example Catering' },
  };
  const reminder = (over = {}) => mail({
    from: BILLER, fromName: 'Example Catering', subject: 'You have an invoice waiting (nº 300003)',
    bodyText: 'A friendly reminder: invoice nº 300003 for CA$40.00 is waiting.', references: THREAD_ROOT, authenticationResults: DMARC_PASS, ...over,
  });
  // The ticket was opened from the hold queue ("Create ticket"): that held row keeps the opening mail's References.
  const withTickets = (...tickets) => {
    prismaMock.ticket.findMany.mockImplementation(async ({ where }) => (where?.status?.notIn ? tickets : []));
    prismaMock.ticket.findFirst.mockImplementation(async ({ where }) => tickets.find((t) => where?.id === t.id && where?.workspaceId === t.workspaceId) || null);
    prismaMock.ticket.findUnique.mockImplementation(async ({ where }) => tickets.find((t) => where?.id === t.id) || null);
    prismaMock.mailboxHeldMessage.findMany.mockImplementation(async ({ where }) => (tickets.some((t) => t.id === where?.resolvedTicketId) ? [{ internetMessageId: `<opening-${where.resolvedTicketId}@biller.example.org>`, status: 'created' }] : []));
    prismaMock.mailboxHeldMessage.findFirst.mockImplementation(async ({ where }) => (tickets.some((t) => t.id === where?.resolvedTicketId) ? { emailPayload: { references: THREAD_ROOT } } : null));
  };
  const heldDecision = () => holdMock.holdMessage.mock.calls[0][2];

  test('default (setting unset) is shadow: held as today, with the would-be verdict on the row', async () => {
    expect(await sameInvoiceAttachMode(2)).toBe('shadow');
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('held');
    expect(holdMock.attach).not.toHaveBeenCalled();
    expect(heldDecision()).toMatchObject({
      reason: 'possible_follow_up', bestGuessTicketId: 950,
      decision: { rule: 'possible_follow_up', details: { sameInvoice: { mode: 'shadow', wouldAttach: true, ticketId: 950, refs: ['300003'], evidence: 'message_on_ticket', quiet: false, auth: 'pass' } } },
    });
  });

  test('live: written as a held row and added through Mail review’s attach, resolved by auto:same_invoice_thread', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    holdMock.holdMessage.mockResolvedValue({ id: 55 });
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('reply');
    expect(heldDecision().decision.details.sameInvoice).toMatchObject({ mode: 'live', wouldAttach: true, applied: true, ticketId: 950 });
    expect(holdMock.attach).toHaveBeenCalledWith(55, 950, expect.objectContaining({ email: 'auto:same_invoice_thread' }), { workspaceId: 2 });
    expect(ticketServiceMock.createTicket).not.toHaveBeenCalled();
  });

  test('live, ticket resolved a week ago: added quietly (no reopen)', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets({ ...OPEN, status: 'Resolved', resolvedAt: new Date(Date.now() - 7 * 86400000) });
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('reply');
    expect(holdMock.attach).toHaveBeenCalledWith(31, 950, expect.anything(), { workspaceId: 2, reopen: false });
  });

  test('live, closed more than 30 days ago: held for a person', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets({ ...OPEN, status: 'Closed', closedAt: new Date(Date.now() - 40 * 86400000) });
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('held');
    expect(holdMock.attach).not.toHaveBeenCalled();
    expect(heldDecision().decision.details.sameInvoice).toMatchObject({ wouldAttach: false, why: 'closed_long_ago' });
  });

  test('live, sender not authenticated (no Authentication-Results, or DMARC failed): held, and the row says why', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder({ authenticationResults: null }), new Map())).toBe('held');
    expect(heldDecision().decision.details.sameInvoice).toMatchObject({ wouldAttach: true, auth: 'missing', heldBecause: 'sender_not_authenticated' });
    holdMock.holdMessage.mockClear();
    expect(await ingest.processEmail(front, reminder({ authenticationResults: 'mx.example.com; dmarc=fail; compauth=fail' }), new Map())).toBe('held');
    expect(holdMock.attach).not.toHaveBeenCalled();
  });

  test('live, two candidate tickets both pass: held (only exactly one may)', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets(OPEN, { ...OPEN, id: 951, nativeNumber: 3101 });
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('held');
    expect(holdMock.attach).not.toHaveBeenCalled();
    expect(heldDecision().decision.details.sameInvoice).toMatchObject({ wouldAttach: false, why: 'several_tickets_pass', ticketIds: [950, 951] });
  });

  test('live, references on the sender’s side only (nothing on the ticket answers them): held', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder({ references: '<another-root@biller.example.org>' }), new Map())).toBe('held');
    expect(heldDecision().decision.details.sameInvoice).toMatchObject({ wouldAttach: false, why: 'no_threading_evidence' });
  });

  test('live, a different sender, or a different invoice number: held', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder({ from: 'reminders@biller.example.org' }), new Map())).toBe('held');
    withTickets({ ...OPEN, subject: 'Payment reminder - Example Catering', descriptionText: 'Invoice nº 300099 for CA$80.00' });
    expect(await ingest.processEmail(front, reminder({ subject: 'Payment reminder - Example Catering' }), new Map())).toBe('held');
    expect(holdMock.attach).not.toHaveBeenCalled();
  });

  test('a PO number alone never qualifies: held, nothing recorded', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets({ ...OPEN, subject: 'Payment reminder - PO 400004', descriptionText: 'PO 400004' });
    expect(await ingest.processEmail(front, reminder({ subject: 'Payment reminder - PO 400004', bodyText: 'Please pay PO 400004.' }), new Map())).toBe('held');
    expect(heldDecision().decision.details.sameInvoice).toBeUndefined();
  });

  test('off, or a failed settings read: held as before, nothing recorded', async () => {
    settings.set(sameInvoiceAttachKey(2), 'off');
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('held');
    expect(heldDecision().decision.details.sameInvoice).toBeUndefined();
    settingsMock.get.mockRejectedValueOnce(new Error('db down'));
    expect(await sameInvoiceAttachMode(2)).toBe('off');
    settings.set(sameInvoiceAttachKey(2), 'sometimes');
    expect(await sameInvoiceAttachMode(2)).toBe('off');
  });

  test('live, the add fails after the row was written: the row stays held for a person', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    holdMock.attach.mockRejectedValueOnce(new Error('ticket locked'));
    withTickets(OPEN);
    expect(await ingest.processEmail(front, reminder(), new Map())).toBe('held');
    expect(holdMock.holdMessage).toHaveBeenCalledTimes(1);
  });

  test('an agent’s mail is never added this way', async () => {
    settings.set(sameInvoiceAttachKey(2), 'live');
    withTickets({ ...OPEN, requester: { id: 5, email: AGENT.email, name: AGENT.name } });
    const outcome = await ingest.processEmail(front, reminder({ from: AGENT.email, fromName: AGENT.name, to: ['client@catering.example.org'], cc: [MAILBOX] }), new Map());
    expect(outcome).not.toBe('reply');
    expect(holdMock.attach).not.toHaveBeenCalled();
  });
});
