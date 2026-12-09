# Search Results Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enter in the header search opens `/search?q=…`, a full page showing every search area (tickets, conversations, similar meaning, Knowledge, requesters, agents, tasks, departments, pages & settings) with counts, paging and admin switches per workspace.

**Architecture:** The page fires one `GET /api/search` per area (new `offset`/`limit`/`ticketStatus`), plus `GET /api/knowledge/search` for Knowledge, and computes Pages & settings in the browser from a role-aware registry. Each area renders when its request returns; a module-level cache and AbortControllers keep it snappy. A per-workspace `search_settings_ws<N>` row switches areas off on the server for the page and the dropdown.

**Tech Stack:** Express + Prisma/PostgreSQL (raw SQL for conversations), Jest; React 18 + Vite + Tailwind 3.4, react-router v6, Vitest + RTL, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-08-search-results-page-design.md` (approved 9 Dec 2026). Knowledge question unanswered → default: Knowledge area only for roles that pass `canViewOps`.

## Global Constraints

- Worktree `C:\Cursor\tp-c1124`, branch `cursor/search-page`. Never `git add .`; stage explicit paths. Public repo: invented names only (Alex Kim, Priya Nair, Sam Okafor, Dana Whitfield), `example.com`.
- Dark mode: tokens (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-muted`, `text-primary`); `dark:` twins only for accent tints. `npm run lint:dark --prefix frontend` must pass.
- No pills (the product owner's taste): areas are a quiet list (desktop) / underline tabs (phone); counts are plain text.
- Team-safe: agents listed by name match only, never ranked by numbers.
- Motion: `animate-fadeIn` 0.25 s, respects the app motion preference; loading icon is lucide `Activity` spinning.
- Limits: `limit` ≤ 50; dropdown default 7, All-results blocks 5, one-area pages 25. Counts cap at `COUNT_CAP` (200, shown "200+").
- API v1 behaviour unchanged (word matching is opt-in, off for v1).
- Backend tests: `node scripts/run-jest.mjs <file> --maxWorkers=1` from `backend/` with env `NODE_ENV=test DATABASE_URL=postgresql://u:p@localhost:5432/test SESSION_SECRET=<40 chars> ENCRYPTION_KEY=<32 hex> ANTHROPIC_API_KEY=test-key TZ=America/Vancouver`. Backend `npm run lint`. Frontend `npx vitest run <file> --maxWorkers 1 --minWorkers 1`, `npm run lint`, `npm run lint:dark`, `npm run build`. Never run backend Jest and frontend Vitest at the same time.

## Review Focus

1. A new query typed while older area requests are in flight: stale responses must never paint (abort + query-key check). → Task 6 test `ignores a response for an older query`.
2. "All my workspaces" with paging: rows merged across workspaces stay in one order and `offset` pages don't repeat or skip rows. → Task 1 test `pages across workspaces without repeats`.
3. An area switched off in one workspace but on in another under scope All: rows from the off workspace never appear. → Task 3 test `cross-workspace exclusion drops that workspace's rows`.
4. A person who cannot open a destination (agent → technician page, Standard → Knowledge, read-only → Settings) is never offered it. → Task 5 tests per role; Task 7 test `agent sees agent rows as plain rows`.
5. Queries with quotes, `%`, `_`, `#`, a lone `TP-`, or 200+ characters: no 500, no SQL wildcard leak. → Task 2 test `treats % and _ literally`; Task 1 test `caps q at 200 chars`.

---

### Task 1: Paging and totals for every search section

**Files:**
- Modify: `backend/src/services/globalSearchService.js` (`search`, `_acrossWorkspaces`, `_tickets`, `_tasks`, `_agents`, `_requesters`, `_departments`, `_conversations`, `buildConversationSql`)
- Modify: `backend/src/routes/search.routes.js:63-71`
- Test: `backend/tests/globalSearchPaging.test.js`

**Interfaces:**
- Produces: `search(workspaceId, { q, types, workspaceIds, history, userKey, offset = 0, limit = SECTION_TAKE, ticketStatus = 'any', conversationSource = 'all' })` (`conversationSource`: `'all'|'messages'|'descriptions'` — omit the other half of the UNION) → `{ query, sections, totals, totalsCapped, hasMore: { [section]: boolean }, unavailable?, history }`. Every section returns `{ rows, total, totalCapped? }` (no bare arrays any more). `ticketStatus`: `'open'|'closed'|'any'` (open = the status names `conversationWindow` treats as open).
- Route: `GET /api/search?offset=&limit=&ticketStatus=` (offset clamp 0..1000, limit clamp 1..50, q trimmed to 200 chars).
- `buildConversationSql({ …, offset = 0, limit = SECTION_TAKE })`.

- [ ] **Step 1: Write failing tests** — `returns offset/limit slices with hasMore` (tickets: `listTickets` called with `page = offset/limit + 1`, `pageSize = limit`; a non-multiple offset is rejected → offset rounded down to a multiple of limit); `tasks/agents/departments return totals` (count capped at 200, `totalCapped` at 201); `requesters page over up to 200 ranked candidates` (ranking as today, then `slice(offset, offset+limit)`, total = candidate count, `totalCapped` when 200); `conversation SQL carries OFFSET and LIMIT` (inspect the `Prisma.sql` values); `similar ignores offset and returns up to 25`; `pages across workspaces without repeats` (two workspaces, each fetched with `offset+limit` rows, merged by `createdAt desc, id desc` for tickets / `rank desc, occurred_at desc` for conversations, then sliced); `ticketStatus open filters to open names`; `caps q at 200 chars`.
- [ ] **Step 2: Run** `node scripts/run-jest.mjs tests/globalSearchPaging.test.js --maxWorkers=1` → FAIL.
- [ ] **Step 3: Implement.** `_acrossWorkspaces(workspaceIds, run, { offset, limit, sortKey })` fetches `{ offset: 0, limit: offset + limit }` per workspace, merges with `sortKey`, slices. Counts for tasks/agents use `count` with `take: COUNT_CAP + 1` semantics (`findMany select id take 201` or a capped raw count). Existing `SECTION_TAKE`-shaped dropdown responses must stay identical when no offset/limit is sent (keep the existing `globalSearch*` suites green).
- [ ] **Step 4: Run** the new file plus `tests/globalSearch*.test.js` → PASS. Backend `npm run lint` → 0 errors.
- [ ] **Step 5: Commit** `feat(search): paging and totals for every section`.

### Task 2: Word matching for in-app ticket text search

**Files:**
- Modify: `backend/src/services/ticketService.js:2400-2425` (`buildListWhere` q branch)
- Modify: `backend/src/routes/tickets.routes.js` (web list route sets `qWords: true`)
- Modify: `backend/src/services/globalSearchService.js` (`_tickets` sets `qWords: true`)
- Test: `backend/tests/ticketWordMatch.test.js`

**Interfaces:**
- Produces: `buildListWhere(workspaceId, { …, q, qWords: true })` → subject clause becomes `AND` of `{ subject: { contains: word, mode: 'insensitive' } }` per word (words = q split on whitespace, deduped, max 8, each ≥ 1 char after trimming punctuation `"'.,;:!?()`); a single word behaves exactly as today. Requester-name/email and ref clauses still use the whole `q`. API v1 never sets `qWords`.

- [ ] **Step 1: Write failing tests** — `matches all words in any order` ("email not working" → three `contains` in an AND); `single word unchanged`; `v1 path keeps whole-string contains` (call without `qWords`); `treats % and _ literally` (Prisma `contains` escapes — assert the clause value is the raw word and no `raw` SQL is built); `drops empty words from punctuation-only tokens`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** new file + `tests/ticketService.test.js` + `tests/perfPhase1Tickets.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(search): all-words subject match for in-app text search`.

### Task 3: Search settings per workspace (server)

**Files:**
- Create: `backend/src/services/searchSettingsService.js`
- Modify: `backend/src/routes/search.routes.js` (add `GET/PUT /settings` before `GET /`)
- Modify: `backend/src/services/globalSearchService.js` (`search` drops disabled sections; cross-workspace runners skip workspaces where the section is off)
- Test: `backend/tests/searchSettings.test.js`

**Interfaces:**
- Produces: `SEARCH_AREAS = ['conversations','similar','knowledge','pages','requesters','agents','tasks','departments']`; `getSearchSettings(workspaceId) → { areas: Record<area, boolean>, defaultHistory: 'recent'|'all' }` (defaults all true, `'recent'`; 60 s in-memory cache, cleared on set); `setSearchSettings(workspaceId, body, actorEmail) → same shape` (unknown keys dropped, booleans coerced); storage `settingsRepository.set('search_settings_ws<N>', json)`.
- `GET /api/search/settings` (any member passing the router's access check) → `{ success, data }`; `PUT /api/search/settings` → 403 `AuthorizationError` unless global admin or workspace role `admin`.
- `search()` response gains `disabled: string[]` (sections asked for but off in the current workspace).

- [ ] **Step 1: Write failing tests** — `defaults when no row`; `PUT requires workspace admin` (reviewer → 403); `disabled section is never run` (spy on `_conversations` not called); `cross-workspace exclusion drops that workspace's rows` (ws 1 on, ws 2 off → only ws 1 rows, totals from ws 1 only); `tickets cannot be disabled` (PUT `{ areas: { tickets: false } }` ignored).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; lint.
- [ ] **Step 5: Commit** `feat(search): per-workspace search area settings`.

### Task 4: Knowledge search for the page

**Files:**
- Modify: `backend/src/routes/knowledge.routes.js:282-291`
- Modify: `backend/src/services/knowledgeArticleService.js:978-1000` (query vector cache)
- Test: `backend/tests/knowledgeSearchPage.test.js`

**Interfaces:**
- Produces: `GET /api/knowledge/search?q&limit&from=search&commit=1`. `from=search`: returns `[]` when the workspace's `knowledge` area is off; records `search_miss` only when `commit=1`, with `meta: { from: 'search' }`. Without `from` the library behaviour is unchanged (`from: 'library'`). Query embedding cached per (workspaceId, text) for 10 min, 500 entries LRU.

- [ ] **Step 1: Write failing tests** — `no miss recorded while typing` (`from=search` without `commit`); `miss recorded on commit tagged search`; `library behaviour unchanged`; `area off returns empty`; `second identical query does not embed again`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS; lint.
- [ ] **Step 5: Commit** `feat(search): knowledge search for the results page`.

### Task 5: Pages & settings registry

**Files:**
- Create: `frontend/src/utils/searchPages.js`
- Test: `frontend/src/utils/searchPages.test.js`

**Interfaces:**
- Produces: `buildSearchPages({ user, wsRole, canSeeDashboard }) → Array<{ id, label, group, path, keywords: string[], icon }>` — every top-level page (Tickets, Dashboard, Timeline, Analytics, Assignment Review, Knowledge, Requesters, Onboarding, Availability/Vacation Pulse, On-call, Mail review, Approvals, Visuals, My Competencies) filtered by the SAME rule as its route guard (`TicketsRoute` everyone; `DashboardRoute` = `canViewOps || canSeeDashboard`; `ViewRoute` = `canViewOps`; `AdminRoute` = `isWorkspaceAdmin`; agents per `navDestinations` agent list), plus every `ALL_SETTINGS_NAV_ITEMS` entry the role passes (`minRole`) with `path: '/settings#<id>'`, `group: 'Settings › <group>'`. `matchSearchPages(pages, q, limit = 50) → pages with score`, score: label starts with q 100, a label word starts with q 80, keyword starts with q 60, label contains 40, group contains 20; ties by label.

- [ ] **Step 1: Write failing tests** — per role (super admin, workspace admin, reviewer, standard `viewer`, `readonly`, agent with and without the Dashboard grant): exact page id sets; `settings only for workspace admins`; `"mailbox" ranks Ticket mailboxes first`; `empty q returns []`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS.
- [ ] **Step 5: Commit** `feat(search): role-aware pages and settings registry`.

### Task 6: Area data hook and API client

**Files:**
- Modify: `frontend/src/services/api.js` (add to the multi-entity search client near line 1902)
- Create: `frontend/src/hooks/useSearchArea.js`
- Create: `frontend/src/components/search/searchAreas.js`
- Test: `frontend/src/hooks/useSearchArea.test.jsx`

**Interfaces:**
- Produces: `searchAPI.area({ q, types, scope, history, offset, limit, ticketStatus }, { signal })`, `searchAPI.getSettings()`, `searchAPI.updateSettings(body)`; `knowledgeAPI.search(q, { limit, from: 'search', commit })` (existing function, extra params).
- `SEARCH_AREAS_UI`: ordered `[{ id, label, icon, source: 'search'|'knowledge'|'local', apiType }]` in the spec's order: tickets, conversations, similar, knowledge, requesters, agents, tasks, departments, pages.
- `useSearchArea({ area, q, scope, history, offset, limit, ticketStatus, commit, enabled }) → { rows, total, totalCapped, hasMore, loading, error, unavailable, retry }`. Module cache `Map` keyed `ws|area|q|scope|history|status|offset|limit`, 5 min TTL; a new key aborts the previous request; a response whose key ≠ current key is dropped. `loadMore()` appends the next `offset` page (returned from a sibling hook `useSearchAreaPages` or by the page via offset state; implementer's choice).

- [ ] **Step 1: Write failing tests** — `paints cached rows immediately`; `aborts the previous request on a new query`; `ignores a response for an older query`; `knowledge area calls knowledgeAPI with from=search`; `disabled area does not fetch`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS.
- [ ] **Step 5: Commit** `feat(search): area data hook with cache and abort`.

### Task 7: The results page

**Files:**
- Create: `frontend/src/pages/SearchResults.jsx`
- Create: `frontend/src/components/search/SearchAreaNav.jsx`, `SearchBlock.jsx`, `SearchRow.jsx`, `GoToBand.jsx`, `useResultsKeyboard.js`, `highlight.js`
- Modify: `frontend/src/routes/lazyPages.js`, `frontend/src/App.jsx` (route `/search` under `TicketsRoute`, before `/:ref`), `frontend/src/utils/usageTracker.js` (`TRACKED_ROUTES` `{ path: '/search', key: 'search', label: 'Search' }`), `frontend/src/utils/ticketShortLink.js:10` and `backend/src/services/ticketShortLinkService.js:102` (reserve `search`), `backend/src/routes/tickets.routes.js` preference allowlist (`ui.searchPage`)
- Test: `frontend/src/pages/SearchResults.test.jsx`

**Interfaces:**
- Consumes: Tasks 5–6.
- URL: `/search?q&area=all|<id>&scope=ws|all&history=recent|all&status=open|closed|any&in=all|messages|descriptions&peek=<ticketId>`; typing replaces, Enter/area/filters push. With no `history` in the URL the page starts on the workspace's `defaultHistory` setting. Conversations one-area view has "Replies & notes / Descriptions / Both" tabs (`in`).
- Layout per the spec and mockups (canvas `https://claude.ai/artifact/Au259fPujy78WJDFYFHLhd`): sticky area list ≥ 1024 px, underline tab strip below; All view = Go-to band (≤ 3: exact ref ticket, top page with score ≥ 80, top Knowledge hit with score ≥ 0.6) + one `SearchBlock` per enabled area with 5 rows and "See all N →"; one-area view = 25 rows, "Show 25 more", Tickets status tabs Open/Closed/Any, footer actions ("Filter the Tickets list by this text" → `/tickets?q=…&status=any`, "Open Knowledge library" → `/knowledge`). Blocks reserve height with skeleton rows while loading.
- Rows: ticket click opens `TicketPreview` on the page (`?peek=`; meta from `ticketsAPI.getMeta` once); Ctrl/⌘ → new tab; other-workspace rows switch then open (existing helper). Agent rows link to `/technician/:id` only when the viewer passes `DashboardRoute`, else plain text with "Tickets assigned to <name>" → `/tickets?assignee=<id>`. Department rows → `/tickets?q=<name>` labelled "Tickets mentioning <name>". Highlight query words with `<mark className="tp-search-mark">` on plain text; conversation snippets: escape, then turn `[[`/`]]` into marks.
- Keyboard: `/` focus, `↓` into results, `↑/↓`, `Enter`, `Ctrl+Enter`, `Esc` back to box, `[`/`]` area. Empty/edge states exactly as the spec's list.

- [ ] **Step 1: Write failing tests** — `renders blocks in fixed order as areas resolve` (resolve similar first; tickets block still above it); `See all switches area and pages with Show 25 more`; `Enter on a highlighted ticket opens peek`; `agent sees agent rows as plain rows`; `Standard role has no Knowledge area`; `disabled area is absent from list and blocks`; `no results offers Search all history`; `phone width shows tab strip` (matchMedia mock).
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS; `npm run lint`, `npm run lint:dark`, `npm run build`.
- [ ] **Step 5: Commit** `feat(search): full search results page`.

### Task 8: Header search hand-off and dropdown settings

**Files:**
- Modify: `frontend/src/components/nav/HeaderSearch.jsx` (`applyQuery` → `/search?q=…&scope&history`; on `/search` itself replace `q`)
- Modify: `frontend/src/components/tickets/TicketSearchBox.jsx` (new last row "See all results for “q”" kind `all-results`; hide sections the settings disable; new prop `onSeeAll(q, { scope, history })`)
- Modify: `frontend/src/pages/Tickets.jsx:2365` (phone box: Enter → `/search`)
- Test: `frontend/src/components/tickets/TicketSearchBox.test.jsx`, `frontend/src/components/nav/HeaderSearch.test.jsx`

**Interfaces:**
- Consumes: `searchAPI.getSettings()` (Task 6), cached per workspace for the session.
- Direct refs and highlighted rows keep today's behaviour; the queue's text filter is reached only via the page's link.

- [ ] **Step 1: Write failing tests** — `Enter with no highlight navigates to /search with scope`; `direct ref still opens the ticket`; `See all results row is last and runs onSeeAll`; `disabled sections are not requested or shown`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS (existing TicketSearchBox tests updated only where Enter's destination changed).
- [ ] **Step 5: Commit** `feat(search): Enter opens the results page`.

### Task 9: Settings → Search card

**Files:**
- Create: `frontend/src/components/settings/SearchSettingsSection.jsx`
- Modify: `frontend/src/pages/settingsNav.js` (item `{ id: 'search', label: 'Search', group: 'Tickets & AI', minRole: 'admin', keywords: ['search','results','knowledge','quick links','pages'] }`), `frontend/src/pages/Settings.jsx` (render the section)
- Test: `frontend/src/components/settings/SearchSettingsSection.test.jsx`

**Interfaces:**
- Consumes: `searchAPI.getSettings/updateSettings`.
- One switch per `SEARCH_AREAS` with a one-line help text (copy from the mockup's Settings artboard), and a "Results page starts on" select (`recent`/`all`). Saves on toggle with an inline "Saved" note; errors roll the switch back.

- [ ] **Step 1: Write failing tests** — `loads and shows current switches`; `toggling saves and rolls back on error`; `Tickets has no switch`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS; lint, lint:dark.
- [ ] **Step 5: Commit** `feat(search): admin search settings`.

### Task 10: Verify, screenshot, release

- [ ] Full backend Jest (6 sequential one-worker batches) and full frontend Vitest; fix regressions.
- [ ] Screenshots (harness + dist CSS): All view, one area, phone 390 px, settings card, light and dark; read each back.
- [ ] Fresh reviewer on the whole branch diff (no anchoring); apply must-fixes.
- [ ] Next free version from `origin/main` (both package.json), one changelog entry per user-visible change; notify TP - UI Design and TP - API Dev (no /api/v1 change); PR; green CI; merge; health + bundle check; log scan.
</content>
</invoke>
