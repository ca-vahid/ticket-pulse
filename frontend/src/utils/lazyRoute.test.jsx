/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import ErrorBoundary from '../components/ErrorBoundary';
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  installChunkErrorReload,
  isChunkLoadError,
  lazyRoute,
  reloadOnceForChunkError,
  _renderLoadsPendingForTests,
  _setReloadForTests,
} from './lazyRoute';

// Perf Phase 2C: pages and heavy panels are lazy chunks. After a deploy an
// open tab can ask for a hashed file that no longer exists — a RENDERING lazy
// component reloads the page ONCE (guarded by a sessionStorage timestamp); a
// prefetch never reloads; offline never reloads (Retry instead); a second
// failure shows the "updated" card with Reload instead of looping.

const STALE = () => new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/Tickets-abc123.js');

/**
 * What Vite's __vitePreload helper does when the import (or a preloaded
 * dependency) fails: fire a cancelable `vite:preloadError`; if a listener
 * called preventDefault(), RESOLVE with undefined, otherwise rethrow.
 */
function viteHelperImport(error) {
  return Promise.resolve().then(() => {
    const event = new Event('vite:preloadError', { cancelable: true });
    event.payload = error;
    window.dispatchEvent(event);
    if (!event.defaultPrevented) throw error;
    return undefined;
  });
}

let reloadSpy;
let removeListener;
let onLineSpy;
beforeEach(() => {
  sessionStorage.clear();
  reloadSpy = vi.fn();
  _setReloadForTests(reloadSpy);
  removeListener = installChunkErrorReload();
  onLineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  removeListener();
  _setReloadForTests(null);
  vi.restoreAllMocks();
});

function renderLazy(Component, props = {}) {
  return render(
    <ErrorBoundary>
      <Suspense fallback={<div>Loading page…</div>}>
        <Component {...props} />
      </Suspense>
    </ErrorBoundary>,
  );
}

describe('isChunkLoadError', () => {
  test('recognises the stale-chunk errors of each browser', () => {
    expect(isChunkLoadError(STALE())).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true); // Firefox
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true); // Safari
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true); // Vite
    expect(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' }))).toBe(true);
  });

  test('ordinary errors are not chunk errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('reloadOnceForChunkError', () => {
  test('reloads once, then refuses inside the window (no loop), and again after it', () => {
    const reload = vi.fn();
    const t0 = 1_000_000;
    expect(reloadOnceForChunkError({ now: t0, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBe(String(t0));
    expect(reloadOnceForChunkError({ now: t0 + 5_000, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForChunkError({ now: t0 + CHUNK_RELOAD_WINDOW_MS + 1, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test('blocked sessionStorage means no guard, so no automatic reload', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const reload = vi.fn();
    expect(reloadOnceForChunkError({ reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  test('offline never reloads (the reload itself would fail) and does not spend the guard', () => {
    onLineSpy.mockReturnValue(false);
    const reload = vi.fn();
    expect(reloadOnceForChunkError({ reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();
  });
});

describe('vite:preloadError (the real helper contract)', () => {
  test('a rendering page whose chunk is stale: one reload, and the undefined module never surfaces as an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Page = lazyRoute(() => viteHelperImport(STALE()));
    renderLazy(Page);
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('Loading page…')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a hover prefetch that fails never reloads and is not prevented', async () => {
    const seen = vi.fn();
    const spy = (e) => seen(e.defaultPrevented);
    const Page = lazyRoute(() => viteHelperImport(STALE()));
    window.addEventListener('vite:preloadError', spy);
    try {
      await expect(Page.preload()).resolves.toBeUndefined();
    } finally {
      window.removeEventListener('vite:preloadError', spy);
    }
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(seen).toHaveBeenCalledWith(false);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();
    expect(_renderLoadsPendingForTests()).toBe(0);
  });

  test('a background import (no lazy component rendering) is left to its caller', () => {
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  test('guard already spent: the error is let through and the "updated" card offers Reload', async () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Page = lazyRoute(() => viteHelperImport(STALE()));
    renderLazy(Page);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ticket Pulse was updated');
    expect(screen.getByRole('button', { name: /reload/i })).toBeInTheDocument();
    expect(reloadSpy).not.toHaveBeenCalled();
  });
});

describe('lazyRoute', () => {
  test('shows the fallback, then the page', async () => {
    const Page = lazyRoute(() => Promise.resolve({ default: () => <h1>Queue</h1> }));
    renderLazy(Page);
    expect(screen.getByText('Loading page…')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Queue' })).toBeInTheDocument();
  });

  test('`pick` renders a named export (panels such as AI & Routing)', async () => {
    const Panel = lazyRoute(() => Promise.resolve({ default: () => null, ConfigPanel: ({ tz }) => <p>Config for {tz}</p> }), { pick: 'ConfigPanel' });
    renderLazy(Panel, { tz: 'America/Vancouver' });
    expect(await screen.findByText('Config for America/Vancouver')).toBeInTheDocument();
  });

  test('a preloaded page mounts without the fallback (prefetch on intent)', async () => {
    const factory = vi.fn(() => Promise.resolve({ default: () => <h1>Dashboard</h1> }));
    const Page = lazyRoute(factory);
    await Page.preload();
    expect(Page.isLoaded()).toBe(true);
    renderLazy(Page);
    expect(screen.queryByText('Loading page…')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    await Page.preload();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  test('a stale chunk without Vite\'s helper (plain rejection) also reloads once', async () => {
    const Page = lazyRoute(() => Promise.reject(STALE()));
    renderLazy(Page);
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('offline: no reload; the card says so and Retry imports again', async () => {
    onLineSpy.mockReturnValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let online = false;
    const factory = vi.fn(() => (online ? Promise.resolve({ default: () => <h1>Back online</h1> }) : viteHelperImport(STALE())));
    const Page = lazyRoute(factory);
    renderLazy(Page);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You\'re offline — check the connection and retry.');
    expect(reloadSpy).not.toHaveBeenCalled();

    online = true;
    onLineSpy.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: 'Back online' })).toBeInTheDocument();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  test('a failed prefetch is not fatal and the page can still load later', async () => {
    let fail = true;
    const Page = lazyRoute(() => (fail ? Promise.reject(new Error('offline')) : Promise.resolve({ default: () => <h1>Later</h1> })));
    await expect(Page.preload()).resolves.toBeUndefined();
    expect(reloadSpy).not.toHaveBeenCalled();
    fail = false;
    renderLazy(Page);
    expect(await screen.findByRole('heading', { name: 'Later' })).toBeInTheDocument();
  });
});

describe('ErrorBoundary inline (nested lazy panels)', () => {
  test('a panel whose chunk fails shows its own card and leaves the page around it', async () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Panel = lazyRoute(() => Promise.reject(STALE()));
    render(
      <main>
        <h1>Settings</h1>
        <ErrorBoundary variant="inline" label="AI & Routing section">
          <Suspense fallback={<p>Loading panel…</p>}><Panel /></Suspense>
        </ErrorBoundary>
      </main>,
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });
});
