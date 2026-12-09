/** @vitest-environment jsdom */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../services/api', () => ({
  searchAPI: { area: vi.fn() },
  knowledgeAPI: { search: vi.fn() },
  getWorkspaceId: vi.fn(() => 1),
}));

import { searchAPI, knowledgeAPI } from '../services/api';
import { useSearchArea, clearSearchAreaCache } from './useSearchArea';

const ticketsPage = (rows, extra = {}) => ({
  success: true,
  data: { sections: { tickets: rows }, totals: { tickets: rows.length }, totalsCapped: {}, hasMore: { tickets: false }, ...extra },
});

beforeEach(() => {
  vi.clearAllMocks();
  clearSearchAreaCache();
});

describe('useSearchArea', () => {
  test('paints cached rows immediately', async () => {
    searchAPI.area.mockResolvedValue(ticketsPage([{ id: 1, subject: 'Printer jam' }]));
    const first = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer', limit: 5 }));
    await waitFor(() => expect(first.result.current.rows).toHaveLength(1));
    first.unmount();

    const second = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer', limit: 5 }));
    expect(second.result.current.rows).toHaveLength(1);
    expect(second.result.current.loading).toBe(false);
    expect(searchAPI.area).toHaveBeenCalledTimes(1);
  });

  test('aborts the previous request on a new query', async () => {
    const signals = [];
    searchAPI.area.mockImplementation((_params, { signal }) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    const { rerender } = renderHook(({ q }) => useSearchArea({ area: 'tickets', q }), { initialProps: { q: 'printer' } });
    await waitFor(() => expect(signals).toHaveLength(1));
    rerender({ q: 'monitor' });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
  });

  test('ignores a response for an older query', async () => {
    const resolvers = {};
    searchAPI.area.mockImplementation(({ q }) => new Promise((resolve) => { resolvers[q] = resolve; }));
    const { result, rerender } = renderHook(({ q }) => useSearchArea({ area: 'tickets', q }), { initialProps: { q: 'printer' } });
    await waitFor(() => expect(resolvers.printer).toBeDefined());
    rerender({ q: 'monitor' });
    await waitFor(() => expect(resolvers.monitor).toBeDefined());
    await act(async () => { resolvers.monitor(ticketsPage([{ id: 2, subject: 'Monitor flicker' }])); });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    await act(async () => { resolvers.printer(ticketsPage([{ id: 1, subject: 'Printer jam' }, { id: 3, subject: 'Printer toner' }])); });
    expect(result.current.rows.map((r) => r.id)).toEqual([2]);
  });

  test('knowledge area calls knowledgeAPI with from=search', async () => {
    knowledgeAPI.search.mockResolvedValue({ success: true, data: [{ id: 9, title: 'Reset a password' }] });
    const { result } = renderHook(() => useSearchArea({ area: 'knowledge', q: 'password', limit: 5, commit: true }));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(knowledgeAPI.search).toHaveBeenCalledWith('password', expect.objectContaining({ limit: 5, from: 'search', commit: 1 }));
    expect(searchAPI.area).not.toHaveBeenCalled();
  });

  test('knowledge 403 reports unavailable with no rows', async () => {
    knowledgeAPI.search.mockRejectedValue({ response: { status: 403 } });
    const { result } = renderHook(() => useSearchArea({ area: 'knowledge', q: 'password' }));
    await waitFor(() => expect(result.current.unavailable).toBe(true));
    expect(result.current.rows).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  test('disabled area does not fetch', () => {
    const { result } = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer', enabled: false }));
    expect(searchAPI.area).not.toHaveBeenCalled();
    expect(result.current.rows).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  test('pages area is local and never requests', () => {
    renderHook(() => useSearchArea({ area: 'pages', q: 'settings' }));
    expect(searchAPI.area).not.toHaveBeenCalled();
    expect(knowledgeAPI.search).not.toHaveBeenCalled();
  });

  test('loadMore appends the next offset page', async () => {
    searchAPI.area.mockImplementation(({ offset }) => Promise.resolve(offset === 0
      ? ticketsPage([{ id: 1 }, { id: 2 }], { hasMore: { tickets: true }, totals: { tickets: 3 } })
      : ticketsPage([{ id: 3 }], { totals: { tickets: 3 } })));
    const { result } = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer', limit: 2 }));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(result.current.hasMore).toBe(true);
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual([1, 2, 3]));
    expect(searchAPI.area).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 2, limit: 2, types: 'tickets' }), expect.any(Object));
    expect(result.current.hasMore).toBe(false);
  });

  test('a page past the end keeps the previous count (conversations read it off the rows)', async () => {
    searchAPI.area.mockImplementation(({ offset }) => Promise.resolve(offset === 0
      ? { success: true, data: { sections: { conversations: [{ id: 1 }, { id: 2 }] }, totals: { conversations: 200 }, totalsCapped: { conversations: true }, hasMore: { conversations: true } } }
      : { success: true, data: { sections: { conversations: [] }, totals: { conversations: 0 }, totalsCapped: {}, hasMore: { conversations: false } } }));
    const { result } = renderHook(() => useSearchArea({ area: 'conversations', q: 'printer', limit: 2 }));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(searchAPI.area).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rows).toHaveLength(2);
    expect(result.current.total).toBe(200);
    expect(result.current.totalCapped).toBe(true);
    expect(result.current.hasMore).toBe(false);
  });

  test('refetches after the TTL expires on a mounted hook', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      searchAPI.area.mockResolvedValue(ticketsPage([{ id: 1 }]));
      const { result, rerender } = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer' }));
      await waitFor(() => expect(result.current.rows).toHaveLength(1));
      await act(async () => { vi.advanceTimersByTime(5 * 60 * 1000 + 1000); });
      rerender();
      await waitFor(() => expect(searchAPI.area).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.rows).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('double loadMore loads each page once', async () => {
    searchAPI.area.mockImplementation(({ offset }) => Promise.resolve(
      ticketsPage([{ id: offset + 1 }, { id: offset + 2 }], { hasMore: { tickets: true } }),
    ));
    const { result } = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer', limit: 2 }));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => { result.current.loadMore(); result.current.loadMore(); });
    await waitFor(() => expect(result.current.rows).toHaveLength(4));
    expect(searchAPI.area.mock.calls.map((c) => c[0].offset)).toEqual([0, 2]);
    expect(result.current.loading).toBe(false);
  });

  test('loadMore from a previous key is a no-op', async () => {
    searchAPI.area.mockResolvedValue(ticketsPage([{ id: 1 }], { hasMore: { tickets: true } }));
    const { result, rerender } = renderHook(({ q }) => useSearchArea({ area: 'tickets', q, limit: 1 }), { initialProps: { q: 'printer' } });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const staleLoadMore = result.current.loadMore;
    rerender({ q: 'monitor' });
    act(() => { staleLoadMore(); });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(searchAPI.area.mock.calls.every((c) => c[0].offset === 0)).toBe(true);
  });

  test('conversationSource is part of the key and forwarded', async () => {
    searchAPI.area.mockResolvedValue({ success: true, data: { sections: { conversations: [{ id: 1 }] }, totals: { conversations: 1 } } });
    const { result, rerender } = renderHook(({ cs }) => useSearchArea({ area: 'conversations', q: 'printer', conversationSource: cs }), { initialProps: { cs: 'messages' } });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    rerender({ cs: 'descriptions' });
    await waitFor(() => expect(searchAPI.area).toHaveBeenCalledTimes(2));
    expect(searchAPI.area.mock.calls.map((c) => c[0].conversationSource)).toEqual(['messages', 'descriptions']);
  });

  test('a request error is reported and retry refetches', async () => {
    searchAPI.area.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(ticketsPage([{ id: 1 }]));
    const { result } = renderHook(() => useSearchArea({ area: 'tickets', q: 'printer' }));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.error).toBeNull();
  });

  test('reports an area the server switched off', async () => {
    searchAPI.area.mockResolvedValue({ success: true, data: { sections: {}, totals: {}, totalsCapped: {}, hasMore: {}, disabled: ['agents'] } });
    const { result } = renderHook(() => useSearchArea({ area: 'agents', q: 'sam' }));
    await waitFor(() => expect(result.current.disabled).toBe(true));
    expect(result.current.rows).toEqual([]);
  });
});
