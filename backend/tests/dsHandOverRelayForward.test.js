/**
 * DS hand-over relay (Dec 2026):
 *   A. The hand-over forward relays the WHOLE public conversation, Outlook
 *      style: the note, every public message newest first under its own
 *      From/Sent/To/Cc/Subject block, the original request last. No 5-entry
 *      cap; a long conversation keeps the newest messages inline and rides in
 *      full as an .html file.
 *   C. `conversation_participants` ("Everyone on the conversation"): the
 *      requester, the ticket's To/Cc and everyone on its public mail —
 *      including someone added on a later reply-all — less our mailboxes, our
 *      agents, the hand-over team and automated addresses.
 * Invented names and addresses only (example.com, ourco.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  ticket: { findUnique: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
  ticketActivity: { findMany: jest.fn() },
  technician: { findMany: jest.fn() },
  teamForward: { findMany: jest.fn() },
  mailboxConnection: { findMany: jest.fn() },
};
const settingsMock = { get: jest.fn(async () => null) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const {
  buildHandOverForwardHtml, isPublicConversationMessage, handOverMessages, formatPacificLong,
} = await import('../src/services/handOverForward.js');
const {
  conversationCandidates, filterConversationParticipants, resolveConversationParticipants,
} = await import('../src/services/conversationParticipantsService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');

const IT = 'it@ourco.example';
const ALICE = 'alice.example@ourco.example';
const RAFA = 'rafael.example@personal.example';
const BOB = 'bob.example@ourco.example';
const CAROL = 'carol.example@ourco.example';
const ADA = 'ada.agent@ourco.example';
const TEAM = 'helpdesk@solutions.example';

const TICKET = {
  id: 880, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 3101, subject: 'Power app form fails',
  createdAt: new Date('2026-12-01T17:00:00Z'),
  description: '<p>The form errors on submit.</p>', descriptionText: 'The form errors on submit.',
  ccEmails: [RAFA, CAROL], toEmails: [IT],
  requester: { name: 'Alice Example', email: ALICE },
};
const at = (iso) => new Date(iso);
const ENTRIES = [
  // The mail-born ticket's first entry IS the description.
  {
    id: 1, source: 'email_inbound', eventType: 'original_email', isPrivate: false, visibility: 'public', authorType: 'requester',
    actorName: 'Alice Example', actorEmail: ALICE, occurredAt: at('2026-12-01T17:00:00Z'), emailMessageId: '<orig@ourco.example>',
    bodyText: 'The form errors on submit.', rawPayload: { to_emails: [IT], cc_emails: [RAFA, CAROL] },
  },
  {
    id: 2, source: 'email_inbound', eventType: 'reply', isPrivate: false, visibility: 'public', authorType: 'requester',
    actorName: 'Rafael Example', actorEmail: RAFA, occurredAt: at('2026-12-01T18:00:00Z'), emailMessageId: '<rafael@personal.example>',
    bodyHtml: '<p>Looping in Bob, he owns the form.</p>', bodyText: 'Looping in Bob, he owns the form.',
    rawPayload: { to_emails: [ALICE, IT], cc_emails: [CAROL, BOB] },
  },
  {
    id: 3, source: 'ticketpulse_user', eventType: 'note', isPrivate: true, visibility: 'private', authorType: 'agent',
    actorName: 'Ada Agent', actorEmail: ADA, occurredAt: at('2026-12-01T18:30:00Z'), bodyText: 'INTERNAL: probably a DS thing',
  },
  {
    id: 4, source: 'ticketpulse_user', eventType: 'reply', isPrivate: false, visibility: 'public', authorType: 'agent',
    actorName: 'Ada Agent', actorEmail: ADA, occurredAt: at('2026-12-01T19:00:00Z'), bodyText: 'We are looking at it.',
    rawPayload: { to_emails: [ALICE], cc_emails: [RAFA, CAROL, BOB] },
  },
  {
    id: 5, source: 'ticketpulse_user', eventType: 'reply', isPrivate: false, visibility: 'public', authorType: 'system',
    actorName: 'Workflow: Ticket received', actorEmail: null, occurredAt: at('2026-12-01T17:01:00Z'), bodyText: 'We received your request.',
    rawPayload: { kind: 'workflow_email', to_emails: [ALICE] },
  },
  {
    id: 6, source: 'freshservice_activity', eventType: 'status_event', isPrivate: false, authorType: 'system',
    actorName: 'FreshService', occurredAt: at('2026-12-01T19:05:00Z'), bodyText: 'set Status as Pending',
  },
  {
    id: 7, source: 'email_inbound', eventType: 'reply', isPrivate: false, visibility: 'public', authorType: 'requester',
    actorName: 'Carol Example', actorEmail: CAROL, occurredAt: at('2026-12-01T20:00:00Z'), bodyText: 'Same problem here.',
    rawPayload: { to_emails: [RAFA, IT], cc_emails: [ALICE, BOB, 'no-reply@vendor.example'] },
  },
];

describe('A. which entries are public conversation messages', () => {
  test('mail in and agent replies out; never notes, system/activity lines or workflow notices', () => {
    const kept = ENTRIES.filter(isPublicConversationMessage).map((e) => e.id);
    expect(kept).toEqual([1, 2, 4, 7]);
    expect(isPublicConversationMessage({ eventType: 'handover', isPrivate: true, bodyText: 'Handed over' })).toBe(false);
    expect(isPublicConversationMessage({ eventType: 'forward', isPrivate: false, bodyText: 'Forwarded' })).toBe(false);
    expect(isPublicConversationMessage({ eventType: 'customer_reply', isPrivate: false, bodyText: 'Hello' })).toBe(true);
    expect(isPublicConversationMessage({ eventType: 'reply', isPrivate: false, bodyText: '' })).toBe(false);
  });

  test('the original_email entry is the description, so it is not repeated as a message', () => {
    const { messages, originalEntry } = handOverMessages(TICKET, ENTRIES);
    expect(originalEntry.id).toBe(1);
    expect(messages.map((e) => e.id)).toEqual([7, 4, 2]);
  });

  test('a requester entry repeating the description at creation time is dropped (no original_email entry)', () => {
    const twin = { ...ENTRIES[1], id: 9, actorEmail: ALICE, actorName: 'Alice Example', occurredAt: at('2026-12-01T17:00:30Z'), emailMessageId: null, bodyHtml: null, bodyText: 'The form errors on submit.' };
    const { messages } = handOverMessages(TICKET, [twin, ENTRIES[1]]);
    expect(messages.map((e) => e.id)).toEqual([2]);
  });
});

describe('A. the forward body', () => {
  const build = (over = {}) => buildHandOverForwardHtml({
    ticket: TICKET, entries: ENTRIES, noteBlock: '<p>Please take this one</p>', descriptionHtml: '<p>The form errors on submit.</p>', toAddress: IT, ...over,
  });

  test('note, then every public message newest first with full headers, then the original request last', () => {
    const { html, attachment, messageCount, inlineCount } = build();
    expect(attachment).toBeNull();
    expect(messageCount).toBe(3);
    expect(inlineCount).toBe(3);
    const pos = (s) => html.indexOf(s);
    expect(pos('Please take this one')).toBe(3);
    expect(pos('Same problem here.')).toBeLessThan(pos('We are looking at it.'));
    expect(pos('We are looking at it.')).toBeLessThan(pos('Looping in Bob'));
    expect(pos('Looping in Bob')).toBeLessThan(pos('The form errors on submit.'));
    // Rafael's message: Outlook header block with To and Cc (Bob was added here).
    expect(html).toContain(`<b>From:</b> Rafael Example &lt;${RAFA}&gt;<br/><b>Sent:</b> ${formatPacificLong(ENTRIES[1].occurredAt)}`
      + `<br/><b>To:</b> Alice Example &lt;${ALICE}&gt;; ${IT}<br/><b>Cc:</b> Carol Example &lt;${CAROL}&gt;; ${BOB}<br/><b>Subject:</b> Power app form fails`);
    // The original: From the requester, Sent at creation (Pacific, whichever tzdata is loaded), To the mailbox, Cc the original Cc.
    expect(html).toContain(`<b>From:</b> Alice Example &lt;${ALICE}&gt;<br/><b>Sent:</b> ${formatPacificLong(TICKET.createdAt)}<br/><b>To:</b> ${IT}`
      + `<br/><b>Cc:</b> Rafael Example &lt;${RAFA}&gt;; Carol Example &lt;${CAROL}&gt;`);
    expect(html.lastIndexOf('<b>From:</b>')).toBe(html.indexOf(`<b>From:</b> Alice Example &lt;${ALICE}&gt;<br/><b>Sent:</b> Tuesday`));
    // The top-border quote style for every header.
    expect(html.match(/border-top:solid #E1E1E1 1\.0pt/g)).toHaveLength(4);
    // Never internal notes, system lines or our own notices.
    expect(html).not.toContain('INTERNAL');
    expect(html).not.toContain('set Status as Pending');
    expect(html).not.toContain('We received your request.');
    // The description appears once.
    expect(html.split('The form errors on submit.')).toHaveLength(2);
  });

  test('a header without Cc has no Cc line; no 5-message cap', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: 100 + i, source: 'email_inbound', eventType: 'reply', isPrivate: false, authorType: 'requester', actorName: 'Alice Example', actorEmail: ALICE,
      occurredAt: new Date(Date.UTC(2026, 11, 2, i)), bodyText: `Message number ${i}.`, rawPayload: { to_emails: [IT] },
    }));
    const { html, messageCount } = buildHandOverForwardHtml({ ticket: { ...TICKET, ccEmails: [] }, entries: many, toAddress: IT });
    expect(messageCount).toBe(12);
    for (let i = 0; i < 12; i += 1) expect(html).toContain(`Message number ${i}.`);
    expect(html).not.toContain('<b>Cc:</b>');
  });

  test('size guard: newest messages inline, the line about the file, the full conversation attached; never throws', () => {
    const long = Array.from({ length: 40 }, (_, i) => ({
      id: 200 + i, source: 'email_inbound', eventType: 'reply', isPrivate: false, authorType: 'requester', actorName: 'Bob Example', actorEmail: BOB,
      occurredAt: new Date(Date.UTC(2026, 11, 3, 0, i)), bodyText: `Reply ${i}: ${'lorem ipsum '.repeat(1500)}`,
    }));
    const res = buildHandOverForwardHtml({
      ticket: TICKET, entries: long, toAddress: IT, maxChars: 60000, descriptionHtml: '<p>The form errors on submit.</p>',
    });
    expect(res.html.length).toBeLessThanOrEqual(60000);
    expect(res.inlineCount).toBeGreaterThan(0);
    expect(res.inlineCount).toBeLessThan(40);
    expect(res.html).toContain('Earlier messages are in the attached file.');
    expect(res.html).toContain('Reply 39:');
    expect(res.html).not.toContain('Reply 0:');
    // The original request still closes the e-mail.
    expect(res.html.indexOf('Earlier messages are in the attached file.')).toBeLessThan(res.html.indexOf('The form errors on submit.'));
    expect(res.attachment).toMatchObject({ name: 'TP-3101-conversation.html', contentType: 'text/html' });
    expect(res.attachment.content).toContain('Reply 0:');
    expect(res.attachment.content).toContain('Reply 39:');
    expect(res.attachment.content.startsWith('<!doctype html>')).toBe(true);
  });

  test('the file itself had to leave the oldest out: the line says how many it has', () => {
    const long = Array.from({ length: 40 }, (_, i) => ({
      id: 400 + i, source: 'email_inbound', eventType: 'reply', isPrivate: false, actorName: 'Bob Example', actorEmail: BOB,
      occurredAt: new Date(Date.UTC(2026, 11, 3, 0, i)), bodyText: `Reply ${i}: ${'lorem ipsum '.repeat(1500)}`,
    }));
    const res = buildHandOverForwardHtml({
      ticket: TICKET, entries: long, toAddress: IT, maxChars: 60000, maxFileBytes: 250000, descriptionHtml: '<p>The form errors on submit.</p>',
    });
    expect(res.attachment).not.toBeNull();
    expect(res.fileMessageCount).toBeGreaterThan(0);
    expect(res.fileMessageCount).toBeLessThan(40);
    expect(Buffer.byteLength(res.attachment.content)).toBeLessThanOrEqual(250000);
    expect(res.html).toContain(`The attached file has the latest ${res.fileMessageCount} messages; older ones are on the ticket.`);
    expect(res.html).not.toContain('Earlier messages are in the attached file.');
    expect(res.attachment.content).toContain('Reply 39:');
    expect(res.attachment.content).not.toContain('Reply 0:');
  });

  test('no room for a file: the line says the earlier messages are on the ticket', () => {
    const long = Array.from({ length: 10 }, (_, i) => ({
      id: 300 + i, source: 'email_inbound', eventType: 'reply', isPrivate: false, actorName: 'Bob Example', actorEmail: BOB,
      occurredAt: new Date(Date.UTC(2026, 11, 3, 0, i)), bodyText: 'x'.repeat(3900),
    }));
    const res = buildHandOverForwardHtml({ ticket: TICKET, entries: long, toAddress: IT, maxChars: 12000, maxFileBytes: 0 });
    expect(res.attachment).toBeNull();
    expect(res.html).toContain('they are on the ticket');
  });
});

describe('A. reading the thread for a hand-over', () => {
  test('public entries only, the NEWEST up to the cap, handed back oldest first', async () => {
    const { default: ticketThreadRepository } = await import('../src/services/ticketThreadRepository.js');
    prismaMock.ticketThreadEntry.findMany.mockResolvedValueOnce([{ id: 9 }, { id: 8 }, { id: 7 }]);
    const rows = await ticketThreadRepository.listForTicket(880, { limit: 3, publicOnly: true, newest: true });
    expect(rows.map((r) => r.id)).toEqual([7, 8, 9]);
    expect(prismaMock.ticketThreadEntry.findMany).toHaveBeenLastCalledWith({
      where: { ticketId: 880, OR: [{ isPrivate: false }, { isPrivate: null }] },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    // The default read is unchanged.
    prismaMock.ticketThreadEntry.findMany.mockResolvedValueOnce([]);
    await ticketThreadRepository.listForTicket(880);
    expect(prismaMock.ticketThreadEntry.findMany).toHaveBeenLastCalledWith({ where: { ticketId: 880 }, orderBy: { occurredAt: 'asc' }, take: 200 });
  });
});

describe('C. everyone on the conversation', () => {
  test('candidates: requester, ticket To/Cc, then every public entry\'s sender, To and Cc (private entries ignored)', () => {
    const list = conversationCandidates(TICKET, ENTRIES);
    expect(list).toEqual([ALICE, IT, RAFA, CAROL, BOB, ADA, 'no-reply@vendor.example']);
    expect(conversationCandidates({}, [{ isPrivate: true, actorEmail: 'secret@example.com', rawPayload: { to_emails: ['vendor@example.com'] } }])).toEqual([]);
  });

  test('the filter: our mailboxes (any +tag), agents, the hand-over team and automated addresses are left out', () => {
    const { list, leftOff } = filterConversationParticipants(
      [ALICE, 'it+tp3101@ourco.example', RAFA, CAROL, BOB, ADA, TEAM, 'mailer-daemon@ourco.example', 'noreply@vendor.example', 'do-not-reply@vendor.example'],
      { own: [IT], agents: new Set([ADA]), partner: new Set([TEAM, RAFA]) },
    );
    expect(list).toEqual([ALICE, CAROL, BOB]);
    expect(leftOff).toMatchObject({ ownMailbox: 1, agent: 1, partnerTeam: 2, automated: 3 });
  });

  test('capped at 25', () => {
    const many = Array.from({ length: 30 }, (_, i) => `person${i}@example.com`);
    const { list, leftOff } = filterConversationParticipants(many);
    expect(list).toHaveLength(25);
    expect(leftOff.overLimit).toBe(5);
  });

  describe('resolve (with the database)', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      invalidateOwnMailboxCache();
      teamForwardService.resetPartnerCache();
      prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 1, address: IT }]);
      prismaMock.ticket.findUnique.mockResolvedValue({
        ...TICKET, replyCcEmails: [], handedOverTo: 'Example Solutions Team', requester: { email: ALICE, unattended: false },
      });
      prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.source === 'ticketpulse_user' ? [] : ENTRIES.filter((e) => !e.isPrivate)));
      prismaMock.ticketActivity.findMany.mockResolvedValue([]);
      prismaMock.technician.findMany.mockResolvedValue([{ email: ADA }]);
      prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: TEAM, memberEmails: [RAFA] }]);
    });

    test('includes Bob (added on a later reply-all, only in an entry\'s payload); leaves out the mailbox, the agent, the team member and no-reply', async () => {
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list).toEqual([ALICE, CAROL, BOB]);
      expect(res.list).not.toContain(RAFA);
      // Only ACTIVE technicians are left out.
      expect(prismaMock.technician.findMany.mock.calls[0][0].where).toMatchObject({ isActive: true });
    });

    test('an inactive technician row Cc\'d on a later reply-all IS included; an active one is not', async () => {
      const SENIOR = 'sam.senior@ourco.example';
      const techRows = [{ email: ADA, isActive: true }, { email: SENIOR, isActive: false }];
      prismaMock.technician.findMany.mockImplementation(async ({ where }) => techRows
        .filter((t) => where.email.in.includes(t.email) && (where.isActive === undefined || t.isActive === where.isActive))
        .map(({ email }) => ({ email })));
      prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.source === 'ticketpulse_user' ? [] : [
        ...ENTRIES.filter((e) => !e.isPrivate),
        { actorEmail: CAROL, isPrivate: false, occurredAt: at('2026-12-02T10:00:00Z'), rawPayload: { cc_emails: [SENIOR, ADA] } },
      ]));
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list).toContain(SENIOR);
      expect(res.list).not.toContain(ADA);
    });

    test('a team member who is the ticket\'s own requester stays on', async () => {
      prismaMock.ticket.findUnique.mockResolvedValue({
        ...TICKET, replyCcEmails: [], handedOverTo: 'Example Solutions Team', requester: { email: RAFA, unattended: false },
      });
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list[0]).toBe(RAFA);
      expect(res.list).not.toContain(TEAM);
    });

    test('the hand-over team cannot be read: fails closed (nobody, unavailable "partner")', async () => {
      prismaMock.teamForward.findMany.mockRejectedValue(new Error('db down'));
      expect(await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } }))
        .toMatchObject({ list: [], unavailable: 'partner' });
    });

    test('a ticket not handed over never needs the teams (a failing team read is no error there)', async () => {
      prismaMock.teamForward.findMany.mockRejectedValue(new Error('db down'));
      prismaMock.ticket.findUnique.mockResolvedValue({ ...TICKET, replyCcEmails: [], handedOverTo: null, requester: { email: ALICE } });
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list).toEqual([ALICE, RAFA, CAROL, BOB]);
    });

    test('not handed over: a DS member is just a person on the conversation', async () => {
      prismaMock.ticket.findUnique.mockResolvedValue({ ...TICKET, replyCcEmails: [], handedOverTo: null, requester: { email: ALICE } });
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list).toContain(RAFA);
    });

    test('someone an agent took off the Cc stays off', async () => {
      prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.source === 'ticketpulse_user'
        ? [{ occurredAt: at('2026-12-01T21:00:00Z'), rawPayload: { cc_removed: [BOB] } }]
        : ENTRIES.filter((e) => !e.isPrivate)));
      const res = await resolveConversationParticipants({ ticket: { id: 880, workspaceId: 1 }, workspace: { id: 1 } });
      expect(res.list).not.toContain(BOB);
    });

    test('fails safe: the technician check failing reaches nobody; Preview\'s sample (no ticket id) is an empty list', async () => {
      prismaMock.technician.findMany.mockRejectedValue(new Error('db down'));
      expect(await resolveConversationParticipants({ ticket: { id: 880 }, workspace: { id: 1 } })).toMatchObject({ list: [], unavailable: 'agents' });
      expect(await resolveConversationParticipants({ ticket: { subject: 'Sample' } })).toEqual({ list: [], leftOff: {} });
      expect(await resolveConversationParticipants(null)).toEqual({ list: [], leftOff: {} });
    });
  });
});
