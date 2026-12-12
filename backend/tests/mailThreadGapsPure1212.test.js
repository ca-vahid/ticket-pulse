/**
 * Mail thread gaps (12 Dec 2026), the pure parts: the subject normaliser that
 * peels reply prefixes and outside-mail tags, candidate scoring, who-is-in-common,
 * and the Mail review grouping of one conversation's held mail.
 * Invented names only (Northwind Forensics, example.com).
 */
import { jest } from '@jest/globals';

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { normalizeThreadSubject, isDistinctiveSubject } = await import('../src/utils/threadSubject.js');
const { groupHeldConversations, groupTicketId } = await import('../src/utils/heldConversationGroups.js');
const {
  scoreCandidate, sharedParticipants, mailParticipants, referenceIdsOf, mailThreadStamp, conversationIdOf,
} = await import('../src/services/mailConversationService.js');

describe('normalizeThreadSubject', () => {
  test.each([
    ['Re: [ext] ***    Re: Incident follow-up', 'incident follow-up'],
    ['RE: [EXTERNAL] Incident follow-up', 'incident follow-up'],
    ['[External] Re: Incident follow-up', 'incident follow-up'],
    ['[External Email] AW: incident   follow-up', 'incident follow-up'],
    ['(External) RE[2]: Incident follow-up', 'incident follow-up'],
    ['EXTERNAL: Fwd: Incident follow-up', 'incident follow-up'],
    ['Caution: External email - Incident follow-up', 'incident follow-up'],
    ['*** Re: Re: FW: Incident follow-up ***', 'incident follow-up'],
    ['Re: Incident follow-up [TP-4100]', 'incident follow-up'],
    ['SV: [EXT] Re: Northwind Forensics: standing by', 'northwind forensics: standing by'],
    ['Incident follow-up', 'incident follow-up'],
  ])('%s → %s', (raw, want) => {
    expect(normalizeThreadSubject(raw)).toBe(want);
  });

  test('a subject that is only prefixes is empty, and short ones are not distinctive', () => {
    expect(normalizeThreadSubject('Re: ')).toBe('');
    expect(normalizeThreadSubject(null)).toBe('');
    expect(isDistinctiveSubject(normalizeThreadSubject('Re: hi'))).toBe(false);
    expect(isDistinctiveSubject(normalizeThreadSubject('RE: [ext] Incident follow-up'))).toBe(true);
  });

  test('words that only look like tags stay', () => {
    expect(normalizeThreadSubject('Re: External drive will not mount')).toBe('external drive will not mount');
    expect(normalizeThreadSubject('Re: Warning: disk almost full')).toBe('warning: disk almost full');
    expect(normalizeThreadSubject('Secure: payroll file')).toBe('secure: payroll file');
    expect(normalizeThreadSubject('Confidential: offer letter')).toBe('confidential: offer letter');
    // Bracketed, they are gateway tags.
    expect(normalizeThreadSubject('[Secure] Re: payroll file')).toBe('payroll file');
  });
});

describe('conversation helpers', () => {
  test('the stamp needs a conversation id and a connection', () => {
    expect(mailThreadStamp({ id: 9 }, { conversationId: 'AAQk-1' })).toEqual({ connectionId: 9, conversationId: 'AAQk-1' });
    expect(mailThreadStamp({ id: 9 }, {})).toBeNull();
    expect(mailThreadStamp(null, { conversationId: 'AAQk-1' })).toBeNull();
    expect(conversationIdOf({ conversationId: '  ' })).toBeNull();
  });

  test('participants and shared people leave our own mailboxes (and +tags) out', () => {
    const mail = mailParticipants({ from: 'Priya.Nair@ourco.example', to: ['dana.lee@northwind.example'], cc: ['it-intake+tp4100@ourco.example', 'alex.kim@ourco.example'] });
    expect([...mail].sort()).toEqual(['alex.kim@ourco.example', 'dana.lee@northwind.example', 'it-intake+tp4100@ourco.example', 'priya.nair@ourco.example']);
    const ticket = new Set(['dana.lee@northwind.example', 'it-intake+tp4100@ourco.example', 'mailbox@ticketpulse.internal']);
    expect(sharedParticipants(mail, ticket, ['it-intake@ourco.example'])).toEqual(['dana.lee@northwind.example']);
  });

  test('reference ids come back in the <...> form', () => {
    expect(referenceIdsOf({ inReplyTo: '<a@x.example>', references: '<b@x.example> <a@x.example>' })).toEqual(['<a@x.example>', '<b@x.example>']);
    expect(referenceIdsOf({})).toEqual([]);
  });

  test('a candidate needs the same subject; people in common and recency order the rest', () => {
    const now = Date.parse('2026-12-12T18:00:00Z');
    expect(scoreCandidate({ sameSubject: false, shared: ['a@x.example'], now })).toBe(0);
    const fresh = scoreCandidate({ sameSubject: true, shared: ['a@x.example', 'b@x.example'], updatedAt: new Date(now), now });
    const stale = scoreCandidate({ sameSubject: true, shared: ['a@x.example', 'b@x.example'], updatedAt: new Date(now - 40 * 86400000), now });
    const nobody = scoreCandidate({ sameSubject: true, shared: [], updatedAt: new Date(now), now });
    expect(fresh).toBeGreaterThan(stale);
    expect(fresh).toBeGreaterThan(nobody);
  });
});

describe('groupHeldConversations', () => {
  const at = (m) => new Date(`2026-12-10T1${m}:00:00Z`);
  test('same mailbox + conversation, or a reply to another held mail, make one group (oldest first)', () => {
    const groups = groupHeldConversations([
      { id: 44, connectionId: 9, conversationId: null, internetMessageId: '<v-3@northwind.example>', inReplyTo: '<a-2@ourco.example>', references: '<owa-1@ourco.example> <a-2@ourco.example>', receivedAt: at(4) },
      { id: 41, connectionId: 9, conversationId: 'CONV-1', internetMessageId: '<owa-1@ourco.example>', receivedAt: at(1) },
      { id: 43, connectionId: 9, conversationId: null, internetMessageId: '<a-2@ourco.example>', inReplyTo: '<v-1@northwind.example>', receivedAt: at(3) },
      { id: 42, connectionId: 9, conversationId: 'CONV-1', internetMessageId: '<v-1@northwind.example>', inReplyTo: '<owa-1@ourco.example>', receivedAt: at(2) },
      { id: 50, connectionId: 9, conversationId: 'CONV-2', internetMessageId: '<other@else.example>', receivedAt: at(5) },
      { id: 51, connectionId: 10, conversationId: 'CONV-1', internetMessageId: '<another-mailbox@else.example>', receivedAt: at(5) },
    ]);
    expect(groups.get(41)).toEqual({ key: 'c41', ids: [41, 42, 43, 44], size: 4 });
    expect(groups.get(44)).toBe(groups.get(41));
    expect(groups.has(50)).toBe(false);
    expect(groups.has(51)).toBe(false); // another mailbox's conversation id is not this one's
  });

  test('the group ticket: the best guess most share, else the AI suggestion', () => {
    expect(groupTicketId([
      { id: 1, bestGuessTicketId: 500, receivedAt: at(1) },
      { id: 2, bestGuessTicketId: 500, receivedAt: at(2) },
      { id: 3, bestGuessTicketId: 501, receivedAt: at(3) },
    ])).toBe(500);
    expect(groupTicketId([{ id: 1, suggestedTicketId: 777 }, { id: 2 }])).toBe(777);
    expect(groupTicketId([{ id: 1 }, { id: 2 }])).toBeNull();
  });
});
