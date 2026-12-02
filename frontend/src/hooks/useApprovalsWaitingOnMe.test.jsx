/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

// QA 12-01 add-on: one shared list of the questions waiting for my answer —
// polled every 2 minutes and on window focus, failing silently.

const fetcher = vi.fn();
vi.mock('../services/api', () => ({ ticketsAPI: { approvalsWaitingOnMe: (...args) => fetcher(...args) } }));

import { WAITING_ON_ME_POLL_MS, resetWaitingOnMeStore, useApprovalsWaitingOnMe } from './useApprovalsWaitingOnMe';

const ITEM = { ticketId: 1, ticketRef: 'TP-1', subject: 'Printer', approvalId: 2, questionId: 3, excerpt: 'Which floor?', askedByName: 'Sam Lee', askedAt: '2026-12-01T17:00:00Z' };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe('useApprovalsWaitingOnMe', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetWaitingOnMeStore();
    fetcher.mockReset();
  });
  afterEach(() => { cleanup(); resetWaitingOnMeStore(); vi.useRealTimers(); });

  test('loads once for every reader, then every 2 minutes and on focus', async () => {
    fetcher.mockResolvedValue([ITEM]);
    const a = renderHook(() => useApprovalsWaitingOnMe());
    const b = renderHook(() => useApprovalsWaitingOnMe());
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a.result.current.count).toBe(1);
    expect(b.result.current.items[0].questionId).toBe(3);

    await act(async () => { vi.advanceTimersByTime(WAITING_ON_ME_POLL_MS); });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);

    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(WAITING_ON_ME_POLL_MS).toBe(120000);
  });

  test('a failure is silent and keeps the last list', async () => {
    fetcher.mockResolvedValueOnce([ITEM]).mockRejectedValueOnce(new Error('403'));
    const { result } = renderHook(() => useApprovalsWaitingOnMe());
    await flush();
    expect(result.current.count).toBe(1);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.count).toBe(1);
  });

  test('stops polling when nobody reads it; disabled readers never start it', async () => {
    fetcher.mockResolvedValue([]);
    const off = renderHook(() => useApprovalsWaitingOnMe({ enabled: false }));
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    off.unmount();
    const on = renderHook(() => useApprovalsWaitingOnMe());
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    on.unmount();
    await act(async () => { vi.advanceTimersByTime(WAITING_ON_ME_POLL_MS * 2); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
