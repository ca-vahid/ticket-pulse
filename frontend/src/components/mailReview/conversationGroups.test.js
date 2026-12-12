import { describe, expect, test } from 'vitest';
import { conversationResultSentence, displayOrder, waitingEntries } from './conversationGroups';

// Mail thread gaps (Dec 2026): one conversation's held mail is drawn together.
const TICKET = { id: 500, ref: 'TP-4100', subject: 'Incident follow-up' };
const conv = { key: 'c41', ids: [41, 42, 43], size: 3, ticket: TICKET };
// Newest first, as the server sends Waiting.
const rows = [
  { heldId: 50 },
  { heldId: 43, conversation: conv },
  { heldId: 49 },
  { heldId: 42, conversation: conv },
  { heldId: 41, conversation: conv },
];

describe('waitingEntries', () => {
  test('a conversation sits where its newest mail is, its mails oldest first', () => {
    const entries = waitingEntries(rows);
    expect(entries.map((e) => (e.type === 'row' ? e.item.heldId : `${e.key}:${e.items.map((i) => i.heldId).join(',')}`)))
      .toEqual([50, 'c41:41,42,43', 49]);
    expect(entries[1]).toMatchObject({ type: 'conversation', size: 3, ticket: TICKET });
    expect(displayOrder(rows).map((r) => r.heldId)).toEqual([50, 41, 42, 43, 49]);
  });

  test('a conversation with one mail left on the page is an ordinary row', () => {
    expect(waitingEntries([{ heldId: 43, conversation: conv }])).toEqual([{ type: 'row', item: { heldId: 43, conversation: conv } }]);
    expect(waitingEntries(null)).toEqual([]);
    expect(displayOrder(null)).toBeNull();
  });

  test('the toast sentence counts the ones that followed and names what stayed', () => {
    expect(conversationResultSentence({ attached: [41, 42], released: [44] }, 'TP-4100')).toBe('Added 3 e-mails to TP-4100.');
    expect(conversationResultSentence({ attached: [41], skipped: [{ heldId: 42, reason: 'Already attached' }] }, 'TP-4100'))
      .toBe('Added 1 e-mail to TP-4100. 1 left waiting: Already attached.');
  });
});
