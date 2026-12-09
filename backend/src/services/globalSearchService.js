import { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import ticketService from './ticketService.js';
import statusService from './statusService.js';
import { createdWindowStart } from '../utils/createdWindow.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { requesterTitle } from '../utils/requesterTitle.js';
import { departmentOf, cityOf } from '../utils/requesterDepartment.js';
import { getDepartmentMap } from './departmentMapService.js';
import { getSearchSettings, defaultSettings } from './searchSettingsService.js';
import logger from '../utils/logger.js';

/**
 * Multi-entity search behind GET /api/search (QA 08-04 #2, Phase 7).
 *
 * One query string fans out across up to five sections — tickets, tasks,
 * agents, requesters, departments — each capped at SECTION_TAKE results so
 * the command palette stays scannable. Sections are independent and run in
 * parallel; callers pick which via ?types=.
 *
 * Workspace scoping per section:
 * - tickets: `ticketService.listTickets` (already workspace-scoped; reuses the
 *   exact queue `q` semantics — subject / requester name+email / TP-n / #n).
 * - tasks: the `ticket_tasks` rows carry a denormalized workspaceId AND the
 *   query joins the parent ticket's workspaceId — belt and braces so a
 *   mis-stamped row can never leak across workspaces.
 * - agents: technicians filtered by workspaceId + isActive, same population
 *   as /settings/technicians (active only — search is for reachable people).
 * - requesters: the requester table is GLOBAL (shared across workspaces, same
 *   as the existing /tickets/requester-search typeahead) — deliberately not
 *   workspace-filtered so a requester who hasn't opened a ticket here yet is
 *   still findable. The Entra directory branch of that typeahead is skipped:
 *   search is for known people, not for inviting new ones.
 * - departments: distinct non-empty Requester.department / entraDepartment
 *   values, scoped to requesters WITH at least one ticket in this workspace
 *   (`tickets: { some: { workspaceId } }` — cheap: requesters is a small
 *   table and tickets.requester_id is indexed). Global distinct would surface
 *   departments this workspace has never seen. The distinct list is cached
 *   per workspace for 5 minutes and filtered in memory (perf Phase 1).
 */

export const SEARCH_SECTIONS = ['tickets', 'tasks', 'agents', 'requesters', 'departments', 'conversations', 'similar'];
// 'conversations' and 'similar' (semantic search, 8 Dec 2026 —
// semanticSearchService) are opt-in: not part of the default section set.
export const DEFAULT_SECTIONS = ['tickets', 'tasks', 'agents', 'requesters', 'departments'];
// Search v3: fuzzy people matching (pg_trgm). Below this similarity a name is noise.
const FUZZY_MIN_SIMILARITY = 0.3;
let trigramAvailable = null; // null = unknown, false = extension missing (checked once)

const SECTION_TAKE = 7;
const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 200;
// R3: requesters are ranked in memory over this many candidates (page = a slice).
const REQUESTER_CANDIDATES = 200;
// listTickets' pageSize ceiling: across workspaces each one is asked for
// offset + limit rows, never more than this (rows past it are not reachable).
const ACROSS_FETCH_CAP = 100;

const clampInt = (value, min, max, fallback) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const timeOf = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : 0; };
// Cross-workspace merge orders (each ends on ids so a page boundary is stable).
const byNewestTicket = (a, b) => (timeOf(b.createdAt) - timeOf(a.createdAt)) || (Number(b.id) - Number(a.id)) || (a.workspaceId - b.workspaceId);
const byNewestId = (a, b) => (Number(b.id) - Number(a.id)) || (a.workspaceId - b.workspaceId);
// Conversation ids can be `t-<ticket>` (a description), so ties end on ticket then entry (as the SQL does).
const byBestMatch = (a, b) => ((b.rank || 0) - (a.rank || 0)) || (timeOf(b.at) - timeOf(a.at))
  || (Number(b.ticketId) - Number(a.ticketId)) || ((Number(b.entryId) || 0) - (Number(a.entryId) || 0)) || (a.workspaceId - b.workspaceId);
// Perf Phase 1 (D3, 6 Dec 2026): message-text search only from 3 characters —
// two letters match half the conversations and say nothing.
export const CONVERSATION_MIN_LENGTH = 3;
// Counts stop here and read "200+": an exact count of a common word means
// reading every match, and nobody pages through 2,000 search hits.
export const COUNT_CAP = 200;
// Ticket search resolves matching requesters first (name/email ILIKE on the
// trigram indexes), then filters tickets by those ids — an indexable IN list
// instead of a per-row subquery. Capped: a query matching more people than
// this is too broad to be about one of them.
export const REQUESTER_ID_CAP = 200;
// D1: the header search looks at open work + tickets created in the last 12
// months first; "Search all history" (history=all) drops the window.
export const RECENT_HISTORY_WINDOW = '365d';
// Distinct department names per workspace, filtered in memory (5 min).
const DEPARTMENT_CACHE_TTL_MS = 5 * 60_000;
const departmentCache = new Map(); // workspaceId -> { names, at } | { pending }

// Perf Phase 3G: conversation search reads ticket_thread_search when switched
// on. OFF until the backfill is verified. Env THREAD_SEARCH_TABLE=off always
// wins; env =on or app_settings `thread_search_table` = 'on' asks for it
// (the setting needs no restart). Asking is not enough: the table path is
// used only while its GIN index (built CONCURRENTLY after the backfill by
// `backfill-thread-search.mjs --build-index`) exists and is VALID — without it
// every search would seq-scan the table. The answer is cached a minute per
// process, index check included.
//
// One known difference between the two sources: the table parses only the
// first 100,000 characters of a body (the trigger's cut, so a huge pasted log
// can never exceed Postgres' 1 MB tsvector limit and fail the thread write).
// A word that appears only past that point in such a body is found by the
// old query and not by the table. Bodies that long are pasted logs, rarely.
//
// Perf Phase 3H (8 Dec 2026): the same switch also covers the description
// half, which reads ticket_description_search (stored subject + description
// tsvectors) while ITS OWN GIN index is valid. The two indexes are checked
// separately (one catalog query, both names): each half uses its table only
// when that table's index is valid, so a half-built description table never
// holds back the message table, and vice versa. Same 100,000-character cut
// on the description.
export const THREAD_SEARCH_SETTING_KEY = 'thread_search_table';
export const THREAD_SEARCH_INDEX = 'ticket_thread_search_tsv_idx';
export const DESCRIPTION_SEARCH_INDEX = 'ticket_description_search_tsv_idx';
const THREAD_SEARCH_SWITCH_TTL_MS = 60_000;
const SEARCH_INDEX_SQL = `SELECT c.relname AS name, i.indisvalid AS valid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  WHERE c.relname IN ('${THREAD_SEARCH_INDEX}', '${DESCRIPTION_SEARCH_INDEX}')
    AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())`;
