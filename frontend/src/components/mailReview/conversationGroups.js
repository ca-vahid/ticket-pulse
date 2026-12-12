/**
 * Mail review → Waiting, one conversation together (mail thread gaps, Dec
 * 2026). The server marks each held mail that belongs to a conversation of two
 * or more with `conversation: { key, ids (oldest first), size, ticket }`.
 *
 * waitingEntries(rows) → the list as it is drawn: a conversation sits where its
 * newest mail would be, its mails oldest first under one line that offers
 * "Attach all N to TP-n"; every other mail is a row of its own.
 *   [{ type: 'row', item } | { type: 'conversation', key, size, ticket, items }]
 * displayOrder(rows) → the same mails, flat, in that order (keyboard J/K follows it).
 */
export function waitingEntries(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map(list.map((r) => [r.heldId, r]));
  const placed = new Set();
  const out = [];
  for (const row of list) {
    if (placed.has(row.heldId)) continue;
    const c = row.conversation;
    const members = Array.isArray(c?.ids) ? c.ids.map((id) => byId.get(id)).filter(Boolean) : [];
    if (members.length >= 2) {
      out.push({ type: 'conversation', key: c.key || `c${members[0].heldId}`, size: members.length, ticket: c.ticket || null, items: members });
      for (const m of members) placed.add(m.heldId);
    } else {
      out.push({ type: 'row', item: row });
      placed.add(row.heldId);
    }
  }
  return out;
}

export function displayOrder(rows) {
  if (!Array.isArray(rows)) return rows;
  return waitingEntries(rows).flatMap((e) => (e.type === 'conversation' ? e.items : [e.item]));
}

/** "Added 4 e-mails to TP-4100." / with the ones that followed and the ones left waiting. */
export function conversationResultSentence({ attached = [], released = [], skipped = [] } = {}, ref = 'the ticket') {
  const n = attached.length + released.length;
  const head = n === 1 ? `Added 1 e-mail to ${ref}.` : `Added ${n} e-mails to ${ref}.`;
  const left = skipped.length ? ` ${skipped.length} left waiting: ${skipped[0]?.reason || 'not added'}.` : '';
  return `${head}${left}`;
}
