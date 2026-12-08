/**
 * Hand over to another team (DS hand-over, Nov 2026). Shared helpers for the
 * ticket page, the queue, the peek and the phone sheet.
 *
 * A team-forward row from `meta.teamForwards` reads
 *   { id, label, email, handover, showInAssignee, notifyRequester }.
 * `handover` rows replace "Forward to <team>" with "Hand over to <team>";
 * `handover && showInAssignee` rows also appear in the assignee pickers.
 */
import { entryMeta } from './threadEntryMeta';

const CLOSED_LIKE = new Set(['Closed', 'Deleted', 'Spam']);

/** Hand-over teams (enabled rows with an address and hand-over on). */
export function handOverTeamsFrom(meta) {
  const rows = Array.isArray(meta?.teamForwards) ? meta.teamForwards : [];
  return rows.filter((t) => t && t.email && t.handover === true);
}

/** The hand-over teams the assignee pickers offer. */
export function pickerHandOverTeamsFrom(meta) {
  return handOverTeamsFrom(meta).filter((t) => t.showInAssignee === true);
}

/**
 * QA 11-30: a workspace whose assignee list shows a "Hand over to <team>" row
 * hands work to that team, not to its people — so the assignable-only people
 * under "Other teams" leave the pickers (the server refuses a fresh pick of
 * them too). Needs native ticketing and a working forward lane, like the row.
 */
export function handOverHidesOtherTeams(meta) {
  if (!meta || meta.nativeTicketingEnabled === false || meta.forwardAvailable === false) return false;
  return pickerHandOverTeamsFrom(meta).length > 0;
}

/**
 * The "Other teams" people a picker lists. `hide` drops them all except the
 * ticket's current assignee (`currentId`): someone who already owns the
 * ticket keeps their row, a fresh pick is gone.
 */
export function visibleOtherTeams(others, { hide = false, currentId = null } = {}) {
  const list = Array.isArray(others) ? others : [];
  if (!hide) return list;
  return currentId == null ? [] : list.filter((t) => t.id === currentId);
}

/** True when a picker is handed at least one usable hand-over row. */
export function offersHandOver(handOverTeams, onHandOver) {
  return typeof onHandOver === 'function' && Array.isArray(handOverTeams)
    && handOverTeams.some((t) => t && t.id != null && t.label);
}

/** The actor may write (read-only members never hand over). */
export function actorMayHandOver(meta) {
  const actor = meta?.actor || null;
  return actor?.workspaceRole !== 'readonly' && actor?.role !== 'readonly';
}

/**
 * May this ticket be handed over now? Not deleted, spam or closed (by name or,
 * with `baseOf`, by base status), not handed over already, and the workspace
 * has native ticketing on. `baseOf(status)` maps a label to its base.
 */
export function ticketMayHandOver(ticket, meta, baseOf = null) {
  if (!ticket || meta?.nativeTicketingEnabled === false) return false;
  if (ticket.handedOverTo) return false;
  if (CLOSED_LIKE.has(ticket.status)) return false;
  if (typeof baseOf === 'function' && baseOf(ticket.status) === 'Closed') return false;
  return actorMayHandOver(meta);
}

/** A team row's typed member list → addresses (new lines, commas, semicolons or spaces between). */
export function parseMemberEmails(text) {
  return [...new Set(String(text || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
}

const bareEmail = (value) => {
  const m = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
  return m ? m[0].toLowerCase() : '';
};

/**
 * DS hand-over relay (Dec 2026): the hand-over team's people already on this
 * ticket's conversation — the team's own address or a member's
 * (`team.memberEmails`) among the requester, the ticket's To/Cc and the thread
 * entries' senders and stored To/Cc. [{ email, name }] in first-seen order;
 * `name` is the person's name when the ticket knows it, else null.
 */
export function teamOnConversation(ticket, team) {
  if (!ticket || !team) return [];
  const teamSide = new Set([team.email, ...(Array.isArray(team.memberEmails) ? team.memberEmails : [])].map(bareEmail).filter(Boolean));
  if (!teamSide.size) return [];
  const names = new Map();
  const seen = [];
  const note = (address, name = null) => {
    const email = bareEmail(address);
    if (!email) return;
    const clean = String(name || '').trim();
    if (clean && !clean.includes('@') && !names.has(email)) names.set(email, clean);
    if (teamSide.has(email) && !seen.includes(email)) seen.push(email);
  };
  note(ticket.requester?.email, ticket.requester?.name);
  for (const a of [...(ticket.toEmails || []), ...(ticket.ccEmails || []), ...(ticket.replyCcEmails || [])]) note(a);
  for (const e of Array.isArray(ticket.thread) ? ticket.thread : []) {
    note(e?.actorEmail, e?.actorName);
    const raw = entryMeta(e);
    for (const a of [...(raw.to_emails || []), ...(raw.cc_emails || [])]) note(a);
  }
  // Perf Phase 2D: messages older than the loaded page come as a summary.
  const earlier = ticket.threadPage?.participants || null;
  for (const p of Array.isArray(earlier?.actors) ? earlier.actors : []) note(p?.email, p?.name);
  for (const a of [...(earlier?.toAddresses || []), ...(earlier?.ccAddresses || [])]) note(a);
  return seen.map((email) => ({ email, name: names.get(email) || null }));
}

/**
 * The dialog's calm line: "Rafael Example (Example Team) is already on this
 * conversation — the forward still goes to the team inbox." '' when nobody is.
 */
export function teamOnConversationLine(people, teamLabel) {
  const list = Array.isArray(people) ? people : [];
  if (!list.length) return '';
  const who = list.map((p) => p.name || p.email);
  const joined = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`;
  return `${joined} (${teamLabel}) ${who.length === 1 ? 'is' : 'are'} already on this conversation — the forward still goes to the team inbox.`;
}

/** "Handed over to Example Team" for the marker; '' when not handed over. */
export function handedOverLabel(ticket) {
  const team = String(ticket?.handedOverTo || '').trim();
  return team ? `Handed over to ${team}` : '';
}

/** "jane.doe-smith" → "Jane Doe-Smith" (an address's local part, read as a name). */
function prettyLocalPart(local) {
  return String(local || '')
    .split(/[._]+/)
    .filter(Boolean)
    .map((w) => w.replace(/(^|-)([a-z])/g, (_m, dash, c) => `${dash}${c.toUpperCase()}`))
    .join(' ');
}

/**
 * Who handed the ticket over, for the locked Assignee card and the header's
 * hand-over line: the technician's name when the stored address is one of
 * ours, else the part before the @ read as a name ("jane.doe" → "Jane Doe").
 */
export function handedOverByName(by, technicians = []) {
  const raw = String(by || '').trim();
  if (!raw) return '';
  const email = raw.toLowerCase();
  const tech = (Array.isArray(technicians) ? technicians : []).find((t) => String(t?.email || '').toLowerCase() === email);
  if (tech?.name) return tech.name;
  return raw.includes('@') ? (prettyLocalPart(raw.split('@')[0]) || raw.split('@')[0]) : raw;
}

/** The hand-over facts the Assignee slot needs, or null when the team still owns it. */
export function handedOverOf(ticket) {
  const to = String(ticket?.handedOverTo || '').trim();
  return to ? { to, at: ticket.handedOverAt || null, by: ticket.handedOverBy || null } : null;
}
