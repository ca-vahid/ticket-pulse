import { describe, expect, test } from 'vitest';
import { compareKeys, earlierHint, mergeThreadRefetch, parseThreadCursor, prependEarlierPage } from './threadPaging';
import { entryMeta } from './threadEntryMeta';
import { teamOnConversation } from './handOver';
import { groupForwardAttachments } from '../components/tickets/forwardAttachments';

const at = (min) => new Date(Date.parse('2026-11-01T09:00:00Z') + min * 60_000).toISOString();
const e = (id, min) => ({ id, occurredAt: at(min), bodyText: `m${id}` });
const cursor = (id, min) => `${at(min)},${id}`;
const ids = (t) => t.thread.map((x) => x.id);

describe('cursor', () => {
  test('parses "<iso>,<id>"; junk is null; ties order by id', () => {
    expect(parseThreadCursor(cursor(7, 3))).toEqual({ t: Date.parse(at(3)), id: 7 });
    expect(parseThreadCursor('')).toBeNull();
    expect(parseThreadCursor('soon,1')).toBeNull();
    expect(compareKeys({ t: 1, id: 9 }, { t: 2, id: 1 })).toBeLessThan(0);
    expect(compareKeys({ t: 2, id: 3 }, { t: 2, id: 4 })).toBeLessThan(0);
    expect(compareKeys({ t: 2, id: 4 }, { t: 2, id: 4 })).toBe(0);
  });
});

describe('prependEarlierPage', () => {
  const ticket = { id: 5, thread: [e(1, 0), e(60, 60), e(61, 61)], threadPage: { hasEarlier: true, before: cursor(60, 60), earlierCount: 3, openingId: 1 } };

  test('prepends the older entries (deduped) and takes the page\'s cursor', () => {
    const out = prependEarlierPage(ticket, { entries: [e(20, 20), e(21, 21), e(1, 0)], page: { hasEarlier: true, before: cursor(20, 20), earlierCount: 1 } }, cursor(60, 60));
    expect(ids(out)).toEqual([20, 21, 1, 60, 61]); // display order comes from occurredAt
    expect(out.threadPage).toMatchObject({ hasEarlier: true, before: cursor(20, 20), earlierCount: 1, openingId: 1 });
  });

  test('the last page clears the cursor', () => {
    const out = prependEarlierPage(ticket, { entries: [e(2, 2)], page: { hasEarlier: false, before: null, earlierCount: 0 } }, cursor(60, 60));
    expect(out.threadPage).toMatchObject({ hasEarlier: false, before: null, earlierCount: 0 });
  });

  test('a page asked for an older cursor than the ticket now holds merges entries but keeps the cursor', () => {
    const moved = { ...ticket, threadPage: { ...ticket.threadPage, before: cursor(30, 30) } };
    const out = prependEarlierPage(moved, { entries: [e(40, 40)], page: { hasEarlier: true, before: cursor(40, 40) } }, cursor(60, 60));
    expect(ids(out)).toContain(40);
    expect(out.threadPage.before).toBe(cursor(30, 30));
  });
});