// What each half needs, and how to fix it when its index is not there.
const SEARCH_TABLES = [
  { key: 'messages', index: THREAD_SEARCH_INDEX, table: 'ticket_thread_search', what: 'using the old query', fix: 'backfill-thread-search.mjs --build-index' },
  { key: 'descriptions', index: DESCRIPTION_SEARCH_INDEX, table: 'ticket_description_search', what: 'descriptions use the old query', fix: 'backfill-thread-search.mjs --target descriptions --build-index' },
];
const TABLES_OFF = Object.freeze({ messages: false, descriptions: false });
let threadSearchSwitch = null; // { tables: { messages, descriptions }, at, env }
let lastThreadSearchWarnAt = 0;
const warnedIndexNotValid = new Set(); // index names already logged as missing

const switchValue = (raw) => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(v)) return true;
  if (['off', 'false', '0', 'no'].includes(v)) return false;
  return null;
};

/** Which of the two GIN indexes exist and are valid (not a failed CONCURRENTLY build)? Never throws; unknown = not valid. */
async function searchIndexesValid() {
  try {
    if (typeof prisma.$queryRawUnsafe !== 'function') return TABLES_OFF;
    const rows = await prisma.$queryRawUnsafe(SEARCH_INDEX_SQL);
    const valid = new Set((rows || []).filter((r) => r?.valid === true).map((r) => r.name));
    return { messages: valid.has(THREAD_SEARCH_INDEX), descriptions: valid.has(DESCRIPTION_SEARCH_INDEX) };
  } catch {
    return TABLES_OFF;
  }
}

/**
 * Which search tables may the conversation query read? → { messages,
 * descriptions }. Both false unless the switch is on; each then true only
 * while its own GIN index is valid. Never throws; unknown = off. Cached a
 * minute per process, index check included.
 */
export async function searchTablesOn(now = Date.now()) {
  const fromEnv = switchValue(process.env.THREAD_SEARCH_TABLE);
  if (fromEnv === false) return TABLES_OFF;
  if (threadSearchSwitch && threadSearchSwitch.env === fromEnv && now - threadSearchSwitch.at < THREAD_SEARCH_SWITCH_TTL_MS) {
    return threadSearchSwitch.tables;
  }
  let requested = fromEnv === true;
  if (!requested) {
    try {
      if (typeof prisma.appSettings?.findUnique === 'function') {
        const row = await prisma.appSettings.findUnique({ where: { key: THREAD_SEARCH_SETTING_KEY }, select: { value: true } });
        requested = switchValue(row?.value) === true;
      }
    } catch {
      requested = false;
    }
  }
  let tables = TABLES_OFF;
  if (requested) {
    tables = await searchIndexesValid();
    for (const t of SEARCH_TABLES) {
      if (tables[t.key]) warnedIndexNotValid.delete(t.index);
      else if (!warnedIndexNotValid.has(t.index)) {
        warnedIndexNotValid.add(t.index);
        logger.warn(`Conversation search: thread_search_table is on but ${t.index} is missing or invalid — ${t.what} (run ${t.fix})`);
      }
    }
  }
  threadSearchSwitch = { tables, at: now, env: fromEnv };
  return tables;
}

/** Is the ticket_thread_search path (message half) switched on and usable? Never throws; unknown = off. */
export async function threadSearchTableOn(now = Date.now()) {
  return (await searchTablesOn(now)).messages;
}

/** Is the ticket_description_search path (description half) switched on and usable? Never throws; unknown = off. */
export async function descriptionSearchTableOn(now = Date.now()) {
  return (await searchTablesOn(now)).descriptions;
}

/** Raw conversation-search rows → the section's { total, totalCapped?, rows } (same for both queries). */
function shapeConversationRows(rows, { keepRank = false } = {}) {
  const counted = rows.length ? Number(rows[0].total) : 0;
  const total = Math.min(counted, COUNT_CAP);
  return {
    total,
    ...(counted > COUNT_CAP ? { totalCapped: true } : {}),
    rows: rows.map((r) => ({
      // Only for the cross-workspace merge, which strips it again.
      ...(keepRank ? { rank: Number(r.rank) } : {}),
      id: r.entry_id === null ? `t-${r.ticket_id}` : Number(r.entry_id),
      entryId: r.entry_id === null ? null : Number(r.entry_id),
      ticketId: Number(r.ticket_id),
      displayRef: ticketDisplayRef({ id: r.ticket_id, origin: r.origin, nativeNumber: r.native_number, freshserviceTicketId: r.freshservice_ticket_id }),
      subject: r.subject,
      status: r.status,
      where: r.event_type === 'description' ? 'description' : 'conversation',
      authorName: r.actor_name || null,
      at: r.occurred_at,
      snippet: r.snippet || '',
    })),
  };
}

/**
 * D1 for message text: the window start (the ticket section's own 12 months,
 * createdWindowStart(RECENT_HISTORY_WINDOW)) and the workspace's open-work
 * status names — the same Open + Pending bases listTickets' createdWithin
 * keeps regardless of age. The registry lookup is cached 60 s and already
 * falls back to the canonical names; the catch is belt and braces.
 */
async function conversationWindow(workspaceId) {
  return { start: createdWindowStart(RECENT_HISTORY_WINDOW), openNames: await statusNamesFor(workspaceId, 'open') };
}

