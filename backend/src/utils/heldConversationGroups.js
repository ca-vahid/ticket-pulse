/**
 * Held mail of one conversation, together (mail thread gaps, Dec 2026). Mail
 * review showed four held replies of one outside thread as four unrelated
 * rows. Two held mails are in the same group when they share a mailbox and an
 * Outlook conversation id, or one answers the other (its In-Reply-To /
 * References name the other's Message-ID). Pure.
 *
 * rows: [{ id, connectionId, conversationId, internetMessageId, inReplyTo, references, receivedAt }]
 * Returns Map id → { key, ids (oldest first), size } for every row in a group of two or more.
 */
const ids = (raw) => [...String(raw || '').matchAll(/<[^<>\s]+>/g)].map((m) => m[0].toLowerCase());

export function groupHeldConversations(rows = []) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && Number(r.id) > 0);
  const parent = new Map(list.map((r) => [r.id, r.id]));
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = x;
    while (parent.get(cur) !== root) { const next = parent.get(cur); parent.set(cur, root); cur = next; }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  };
  const byConversation = new Map();
  const byMessageId = new Map();
  for (const r of list) {
    const cid = String(r.conversationId || '').trim();
    if (cid && r.connectionId) {
      const key = `${r.connectionId}\u0000${cid}`;
      if (byConversation.has(key)) union(byConversation.get(key), r.id);
      else byConversation.set(key, r.id);
    }
    const mid = String(r.internetMessageId || '').trim().toLowerCase();
    if (mid.startsWith('<')) byMessageId.set(mid, r.id);
  }
  for (const r of list) {
    for (const ref of ids(`${r.inReplyTo || ''} ${r.references || ''}`)) {
      const other = byMessageId.get(ref);
      if (other && other !== r.id) union(other, r.id);
    }
  }
  const groups = new Map();
  for (const r of list) {
    const root = find(r.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  }
  const out = new Map();
  for (const [root, members] of groups) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((a, b) => (new Date(a.receivedAt || 0) - new Date(b.receivedAt || 0)) || a.id - b.id).map((m) => m.id);
    const group = { key: `c${root}`, ids: ordered, size: ordered.length };
    for (const id of ordered) out.set(id, group);
  }
  return out;
}

/**
 * The ticket a group most likely belongs to: the best guess most of its mails
 * share (ties: the newest mail's), else the ticket the AI suggests most. Pure.
 * members: [{ id, receivedAt, bestGuessTicketId, suggestedTicketId }]
 */
export function groupTicketId(members = []) {
  const pick = (field) => {
    const tally = new Map();
    const newest = new Map();
    for (const m of members) {
      const id = Number(m?.[field]);
      if (!Number.isInteger(id) || id <= 0) continue;
      tally.set(id, (tally.get(id) || 0) + 1);
      const t = new Date(m.receivedAt || 0).getTime();
      if (!newest.has(id) || t > newest.get(id)) newest.set(id, t);
    }
    return [...tally.entries()].sort((a, b) => b[1] - a[1] || newest.get(b[0]) - newest.get(a[0]))[0]?.[0] ?? null;
  };
  return pick('bestGuessTicketId') ?? pick('suggestedTicketId');
}

export default { groupHeldConversations, groupTicketId };
