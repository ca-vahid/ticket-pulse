/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import ErrorBoundary from '../components/ErrorBoundary';
import UpdateAvailableBanner from '../components/UpdateAvailableBanner';
import { lazyRoute, reloadOnceForChunkError, _setReloadForTests, CHUNK_RELOAD_KEY } from './lazyRoute';
import { hasUnsavedWork, registerUnsavedWork, _resetUnsavedWorkForTests } from './unsavedWork';

// Perf Phase 2C (UI lead): the stale-release auto-reload never throws work
// away. Autosaves are flushed first; with a draft, a dirty editor, an open
// dialog or a field being typed in, it does not reload at all — a quiet
// "reload when ready" line appears and the part that failed shows "updated".

const STALE = () => new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/Reports-abc.js');

let reloadSpy;
beforeEach(() => {
  sessionStorage.clear();
  reloadSpy = vi.fn();
  _setReloadForTests(reloadSpy);
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  _setReloadForTests(null);
  _resetUnsavedWorkForTests();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('hasUnsavedWork', () => {
  test('a clean page has none', () => {
    expect(hasUnsavedWork()).toBe(false);
  });

  test('an open modal dialog', () => {
    document.body.innerHTML = '<div role="dialog" aria-modal="true">Merge tickets</div>';
    expect(hasUnsavedWork()).toBe(true);
  });

  test('a rich-text editor holding a draft (the reply composer); an empty one does not count', () => {
    document.body.innerHTML = '<div contenteditable="true"><p></p></div>';
    expect(hasUnsavedWork()).toBe(false);
    document.body.innerHTML = '<div contenteditable="true"><p>Hi Sam, I have reset the account.</p></div>';
    expect(hasUnsavedWork()).toBe(true);
  });

  test('a form marked dirty, and a focused field with text in it', () => {
    document.body.innerHTML = '<form data-dirty="true"><input name="a" /></form>';
    expect(hasUnsavedWork()).toBe(true);
    document.body.innerHTML = '<input id="q" type="text" />';
    const input = document.getElementById('q');
    input.focus();
    expect(hasUnsavedWork()).toBe(false);
    input.value = 'half-typed note';
    expect(hasUnsavedWork()).toBe(true);
  });

  test('an existing beforeunload leave guard (composer, workflow editor) counts', () => {
    const guard = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    try {
      expect(hasUnsavedWork()).toBe(true);
    } finally {
      window.removeEventListener('beforeunload', guard);
    }
  });

  test('a registered dirty editor counts until it unregisters', () => {
    const remove = registerUnsavedWork('editor', { isDirty: () => true });
    expect(hasUnsavedWork()).toBe(true);
    remove();
    expect(hasUnsavedWork()).toBe(false);
  });
});

describe('auto-reload and unsaved work', () => {
  test('clean page: registered drafts are flushed BEFORE the reload', () => {
    const order = [];
    registerUnsavedWork('workflow', { isDirty: () => false, flush: () => order.push('flush') });
    reloadSpy.mockImplementation(() => order.push('reload'));
    expect(reloadOnceForChunkError()).toBe(true);
    expect(order).toEqual(['flush', 'reload']);
  });

  test('open dialog: no reload, the quiet line appears, and the panel shows "updated"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Panel = lazyRoute(() => Promise.reject(STALE()));
    render(
      <>
        <div role="dialog" aria-modal="true" aria-label="AI recommendation">
          <ErrorBoundary variant="inline">
            <Suspense fallback={<p>Loading…</p>}><Panel /></Suspense>
          </ErrorBoundary>
        </div>
        <UpdateAvailableBanner />
      </>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Ticket Pulse was updated');
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull(); // the one reload is kept for later
    const line = screen.getByTestId('update-available');
    expect(line).toHaveTextContent('Ticket Pulse was updated — reload when ready');
    expect(within(line).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  test('a draft in the composer: no reload, the quiet line appears', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const flush = vi.fn();
    registerUnsavedWork('composer', { isDirty: () => false, flush });
    const Page = lazyRoute(() => Promise.reject(STALE()));
    render(
      <>
        <div contentEditable suppressContentEditableWarning>Thanks — I will call you at 2 pm.</div>
        <ErrorBoundary variant="inline"><Suspense fallback={<p>Loading…</p>}><Page /></Suspense></ErrorBoundary>
        <UpdateAvailableBanner />
      </>,
    );
    expect(await screen.findByTestId('update-available')).toBeInTheDocument();
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  test('clean page: the reload goes ahead and no line is shown', async () => {
    const Page = lazyRoute(() => Promise.reject(STALE()));
    render(
      <>
        <ErrorBoundary><Suspense fallback={<p>Loading…</p>}><Page /></Suspense></ErrorBoundary>
        <UpdateAvailableBanner />
      </>,
    );
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('update-available')).not.toBeInTheDocument();
  });
});