/**
 * { total, totalCapped? } for a page of `rowsLength` rows. A short page is the
 * end of the list, so the total is exact without counting; a full page asks
 * `countFn` for a count read to at most COUNT_CAP + 1 (no count function, or a
 * failing one, leaves the floor "at least what was seen").
 */
async function pagedTotal(rowsLength, { offset, limit }, countFn) {
  let counted = offset + rowsLength;
  // No count function (the dropdown, which never shows these totals): the floor.
  if (rowsLength >= limit && typeof countFn === 'function') {
    try {
      const n = Number(await countFn());
      if (Number.isFinite(n)) counted = Math.max(counted, n);
    } catch { /* the floor stands */ }
  }
  return counted > COUNT_CAP ? { total: COUNT_CAP, totalCapped: true } : { total: counted };
}

/** The workspace's status names for "open" (Open + Pending bases) or "closed" (Resolved + Closed); canonical names when the registry fails. */
async function statusNamesFor(workspaceId, which) {
  const bases = which === 'closed' ? ['Resolved', 'Closed'] : ['Open', 'Pending'];
  let names;
  try {
    names = await statusService.statusNamesForBase(workspaceId, bases);
  } catch {
    names = null;
  }
  return Array.isArray(names) && names.length ? names : bases;
}

/**
 * The conversation-search SQL. `source` picks where the message half ranks:
 * 'entries' (the 4.4.48 query: re-parses ticket_thread_entries.body_text) or
 * 'table' (Phase 3G: the stored tsv in ticket_thread_search, no re-parse; the
 * 1.65 GB entries table is only joined for the 7 picked rows' actor, event
 * type and snippet). Everything else is the same text for both.
 *
 * `recent` = null searches all history; otherwise { start, openNames } keeps
 * a message when it was written since `start` OR its ticket is open work, and
 * a ticket description when the ticket was created since `start` OR is open
 * (exactly the ticket section's rule).
 *
 * Why a hashed IN-list for "its ticket is open" (rather than a UNION of a
 * recent branch and an open-ticket branch, or a correlated EXISTS): the GIN
 * match is the only selective condition, so both branches would bitmap-scan
 * the same GIN entries twice. With the window as an OR in the scan's filter,
 * the open-ticket id set is computed once per query (indexed by tickets
 * (workspace_id, status); a few thousand ints at most) and Postgres runs it as
 * a hashed SubPlan — one hash probe per matched row, no per-row lookup. The
 * filter reads only fixed-width columns, and ts_rank (the costly part: a
 * detoast, or a full re-parse on the old source) is computed only for rows
 * that pass it, so the window also makes ranking cheaper.
 *
 * No privacy filter (decided 7 Dec 2026: header search is staff-only and
 * staff read internal notes anyway).
 *
 * `descriptionSource` picks where the description half ranks: 'tickets' (the
 * tickets_fts_idx expression, re-parsed per match) or 'table' (Phase 3H: the
 * stored tsv in ticket_description_search). The table copies only
 * workspace_id and created_at; the rest comes from tickets the way the
 * message half gets it:
 *  - open-ticket scope: the same hashed open-ticket id list (status changes
 *    often; it is not copied, so the window is `created_at >= start OR
 *    ticket_id IN (open ids)` — the same rule as `t.created_at >= start OR
 *    t.status IN (open names)` on the tickets path);
 *  - noise / grouping: applied in `visible` (the primary-key join to tickets
 *    every hit already goes through). It cannot wait for the top 7: the count
 *    and the pick must both leave noise out, so it filters every hit, as it
 *    already does for messages. The tickets path keeps its own copy of the
 *    rule in its WHERE (unchanged), which `visible` repeats; the result set
 *    is the same either way.
 * Ranking (ts_rank on the same tsvector), ordering and the response shape are
 * the same on both.
 */