describe('mergeThreadRefetch', () => {
  const loaded = {
    id: 5,
    thread: [e(1, 0), e(20, 20), e(21, 21), e(60, 60), e(61, 61), e(62, 62)],
    threadPage: { hasEarlier: true, before: cursor(20, 20), earlierCount: 18, openingId: 1 },
  };

  test('keeps the older pages the page loaded and its older cursor; the refetch wins inside its window', () => {
    const next = {
      id: 5,
      subject: 'changed',
      thread: [e(1, 0), { ...e(61, 61), bodyText: 'edited' }, e(62, 62), e(63, 63)],
      threadPage: { hasEarlier: true, before: cursor(61, 61), earlierCount: 21, openingId: 1 },
    };
    const out = mergeThreadRefetch(loaded, next);
    expect(out.subject).toBe('changed');
    expect(ids(out).sort((a, b) => a - b)).toEqual([1, 20, 21, 60, 61, 62, 63]);
    expect(out.thread.find((x) => x.id === 61).bodyText).toBe('edited');
    expect(out.threadPage).toMatchObject({ hasEarlier: true, before: cursor(20, 20), earlierCount: 18 });
  });

  test('an entry missing from inside the refetched window was deleted and goes', () => {
    const next = { id: 5, thread: [e(1, 0), e(60, 60), e(62, 62)], threadPage: { hasEarlier: true, before: cursor(60, 60), earlierCount: 19, openingId: 1 } };
    expect(ids(mergeThreadRefetch(loaded, next))).not.toContain(61);
  });

  test('a page that loaded everything stays complete', () => {
    const all = { ...loaded, threadPage: { hasEarlier: false, before: null, earlierCount: 0, openingId: 1 } };
    const next = { id: 5, thread: [e(1, 0), e(62, 62), e(63, 63)], threadPage: { hasEarlier: true, before: cursor(62, 62), earlierCount: 5, openingId: 1 } };
    const out = mergeThreadRefetch(all, next);
    expect(ids(out)).toEqual(expect.arrayContaining([20, 21, 60, 61]));
    expect(out.threadPage).toMatchObject({ hasEarlier: false, before: null, earlierCount: 0 });
  });

  test('a refetch that holds every message, another ticket, or an older server shape replaces as before', () => {
    const complete = { id: 5, thread: [e(1, 0), e(62, 62)], threadPage: { hasEarlier: false, before: null } };
    expect(mergeThreadRefetch(loaded, complete)).toBe(complete);
    const other = { id: 6, thread: [], threadPage: { hasEarlier: true, before: cursor(1, 1) } };
    expect(mergeThreadRefetch(loaded, other)).toBe(other);
    const legacy = { id: 5, thread: [e(1, 0)] };
    expect(mergeThreadRefetch(loaded, legacy)).toBe(legacy);
    expect(mergeThreadRefetch(null, legacy)).toBe(legacy);
  });

  test('a page that never loaded earlier follows the refetch\'s window', () => {
    const fresh = { id: 5, thread: [e(1, 0), e(60, 60), e(61, 61)], threadPage: { hasEarlier: true, before: cursor(60, 60), openingId: 1 } };
    const next = { id: 5, thread: [e(1, 0), e(60, 60), e(61, 61), e(62, 62)], threadPage: { hasEarlier: true, before: cursor(60, 60), openingId: 1 } };
    expect(mergeThreadRefetch(fresh, next)).toBe(next);
  });
});

describe('partial thread: what the page still gets right', () => {
  test('forward files: the server\'s isPrivate flag wins over the (partial) thread lookup', () => {
    const entries = [{ id: 60, isPrivate: false }];
    const files = [
      { id: 1, fileName: 'invoice.pdf', threadEntryId: 12, isPrivate: false }, // public message, not loaded
      { id: 2, fileName: 'notes.pdf', threadEntryId: 13, isPrivate: true }, // internal note, not loaded
      { id: 3, fileName: 'scan.pdf', threadEntryId: 60, isPrivate: true }, // the flag wins over the loaded entry
      { id: 4, fileName: 'old.pdf', threadEntryId: 14 }, // no flag, not loaded: fail safe
      { id: 5, fileName: 'desc.pdf', threadEntryId: null, isPrivate: false },
    ];
    const out = groupForwardAttachments(files, null, entries);
    expect(out.files.map((a) => a.id)).toEqual([1, 5]);
    expect(out.internal.map((a) => a.id)).toEqual([2, 3, 4]);
  });

  test('"already on this conversation" counts people on messages not loaded yet', () => {
    const team = { email: 'team@example.com', memberEmails: ['rafael@example.com', 'mo@example.com', 'kim@example.com'] };
    const ticket = {
      requester: { email: 'rita@example.com', name: 'Rita' },
      thread: [{ id: 60, actorEmail: 'someone@example.com', meta: {} }],
      threadPage: {
        participants: {
          actors: [{ email: 'rafael@example.com', name: 'Rafael Example' }],
          toAddresses: ['mo@example.com'],
          ccAddresses: ['Kim <kim@example.com>'],
        },
      },
    };
    expect(teamOnConversation(ticket, team)).toEqual([
      { email: 'rafael@example.com', name: 'Rafael Example' },
      { email: 'mo@example.com', name: null },
      { email: 'kim@example.com', name: null },
    ]);
  });
});

describe('helpers', () => {
  test('earlierHint', () => {
    expect(earlierHint(50)).toBe('Showing the latest 50 — load earlier to see more');
  });

  test('entryMeta reads the slim `meta` and, for other routes, rawPayload', () => {
    expect(entryMeta({ meta: { cc_emails: ['a@example.com'] } })).toEqual({ cc_emails: ['a@example.com'] });
    expect(entryMeta({ rawPayload: { kind: 'field_card' } })).toEqual({ kind: 'field_card' });
    expect(entryMeta({ meta: null, rawPayload: null })).toEqual({});
    expect(entryMeta({ meta: [1] })).toEqual({});
    expect(entryMeta(null)).toEqual({});
  });
});
