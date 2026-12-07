import { lazy, useState } from 'react';
import { announceUpdateAvailable, flushUnsavedWork, hasUnsavedWork } from './unsavedWork';

/**
 * Code splitting with a stale-release guard (perf plan Phase 2C, Dec 2026).
 *
 * `lazyRoute(() => import('../pages/X'))` returns a component that renders the
 * module's default export from its own chunk (`{ pick: 'Name' }` for a named
 * export), plus `.preload()` for prefetch-on-intent. Used for every routed page
 * and for the heavy panels loaded inside pages.
 *
 *  - Once the chunk is in, a NEW mount renders directly (no Suspense flash),
 *    so a nav-rail hover that prefetched the page makes the click instant. The
 *    choice is frozen per mount, so nothing remounts when a chunk lands.
 *  - Only a component that is RENDERING and needs its chunk may reload the
 *    page. A hover prefetch, or any background import, never does.
 *  - A chunk that fails because a release replaced it (old tab, new deploy:
 *    the hashed file is gone) reloads the page ONCE, guarded by a
 *    sessionStorage timestamp so a genuinely broken chunk cannot loop. Offline
 *    never reloads (the reload itself would fail): the error reaches the
 *    nearest ErrorBoundary, which offers Retry; online, a second failure inside
 *    the window shows the "updated" card with Reload.
 *  - After a failure, ErrorBoundary's Retry (resetFailedLazies) hands the next
 *    render a fresh lazy instance, so it really imports again.
 */

export const CHUNK_RELOAD_KEY = 'tp_chunk_reload_at';
// Long enough that a slow reload that fails again cannot become a loop; a
// second release inside the window gets the error card (one click) instead.
export const CHUNK_RELOAD_WINDOW_MS = 5 * 60 * 1000;

let doReload = () => window.location.reload();
/** Tests only: jsdom's location.reload cannot be stubbed. */
export function _setReloadForTests(fn) {
  doReload = fn || (() => window.location.reload());
}

const CHUNK_ERROR_RE = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk [\w-]+ failed|ChunkLoadError/i;

/** True for "the hashed file for this chunk could not be loaded" errors, across browsers. */
export function isChunkLoadError(error) {
  if (!error) return false;
  if (error.name === 'ChunkLoadError') return true;
  const message = typeof error === 'string' ? error : String(error.message || '');
  return CHUNK_ERROR_RE.test(message);
}

/** The browser says there is no network. */
export function isOffline() {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

/**
 * Reload the page once for a stale chunk. Returns true when a reload was
 * started (the caller should then stay quiet), false when offline, when the
 * guard says "already tried recently", or when storage is unavailable (no
 * guard = no reload, so a blocked sessionStorage can never loop).
 *
 * It never throws work away: with a draft in the composer, a dirty editor, an
 * open dialog or a field being typed in, it does not reload at all — it
 * announces the update (a quiet "reload when ready" line) and returns false,
 * so the part that could not load shows the "updated" card. When clean, it
 * writes every registered autosave first (utils/unsavedWork.js).
 */
export function reloadOnceForChunkError({ now = Date.now(), reload } = {}) {
  if (isOffline()) return false;
  if (hasUnsavedWork()) {
    announceUpdateAvailable();
    return false;
  }
  let last = 0;
  try {
    last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY)) || 0;
  } catch {
    return false;
  }
  if (last && now - last >= 0 && now - last < CHUNK_RELOAD_WINDOW_MS) return false;
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  flushUnsavedWork();
  (reload || doReload)();
  return true;
}

// How many lazy components are rendering right now and waiting on a chunk.
// Prefetches and other background imports never count.
let renderLoadsPending = 0;

/**
 * Vite fires `vite:preloadError` (cancelable) when a dynamic import or one of
 * its preloaded dependencies fails. Calling preventDefault() makes Vite's
 * helper RESOLVE that import with `undefined` instead of rejecting — so this
 * only does it when it really starts a reload: a rendering lazy component is
 * waiting, the browser is online, and the once-per-window guard allows it.
 * lazyRoute treats an `undefined` module as "reload under way". Anything else
 * (a hover prefetch, an export's xlsx import, offline) lets the error through
 * to its caller. Returns the remover (tests).
 */
export function installChunkErrorReload() {
  if (typeof window === 'undefined') return () => {};
  const onPreloadError = (event) => {
    if (renderLoadsPending === 0) return;
    if (reloadOnceForChunkError()) event.preventDefault();
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => window.removeEventListener('vite:preloadError', onPreloadError);
}

const RELOAD_PENDING = Symbol('reload-pending');
const failedLazies = new Set();

/** Retry after a failed chunk (ErrorBoundary's Retry): failed lazy components import again on their next render. */
export function resetFailedLazies() {
  for (const reset of failedLazies) reset();
  failedLazies.clear();
}
const never = () => new Promise(() => {});

export function lazyRoute(factory, { pick = 'default' } = {}) {
  let Loaded = null;
  let pending = null;

  const load = () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(factory)
        .then(
          (mod) => {
            // Vite's helper resolved `undefined`: our vite:preloadError handler
            // prevented the error because it started a reload.
            if (mod == null) return RELOAD_PENDING;
            const Component = mod[pick];
            if (!Component) throw new Error(`Lazy module has no export "${pick}"`);
            Loaded = Component;
            return Component;
          },
          (err) => {
            pending = null; // a later attempt (navigation, Retry) imports again
            throw err;
          },
        );
    }
    return pending;
  };

  const makeLazy = () => lazy(async () => {
    renderLoadsPending += 1;
    try {
      const Component = await load();
      if (Component === RELOAD_PENDING) return never();
      return { default: Component };
    } catch (err) {
      // The page is reloading: never settle, so nothing flashes an error first.
      if (isChunkLoadError(err) && reloadOnceForChunkError()) return never();
      // React.lazy remembers a rejection. Swapping the instance here would make
      // React retry at once (the suspended tree never committed) — a loop — so
      // the swap waits for an explicit Retry (resetFailedLazies).
      failedLazies.add(() => { Lazy = makeLazy(); });
      throw err;
    } finally {
      renderLoadsPending -= 1;
    }
  });
  let Lazy = makeLazy();

  function LazyRoute(props) {
    const [Ready] = useState(() => Loaded);
    const Pending = Lazy;
    return Ready ? <Ready {...props} /> : <Pending {...props} />;
  }

  /** Start fetching the chunk; never throws and never reloads (best-effort). */
  LazyRoute.preload = () => load().then(() => undefined, () => undefined);
  LazyRoute.isLoaded = () => Boolean(Loaded);
  return LazyRoute;
}

/** Tests only. */
export function _renderLoadsPendingForTests() {
  return renderLoadsPending;
}