export function buildConversationSql({
  workspaceId, q, recent = null, source = 'entries', descriptionSource = 'tickets',
  offset = 0, limit = SECTION_TAKE, conversationSource = 'all',
}) {
  const tsq = Prisma.sql`plainto_tsquery('english', ${q})`;
  const hasOpen = Boolean(recent?.openNames?.length);
  const openTicketIds = hasOpen
    ? Prisma.sql`SELECT ot.id FROM tickets ot WHERE ot.workspace_id = ${workspaceId} AND ot.status IN (${Prisma.join(recent.openNames)})`
    : null;
  const messageWindow = (column, ticketColumn) => {
    if (!recent) return Prisma.empty;
    return hasOpen
      ? Prisma.sql`AND (${Prisma.raw(column)} >= ${recent.start} OR ${Prisma.raw(ticketColumn)} IN (${openTicketIds}))`
      : Prisma.sql`AND ${Prisma.raw(column)} >= ${recent.start}`;
  };
  const ticketWindow = !recent
    ? Prisma.empty
    : (hasOpen
      ? Prisma.sql`AND (t.created_at >= ${recent.start} OR t.status IN (${Prisma.join(recent.openNames)}))`
      : Prisma.sql`AND t.created_at >= ${recent.start}`);
  const messageHits = source === 'table'
    ? Prisma.sql`SELECT s.entry_id, s.ticket_id, s.occurred_at,
                 ts_rank(s.tsv, ${tsq}) AS rank
          FROM ticket_thread_search s
          WHERE s.workspace_id = ${workspaceId}
            AND s.tsv @@ ${tsq}
            ${messageWindow('s.occurred_at', 's.ticket_id')}`
    : Prisma.sql`SELECT e.id AS entry_id, e.ticket_id, e.occurred_at,
                 ts_rank(to_tsvector('english', coalesce(e.body_text, '')), ${tsq}) AS rank
          FROM ticket_thread_entries e
          WHERE e.workspace_id = ${workspaceId}
            AND to_tsvector('english', coalesce(e.body_text, '')) @@ ${tsq}
            ${messageWindow('e.occurred_at', 'e.ticket_id')}`;
  const descriptionHits = descriptionSource === 'table'
    ? Prisma.sql`SELECT NULL AS entry_id, d.ticket_id, d.created_at AS occurred_at,
                 ts_rank(d.tsv, ${tsq}) AS rank
          FROM ticket_description_search d
          WHERE d.workspace_id = ${workspaceId}
            AND d.tsv @@ ${tsq}
            ${messageWindow('d.created_at', 'd.ticket_id')}`
    : Prisma.sql`SELECT NULL AS entry_id, t.id AS ticket_id, t.created_at AS occurred_at,
                 ts_rank(to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')), ${tsq}) AS rank
          FROM tickets t
          WHERE t.workspace_id = ${workspaceId} AND (t.is_noise = false OR t.noise_rule_matched LIKE 'Grouped: same request%')
            AND to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')) @@ ${tsq}
            ${ticketWindow}`;
  // Perf Phase 1 (6 Dec 2026): the matches are ranked as bare ids, the top 7
  // are picked, and only those 7 get a ts_headline; the count stops at
  // COUNT_CAP + 1 (read as "200+"). `visible` is referenced twice, so
  // Postgres materialises it once for both the top-7 pick and the count.
  // A person's request that grouping combined into another ticket stays
  // findable by its words (QA 11-09 #5); alert repeats and noise do not.
  // conversationSource narrows the UNION to one half (the results page's
  // "Messages" / "Descriptions" filter); 'all' keeps both.
  // Ties on rank and time end on (ticket_id, entry_id) — unique per hit (a
  // description row has no entry id, one per ticket) — so an OFFSET page
  // neither repeats nor skips tied rows.
  let allHits = Prisma.sql`${messageHits}
          UNION ALL
          ${descriptionHits}`;
  if (conversationSource === 'messages') allHits = messageHits;
  else if (conversationSource === 'descriptions') allHits = descriptionHits;
  return Prisma.sql`
        WITH hits AS (
          ${allHits}
        ),
        visible AS (
          SELECT h.entry_id, h.ticket_id, h.occurred_at, h.rank
          FROM hits h JOIN tickets t ON t.id = h.ticket_id
          WHERE (t.is_noise = false OR t.noise_rule_matched LIKE 'Grouped: same request%')
        ),
        top_hits AS (
          SELECT * FROM visible ORDER BY rank DESC, occurred_at DESC, ticket_id DESC, entry_id DESC NULLS LAST LIMIT ${limit} ${offset > 0 ? Prisma.sql`OFFSET ${offset}` : Prisma.empty}
        )
        SELECT th.entry_id, th.ticket_id, e.actor_name, th.occurred_at,
               CASE WHEN th.entry_id IS NULL THEN 'description' ELSE e.event_type END AS event_type,
               th.rank,
               ts_headline('english',
                           left(coalesce(CASE WHEN th.entry_id IS NULL THEN t.description_text ELSE e.body_text END, ''), 4000),
                           ${tsq},
                           'MaxWords=18, MinWords=8, StartSel=[[, StopSel=]], MaxFragments=1') AS snippet,
               t.subject, t.status, t.origin, t.native_number, t.freshservice_ticket_id,
               (SELECT count(*) FROM (SELECT 1 FROM visible LIMIT ${COUNT_CAP + 1}) capped) AS total
        FROM top_hits th
        JOIN tickets t ON t.id = th.ticket_id
        LEFT JOIN ticket_thread_entries e ON e.id = th.entry_id
        ORDER BY th.rank DESC, th.occurred_at DESC, th.ticket_id DESC, th.entry_id DESC NULLS LAST`;
}

/** Test hook: forget cached department lists and the thread-search switch. */
export function _resetSearchCaches() {
  departmentCache.clear();
  threadSearchSwitch = null;
  lastThreadSearchWarnAt = 0;
  warnedIndexNotValid.clear();
}

/** Parse ?types= into a validated, de-duplicated section list (default: all). */
export function parseSearchTypes(raw) {
  const values = (Array.isArray(raw) ? raw : String(raw ?? '').split(','))
    .map((s) => String(s).trim().toLowerCase())
    .filter(Boolean);
  const wanted = SEARCH_SECTIONS.filter((s) => values.includes(s));
  return wanted.length ? wanted : [...DEFAULT_SECTIONS];
}


