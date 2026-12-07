import { jest } from '@jest/globals';
import {
  CORS_MAX_AGE_SECONDS, corsOptions, shouldCompress, throttleSessionTouch, invalidateOnWrites,
} from '../src/middleware/httpPerf.js';

/** Perf plan Phase 1 (6 Dec 2026): compression filter, CORS preflight cache, session touch, meta invalidation. */

const res = (headers = {}) => ({ getHeader: (name) => headers[name] });
const req = (headers = {}) => ({ headers });

describe('compression filter', () => {
  const defaultFilter = jest.fn(() => true);
  beforeEach(() => defaultFilter.mockClear());

  test('never compresses a server-sent event stream (by Content-Type or by the EventSource Accept header)', () => {
    expect(shouldCompress(req(), res({ 'Content-Type': 'text/event-stream; charset=utf-8' }), defaultFilter)).toBe(false);
    expect(shouldCompress(req({ accept: 'text/event-stream' }), res({ 'Content-Type': 'application/json' }), defaultFilter)).toBe(false);
    expect(defaultFilter).not.toHaveBeenCalled();
  });

  test('leaves an already-encoded body and an explicit opt-out alone', () => {
    expect(shouldCompress(req(), res({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }), defaultFilter)).toBe(false);
    expect(shouldCompress(req({ 'x-no-compression': '1' }), res({ 'Content-Type': 'application/json' }), defaultFilter)).toBe(false);
  });

  test('everything else follows the library default filter', () => {
    expect(shouldCompress(req({ accept: 'application/json' }), res({ 'Content-Type': 'application/json' }), defaultFilter)).toBe(true);
    expect(defaultFilter).toHaveBeenCalledTimes(1);
    expect(shouldCompress(req(), res({ 'Content-Type': 'image/png' }), () => false)).toBe(false);
  });
});

test('CORS keeps credentials and caches preflights for 2 hours', () => {
  expect(CORS_MAX_AGE_SECONDS).toBe(7200);
  expect(corsOptions(['https://app.example.com'])).toEqual({ origin: ['https://app.example.com'], credentials: true, maxAge: 7200 });
});

describe('session touch throttle', () => {
  function fakeStore() {
    return {
      touch: jest.fn((sid, sess, cb) => cb(null)),
      destroy: jest.fn((sid, cb) => cb?.(null)),
    };
  }

  test('the first request touches the row; repeats within the interval do not; after it, it touches again', () => {
    let t = 1_000_000;
    const store = throttleSessionTouch(fakeStore(), { intervalMs: 60 * 60 * 1000, now: () => t });
    const raw = store._touchThrottle;
    const cb = jest.fn();
    store.touch('s1', { cookie: {} }, cb);
    store.touch('s1', { cookie: {} }, cb);
    t += 30 * 60 * 1000;
    store.touch('s1', { cookie: {} }, cb);
    expect(cb).toHaveBeenCalledTimes(3);
    expect(cb).toHaveBeenCalledWith(null);
    expect(raw.lastTouch.get('s1')).toBe(1_000_000);
    t += 31 * 60 * 1000;
    store.touch('s1', { cookie: {} }, cb);
    expect(raw.lastTouch.get('s1')).toBe(t);
  });

  test('each session has its own slot, a failed touch retries next time, and destroy frees the slot', () => {
    const inner = fakeStore();
    const touch = inner.touch;
    const store = throttleSessionTouch(inner, { intervalMs: 60_000, now: () => 5 });
    store.touch('a', {}, () => {});
    store.touch('b', {}, () => {});
    expect(touch).toHaveBeenCalledTimes(2);

    touch.mockImplementationOnce((sid, sess, cb) => cb(new Error('db down')));
    store.touch('c', {}, () => {});
    store.touch('c', {}, () => {});
    expect(touch).toHaveBeenCalledTimes(4); // retried after the failure

    store.destroy('a', () => {});
    store.touch('a', {}, () => {});
    expect(touch).toHaveBeenCalledTimes(5);
  });

  test('memory stays bounded', () => {
    const store = throttleSessionTouch(fakeStore(), { intervalMs: 60_000, maxEntries: 3, now: () => 1 });
    for (const sid of ['a', 'b', 'c', 'd', 'e']) store.touch(sid, {}, () => {});
    expect(store._touchThrottle.lastTouch.size).toBeLessThanOrEqual(3);
  });
});

describe('meta cache invalidation on writes', () => {
  function run(method, url, statusCode = 200) {
    const invalidate = jest.fn();
    const listeners = {};
    const response = { statusCode, on: (ev, fn) => { listeners[ev] = fn; } };
    const next = jest.fn();
    invalidateOnWrites(invalidate)({ method, originalUrl: url }, response, next);
    listeners.finish?.();
    expect(next).toHaveBeenCalled();
    return invalidate;
  }

  test('a successful settings-type write clears the cache', () => {
    expect(run('PUT', '/api/settings/tags/4')).toHaveBeenCalledTimes(1);
    expect(run('POST', '/api/tickets/tags')).toHaveBeenCalledTimes(1);
  });

  test('reads, failed writes and per-ticket work leave it alone', () => {
    expect(run('GET', '/api/settings')).not.toHaveBeenCalled();
    expect(run('PUT', '/api/settings/tags/4', 400)).not.toHaveBeenCalled();
    expect(run('POST', '/api/tickets/123/reply')).not.toHaveBeenCalled();
    expect(run('PATCH', '/api/tickets/123')).not.toHaveBeenCalled();
    expect(run('POST', '/api/tickets/bulk')).not.toHaveBeenCalled();
    expect(run('POST', '/api/search?q=x')).not.toHaveBeenCalled();
  });
});
