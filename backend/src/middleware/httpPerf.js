/**
 * Site-wide HTTP performance settings (perf plan Phase 1, 6 Dec 2026).
 * Kept apart from app.js so each piece can be tested without booting the server.
 */

// Browsers cache a CORS preflight for this long (Chrome caps at 2 h). Without
// it almost every API call from the app's own origin paid an OPTIONS round trip.
export const CORS_MAX_AGE_SECONDS = 7200;

export function corsOptions(origin) {
  return {
    origin,
    credentials: true, // Allow cookies
    maxAge: CORS_MAX_AGE_SECONDS,
  };
}

const EVENT_STREAM = /text\/event-stream/i;

/**
 * Filter for the `compression` middleware. Never compress a server-sent event
 * stream: compression buffers output, so events would arrive late or in
 * clumps. A stream is recognised by its Content-Type, by the client's
 * `Accept: text/event-stream` (EventSource sends it), or by an explicit
 * `x-no-compression` request header. A body that already carries a
 * Content-Encoding is left alone. Everything else follows the library's
 * default filter (compressible text types only — images and zips pass through).
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {(req, res) => boolean} defaultFilter compression.filter
 */
export function shouldCompress(req, res, defaultFilter) {
  if (req.headers?.['x-no-compression']) return false;
  if (EVENT_STREAM.test(String(req.headers?.accept || ''))) return false;
  if (EVENT_STREAM.test(String(res.getHeader?.('Content-Type') || ''))) return false;
  const encoding = String(res.getHeader?.('Content-Encoding') || '').toLowerCase();
  if (encoding && encoding !== 'identity') return false;
  return typeof defaultFilter === 'function' ? defaultFilter(req, res) : true;
}

/**
 * Session store: skip the per-request "touch" write unless this process has
 * not touched the session for `intervalMs`.
 *
 * Why: with `resave: false` express-session calls store.touch() on EVERY
 * request that carries an unmodified session, and connect-pg-simple turns that
 * into an UPDATE of the session row — one write per API call, on the shared
 * database. `disableTouch` would stop the writes but also stop the row's
 * expiry from sliding, logging active people out 7 days after sign-in.
 * Throttling keeps the sliding 7-day session: the row's expiry is pushed
 * forward at most `intervalMs` late (1 h of a 7-day window). Any real change
 * to the session still saves immediately (that path is `set`, not `touch`).
 */
export function throttleSessionTouch(store, { intervalMs = 60 * 60 * 1000, maxEntries = 20_000, now = () => Date.now() } = {}) {
  if (!store || typeof store.touch !== 'function') return store;
  const originalTouch = store.touch.bind(store);
  const lastTouch = new Map(); // sid -> ms
  store.touch = (sid, sess, cb) => {
    const t = now();
    const prev = lastTouch.get(sid);
    if (prev !== undefined && t - prev < intervalMs) {
      if (typeof cb === 'function') cb(null);
      return undefined;
    }
    if (lastTouch.size >= maxEntries) {
      // Drop entries old enough to be touched again anyway; failing that, the oldest.
      for (const [k, v] of lastTouch) if (t - v >= intervalMs) lastTouch.delete(k);
      if (lastTouch.size >= maxEntries) lastTouch.delete(lastTouch.keys().next().value);
    }
    lastTouch.delete(sid); // re-insert so Map order stays oldest-first
    lastTouch.set(sid, t);
    return originalTouch(sid, sess, (err, ...rest) => {
      if (err) lastTouch.delete(sid); // try again on the next request
      if (typeof cb === 'function') cb(err, ...rest);
    });
  };
  // A destroyed session must not keep its throttle slot.
  if (typeof store.destroy === 'function') {
    const originalDestroy = store.destroy.bind(store);
    store.destroy = (sid, cb) => {
      lastTouch.delete(sid);
      return originalDestroy(sid, cb);
    };
  }
  store._touchThrottle = { lastTouch, intervalMs };
  return store;
}

// Per-ticket work (replies, notes, status, assignment, bulk edits) and other
// hot writes never change the workspace vocabulary that /tickets/meta carries.
const META_NEUTRAL_WRITES = /^\/api\/(tickets\/\d+(\/|$)|tickets\/bulk|tickets\/drafts|search|auth|sse|usage|site-stats|telemetry|freshservice-webhooks|graph-notifications|sendgrid-events|v1\/)/i;

/**
 * /tickets/meta is cached per workspace (60 s). Its contents — groups,
 * categories, tags, statuses, approval categories, members, forms, views —
 * are written by many settings routes, so instead of a hook in each, any
 * successful write outside the per-ticket paths clears the cache. Writes are
 * rare next to page loads, so the cache still absorbs almost every read.
 */
export function invalidateOnWrites(invalidate) {
  return (req, res, next) => {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (!path.startsWith('/api/') || META_NEUTRAL_WRITES.test(path)) return next();
    res.on('finish', () => {
      if (res.statusCode < 400) {
        try { invalidate(); } catch { /* best effort */ }
      }
    });
    return next();
  };
}