class GlobalSearchService {
  /**
   * @param {object} opts  { q, types, workspaceIds } — `workspaceIds` (Search v3
   *   scope switch) runs the ticket / conversation / task sections across every
   *   workspace the caller may see, tagging rows with their workspace.
   */
  async search(workspaceId, {
    q, types, workspaceIds = null, history = 'recent', userKey = null,
    offset, limit, ticketStatus = 'any', conversationSource = 'all',
  } = {}) {
    // q is cut at 200 characters: nobody searches for more, and it bounds the SQL.
    const query = String(q || '').trim().slice(0, MAX_QUERY_LENGTH);
    const wanted = parseSearchTypes(types);
    const sections = {};
    for (const section of wanted) sections[section] = [];
    const allHistory = String(history || '') === 'all';
    const scopeInfo = { history: allHistory ? 'all' : 'recent' };
    if (query.length < MIN_QUERY_LENGTH) return { query, sections, totals: {}, totalsCapped: {}, hasMore: {}, ...scopeInfo };

    // Search settings: each workspace may switch result areas off (tickets
    // cannot be). A section whose area is off in the current workspace is not
    // run; across workspaces each workspace's own setting decides whose rows count.
    const scopeList = Array.isArray(workspaceIds) && workspaceIds.length ? [...new Set(workspaceIds.map(Number).filter(Number.isFinite))] : null;
    const settingsFor = new Map();
    await Promise.all([...new Set([Number(workspaceId), ...(scopeList || [])])].map(async (ws) => {
      settingsFor.set(ws, await getSearchSettings(ws).catch(() => defaultSettings()));
    }));
    const areaOn = (ws, section) => section === 'tickets' || settingsFor.get(Number(ws))?.areas?.[section] !== false;
    const allowedScopes = (section) => (scopeList || []).filter((ws) => areaOn(ws, section));
    const crossSections = ['conversations', 'tasks', 'similar'];
    const disabled = wanted.filter((section) => {
      // Cross-workspace sections stay when ANY searched workspace allows them;
      // the others follow the current workspace.
      if (crossSections.includes(section) && scopeList && (scopeList.length > 1 || scopeList[0] !== Number(workspaceId))) {
        return allowedScopes(section).length === 0;
      }
      return !areaOn(workspaceId, section);
    });
    for (const section of disabled) delete sections[section];
    const active = wanted.filter((section) => !disabled.includes(section));

    // Paging: limit 1..50 (default 7, the dropdown), offset 0..1000 rounded down
    // to a multiple of the limit (the ticket list pages by page number).
    // `paged` = the caller asked for a page; the dropdown sends neither and
    // keeps its exact old behaviour.
    const paged = offset !== undefined || limit !== undefined;
    const take = clampInt(limit, 1, 50, SECTION_TAKE);
    const skip = clampInt(offset, 0, 1000, 0) - (clampInt(offset, 0, 1000, 0) % take);
    const status = ['open', 'closed'].includes(ticketStatus) ? ticketStatus : 'any';
    const source = ['messages', 'descriptions'].includes(conversationSource) ? conversationSource : 'all';
    const page = { offset: skip, limit: take, paged };

    const scopes = Array.isArray(workspaceIds) && workspaceIds.length ? [...new Set(workspaceIds.map(Number).filter(Number.isFinite))] : null;
    const across = scopes && (scopes.length > 1 || scopes[0] !== Number(workspaceId));
    // The requester table is global: resolve the matching ids once per search,
    // even when the ticket section runs across several workspaces.
    let requesterIdsPromise = null;
    const searchedWorkspaces = across ? scopes : [Number(workspaceId)];
    const requesterIds = () => { requesterIdsPromise ||= this._matchingRequesterIds(query, searchedWorkspaces); return requesterIdsPromise; };
    const ticketOpts = { allHistory, requesterIds, ticketStatus: status };
    // Every runner returns { rows, total, totalCapped?, hasMore? }.
    const runners = {
      tickets: () => (across
        ? this._acrossWorkspaces(scopes, (ws, p) => this._tickets(ws, query, { ...ticketOpts, ...p }), { ...page, sortKey: byNewestTicket })
        : this._tickets(workspaceId, query, { ...ticketOpts, offset: skip, limit: take })),
      tasks: () => (across
        ? this._acrossWorkspaces(allowedScopes('tasks'), (ws, p) => this._tasks(ws, query, p), { ...page, sortKey: byNewestId })
        : this._tasks(workspaceId, query, { offset: skip, limit: take, paged })),
      agents: () => this._agents(workspaceId, query, { offset: skip, limit: take, paged }),
      requesters: () => this._requesters(query, workspaceId, { offset: skip, limit: take, paged }),
      departments: () => this._departments(workspaceId, query, { offset: skip, limit: take }),
      // D3: no message-text search under 3 characters.
      conversations: () => {
        if (query.length < CONVERSATION_MIN_LENGTH) return { rows: [], total: 0 };
        const opts = { allHistory, conversationSource: source };
        return across
          ? this._acrossWorkspaces(allowedScopes('conversations'), (ws, p) => this._conversations(ws, query, { ...opts, ...p, keepRank: true }), { ...page, sortKey: byBestMatch })
          : this._conversations(workspaceId, query, { ...opts, offset: skip, limit: take });
      },
      // Similar meaning ignores offset/limit: one list of up to 25 candidates.
      similar: () => this._similar(workspaceId, query, { allHistory, workspaceIds: across ? allowedScopes('similar') : null, userKey }),
    };
    const results = await Promise.all(active.map((section) => runners[section]()));
    const totals = {};
    const totalsCapped = {};
    const hasMore = {};
    const unavailable = {};
    active.forEach((section, i) => {
      const r = results[i] || {};
      const rows = Array.isArray(r.rows) ? r.rows : [];
      sections[section] = rows;
      totals[section] = Number.isFinite(Number(r.total)) ? Number(r.total) : rows.length;
      // The count stopped at COUNT_CAP: the UI reads it as "200+".
      if (r.totalCapped) totalsCapped[section] = true;
      if (r.unavailable) unavailable[section] = true;
      if (section === 'similar') hasMore[section] = false;
      else if (typeof r.hasMore === 'boolean') hasMore[section] = r.hasMore;
      else hasMore[section] = skip + rows.length < totals[section] || (Boolean(r.totalCapped) && rows.length >= take);
      // The offset clamp stops at 1000: a next page past it would come back
      // as this same page again (repeated rows), so there is no "more".
      if (skip + take > 1000) hasMore[section] = false;
    });
    return { query, sections, totals, totalsCapped, hasMore, disabled, ...(Object.keys(unavailable).length ? { unavailable } : {}), ...scopeInfo };
  }

  /**
   * Ids of requesters whose name or e-mail contains the query (ILIKE, served
   * by the requesters_*_ilike_trgm_idx indexes) AND who have a ticket in one
   * of the searched workspaces (EXISTS on tickets.requester_id, indexed), at
   * most REQUESTER_ID_CAP, lowest id first so the same query always picks the
   * same people. No isActive filter — the same people the list's requester
   * match has always covered. `capped` says the cap was reached, so the
   * ticket count may be short (the UI reads it as "N+").
   * @returns {Promise<{ ids: number[], capped: boolean }>}
   */
  async _matchingRequesterIds(q, workspaceIds = []) {
    if (typeof prisma.requester?.findMany !== 'function') return { ids: [], capped: false };
    const wsIds = [...new Set((workspaceIds || []).map(Number).filter(Number.isFinite))];
    try {
      const rows = await prisma.requester.findMany({
        where: {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
          ],
          ...(wsIds.length ? { tickets: { some: { workspaceId: wsIds.length === 1 ? wsIds[0] : { in: wsIds } } } } : {}),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: REQUESTER_ID_CAP,
      });
      const ids = (rows || []).map((r) => r.id);
      return { ids, capped: ids.length >= REQUESTER_ID_CAP };
    } catch {
      return { ids: [], capped: false };
    }
  }

