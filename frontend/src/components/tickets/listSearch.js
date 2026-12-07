// Perf Phase 1 (6 Dec 2026): the Tickets list filters by typed text from 3
// characters (two letters match most of the workspace). A ticket number of any
// length counts. Shared by the list request and the filter bar's search chip.
export const LIST_SEARCH_MIN = 3;

export function listSearchText(q) {
  const s = String(q || '').trim();
  if (!s) return '';
  if (s.length >= LIST_SEARCH_MIN || /^(tp-?|#)?\d+$/i.test(s)) return s;
  return '';
}
