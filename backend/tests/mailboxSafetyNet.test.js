import { jest } from '@jest/globals';

/** 4.4.41 — nightly mailbox safety net (Accounting lost invoices, 2 Dec 2026). */

const prismaMock = { mailboxConnection: { findMany: jest.fn() } };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { runMailboxSafetyNet, safetyNetEnabled, WINDOW_HOURS, SETTLE_MINUTES } = await import('../src/services/mailboxSafetyNetService.js');

describe('mailbox safety net', () => {
  test('on in production, off locally unless asked, and has a kill switch', () => {
    expect(safetyNetEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(safetyNetEnabled({ NODE_ENV: 'development' })).toBe(false);
    expect(safetyNetEnabled({ NODE_ENV: 'development', MAILBOX_SAFETY_NET: 'true' })).toBe(true);
    expect(safetyNetEnabled({ NODE_ENV: 'production', MAILBOX_SAFETY_NET: 'false' })).toBe(false);
  });

  test('re-reads the inbox window through intake and sends Junk to review, per mailbox', async () => {
    const ap = { id: 5, workspaceId: 2, address: 'aptickets@example.com', isEnabled: true, mode: 'ingest' };
    const ar = { id: 6, workspaceId: 2, address: 'artickets@example.com', isEnabled: true, mode: 'ingest' };
    prismaMock.mailboxConnection.findMany.mockResolvedValue([ap, ar]);
    const recheckInbox = jest.fn(async (conn, opts) => {
      if (opts.folder === 'junkemail') return { counts: { held: 1 }, results: [] };
      if (conn.id === 6) throw new Error('Graph timeout');
      return { counts: { already_ingested: 40, created: 1 }, truncated: false, results: [{ outcome: 'created', subject: 'Invoice 908225', from: 'billing@vendor.example' }] };
    });
    const now = new Date('2026-12-03T10:40:00Z');
    const out = await runMailboxSafetyNet({ now, ingest: { recheckInbox } });

    expect(out.ran).toBe(true);
    const inboxCall = recheckInbox.mock.calls.find(([c, o]) => c.id === 5 && !o.folder);
    expect(inboxCall[1]).toMatchObject({ dryRun: false });
    expect(inboxCall[1].since.getTime()).toBe(now.getTime() - WINDOW_HOURS * 3600_000);
    expect(inboxCall[1].until.getTime()).toBe(now.getTime() - SETTLE_MINUTES * 60_000);
    expect(recheckInbox.mock.calls.filter(([, o]) => o.folder === 'junkemail')).toHaveLength(2);

    expect(out.summary[0]).toMatchObject({ mailbox: 'aptickets@example.com', filed: [{ outcome: 'created', subject: 'Invoice 908225' }], junk: { held: 1 } });
    // One mailbox failing never stops the next one, and Junk is still read for it.
    expect(out.summary[1]).toMatchObject({ mailbox: 'artickets@example.com', inboxError: 'Graph timeout', junk: { held: 1 } });
  });

  test('never reads mail from before the mailbox was connected (TP-16857)', async () => {
    const now = new Date('2026-12-18T09:40:00Z');
    const connectedAt = new Date('2026-12-17T21:29:00Z');
    prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 8, workspaceId: 3, address: 'safety@example.com', isEnabled: true, mode: 'ingest', createdAt: connectedAt }]);
    const recheckInbox = jest.fn(async () => ({ counts: {}, results: [] }));
    await runMailboxSafetyNet({ now, ingest: { recheckInbox } });
    for (const [, opts] of recheckInbox.mock.calls) expect(opts.since.getTime()).toBe(connectedAt.getTime());
  });

  test('a mailbox connected within the last few minutes is left to the live lanes', async () => {
    const now = new Date('2026-12-18T09:40:00Z');
    prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 3, address: 'new@example.com', isEnabled: true, mode: 'ingest', createdAt: new Date('2026-12-18T09:35:00Z') }]);
    const recheckInbox = jest.fn();
    const out = await runMailboxSafetyNet({ now, ingest: { recheckInbox } });
    expect(recheckInbox).not.toHaveBeenCalled();
    expect(out.summary[0]).toMatchObject({ skipped: 'connected_recently' });
  });

  test('only enabled ingest mailboxes are read', async () => {
    prismaMock.mailboxConnection.findMany.mockResolvedValue([]);
    await runMailboxSafetyNet({ ingest: { recheckInbox: jest.fn() } });
    expect(prismaMock.mailboxConnection.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isEnabled: true, mode: { in: ['ingest', 'both'] } } }));
  });
});
