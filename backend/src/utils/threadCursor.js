/**
 * Keyset cursor for the ticket page's conversation (perf Phase 2D):
 * "2026-12-01T10:00:00.000Z,123" — the occurred_at and id of the oldest
 * message a page holds. Ties on occurred_at are broken by id.
 */
export function encodeThreadCursor(entry) {
  if (!entry?.id || !entry?.occurredAt) return null;
  const at = entry.occurredAt instanceof Date ? entry.occurredAt : new Date(entry.occurredAt);
  if (Number.isNaN(at.getTime())) return null;
  return `${at.toISOString()},${entry.id}`;
}

/** { occurredAt: Date, id } from encodeThreadCursor's string; null when malformed. */
export function decodeThreadCursor(value) {
  const raw = String(value || '').trim();
  const cut = raw.lastIndexOf(',');
  if (cut <= 0) return null;
  const at = new Date(raw.slice(0, cut));
  const id = Number(raw.slice(cut + 1));
  if (Number.isNaN(at.getTime()) || !Number.isInteger(id) || id <= 0) return null;
  return { occurredAt: at, id };
}

export default { encodeThreadCursor, decodeThreadCursor };