  /** Run a per-workspace section across several workspaces; rows carry workspaceId/workspaceName. */
  async _acrossWorkspaces(workspaceIds, run, { offset = 0, limit = SECTION_TAKE, sortKey = null, paged = false } = {}) {
    const names = new Map((await prisma.workspace.findMany({ where: { id: { in: workspaceIds } }, select: { id: true, name: true } }).catch(() => [])).map((w) => [w.id, w.name]));
    // Paged: every workspace gives its first offset + limit rows (R1: at most
    // ACROSS_FETCH_CAP), merged in one order, then sliced — so pages neither
    // repeat nor skip rows. Not paged (the dropdown): SECTION_TAKE per
    // workspace, kept in workspace order, at most twice SECTION_TAKE in all.
    const fetchLimit = paged ? Math.min(offset + limit, ACROSS_FETCH_CAP) : limit;
    const results = await Promise.all(workspaceIds.map(async (ws) => {
      try { return [ws, await run(ws, { offset: 0, limit: fetchLimit, paged })]; } catch { return [ws, { rows: [], total: 0 }]; }
    }));
    let rows = []; let total = 0; let totalCapped = false;
    for (const [ws, r] of results) {
      total += Number.isFinite(r?.total) ? r.total : (r?.rows || []).length;
      if (r?.totalCapped) totalCapped = true;
      rows.push(...(r?.rows || []).map((row) => ({ ...row, workspaceId: ws, workspaceName: names.get(ws) || null })));
    }
    // The merge key (rank) is not part of the response.
    const withoutRank = (list) => list.map((row) => { const copy = { ...row }; delete copy.rank; return copy; });
    if (!paged) {
      rows = withoutRank(rows.slice(0, SECTION_TAKE * 2));
      return totalCapped ? { rows, total, totalCapped } : { rows, total };
    }
    if (sortKey) rows.sort(sortKey);
    // R1: the merged order is exact only for its first ACROSS_FETCH_CAP rows
    // (each workspace was cut there), so pages stop at the cap: no row past it
    // is shown, and no "more" is offered that would silently skip rows.
    const hasMore = offset + limit < ACROSS_FETCH_CAP && rows.length > offset + limit;
    rows = withoutRank(rows.slice(offset, Math.min(offset + limit, ACROSS_FETCH_CAP)));
    if (total > COUNT_CAP) { total = COUNT_CAP; totalCapped = true; }
    return { rows, total, hasMore, ...(totalCapped ? { totalCapped: true } : {}) };
  }

  /**
   * Search v3 — full-text over conversation bodies (and the ticket's own
   * subject + description), English stemming, ranked, with a highlighted
   * snippet. SQL from buildConversationSql (one builder, two sources).
   *
   * Perf Phase 3G (7 Dec 2026): with the switch on (see threadSearchTableOn)
   * the conversation half reads the stored tsvectors in ticket_thread_search
   * (20261207120000_thread_search_index) instead of re-parsing every matching
   * body. Same filters, window, ranking, top 7, snippets and capped count as
   * the old query; if the table query fails for any reason, the old one answers.
   * D1 scope (both sources): open tickets + the last 12 months unless
   * `allHistory` ("Search all history").
   *
   * Perf Phase 3H (8 Dec 2026): the description half likewise reads
   * ticket_description_search when the switch is on and that table's own
   * index is valid (each half decides on its own index). If the query using
   * either table fails, the old query (both halves re-parsing) answers.
   */
  async _conversations(workspaceId, q, {
    allHistory = false, offset = 0, limit = SECTION_TAKE, conversationSource = 'all', keepRank = false,
  } = {}) {
    if (typeof prisma.$queryRaw !== 'function') return { rows: [], total: 0 };
    const recent = allHistory ? null : await conversationWindow(workspaceId);
    const tables = await searchTablesOn();
    const paging = { offset, limit, conversationSource };
    if (tables.messages || tables.descriptions) {
      try {
        return shapeConversationRows(await prisma.$queryRaw(buildConversationSql({
          workspaceId,
          q,
          recent,
          source: tables.messages ? 'table' : 'entries',
          descriptionSource: tables.descriptions ? 'table' : 'tickets',
          ...paging,
        })), { keepRank });
      } catch (err) {
        // One line a minute at most: the header search runs on every pause in typing.
        if (Date.now() - lastThreadSearchWarnAt > 60_000) {
          lastThreadSearchWarnAt = Date.now();
          const used = SEARCH_TABLES.filter((t) => tables[t.key]).map((t) => t.table).join(' + ');
          logger.warn(`Conversation search: ${used} query failed, using the old query (${String(err?.message || err).slice(0, 160)})`);
        }
      }
    }
    try {
      return shapeConversationRows(await prisma.$queryRaw(buildConversationSql({ workspaceId, q, recent, source: 'entries', descriptionSource: 'tickets', ...paging })), { keepRank });
    } catch (err) {
      // Index/extension not there yet, or a query the parser rejects — the
      // section is empty rather than the whole search failing.
      return { rows: [], total: 0, unavailable: true, reason: String(err?.message || err).slice(0, 120) };
    }
  }

  /**
   * Semantic search (8 Dec 2026): "Similar meaning" — tickets near the query
   * by embedding (pgvector HNSW), same workspace scope and D1 window as the
   * ticket section. All logic lives in semanticSearchService; this only wires
   * it in. Never throws; { rows: [], unavailable: true } when the embeddings
   * call is down. Rows carry `score` and no `total` (no count is shown).
   */
  async _similar(workspaceId, q, { allHistory = false, workspaceIds = null, userKey = null } = {}) {
    try {
      const { similarTickets } = await import('./semanticSearchService.js');
      return await similarTickets(workspaceId, q, { allHistory, workspaceIds, userKey });
    } catch {
      return { rows: [], unavailable: true };
    }
  }

