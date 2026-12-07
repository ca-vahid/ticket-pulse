/**
 * Unsaved work, for the stale-release auto-reload (perf plan Phase 2C).
 *
 * An automatic reload must never throw work away. Before lazyRoute reloads the
 * page for a chunk a release replaced, it asks `hasUnsavedWork()`; if anything
 * is in progress it does NOT reload — the page shows a quiet "Ticket Pulse was
 * updated — reload when ready" line instead (UpdateAvailableBanner) and the
 * part that could not load shows the inline "updated" card. When the page is
 * clean it calls `flushUnsavedWork()` first, so autosaved drafts are written
 * now rather than on their debounce timer.
 *
 * Signals, cheapest first:
 *  - the registry: editors call `registerUnsavedWork(key, { isDirty, flush })`
 *    (the Mail Workflows editor does, through useLeaveGuard);
 *  - the existing leave guards: every editor that protects work against a tab
 *    close already listens for `beforeunload` and cancels it while dirty (the
 *    ticket reply composer with a draft, the Workflows editor, Knowledge,
 *    Urgent-response rules). A synthetic, cancelable `beforeunload` asks them
 *    without any of them having to change;
 *  - the DOM: an open modal dialog, a `form[data-dirty="true"]`, a rich-text
 *    editor holding text, or a focused field with something typed in it.
 */

const registry = new Map(); // key → { isDirty, flush }

/** Register an editor; returns the remover. `isDirty()` and `flush()` must be synchronous and never throw. */
export function registerUnsavedWork(key, { isDirty = () => false, flush = null } = {}) {
  registry.set(key, { isDirty, flush });
  return () => {
    if (registry.get(key)?.isDirty === isDirty) registry.delete(key);
  };
}

function registryDirty() {
  for (const { isDirty } of registry.values()) {
    try { if (isDirty()) return true; } catch { /* a broken probe never blocks */ }
  }
  return false;
}

/** Ask the page's existing beforeunload guards, without leaving. */
function leaveGuardsObject() {
  if (typeof window === 'undefined' || typeof Event === 'undefined') return false;
  try {
    const probe = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(probe);
    return probe.defaultPrevented;
  } catch {
    return false;
  }
}

const hasText = (el) => {
  if (!el) return false;
  if (typeof el.value === 'string') return el.value.trim().length > 0;
  return String(el.textContent || '').trim().length > 0;
};

function domHasWork(doc) {
  if (!doc?.querySelector) return false;
  if (doc.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return true;
  if (doc.querySelector('form[data-dirty="true"]')) return true;
  // Rich-text editors (the reply composer, note and description editors) holding text.
  for (const el of doc.querySelectorAll('[contenteditable="true"], [contenteditable=""]')) {
    if (hasText(el)) return true;
  }
  const active = doc.activeElement;
  if (active && active !== doc.body) {
    const tag = active.tagName;
    const typing = tag === 'TEXTAREA'
      || (tag === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'hidden'].includes(String(active.type).toLowerCase()))
      || active.isContentEditable;
    if (typing && hasText(active)) return true;
  }
  return false;
}

/** True when an automatic reload could lose something the person is doing. */
export function hasUnsavedWork(doc = typeof document !== 'undefined' ? document : null) {
  return registryDirty() || leaveGuardsObject() || domHasWork(doc);
}

/** Write every registered autosave now (before an automatic reload). */
export function flushUnsavedWork() {
  for (const { flush } of registry.values()) {
    try { flush?.(); } catch { /* best effort */ }
  }
}

export const UPDATE_AVAILABLE_EVENT = 'tp:update-available';

/** Tell UpdateAvailableBanner a release is waiting for a reload. */
export function announceUpdateAvailable() {
  try { window.dispatchEvent(new CustomEvent(UPDATE_AVAILABLE_EVENT)); } catch { /* no window */ }
}

/** Tests only. */
export function _resetUnsavedWorkForTests() {
  registry.clear();
}
