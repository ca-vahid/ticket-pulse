/**
 * The structured facts a conversation entry carries (forwarded, approval
 * event, field card, Cc list, hand-over, …).
 *
 * Perf Phase 2D (Dec 2026): the ticket page no longer receives raw_payload.
 * The server sends `meta` — only the raw_payload keys the page reads, picked
 * in SQL (backend THREAD_META_KEYS; keep the two in step). Entries from other
 * routes (a reply just posted, a workflow preview, older fixtures) may still
 * carry `rawPayload`, which is read the same way.
 */
export function entryMeta(entry) {
  const meta = entry?.meta ?? entry?.rawPayload;
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

export default entryMeta;