  /**
   * Search v3 — trigram similarity fallback for people. Only runs when the
   * exact "contains" match found nothing; a missing extension turns it off.
   */
  async _fuzzyPeople(table, q, extraWhere = '', limit = SECTION_TAKE) {
    if (trigramAvailable === false || typeof prisma.$queryRawUnsafe !== 'function') return [];
    try {
      const sql = `SELECT id, name, email, similarity(lower(name), lower($1)) AS sim FROM ${table}
        WHERE ${extraWhere ? `${extraWhere} AND ` : ''}(lower(name) % lower($1) OR lower(coalesce(email, '')) % lower($1))
          AND similarity(lower(name), lower($1)) >= ${FUZZY_MIN_SIMILARITY}
        ORDER BY sim DESC LIMIT ${Number(limit)}`;
      const rows = await prisma.$queryRawUnsafe(sql, q);
      trigramAvailable = true;
      return rows;
    } catch (err) {
      if (/similarity|operator does not exist|pg_trgm/i.test(String(err?.message || ''))) trigramAvailable = false;
      return [];
    }
  }

  /**
   * Queue-identical ticket matching, slimmed down to result-row fields.
   * Search v2 (16 Sep 2026): rows carry status / priority / assignee / date
   * for the richer dropdown, and `total` feeds "View all (N)".
   */
  async _tickets(workspaceId, q, {
    allHistory = false, requesterIds = null, offset = 0, limit = SECTION_TAKE, ticketStatus = 'any',
  } = {}) {
    // QA 11-09 #5: "TP-11639" must find TP-11639 even when grouping closed it
    // into another ticket (a grouped copy carries is_noise) — exactRefAnyState
    // lets a bare ticket number past the noise / Deleted / window defaults.
    // No actor on purpose (QA 12-03 #1): with none, listTickets hides AI
    // suggestions (fail closed) and skips their lookups. Search rows never
    // carry AI fields, and one search may span workspaces where the caller's
    // role differs, so no single actor would be right here anyway.
    // Perf Phase 1: open work + the last 12 months unless "Search all
    // history" (D1); requester match by pre-resolved ids; count capped.
    const query = { q, pageSize: limit, exactRefAnyState: true, qWords: true };
    if (offset > 0) query.page = Math.floor(offset / limit) + 1;
    if (!allHistory) query.createdWithin = RECENT_HISTORY_WINDOW;
    if (ticketStatus !== 'any') query.status = await statusNamesFor(workspaceId, ticketStatus);
    const people = typeof requesterIds === 'function' ? await requesterIds() : await this._matchingRequesterIds(q, [workspaceId]);
    const { items, total, totalCapped: countCapped } = await ticketService.listTickets(workspaceId, query, { qRequesterIds: people.ids, countCap: COUNT_CAP });
    // More matching people than the cap: some of their tickets were left out, so the count is a floor.
    const totalCapped = countCapped || people.capped;
    const rows = items.map((t) => ({
      id: t.id,
      displayRef: t.displayRef,
      subject: t.subject,
      status: t.status,
      requesterName: t.requester?.name || null,
      priority: t.priority ?? null,
      assigneeName: t.assignedTech?.name || null,
      createdAt: t.createdAt || null,
      origin: t.origin || null,
      // The ticket this one was closed into (grouping or a merge), for the "Combined into TP-…" hint.
      combinedInto: t.combinedInto || null,
    }));
    return {
      rows,
      total: Number.isFinite(Number(total)) ? Number(total) : rows.length,
      ...(totalCapped ? { totalCapped: true } : {}),
    };
  }

