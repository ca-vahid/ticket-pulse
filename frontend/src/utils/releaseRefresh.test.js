/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { HIDDEN_MS, IDLE_MS, MIN_GAP_MS, REFRESH_KEY, installReleaseRefresh } from './releaseRefresh';

const OLD = '/assets/index-old1.js';
let published; let fileUp; let reload; let fetchFn; let stop; let hidden;

const setHidden = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
const start = () => { stop = installReleaseRefresh({ reload, fetchFn }); };
const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  document.head.innerHTML = `<script type="module" src="${OLD}"></script>`;
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/tickets/701');
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  published = '/assets/index-new2.js'; fileUp = true; reload = vi.fn();
  fetchFn = vi.fn(async (url) => (url === '/'
    ? { ok: true, text: async () => `<script src="${published}"></script>` }
    : { ok: fileUp, headers: new Headers({ 'content-type': 'text/javascript' }) }));
});
afterEach(() => { stop?.(); stop = null; vi.useRealTimers(); delete document.hidden; });

describe('an open tab and a new release', () => {
  test('refreshes in the background after ten minutes, once for that build', async () => {
    start(); setHidden(true);
    await pass(HIDDEN_MS - 1000);
    expect(reload).not.toHaveBeenCalled();
    await pass(6 * 60 * 1000);
    expect(reload).toHaveBeenCalledTimes(1);
    await pass(MIN_GAP_MS * 2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('at most one refresh in four hours, however many releases go out', async () => {
    sessionStorage.setItem(REFRESH_KEY, JSON.stringify({ at: Date.now(), entry: '/assets/index-other.js' }));
    start(); setHidden(true);
    await pass(MIN_GAP_MS - 60000);
    expect(reload).not.toHaveBeenCalled();
    await pass(10 * 60 * 1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('a screen left on refreshes after thirty untouched minutes; someone working is left alone', async () => {
    start();
    for (let i = 0; i < 8; i += 1) { await pass(10 * 60 * 1000); window.dispatchEvent(new Event('keydown')); }
    expect(reload).not.toHaveBeenCalled();
    await pass(IDLE_MS + 5 * 60 * 1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('coming back after a long sleep refreshes at once', async () => {
    start(); setHidden(true);
    vi.setSystemTime(Date.now() + HIDDEN_MS * 3); // timers were asleep with the laptop
    setHidden(false);
    await pass(10);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['something was typed on this page', () => window.dispatchEvent(new Event('input'))],
    ['a window is open', () => { document.body.innerHTML = '<div role="dialog" aria-modal="true"></div>'; }],
    ['Request approval is open with a laptop picked and nothing typed', () => { document.body.innerHTML = '<div role="dialog" aria-labelledby="t"><input type="radio" checked></div>'; }],
    ['a pop-up without a dialog role is open', () => { document.body.innerHTML = '<div class="fixed inset-0 z-50"><button>Confirm</button></div>'; }],
    ['a note is typed, then the field loses focus', () => { document.body.innerHTML = '<textarea>why</textarea>'; document.querySelector('textarea').dispatchEvent(new Event('input', { bubbles: true })); }],
    ['a picture was pasted', () => window.dispatchEvent(new Event('paste'))],
    ['a reply is being written', () => { document.body.innerHTML = '<div contenteditable="true">Hello</div>'; }],
    ['it is a page people fill in', () => window.history.replaceState(null, '', '/tickets/new')],
    ['it is Settings', () => window.history.replaceState(null, '', '/settings')],
    ['the release is the one running', () => { published = OLD; }],
    ['the new files are not up yet', () => { fileUp = false; }],
    ['the network fails', () => { fetchFn.mockRejectedValue(new Error('offline')); }],
  ])('never when %s', async (_name, arrange) => {
    start(); arrange(); setHidden(true);
    await pass(IDLE_MS * 4);
    expect(reload).not.toHaveBeenCalled();
  });

  test('does nothing under the dev server', async () => {
    document.head.innerHTML = '<script type="module" src="/src/main.jsx"></script>';
    start(); setHidden(true);
    await pass(IDLE_MS * 2);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
