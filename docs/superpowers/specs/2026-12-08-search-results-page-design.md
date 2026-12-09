# Search results page — design

Date: 8 December 2026 · Status: draft for approval · Branch `cursor/search-page`

## Intent

Pressing Enter in the header search today runs `apply(q)`: it navigates to `/tickets?q=` and keeps
whatever filters the queue already had. With "Created: 7 days" on, a search that the dropdown
answered with 200+ conversation matches, a requester and meaning matches lands on "No tickets match
these filters". The dropdown's work never reaches a page.

The product owner wants a full search results page that shows everything search finds — tickets, conversations,
meaning matches, Knowledge articles, people, tasks, departments, and quick links to app pages and
settings — so it **sends each person to the right place** and **showcases the new search system**.
His bar: comprehensive, beautiful, useful, snappy, smooth, complete. Admins can switch areas off per
workspace.

## Goals

1. Enter in the header search (with no row highlighted) opens `/search?q=…`.
2. One page shows every area, each with a count, the best rows, and a way to see all of them.
3. Every row goes somewhere useful in one click (ticket peek / full page, article, requester,
   agent page, the ticket's Tasks tab, a filtered queue, a settings section).
4. It feels instant: areas appear as they arrive, nothing jumps under the pointer, typing on the page
   re-searches without a full reload, Back restores the page as it was.
5. Admins can exclude areas per workspace (Settings → Tickets & AI → Search); excluded areas
   disappear from the page AND the dropdown, and are not queried.
6. Works for every role, light and dark, desktop and phone.

## Non-goals

- No new search engine or index: the page uses the existing sections (keyword, full-text
  conversation tables, pgvector meaning search, Knowledge search) plus paging.
- No saved searches, no search analytics dashboard, no query operators (`from:`, `status:`).
- The Ctrl+K command palette stays as it is.
- No change to who may see what: the page shows exactly what each role can already open.

## Anti-goals (would make it a failure)

- Slower than the dropdown, or a page that waits for the slowest area before showing anything.
- Rows that lead to a page the person is bounced from (agents to Knowledge or technician pages).
- A people "leaderboard" look for agents (team-safe rule): agents are listed by name match only,
  never ranked by numbers.
- Pills everywhere (the product owner's taste): areas are a quiet left list / underline tabs, not chip rows.

## Constraints (from the code)

- `GET /api/search` (`globalSearchService.search`) returns sections of 7 rows (`SECTION_TAKE`), counts
  capped at 200, scope `all` (every workspace the caller may see) and `history=all`.
- Paging per section: tickets (`listTickets` page/pageSize), tasks, agents, conversations (raw SQL
  `ORDER BY rank, occurred_at`) and departments page easily with offset/limit. Requesters re-rank 21 rows
  in memory and need the ranking moved into SQL to page. Similar meaning returns at most 25 rows above
  0.45 and has no offset (a "show more" just reveals the rest of the 25).
- Tickets match the whole typed string as a substring of the subject (plus requester and ref rules)
  with no relevance order — "email not working" misses "Email stopped working".
- Knowledge: `GET /api/knowledge/search` (published, workspace-scoped, max 20, embeds the query on
  every call with no cache). Agents get 403; the article page `/knowledge/articles/:id` admits only
  workspace admins and read-only (`canViewOps`). No audience field.
- Quick links: the Ctrl+K palette's `NAV_ITEMS` (role flags) and `ALL_SETTINGS_NAV_ITEMS`
  (`pages/settingsNav.js`: id, label, group, minRole, keywords), deep links `/settings#<id>`.
- `/:ref` catch-all short links: `search` must be added to `RESERVED_FIRST_SEGMENTS` and
  `RESERVED_WORKSPACE_SLUGS`.
- Technician pages are behind `DashboardRoute` (agents only with the Dashboard grant).
- Per-workspace settings live in `app_settings` as `<feature>_ws<N>` JSON via `settingsRepository`.
- Per-person preferences: `/api/tickets/preferences/:key` (allowlisted keys).

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | **Page calls `/api/search` per area in parallel** (one request per area, with new `offset`/`limit`), Knowledge via its own endpoint, quick links computed in the browser. Each area renders as soon as its request returns. | Snappiest and progressive; reuses tested section code; slightly more requests (7–9, all small). |
| B | One new aggregate endpoint returning every area in one response. | Simple client, but the page waits for the slowest area (meaning search, Knowledge embedding) — fails "snappy". |
| C | A larger overlay instead of a page. | No URL, Back button or sharing; poor on phones. |

The product owner handed the how to us ("go with your recommendations"); A is our call.

## The design

### Routes and entry

- New route `/search` (lazy page `SearchResults.jsx`), guard: same as `/tickets` (`TicketsRoute`,
  everyone incl. agents). URL state: `q`, `area` (`all` default, or one area id), `scope`
  (`ws` | `all`), `history` (`recent` | `all`), and per-area filters (tickets: `status=open|closed|any`).
  Shareable; Back/Forward restore it.
- Header search: Enter with no highlighted row → `/search?q=…` carrying the dropdown's current scope
  and history. Enter on a highlighted row still opens that row. A direct ref (`#12345`, `TP-1042`)
  still opens the ticket. A new last row in the dropdown, "See all results for “q” — Enter", makes
  the page discoverable.
- The queue's own text filter stays reachable: the Tickets area on the page has "Filter the Tickets
  list by this text" (today's behaviour, `/tickets?q=`).
- The phone search box inside `Tickets.jsx` gets the same Enter behaviour.

### Layout (desktop ≥ 1024 px)

```
┌ Search ───────────────────────────────────────────────────────────────────────┐
│ [ 🔍  email not working                                   ×  ]  This workspace ▾  Recent ▾ │
│ 312 results · 0.4 s                                                           │
├──────────────┬────────────────────────────────────────────────────────────────┤
│ All results  │  GO TO                                                         │
│ Tickets   12 │   ⭐ Outlook not syncing — fix steps        Knowledge · 92% fit  │
│ Conversations│   ⚙ Settings › Ticket mailboxes            Page                 │
│      200+    │                                                                │
│ Similar    9 │  TICKETS  12                                   See all 12 →     │
│ Knowledge  4 │   TP-90102 Email not working on my phone  Open · Alex Kim · 2d  │
│ Requesters 1 │   …                                                            │
│ Agents     0 │  IN CONVERSATIONS  200+                        See all →        │
│ Tasks      0 │   TP-90877 "Project team" email list issues                    │
│ Departments  │     …the project team email distribution list does not…        │
│ Pages      2 │  SIMILAR MEANING  9  (matched by meaning, not the words)       │
│              │  KNOWLEDGE  4 · REQUESTERS 1 · PAGES & SETTINGS 2 …            │
└──────────────┴────────────────────────────────────────────────────────────────┘
```

- **Search box** at the top of the page, prefilled, live (250 ms debounce, URL replaced not pushed
  while typing; pushed on Enter). Scope and history as two small dropdown buttons beside it.
- **Left list of areas** with counts (sticky). "All results" first; areas with 0 results are dimmed,
  still listed (so the person learns the area exists); excluded areas are absent. Keyboard: `↑/↓`
  in the list when focused.
- **All results view:**
  1. **Go to** band (only when confident): an exact ticket ref, a quick link whose label matches
     strongly, a Knowledge article with fit ≥ 0.6. At most 3 rows. This is the "send them to the
     right place" moment.
  2. One block per area in a fixed order: Tickets, In conversations, Similar meaning, Knowledge,
     Requesters, Agents, Tasks, Departments, Pages & settings. Each shows its top 5 rows, its count,
     and "See all N →" (switches `area`). Fixed order and reserved block heights while loading mean
     nothing moves when slower areas land.
- **One-area view:** the full list, 25 rows per page with "Show 25 more" (appends, keeps scroll),
  area filters in a slim bar (Tickets: Open / Closed / Any; Conversations: Replies & notes / Descriptions),
  and the area's footer actions ("Filter the Tickets list by this text", "Open Knowledge library").
- **Phone (< 1024 px):** the left list becomes an underline tab strip that scrolls sideways under the
  search box; the rest stacks. No horizontal page scroll.

### Rows (reuse the dropdown's look, a little roomier)

- Ticket: ref, subject (matched words highlighted), status dot + label, requester, assignee, age;
  workspace name when scope is All. Click → peek panel (`?peek=`); Ctrl/⌘-click → new tab; a small
  "Open" icon → full page.
- Conversation: ref + subject, then the server snippet (`ts_headline`, `[[ ]]` → `<mark>`), author,
  "reply" / "note" / "description", date.
- Similar meaning: like a ticket row plus "fit 74%" in muted text; the block explains "matched by
  meaning, not by the words typed"; deduped against the Tickets block (as the dropdown does).
- Knowledge: title, section heading, snippet, "Needs review" / "Stale" when flagged, fit.
  → `/knowledge/articles/:id` (section anchor when present).
- Requester: avatar initials, name, email, department, city, ticket count → `/requesters/:id`.
- Agent: name, location → `/technician/:id` only for roles that can open it; otherwise a plain row
  with "Filter tickets assigned to …" (`/tickets?assignee=`).
- Task: title, status, due, assignee, parent ticket → `/tickets/:id?tab=tasks`.
- Department: name → Tickets list filtered by department.
- Pages & settings: icon, label, group ("Settings › Tickets & AI") → the route / `/settings#<id>`.
- Highlighting: query words wrapped in `<mark class="tp-search-mark">` (token colours, dark twin),
  done client-side on plain text — never `dangerouslySetInnerHTML` of server HTML except the
  escaped-then-marked snippet.

### Keyboard and motion

- `/` focuses the page search box; `↓` from the box enters the results; `↑/↓` move a visible
  highlight across all rows of the current view; `Enter` opens; `Ctrl+Enter` new tab; `Esc` returns to
  the box; `[` / `]` previous / next area. A one-line hint under the box.
- Areas fade in (`animate-fadeIn`, 0.25 s) and respect the app's motion preference; skeleton rows
  hold each block's height while loading; spinner convention is the `Activity` icon.

### Data and speed

- One request per area: `GET /api/search?q&types=<area>&scope&history&offset&limit` (new
  `offset`, `limit` ≤ 50; default 7 for the dropdown, 5 for All results blocks, 25 for one area).
  Keyword areas fire first; conversations and meaning in the same tick but render when ready.
- Knowledge: `GET /api/knowledge/search?q&limit` — only for roles that can open articles
  (`canViewOps`); its query embedding is cached for 10 minutes (shared cache with semantic search) so
  re-renders and back-navigation cost nothing.
- Quick links: computed in the browser from `NAV_ITEMS` + `ALL_SETTINGS_NAV_ITEMS`, filtered by role
  (same rules as the palette and Settings filter), matched with the existing fuzzy matcher on label,
  group and keywords. Instant, no request.
- Every request carries an AbortController; a new query cancels the old ones. Results are kept in an
  in-memory cache keyed by (workspace, q, scope, history, area, offset) for 5 minutes, so Back is
  instant and re-typing a previous query paints immediately.
- Counts: areas without a total today (tasks, agents, requesters, departments) get a capped count
  (≤ 200) via a cheap `count` query; requesters move their starts-with / ticket-count ranking into
  SQL so they can page.
- Tickets get word matching: every word of the query must appear in the subject (any order), plus
  the existing ref and requester rules, ordered by (exact subject match, all words, newest). This
  also improves the dropdown. Single-word queries behave as today.

### Admin settings — "Search" (Settings → Tickets & AI)

- New settings section `search` (label "Search", keywords: search, results, knowledge, quick links).
- Per workspace, stored as `search_settings_ws<N>`: switches for In conversations, Similar meaning,
  Knowledge, Requesters, Agents, Tasks, Departments, Pages & settings (Tickets always on), and the
  default history scope for the page (Recent / All history).
- Enforced on the server: `globalSearchService.search` drops excluded sections before running them;
  `/api/search/settings` (GET for any member, PUT for workspace admins) feeds the page and the
  dropdown. Defaults: everything on, Recent.
- Card UI: a list of switches with one line each saying what the area searches, plus a small preview
  of the area order. Rules are UI, not JSON.

### Roles

| Role | Sees |
|---|---|
| Super admin / workspace admin / read-only | every area (as enabled) |
| Reviewer / Standard | every area except Knowledge (they cannot open articles today) |
| Agent (Basic) | tickets, conversations, meaning, requesters, tasks, departments, pages they can open; agents as plain rows unless granted the Dashboard |

Quick links only list pages the person can open (palette flags, `minRole`).

### Empty and edge states

- Under 2 characters: "Type at least 2 characters" + recent searches + recently viewed tickets
  (reuse the dropdown's lists).
- No results anywhere: say so plainly, then offer the widening moves that apply: "Search all
  history", "Search all my workspaces", "Similar meaning is off for this workspace" (admin hint).
- An area failing: that block says "Couldn't search Knowledge right now — Retry"; the rest stand.
- Meaning search rate-limited / unavailable: the block says so in one line, no error colour.

### Tracking and plumbing

- `TRACKED_ROUTES` gets `/search`; `search` reserved in both short-link lists; `usageCatalog`
  already counts `/api/search`.
- No new preference key: the area and scope live in the URL (a `ui.searchPage` key was planned,
  never read, and removed in the final review).

### Testing

- Backend: offset/limit per section (incl. capped totals), word matching, requesters SQL ranking,
  settings enforcement (excluded section never queried), role gate for Knowledge, settings PUT admin-only.
- Frontend: Enter → `/search` with scope; progressive render order without layout shift; keyboard
  model; area switch + paging; role-filtered quick links; excluded areas absent; empty states;
  dark-token lint; a phone-width render.
- Visual check: screenshots light/dark, 1440 and 390 px, against real prod-shaped data.

## Calls settled after the builder check (ours; the product owner can overrule)

1. **Word matching applies to every in-app `q`** (header dropdown, results page, AND the Tickets
   list's `?q=` filter), so "View all N" and "Filter the Tickets list by this text" still show
   exactly the N promised. API v1 keeps today's whole-string match (opt-in flag on `listTickets`,
   default off for v1) — no public contract change.
2. **Area exclusions with "All my workspaces":** each workspace's own exclusions apply to its own
   rows (enforced inside the cross-workspace runners). An area turned off in a workspace never shows
   that workspace's rows; the area list shows an area if any searched workspace allows it.
3. **Department rows** keep today's behaviour (run the name as a ticket text search), labelled
   honestly ("Tickets mentioning Finance"). A real department filter is out of scope.
4. **Knowledge gap signals:** the page calls Knowledge search with `signal=search`; a `search_miss`
   is recorded only for a committed search (Enter, or the page opened from the header), never while
   typing, and tagged `from:'search'`.
5. **Pages & settings** come from a new shared registry `frontend/src/utils/searchPages.js`: every
   top-level page (incl. Knowledge, Requesters, Onboarding, Availability, On-call, Mail review) with
   the SAME guard rule as its route (ViewRoute / DashboardRoute / AdminRoute / TicketsRoute logic),
   plus every settings section from `ALL_SETTINGS_NAV_ITEMS` (minRole). Ctrl+K is left unchanged.
   Matching: a small scorer (label prefix > word prefix > keyword > group substring).
6. **Peek on the page:** a ticket row opens `TicketPreview` on `/search` itself (`?peek=<id>` added to
   the search URL; the page fetches the ticket meta the preview needs once). A row from another
   workspace keeps today's switch-then-open (full reload); Back after that is not guaranteed.

## Left to the builder

- Exact component split (suggested: `pages/SearchResults.jsx`, `components/search/*` for the area
  list, blocks and rows; a `useSearchArea` hook with the cache/abort logic).
- The count query shapes, and whether word matching uses `ILIKE ALL` or the trigram index.
- Copy details within the voice rules (plain, verdict-first).

## Decisions for the product owner (open)

1. Should Knowledge results also show to Reviewer / Standard (and agents)? Today they cannot open
   articles, so the design hides the area for them.
</content>
</invoke>