  async _tasks(workspaceId, q, { offset = 0, limit = SECTION_TAKE, paged = false } = {}) {
    const where = {
      workspaceId,
      title: { contains: q, mode: 'insensitive' },
      // Redundant with the denormalized column by design (see module doc).
      ticket: { is: { workspaceId } },
    };
    const found = await prisma.ticketTask.findMany({
      where,
      select: {
        id: true, title: true, status: true, dueAt: true,
        assignedTech: { select: { id: true, name: true } },
        ticket: {
          select: {
            id: true, subject: true, origin: true,
            nativeNumber: true, freshserviceTicketId: true,
          },
        },
      },
      orderBy: { id: 'desc' },
      take: limit,
      ...(offset > 0 ? { skip: offset } : {}),
    });
    const rows = found.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      dueAt: task.dueAt,
      assignedTechName: task.assignedTech?.name || null,
      ticket: {
        id: task.ticket.id,
        displayRef: ticketDisplayRef(task.ticket),
        subject: task.ticket.subject,
      },
    }));
    return { rows, ...(await pagedTotal(rows.length, { offset, limit }, paged ? () => prisma.ticketTask.count?.({ where, take: COUNT_CAP + 1 }) : null)) };
  }

  async _agents(workspaceId, q, { offset = 0, limit = SECTION_TAKE, paged = false } = {}) {
    const where = {
      workspaceId,
      isActive: true,
      OR: [
        { name: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ],
    };
    const rows = await prisma.technician.findMany({
      where,
      select: { id: true, name: true, email: true, photoUrl: true, location: true },
      orderBy: { name: 'asc' },
      take: limit,
      ...(offset > 0 ? { skip: offset } : {}),
    });
    // Fuzzy only on the first page: a later page with no rows just means the exact matches ran out.
    if (rows.length === 0 && offset === 0 && q.length >= 3) {
      const fuzzy = await this._fuzzyPeople('technicians', q, `workspace_id = ${Number(workspaceId)} AND is_active = true`, limit);
      if (fuzzy.length) {
        const full = await prisma.technician.findMany({ where: { id: { in: fuzzy.map((f) => Number(f.id)) } }, select: { id: true, name: true, email: true, photoUrl: true, location: true } });
        const order = new Map(fuzzy.map((f, i) => [Number(f.id), i]));
        const fuzzyRows = full.sort((a, b) => order.get(a.id) - order.get(b.id)).map((t) => ({ id: t.id, name: t.name, email: t.email, photoUrl: t.photoUrl || null, location: t.location || null, fuzzy: true }));
        return { rows: fuzzyRows, total: fuzzyRows.length };
      }
    }
    const shaped = rows.map((t) => ({
      id: t.id, name: t.name, email: t.email, photoUrl: t.photoUrl || null, location: t.location || null,
    }));
    return { rows: shaped, ...(await pagedTotal(shaped.length, { offset, limit }, paged ? () => prisma.technician.count?.({ where, take: COUNT_CAP + 1 }) : null)) };
  }

  /**
   * Local requesters only — the create-flow typeahead's Entra branch is skipped here.
   * Search v2: a name that STARTS with the query outranks a "contains" hit, and
   * each row carries the person's ticket count in this workspace (people with
   * history first — that is who the agent is usually looking for).
   */
  async _requesters(q, workspaceId = null, { offset = 0, limit = SECTION_TAKE, paged = false } = {}) {
    // Ranking is in memory (name-prefix, then ticket count), so a page is a slice
    // of up to REQUESTER_CANDIDATES ranked candidates. The dropdown keeps its
    // small over-fetch (3 pages' worth of the first alphabetical matches).
    const candidateTake = paged ? REQUESTER_CANDIDATES : SECTION_TAKE * 3;
    let rows = await prisma.requester.findMany({
      where: {
        isActive: true,
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: { id: true, name: true, email: true, department: true, entraDepartment: true, entraCity: true, entraOfficeLocation: true, jobTitle: true, entraJobTitle: true },
      orderBy: { name: 'asc' },
      take: candidateTake,
    });
    let fuzzyIds = null;
    if (rows.length === 0 && q.length >= 3) {
      const fuzzy = await this._fuzzyPeople('requesters', q, 'is_active = true', paged ? REQUESTER_CANDIDATES : SECTION_TAKE);
      if (fuzzy.length) {
        fuzzyIds = new Map(fuzzy.map((f, i) => [Number(f.id), i]));
        rows = await prisma.requester.findMany({ where: { id: { in: [...fuzzyIds.keys()] } }, select: { id: true, name: true, email: true, department: true, entraDepartment: true, entraCity: true, entraOfficeLocation: true, jobTitle: true, entraJobTitle: true } });
      }
    }
    let counts = new Map();
    if (workspaceId && rows.length && typeof prisma.ticket?.groupBy === 'function') {
      try {
        const grouped = await prisma.ticket.groupBy({
          by: ['requesterId'],
          where: { workspaceId, requesterId: { in: rows.map((r) => r.id) } },
          _count: { _all: true },
        });
        counts = new Map(grouped.map((g) => [g.requesterId, g._count?._all || 0]));
      } catch { counts = new Map(); }
    }
    const lq = q.toLowerCase();
    const rank = (r) => {
      if (fuzzyIds) return fuzzyIds.get(r.id) ?? 99; // similarity order from the database
      const name = String(r.name || '').toLowerCase();
      const email = String(r.email || '').toLowerCase();
      if (name.startsWith(lq) || email.startsWith(lq)) return 0;
      if (name.split(/\s+/).some((w) => w.startsWith(lq))) return 1;
      return 2;
    };
    // QA 11-24 #1: Department and City apart. requesters.department is the
    // FreshService office (a city here), so it no longer stands in for the
    // department; the job class from Entra does, without its level.
    const departmentMap = await getDepartmentMap();
    const ranked = rows
      .map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        department: departmentOf(r, departmentMap),
        ...(cityOf(r, departmentMap) ? { city: cityOf(r, departmentMap) } : {}),
        jobTitle: requesterTitle(r),
        ticketCount: counts.get(r.id) || 0,
        ...(fuzzyIds ? { fuzzy: true } : {}),
      }))
      .sort((a, b) => (rank(a) - rank(b)) || (b.ticketCount - a.ticketCount) || String(a.name || '').localeCompare(String(b.name || '')));
    // The total is the candidate count; at the candidate cap it is a floor ("200+").
    return {
      rows: ranked.slice(offset, offset + limit),
      total: ranked.length,
      ...(paged && ranked.length >= REQUESTER_CANDIDATES ? { totalCapped: true } : {}),
    };
  }

  async _departments(workspaceId, q, { offset = 0, limit = SECTION_TAKE } = {}) {
    // Perf Phase 1: each keystroke used to scan the workspace's tickets twice
    // (EXISTS per requester, per column). The distinct list is small and
    // changes slowly, so it is loaded once per workspace (5 min) and filtered here.
    const names = await this._departmentNames(workspaceId);
    const lq = q.toLowerCase();
    const matching = names.filter((name) => name.toLowerCase().includes(lq));
    return {
      rows: matching.slice(offset, offset + limit).map((name) => ({ name })),
      total: Math.min(matching.length, COUNT_CAP),
      ...(matching.length > COUNT_CAP ? { totalCapped: true } : {}),
    };
  }

  /** Every distinct department name of requesters with a ticket here, sorted. Cached per workspace. */
  async _departmentNames(workspaceId) {
    const key = Number(workspaceId);
    const hit = departmentCache.get(key);
    if (hit?.names && Date.now() - hit.at < DEPARTMENT_CACHE_TTL_MS) return hit.names;
    if (hit?.pending) return hit.pending;
    const pending = (async () => {
      const scoped = { tickets: { some: { workspaceId } } };
      const [locals, entras] = await Promise.all([
        prisma.requester.findMany({
          where: { ...scoped, department: { not: null } },
          select: { department: true },
          distinct: ['department'],
        }),
        prisma.requester.findMany({
          where: { ...scoped, entraDepartment: { not: null } },
          select: { entraDepartment: true },
          distinct: ['entraDepartment'],
        }),
      ]);
      // Case-insensitive union across the two columns; first spelling wins.
      const seen = new Map();
      for (const value of [...locals.map((r) => r.department), ...entras.map((r) => r.entraDepartment)]) {
        const name = String(value || '').trim();
        if (!name) continue;
        const k = name.toLowerCase();
        if (!seen.has(k)) seen.set(k, name);
      }
      return [...seen.values()].sort((a, b) => a.localeCompare(b));
    })();
    departmentCache.set(key, { pending });
    try {
      const names = await pending;
      departmentCache.set(key, { names, at: Date.now() });
      return names;
    } catch (err) {
      departmentCache.delete(key);
      throw err;
    }
  }
}

export default new GlobalSearchService();
