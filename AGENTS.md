# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Project Overview

**Ticket Pulse** is a real-time FreshService operations dashboard for workload visibility, team-safe analytics, and AI-assisted ticket assignment review. Primary users are IT coordinators and managers who need to balance day-to-day ticket assignment, understand team demand, and review assignment automation outcomes across one or more FreshService workspaces.

**Current Status**: Post-MVP/v2 application. The live repo includes multi-workspace support, daily/weekly/monthly dashboard views, timeline exploration, CSAT, noise filtering, vacation/availability context, AI assignment pipeline review, daily review recommendations, ticket thread caching, assignment episodes/bounce tracking, historical backfills, and Analytics & Insights.

## Tech Stack

**Backend:**
- Node.js 20 LTS + Express.js 4.19+
- Prisma 5.19+ ORM with PostgreSQL 16+
- express-session + connect-pg-simple (auth)
- bcrypt (password hashing)
- Winston (logging)
- Zod (validation)
- node-cron (background jobs)

**Frontend:**
- React 18.3+ with Vite
- Tailwind CSS 3.4+
- Axios for HTTP
- Context API + useReducer (state management)
- Server-Sent Events (SSE) for real-time updates
- Theming (v3.8.02, dark mode Early access): class-driven — `darkMode: 'class'`, `.dark` on `<html>` stamped by `contexts/ThemeContext.jsx` (system/light/dark; matchMedia follow) and by an inline pre-paint script in `index.html` (no white flash). Every HSL token in `src/index.css` is redefined under `.dark`; the `.tp-card/.tp-surface/.tp-glass*` utilities carry dark recipes. **Convention: use tokens, not `slate-*`** (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-muted`); `dark:` twins only for accent tints with no token. Persistence: localStorage `tp_theme` is authoritative, `ui.theme` in the per-user preference store (`PREFERENCE_KEYS`, validated to the three strings) is cross-device seeding only. Guard: `npm run lint:dark --prefix frontend` (DM-B, v3.8.03: sweeps ALL of `src/` minus the light-only pages; codemod `frontend/scripts/dark-migrate.mjs` does the mechanical token map + `dark:` accent twins). DM-B converted the whole in-app surface (Tickets, Dashboard, Settings, Analytics, Assignment Review, Workflows, modals) and deleted the DM-A readability net. Charts: `src/utils/highchartsTheme.js` builds the Highcharts/Recharts colours from the CSS tokens and re-applies on the `tp:theme-changed` window event (fired by `applyResolvedTheme`); the Visuals map swaps to Esri World Dark Gray Canvas tiles (base + reference labels, `src/utils/mapTiles.js`) under `.dark` — CARTO dark_matter (the original pick) watermarks keyless requests. User-supplied email HTML (`.tp-rich-body`) and the Word attachment preview (`.tp-doc-preview`) render as white "paper" wells inside the dark shell (mail-client convention). Login + public token pages + WorkspacePicker stay light by design (`.tp-light` on their root re-pins the light tokens).

**Infrastructure:**
- Azure App Service (hosting)
- Azure Database for PostgreSQL
- Azure Key Vault (secrets)
- Application Insights (monitoring)
- GitHub Actions (CI/CD)

## Implemented Features

### Search and Filter System (Completed Oct 2025)
**Dashboard Page:**
- **SearchBox Component**: Real-time search by ticket subject, ID, or requester name
- **CategoryFilter Component**: Multi-select dropdown for filtering by ticket category
- **Dynamic Stats Recalculation**: All stats cards and individual technician metrics update when filtering
- **Session Persistence**: Filters persist in sessionStorage during navigation
- **Weekly View Support**: Full filtering works in both daily and weekly views
- **Daily Breakdown Grid**: Weekly view's Mon-Sun calendar updates with filtered counts

**Technical Implementation:**
- Frontend filtering with dynamic stat recalculation (`recalculateTechStats` helper)
- Backend sends `weeklyTickets` array for weekly view filtering
- Separate handling for `tickets` (daily) vs `weeklyTickets` (weekly) fields
- Defensive programming with explicit existence checks (not truthiness)

**Known Issues to Fix:**
- TechnicianDetail page doesn't receive filtered context when navigating from filtered Dashboard
- TechnicianDetail page lacks search/filter components

### Core Dashboard Features
- **Real-time Updates**: SSE (Server-Sent Events) for live data refresh
- **Daily/Weekly/Monthly Views**: Toggle between daily, weekly, and monthly ticket views
- **Self-Picked Detection**: Algorithm identifies tickets picked vs assigned
- **Load Level Indicators**: Visual workload indicators (light/medium/heavy)
- **Compact View Mode**: Space-efficient display option
- **Hidden Technicians**: Ability to hide inactive technicians
- **Date Navigation**: Calendar picker and prev/next navigation
- **Sync Controls**: Manual sync with FreshService API
- **Week Sync and Backfill**: Backfill historical date ranges with progress tracking
- **Progress Tracking**: Real-time sync progress with percentage, step details, and item counts

### Analytics and Insights
- **Route**: `/analytics`
- **API**: `/api/analytics/*`
- **Approach**: Deterministic, explainable analytics in the six core tabs; no predictions or automated remediation. Exception (Jul 2026): the **Reports** tab generates saved report snapshots — a deterministic dataset plus a clearly-banner-labeled AI narrative (executive summary, subject clusters, discussion points) for weekly meetings. The narrative is written FROM the dataset and never invents numbers; the core tabs stay LLM-free.
- **Views**: Overview, Demand & Flow, Team Balance, Quality, Automation Ops, and Insights.
- **Data Rules**:
  - Default range is last 30 days in selected workspace timezone.
  - Resolution analytics use `resolutionTimeSeconds` because it is highly populated.
  - Assignment timing uses `firstAssignedAt`, falling back to `createdAt` only where explicitly labeled.
  - Category analytics use `ticketCategory`; `category`, `subCategory`, `department`, and `internalCategoryId` are sparse.
  - CSAT metrics must show response/sample count because survey coverage is low.
  - First-response analytics are omitted until `firstPublicAgentReplyAt` is populated.
  - People analytics must stay team-safe; avoid public winner/loser leaderboards.

### Assignment Review and Automation
- **Assignment Review**: `/assignments` includes review queue, history, daily review, competencies, prompts, and configuration.
- **AI Provider Settings**: Workspace admins can select primary/fallback providers and models per operation through `/api/ai-providers/*`; Anthropic and OpenAI are supported, with automatic fallback through the shared provider gateway.
- **Pipeline Storage**: `assignment_pipeline_runs` and `assignment_pipeline_steps` capture AI recommendations, decisions, sync state, errors, tool steps, token usage, and duration telemetry.
- **Provider Audit/Health**: `ai_provider_settings`, `ai_provider_attempts`, and `ai_provider_health_events` track operation routing, provider/model attempts, fallback reasons, token counts, and rolling provider health.
- **Daily Review**: `assignment_daily_review_runs`, recommendations, consolidation runs/items/events support day-level review and approval workflows.
- **Ticket Threads**: `ticket_thread_entries` caches FreshService activity/conversation bodies for review evidence.
- **Assignment Episodes**: `ticket_assignment_episodes` tracks ownership windows, reassignments, rejected/bounced tickets, and active ownership state.
- **Noise Filtering**: `noise_rules` and ticket `isNoise` fields identify low-value tickets that should not distort operational metrics.
- **Vacation/Availability**: technician_leaves feeds leave/capacity context; it is written by the native **Availability** module (v4.2, see below), the Vacation Tracker sync (being retired), and the Accounting Graph group-calendar reader.

### Custom Mail Notification Workflows

- **`send_teams_message` (v4.2.34, QA 10-08 #3):** the Ticket Pulse bot messages people 1:1. `node.data = { people[], groups[] (internal group ids), roles[] ('ticket_group' | 'assigned_agent'), titleTemplate, bodyTemplate, includeTicketLink, onError }`. Executor `executeSendTeamsMessageNode` → `teamsNotificationService.sendWorkflowMessage`: bot configured + workspace `teamsEnabled`, ACTIVE technicians of the workspace only (a workflow never installs the app for anyone else), one message per person per step (`teams_deliveries.reason = wf:<runId>:<nodeId>`), max 25 people, counts only in the step output (the audit redacts addresses). Shadow/preview returns `wouldSend`. Template `unassigned_teams_alert`. The action list exists twice: `ACTION_NODE_TYPES` (server) and `CLIENT_ACTION_NODE_TYPES` (panel).
- **Device notifications (web push, v4.2.48):** `webPushService` sends the same ticket events as the Teams cards (shared `EVENT_MAP`, the person's own event choices, never-yourself, mutes, away / quiet hours) to browsers and installed apps the person subscribed (`push_subscriptions`, one row per device, endpoint allow-listed to the push services). No workspace switch: off unless `WEB_PUSH_PUBLIC_KEY` / `WEB_PUSH_PRIVATE_KEY` are set, and nothing is sent to a person who has not subscribed a device. Agent API `/api/agent/push` (status, subscribe, unsubscribe, test). Frontend: `public/sw.js` (no caching; push + notification click only), `public/manifest.webmanifest`, `utils/pwa.js`, `utils/push.js`, `DevicePushPanel`. iPhone only allows push from the installed app.
- **Settings Surface**: Workspace admins manage mail workflows from Settings > Mail Workflows.
- **API**: `/api/notification-workflows/*`
- **Provider**: SendGrid is the v1 outbound provider. Microsoft Graph sending, FreshService public replies, and FreshService private notes are deferred.
- **Events**: Workflows trigger on `ticket.created/assigned/reassigned/resolved_closed/status_changed/fields_updated/reply_received/note_added/public_reply_added/reopened`, `approval.requested/decided/clarification_requested`, and time-based `ticket.aging`, `ticket.unassigned_for`, `ticket.sla_pre_breach`, `ticket.sla_breach` (scanned by `notificationTimeTriggerService`; thresholds are trigger-node config, dispatched per-workflow via `onlyWorkflowId`). `ticket.handed_over` (DS hand-over, Nov 2026) fires from `ticketService.handOverTicket` with `event.extra { teamLabel, notifyRequester, ... }` (templates also read `{{ event.teamLabel }}`); `ticket.resolved_closed` workflows are skipped at the event for a ticket with `handedOverTo` set (`notificationWorkflowEngine.handedOverSkip`), and partner-team addresses (enabled hand-over rows in Team forwards) never get acknowledgements (delivery skip reason `partner_team`) and their replies on handed-over tickets are filed as internal notes without `ticket.reply_received`; a person's such reply (not automatic: `utils/loopMail.looksLikeLoopMail` minus self-send, the workspace machine-sender list, and the narrow `utils/helpdeskAck.looksLikeHelpdeskAck`) also e-mails the agent in `handed_over_by` (`handOverReplyNoticeService`, label `hand-over reply notice`, Reply-To the hander, no ticket number in the subject; once per inbound Message-ID via the `handoverReplyKey` of a sent `alert_sent` activity row, kind `handover_reply`). New mail from a partner address with an explicit forward signal (FW:/Fwd: prefix or a Gmail/Apple marker), not automatic, whose quoted sender is usable (not ours, not a machine sender, inside the workspace's internal domains when set, not the requester of a ticket handed over to that team) is filed like an agent's forward (`agentIntakeService.partnerForwardIntake`, rule `partner_forward`: the original sender is the requester, the team is `forwarded.byName`; not on "replies only" mailboxes; invoice-match hold eligible). Forward and hand-over subjects follow the workspace's number position (`mailSubjectService.forwardMailSubject`: `FW: [TP-n] subject` or `FW: subject [TP-n]`). `ticket.reopened` (FR 09-11 #4) fires on any terminal -> non-terminal move, including the workflow `update_ticket` node's own status write. `ticket.unassigned_for` (FR 09-17 #2) scans Open-base tickets with no assignee; its clock starts at the newest `assigned` activity (one is written with `toTechId: null` when a ticket is released) and otherwise at creation, so releasing a ticket re-arms it. Admins can also manually run a workflow against one ticket. Resolved and closed are intentionally one event; `ticket.status_changed` is derived in `deriveTicketLifecycleEvents` for BOTH origins with `event.extra {from,to}`.
- **Execution**: Historical sync and backfill paths must not trigger notifications. Live FreshService polling, FreshService webhook ingest, and confirmed assignment-pipeline writebacks may trigger workflows after a workflow is enabled.
- **Workflow Nodes (v3.0.3)**: JSON graphs validated with Zod (definition version 1|2). Nodes: trigger, condition (structured AND/OR `conditionGroup` compiled to json-logic at run time, raw JSONLogic escape hatch, fails CLOSED on compile errors), branch (N-way switch, mandatory `otherwise`), delay (durable — runs park with `resumeAt/resumeNodeId/resumeState` on the run row and a resume sweep continues them, pinned to launch version), recipient resolver, LLM generate, Liquid template render, update_ticket (status/priority/category/group + origin-aware assign: specific/round_robin/least_loaded; FS-born gets assignment write-back + TP custom fields only), call_webhook (SSRF-guarded, onError continue|fail), create_child_ticket, request_approval, propose_reply (stages the LLM draft on the ticket for human approval), run_workflow (published child, one level deep), send_email, stop.
- **LLM email safety**: llm_only failures fall back to the template or a minimal factual built-in (never silently dropped). send_email nodes carrying LLM content support `minLlmConfidence` and `alwaysHumanRecipients` — gate trips downgrade the send to a staged proposed reply (`ticket_proposed_replies`).
- **Templates**: installable workflow templates (`WORKFLOW_TEMPLATES` + `/templates/:key/install`) create DISABLED drafts: AI first-reply draft, resolution summary (confidence-gated auto-send), follow-up nudge, SLA-breach digest.
- **Recipients**: requester, assigned agent, previous agent, last replying agent (`last_replying_agent`), category/group watchers (`watchers`), everyone on the original e-mail (`original_ccs`, `originalRecipientsService`: Cc + reply Cc, plus the To line only when the mail came straight to one of our mailboxes, was not an agent's forward and names at most 10 people; less our own mailboxes and aliases in any workspace and the global sender, the workspace's active agents, the requester, machine senders, unattended requesters, anyone an agent took off the Cc — reply `rawPayload.cc_removed` or an "Also for" removal — and any address on our own domains that is not a person (a requester row with a title/department and no `entraMissingAt`, a workspace member, or an enabled directory account with a title/department — `resolveAddress(…, { timeoutMs: 3000 })`, 6 s per run, "unavailable" cached 10 min); nobody at all when our mailbox list, the agent check or the Cc-removal history cannot be read, and no outside addresses when the requester check fails; trimmed first when an e-mail would pass 25 recipients. On a mail-in ticket's `ticket.created` the arriving e-mail's To/Cc reach the workflows in memory only — createTicket's internal `mailRecipients` option → `context.originalEmailRecipients`, like createdVia; the row, other tokens, webhooks and the FreshService copy are unchanged), custom email addresses, and `internal_group:<id>` (active internal-group member emails).
- **Ticket updated (fields)** (`ticket.fields_updated`, v3.8.21 / Phase TU): ONE choke point `ticketService._emitFieldsUpdated` fires for real field updates — a human in TP (`updateTicketFields`, `updateFsTicket` minus status/assignee), the public API incl. Power Apps, an API resubmission (one aggregated event, `source:'api:resubmission'`, `reopened`), a standalone custom-field edit, the workflow `update_ticket` node (`actorKind:'workflow'` + loop guard on the producing `workflowId`), and — opt-in per trigger node (`includeFreshserviceChanges`) — FS-side edits from the sync diff (`actorKind:'freshservice'`, two echo guards: recent `fs_write_back` audit row, "Ticket Pulse" FS actor on the TP category fields). NEVER from sync/reconcile/mirror/AI/noise re-eval/scripts. `event.extra` = `actorKind, actorName, actorEmail, source, changedFields[], changedCount, reopened, changes{field:{from,to,label,fromLabel,toLabel}}, changesList[], changesTableHtml, changesText, auditRowId, workflowId?` (rendered by `ticketChangeRenderer.js`; description renders as "changed" only). Trigger-node options: `coalesceMinutes` (default 3 — a new event merges into a WAITING run of the same workflow+ticket, from=earliest/to=latest; otherwise the run is parked before its first node), `notifyActor` (default off — the editor's email is dropped from To/Cc), `includeFreshserviceChanges` (default off). Conditions: `event.changedFields` (list; options = built-ins + `customFields.<key>`), `event.actorKind`, `event.source`, `event.changedCount`, `event.reopened`. Webhook event `ticket.fields_updated` mirrors the payload. Status/assignment/notes keep their own triggers; the seeded default carries a visible `event.actorKind in [human, api]` condition.
- **Ticket ops (Settings > Ticket Ops)**: per-priority, per-type SLA policies set `dueBy`/`frDueBy` on TP-born ticket creation (`sla_policies`), baked in at write time so every downstream `dueBy < now` stays a plain comparison. Calendar-aware clocks: `Workspace.slaCalendarAware` opts in and `Workspace.slaCalendarStyle` picks what is skipped — `business_hours` counts only the minutes inside the business-hours window (`businessCalendarService.addBusinessMinutes`), `business_days` keeps a 24-hour clock but skips non-working days whole (`addBusinessDayMinutes`, so Friday 2pm + 24h = Monday 2pm). `SlaPolicy.calendarMode` overrides per row in either direction (`inherit`/`calendar`/`business_days`/`always_on`), and a row set to `always_on` silently beats the workspace switch — which is how Project Accounting ran a month of weekend due dates (QA 09-17 #1). Both walkers share `loadCalendar`, `MAX_WALK_DAYS` and a never-throw wall-clock fallback; macros (`ticket_macros`) apply status/priority/note/reply bundles through the normal audited paths; custom fields (`custom_field_definitions` + `Ticket.customFields` JSON, both origins, usable in conditions as `custom:<key>`); ticket links (`ticket_links`: duplicate_of/related_to/parent_of, mark-duplicate resolves TP-born sources; targets accepted as visible refs — TP-#### / #FS — via `ticketRefResolver`). Time tracking was retired on request (QA 07-07): the UI/route/service are gone; the nullable `time_spent_minutes`/`billable_minutes`/`non_billable_minutes` columns remain on `tickets`, and past entries stay readable in the audit trail.
- **Audit**: `notification_workflow_runs`, `notification_workflow_step_runs`, and `notification_deliveries` record run status, step output, delivery status, provider IDs, dedupe keys, and retry metadata.
- **Requester follow-up smarts (10 Dec 2026)**: (1) "Check who owes the next step" — trigger-node switch `nextStepCheck` ('off'|'shadow'|'live', missing = off; the reminder template installs in Shadow) on `ticket.requester_silent_for` only (`nextStepGuardRules.js`). The time-trigger worker asks ONE question per ticket (`followUpNudgeService.judgeForReminder`: last public agent reply, notes since, status change → `{ owes, workDone, promisedUpdate, confidence }`, on `event.extra.nextStep`; at most 10 new calls per time-trigger pass, 3 at a time, 9 s each, the rest wait for the next pass); Live + owes 'team' at high confidence writes the nudge FIRST and only then puts the facts on the event so the trigger stops the run (`haltRun`; a nudge that cannot be written fails open and the reminder goes out). The nudge: one private Ticket Pulse note (externalEntryId `nudge:<key>` is the once-only claim), a `follow_up_nudge` history row, `agentAlertService.sendFollowUpNudgeAlert` to the assignee (Teams + e-mail, `alert_sent` kind `follow_up`), deferred in the agent's quiet hours and sent by the next hourly pass, and a FIXED-TEMPLATE `ticket_proposed_replies` draft (source `follow_up_nudge`: first name + ticket subject, never note text or AI wording; never over another open proposal; an agent's hand-written reply dismisses it) when the work is done. A requester-silent workflow that closes/resolves skips a ticket whose reminder was held (`follow_up_nudge` cause `reminder_guard` since the agent reply / status entry), and requester-silent scans dedupe a stamp across published versions (`ticketReplyClockService.alreadyRanSql` `anyVersion`), so a republish never re-reminds. A mock-mode workflow is never asked (no model call, note, alert, draft or history row); a stamp a workflow already held (`reminder_guard` row with that stamp) is dropped from later passes, so an engine exit that writes no run row never re-asks or re-writes. Quiet-hours alerts wait for their own 15-minute tick (`startDeferredAlertFlush`, kill switch `FOLLOW_UP_ALERT_FLUSH_ENABLED=false`) and are given up when the ticket is no longer Open/Pending, an agent replied, the assignee changed, or the draft they mention was sent or dismissed. Shadow sends as before and writes only the history row (cause `reminder_guard_shadow`; `listNudges`). Every doubt sends the reminder. (2) The waiting-ticket "confirmed done" reading carries context (our last message — reply or the workflow e-mail answered — and the notes since; `followUpContext.js`) and runs on operation `requester_reply_judgement` (Sonnet tier, 12 s). (3) "Work finished but the requester wasn't told" (`nudgeDoneNotTold`): hourly business-hours sweep (`followUpNudgeService.sweep`, scheduler instance only, kill switch `FOLLOW_UP_NUDGE_SWEEP_ENABLED=false`) for workspaces with Ticket Ops → When a requester replies → `nudgeDoneNotTold` (app_settings `requester_reply_rules_ws<N>`, default ON for ws1 only); TP-born/adopted open or waiting tickets whose newest person-written note is newer than our last public reply, ≥ 1 business day old, no requester message since, not noise/parked/merged/HR-lifecycle; the note is claimed via its `raw_payload.followUpCheck`; done at high confidence → the same nudge (key `note:<id>`); the sweep stops above 60% of the monthly limit (a spent limit is not counted as an attempt). Pure SQL builders for EXPLAIN: `followUpNudgeService.candidatesSql/claimNoteSql/settleNoteSql/releaseNoteSql`. All three share the reply-reading monthly limit.

### Native Ticketing (v3, 2026-07)
- **Dual-origin model**: `Ticket.origin` is `'freshservice'` (synced; FS owns it) or `'ticketpulse'` (born in-app; **TP is the source of truth** — every FS→TP ingest path is hard-guarded against writing these rows). TP-born tickets get a native `TP-<n>` number (`nativeNumber`); `freshserviceTicketId` is nullable until mirrored.
- **Per-workspace flag**: `Workspace.nativeTicketingEnabled` (Settings → Workspace Management). IT pilots first.
- **Surfaces**: `/tickets` + `/tickets/:id` (list, conversation thread, composer; agents are first-class users — their workspaces resolve from technician profiles and their home is `/tickets`). Backend: `ticketService` + `/api/tickets*`.
- **FreshService fallback mirror**: `mirror_jobs` outbox + `mirrorService` worker pushes TP-born copies (fields, public replies as public notes, private notes) to FS; post-outage `POST /api/tickets/mirror/reconcile` imports FS-side deltas and flags drift (never auto-applies). Runbook in `SYNC_OPERATIONS.md`.
- **Email channel**: per-workspace `mailbox_connections` (Settings → Ticket Mailboxes) via Microsoft Graph — inbound mail becomes tickets or threads onto existing ones (headers → `TP-<n>` ref → sender+recency; FS `#refs` deliberately skipped); outbound replies send from the mailbox draft-then-send with stored Message-IDs. Use a NEW address per workspace (FS forwarding would double-ingest). **Mailbox profile (v4.2.54, `mailbox_connections.intake_profile`, `utils/mailboxProfile.js`):** `standard` (default, every mailbox today) or `helpdesk`, the team's front door, built for the IT intake move (`plans/IT_INTAKE_MIGRATION_PLAN.md`; no mailbox is `helpdesk` yet). On a helpdesk mailbox: a no-reply or auto-generated sender is a ticket (only bounces, automatic replies and the mailbox's own mail are loop mail); FreshService numbers are read in every shape (`utils/freshserviceRefs.js`: `[INC-n]`, `[#SR-n]`, `[#n]`) and find the ticket of EITHER origin; the sender+recency rung is off (a mail with no reference is a new ticket, grouping judges it); sender+subject is tried only for mail that is a reply; merged tickets are followed, deleted ones held, a fresh mail naming a ticket closed 14+ days ago becomes a new linked ticket; a sender burst and a failed message are HELD (`sender_burst`, `ingest_error`); every skip is recorded in `mailbox_held_messages` with status `skipped`; an internal sender Entra does not list is kept as an unverified requester; a body over the description limit is trimmed and attached as `original-message.html`. `fs_helpdesk_emails_ws<N>` = `none` says FreshService reads no mail for the workspace (empty still means "learn it"). `recheckInbox(..., { dryRun: true, asOfArrival: true })` replays an inbox as of each mail's arrival, read-only. **The copy (v4.2.55):** `mirrorService._mirrorCreate` tags every FreshService copy `tp-copy` + `tp-<n>` and sends `source: 1` (Email) only for mail that arrived in a workspace with a helpdesk mailbox (FreshService workflows branch on it; everything else stays Portal); such a ticket's copy is pushed at once (`drainForTicket`). `utils/mirrorInFlight.js` holds the copies being created; `syncFreshServiceTicketSnapshot` (the one entry point for webhook, sync and fast sync) returns `skippedTicketPulseOrigin` + `skippedInFlightCopy` for them, so a call-back before the number is saved cannot create an FS-born duplicate. A webhook about a copy calls `mirrorService.reconcileTicket` and never starts an assignment. The reconcile adds a rotating slice (`NATIVE_TICKET_RECONCILE_ROTATE`, default 20) of open copies beyond the 30 most recently active. A requester's inbound reply mirrors as `incoming: true` (FreshService still attributes API notes to the key's owner and does NOT reopen on them: Ticket Pulse's own reopen workflow has to do that). **Release 3 (v4.2.56):** `POST /api/sendgrid-events?token=` (pre-auth, `routes/sendgridEvents.routes.js`, token in `app_settings.sendgrid_event_webhook_token`) feeds `emailBounceService`: a bounce / block / drop / spam report is matched by `sg_message_id` (before the first dot) to `notification_deliveries.provider_message_id`, the row becomes `bounced` and the ticket gets ONE system note. Helpdesk mailbox only: `mailboxIngestService._inlineImages` turns `cid:` pictures into attachments named `picture-<n>-<id>-<name>` with `[Image: name]` markers in the body (new tickets and replies; under 8 KB is a logo and is dropped — since 8 Dec 2026 kept in place as `data:`; fetched even when `hasAttachments` is false; since 13 Dec 2026 the size the writer drew each picture at — style, then width/height attributes, then Word VML, px/pt/in/cm at 96 dpi, `services/inlinePictureSize.js` — is stored in the entry's `raw_payload.inlineSizes` `{ "<lower-cased name>": { w, h } }` (always, `{}` when none — it marks the entry as recorded; width and height from one source, the other derived from the picture's shape), and reply e-mails (`replyEmailPictures.js`) draw at that size; only entries from before (no `inlineSizes`) cap a small near-square received picture in the signature block at 160 px; pictures over 1.5 MB are resized with `sharp` (pinned, lazy-loaded, JPEG/PNG/WebP/GIF only, 40 M pixel cap, 8 s timeout, 2 at a time, small LRU cache); without it a "picture not included" line replaces the marker, and the plain-text part says "[picture]"), and a SendGrid-sent reply is copied into the mailbox's Sent Items (`graphMailClient.saveSentCopy`, `PidTagMessageFlags = 1` so it is not a draft). `ingestSingleMessage` now wraps `_ingestOne` and counts outcomes for an hourly `Mailbox <address>: last hour ...` log line. `scripts/mailbox-replay.mjs` replays a mailbox read-only. **Noise (v4.2.57):** `syncService._recoverOpenNoiseTickets` also takes mail-born (`source = 1`) Ticket Pulse-born tickets in a workspace that has a helpdesk mailbox, and `_ensureNoiseTicketDismissed` closes those in Ticket Pulse (`ticketService.changeStatus(..., 'Closed', { resolutionReason: 'no_action_required' })`, run `syncStatus: 'synced'`; dry-run mode closes nothing) where a FreshService-born ticket is closed through `freshServiceActionService`. Before this a rule-flagged Ticket Pulse-born ticket was never triaged and never closed. **FreshService-only assignees (v4.2.59):** when a requester's reply is written onto a FreshService ticket (mirror for Ticket Pulse-born, `_writeReplyToFreshService` for FreshService-born) and the assignee is `assignable_only` (the Coreshack people: no Ticket Pulse access, inactive here), the note carries `notify_emails: [assignee]` (`utils/fsOnlyAssignee.js`, `addNote({ notifyEmails })`) so FreshService e-mails them; every other note still sends `notify_emails: []`.
- **Mail threads, conversation id + held-mail cascade (Dec 2026, `services/mailConversationService.js`)**: every thread entry ingested from a mailbox stores `raw_payload.mailThread = { connectionId, conversationId }` (Graph `conversationId`; no column on purpose: a column would break every thread-entry read until the manual migration runs). After the ladder and the decision table, mail that reads as a reply (never a forward) and would be held, or an agent's copied reply that would open a second ticket, joins (1) the ticket of held mail it answers that was already filed (`held_parent`), else (2) the conversation when it is on exactly ONE ticket in that mailbox, the mail carries one of that ticket's own outside people (requester or an outside Cc/To; agents never count) and the peeled subject matches (`conversation_id`, no Cc merge); a conversation on two or more tickets → held `ambiguous_ticket` (rule `conversation_ambiguous`, all as candidates, people in common pick the best guess); a ticket ended >14 days → held `possible_follow_up`; agent_cc against a closed ticket keeps the old follow-up path. Own-mail and loop guards run first. Filing any mail (intake, Mail review attach/create, triage, rule 2) releases the held mail that answers it (reference) or shares its conversation under the same one-ticket/people/subject rules (`mailboxHoldService.releaseRelated`, 120-day window, received order, attach path with `quiet` followers carrying the parent's reopen choice and ONE `ticket.reply_received` for the newest requester mail via `emitCascadeReply`; agents-only followers become private notes; `resolved_by = cascade_from_held_<id>|cascade_from_entry_<id>`, `decision.cascade.entryId`, a `held_mail_released` history row; never sender_burst/meeting/junk/own-mailbox/ingest_error; intake cascades run after the poll batch, ≤10 per batch). Attach claims the row (`status 'attaching'`) and never writes a Message-ID twice on a ticket; Mail review Undo of a parent takes its followers back. The conversation lookups are raw SQL (`conversationEntriesSql`, `conversationHeldSql`) served by expression indexes from migrations `20261212120000_thread_entry_mail_conversation_idx` and `20261212120100_held_message_conversation_idx` (CONCURRENTLY, applied by hand; never accept a Prisma diff that drops them). Still-held replies get ranked ticket candidates (`utils/threadSubject.js` peels Re:/Fwd: and outside-mail tags like `[ext] ***`; people in common; recency). One-off repair: admin `POST /api/tickets/mailboxes/held/conversation-backfill { ticketId|ticketRef, dryRun=true, heldIds?, conversationIds?, useGraph=true }`. Mail review → Waiting groups one conversation (`conversation` on each item) with "Attach all N to TP-n" (`POST /api/tickets/mail-review/conversation-attach`).
- **Workflows generalized**: event registry adds `ticket.reply_received|note_added|status_changed`, `approval.requested|decided`; new `update_ticket` action node; seeded per-workspace "Reopen on requester reply" default (publish+enable at rollout).
- **Approvals**: single-step `ticket_approvals` with magic-link decisions (`/approval/:token`), audited + mirrored to FS as private notes.
- **Integration API**: `/api/v1` with workspace-scoped hashed API keys (`tpk_…`, scopes `tickets:read|write`, 120 req/min/key). Docs: `docs/NATIVE_TICKETING_API.md`.
- **Integration credentials & sandboxes (Sep 2026)**: external systems get an **OAuth client-credentials** client (`tpc_…`/`tps_…`, `POST /api/v1/oauth/token`) bound to ONE workspace, optionally `trustedIntake` (tickets it creates are `triage_mode='trusted'` — the pipeline may assign, never re-type/re-categorise/re-prioritise; a trusted credential may also provision custom fields on PATCH), `ipAllowlist`, `defaultSource`. Each integration gets an **inactive sandbox workspace** (ws6 Assetron, ws7 Simorgh — invisible to schedulers/FS sync/picker; `isNativeSandbox()` lets API writes through; seed it with `backend/scripts/simorgh-provision.mjs --sandbox`, which copies IT's ticket types). Live integrations: **Assetron** (`GET /hardware/handout-check`, person-keyed) (4.4.91: the owner of a requested laptop is read off the ticket by `hardwareOwnerService`, never an HR or shared address; `approvalRequestedFor` is who every approval message says it is for) and **Simorgh** (security agent: stage-as-data notes `stage/agent`, resolution reason required on Security tickets, `ticket.note_added` webhook, reconciliation filters `externalRef/externalRefPrefix/updatedFrom/updatedTo/tag`, `GET /tickets/:id/activities`, requester `unattended`, source 104; policy pair = sender-keyed `never_noise` rule + "resolve on benign verdict" workflow template, installed via `--policy`). Guides: `plans/SIMORGH_INTEGRATION_GUIDE.md`, Assetron PDFs under `qa/`. Never activate or delete a sandbox workspace.
- **Laptop returns with Assetron (4.4.92, Dec 2026)**: `assetronReturnService` + `assetron_returns`, one row per return ticket. Upgrade: old laptops ticked on the hardware approval wait (`planned`) and, once approved, a "Return old laptop" child ticket is created (due in 14 days, owned by the upgrade ticket's owner) and `POST /returns` is sent. Offboarding: the `laptop` child starts the return itself when exactly one company account has the leaver's name, otherwise the agent chooses. A return ticket cannot close until every laptop is Spare, Retired or Cancelled (409 `laptop_return_open`, also for the API, workflows, merges and bulk). Assetron switches returns on per person: a 404 without a reason, `NOT_AVAILABLE` or 403 means "not open", and then nothing is shown and nothing is blocked. Tests run against `backend/tests/helpers/fakeAssetron.js`, written from Assetron's guide.
- **Tickets UX Uplift (T1–T3, 2026-07)**: queue = stat-card segments + URL-persisted filters/flyouts (category/group/source/created/due, canned views, noise view) + peek preview (`?peek=`) + bulk assign/status (TP-born only; FS-born skipped visibly) + inline row edits + CSV export. Composer = Cc chips, attachments-on-reply (≤3 MB ride the Graph email), sanitized rich-text, per-ticket draft stash, reply templates (`reply_templates`), forward mode (private `forward` entry). Create = requester typeahead (requesters + Entra), don't-email toggle (`notifyRequester`), split submit, **scheduled tickets** (`scheduled_tickets` payload replayed at activation by a 60s worker). Routing = `MailboxConnection.defaultGroupId/defaultTicketType` (mailbox→group, e.g. AP@/AR@), `category_group_links` groundwork, per-category/group **watchers** (`ticket_watch_subscriptions` — never per-ticket). Related tickets are accuracy-first (same-requester facts + labeled near-duplicate hints). Manual noise flag works on any origin (`POST /api/tickets/:id/noise`). Tracker: `docs/TICKETS_UX_UPLIFT_PLAN.md`.
- Full phase plan/tracker: `docs/NATIVE_TICKETING_PLAN.md`.

### Knowledge + Auto-help (v3.9.89, 2026-09)
- **Knowledge** (`/knowledge/articles|playbooks|waiting|activity`, main rail): the workspace's answer library + Auto-help. Plans: `plans/AUTO_HELP_PLAN.md` (design, Vahid's decisions, research-derived requirements R1–R9) and `plans/AUTO_HELP_P1_PLAN.md` (next phase).
- **Articles** (`knowledge_articles`): owner, last-verified date, review interval (overdue = ranked down + "Needs review"), archive not delete, h2–h4 headings kept by `sanitizeArticleHtml`; published articles are split into heading sections (`utils/articleSections.js`) and each section embedded (256-d, same model as tickets). Search is hybrid (whole-word keyword + cosine on one 0..1 scale) and returns the best section.
- **Playbooks** (`auto_help_playbooks`): one category + ticked subcategories (none = whole category), whole-word keywords / exclusions, instructions, allowed read-only tools, KB scope, min confidence, follow-up (nudge/close business days), priority. `instructionsAreSource` is an explicit opt-in; otherwise an answer must cite an article or verified solution the run actually retrieved.
- **Runner** (`autoHelpRunner.js`, AI use case `auto_help`): fires from `ticket.intake_settled` through the durable job queue (integration W1/W5 below; originally the first `ticket.categorized`) when `auto_help_settings.enabled`; skip rows are recorded (noise, security, trusted-integration intake, approvals, open proposal, agent already replied, always-human, 2 runs/requester/day, resolved). Ticket text is fenced as untrusted; the model submits intro + steps (each with source ids) + outro; uncited steps = not answerable; a separate answerability check must say the retrieved context is enough; draft HTML has no images and only links found in cited sources; 45 s / 6-turn budget. **P0 is shadow only**: the runner imports no mail / proposed-reply / mirror module (`autoHelpShadowImports.test.js` pins it) and approve/auto modes are refused server-side. Runs (`auto_help_runs`) store sources, checks, transcript, and a reviewer verdict (good / partial / wrong / should_not_answer) shown next to the team's actual first reply; Activity shows per-playbook counts with N and the approve-mode bar (≥30 reviewed, ≥85 % good).
- Single role gate `canManageKnowledge` (admins; `review` capability for reviewers) — widen there when non-admins get access. Park kind `auto_help` exists for P1 (system-only).
- **P1 (branch `cursor/auto-help-p1`, review guide `plans/AUTO_HELP_P1_REVIEW.md`)**: approve mode — the runner stages a `TicketProposedReply` (`autoHelpRunId`) shown as "Auto-help suggests" (Send / Edit & send / Dismiss); sending goes through `ticketService.addReply` / the FS reply lane and only counts when the e-mail was actually delivered (`replyDelivered`). Three locks (workspace Auto-help, workspace approve mode, playbook mode); `AUTO_MODE_BUILD_ENABLED=false` + readiness gate + `sensitive` keep auto off. Follow-up (`autoHelpFollowUpService`, park kind `auto_help`, business days, plan frozen on the run at send): check-in → close on silence; every step re-checks the ticket, switches, playbook, replies and assignee; claim-first updates (`nudgedAt`, `closeClaimedAt`, `requesterRepliedAt`) make it safe with two containers; stale claims are recovered to a person, never sent or closed. Replies: a strict allow-list fast path confirms only short positive replies; everything else goes to the model, and unsure means a person. Outcomes on the run (`decision` + `outcome`), `resolved_by_kind='auto_help'` (cleared on every reopen), per-person close rates exclude Auto-help closes on both sides via `utils/autoHelpMetrics.js`; cost ledger `auto_help_cost_entries` with a monthly cap. Knowledge growth: verified-solution embeddings (nightly, quiet hours), Gaps tab (clustered unanswered questions), draft-article-from-tickets with `utils/piiScrubber.js` (never internal notes, never auto-published), "Turn into an article" (the FreshService solution-article import was removed 26 Oct 2026, QA 10-26 #7: no service, routes or nightly job; the `knowledge_settings.fs_*` columns stay unread, and any `source='fs_solution'` article stays readable, read-only and archivable — prod had none), weekly review digest (claimed per ISO week), backtests (`trigger: backtest`, never touch tickets, lock + heartbeat in `app_settings`). Out-of-band index: `backend/scripts/sql/auto-help-parked-until-index.sql` (CONCURRENTLY).
- **P1 part A (built, awaiting Vahid's review; migration `20260926020000_auto_help_p1_core`)** — approve mode, the follow-up loop, outcomes, readiness gate:
  - Modes per playbook: `shadow` | `approve` (needs `auto_help_settings.approve_mode_enabled`) | `auto` (server-refused: `AUTO_MODE_BUILD_ENABLED = false` in autoHelpPlaybookService, plus the readiness gate, plus not `sensitive`). `effectiveMode()` narrows at run time (auto → approve, approve with the switch off → shadow). Sensitive playbooks (password / MFA / access) are approve-only.
  - Approve: a drafted categorized run that passed every gate (grounded, not partial, confidence ≥ bar) becomes a `TicketProposedReply` (source `auto_help`, `auto_help_run_id`, created with `supersede:false` — a waiting human/workflow draft wins → `human_draft_exists`). Staging lives in `autoHelpDeliveryService` (the runner reaches it only through one dynamic import). Send / Edit & send go through `ticketService.addReply` (both origins) as the clicking agent, with the disclosure line + follow-up footer always re-added server-side; the run records `decision` (`agent_sent` | `agent_edited_sent` + normalized word edit distance | `agent_dismissed` + `dismiss_reason`) separately from the loop `outcome`.
  - Loop (`autoHelpFollowUpService`, driven by the park sweep and park hooks): send → park `auto_help` until send + N business days (businessCalendarService, holidays; Mon–Fri fallback) → check-in reply as "Ticket Pulse (Auto-help)" → re-park → silence: `resolve` (status Resolved, `tickets.resolved_by_kind = 'auto_help'`, outcome `resolved_silence`) or `leave_open` (`no_reply_left_open`). Requester reply → keyword fast path then the cheap model (`auto_help` operation) → `resolved_confirmed` or `help_requested` (Open, assignee told, or `group:<groups.id>` for TP-born). Agent reply / Unpark / status change → `agent_took_over` (a FreshService Pending→Open caused by a requester reply is read as the reply). Reopen within 7 days → `reopened` (undone on a 10-minute flip). Every step writes an `auto_help_*` ticket activity row.
  - The Security resolution-reason list (Simorgh) is untouched: Auto-help closes carry `resolved_by_kind = 'auto_help'` + the run outcome, and are excluded from agent closing numbers (statsCalculator daily/weekly/monthly/detail, Team Balance) with their own team line (`autoHelpResolvedToday`).
  - Metrics (`/knowledge/runs-summary`): per playbook, with N — decisions, outcomes, CSAT on Auto-help-resolved tickets, cost per run / month (runs store tokens + `cost_usd` from `tokenUsageService.costUsdFor`), readiness gate criterion by criterion (`/knowledge/playbooks/:id/readiness`). Per-workspace `monthly_cost_cap_usd` → runs refuse with `budget_exhausted`.

- **Integration W1–W5 (branch `cursor/auto-help-p1`, unshipped; plan `plans/AUTO_HELP_INTEGRATION_PLAN.md`, review `plans/AUTO_HELP_P1_REVIEW.md` → "Integration (W1–W5)")**:
  - **One trigger — `ticket.intake_settled`** (also a workflow trigger, "Ticket intake settled"): emitted by `assignmentPipelineService._emitIntakeSettled` AFTER the run record carries the decision (category, priority, noise, decision all saved), with `extra { category, subcategory, categoryId, subcategoryId, decision, nonActionable, noiseVeto, afterHours, provisional, fullRunPending, source }`. The after-hours priority-only run settles `provisional: true`; the business-hours run `provisional: false`; priority re-assessments never settle. A person / API / workflow setting the category with no pipeline run open settles with `source: 'manual'` (`ticketService._emitManualIntakeSettled`). `ticket.categorized` no longer starts Auto-help (it stays a workflow trigger). Workflow event dedupe: `intake_settled:<ticket>:provisional|final|manual:<stamp>`.
  - **Durable queue** (`autoHelpIntakeService.js`, table `auto_help_jobs`, dedupe key per settle): conditional-update claim (two containers never run one job), backoff 1/5/15 min, 4 attempts, 6 h age cap (`expired`), stale `running` claims recovered; drained by its OWN 45 s tick (`autoHelpIntakeService.start/tick`, own running guard — never inside the park sweep; `AUTO_HELP_JOB_SWEEP_ENABLED=false` switches it off) + an immediate kick. One job per ticket at a time: the claim takes a per-ticket advisory lock (`autoHelpLocks.js`, namespace 48213, transaction-scoped) and refuses a job while another job for that ticket is running; the runner's first-run "already ran" re-check + run-row insert happen under the same lock. Catch-up every 7th tick (~5 min) re-queues settles of the last 6 h with no job and no Auto-help run — paged by id, only pipeline runs created since `auto_help_settings.enabled_at` (stamped on off → on); a staged provisional (night) draft with no final settle within business hours + 2 h is settled from the latest completed full pipeline run (`missedFinalSettles`); done / failed / expired jobs are deleted after 14 days (500 per hourly pass). Workspaces where Auto-help was never on skip the pipeline's Auto-help reads (`autoHelpPlaybookService.enabledState`, cached 60 s). The runner keeps no in-memory queue.
  - **Settle rules**: skip rows (never "already ran") for `noise_decision` / `not_actionable` / `noise_veto` and, in the runner, `parked` (a non-Auto-help park, e.g. HR), `merged`, `split_child`; the night run drafts on the provisional category (approve → staged); the morning settle keeps the draft when nothing changed, else WITHDRAWS a staged-not-sent draft (run `outcome = 'withdrawn'` + `outcomeDetail.withdrawn.why`, proposal dismissed `auto_help_withdrawn`) and re-runs on a new category (once for the morning settle; again when a person / the API recategorizes with nothing sent — at most 3 real runs per ticket; an agent's dismissal is final; manual settles are durable: marker activity `auto_help_manual_settle` + retried job, re-queued by the catch-up); an answer already SENT gets an internal system note ("Auto-help answered as X; the full intake run chose Y"). Runs keep `outcomeDetail.settle` (provisional, source, category ids, rerunOf).
  - **Reply ownership** (`autoHelpReplyOwner.js`, `tickets.reply_owner` + `reply_owner_ref`, under the proposal advisory lock): agent > auto_help > workflow_draft. A workflow `propose_reply` / auto-send downgrade never supersedes a waiting Auto-help answer nor takes an unanswered first reply from a higher owner (node output `yieldedToHigherOwner`); an agent's own public reply supersedes a staged Auto-help draft (run `outcome = 'superseded_by'`). `withdrawn` / `superseded_by` are `PRE_SEND_OUTCOMES` (final, kept out of the loop metrics). The "AI first-reply draft" template is retired (`deprecated`, hidden from the gallery, install refused; installed copies still load).
  - **Workflow awareness**: `ticket.autoHelp.{state, expected, playbook, mode, sentAt, outcome}` (looked up only for workflows that name `autoHelp`; `autoHelpContextService`), `ticket.parkKind` (+ `auto_help`), `ticket.resolvedByKind`, intake + reply-verdict condition fields; triggers `auto_help.staged|answered|nudged|help_requested|resolved` (`autoHelpEvents.js`). Every run resumed after a delay (incl. a coalesced fields_updated run) re-reads the live ticket (`refreshLiveTicketFields`: status + base, priority, assignee, group, isNoise, park, resolver, internal category, resolvedAt / closedAt / dueBy / frDueBy) — the rest of the stored copy stays and `event.*` is the trigger-time record (a coalesced run's merged `event.extra.changes`). Ack merge: send-email option `autoHelpMerge { enabled, waitMinutes (5, max 15) }` holds the ack (`auto_help_pending_acks`: pending → merging → consumed | released) only when Auto-help is EXPECTED to send by itself (auto mode — locked, so never in this build; approve mode never holds an ack); the delivery service puts the ack on top of the answer, the woken node then sends nothing. Seeded guards: Follow-up nudge skips `parkKind = auto_help` and `resolvedByKind = auto_help`; Resolution summary skips Auto-help closes; reopen-on-reply requires `event.extra.autoHelpReplyVerdict` not `confirmed` / `auto_reply` (the reply to a ticket Auto-help closed within 7 days is classified first in `emitTicketEvent`). Installed copies: `backend/scripts/auto-help-workflow-guards.mjs` (dry-run by default; never workspaces 6-9; only workspaces with Auto-help on unless `--workspace N`; name / step-id matches need `--include <ids>`; selection is `selectGuardTargets`, pure).
  - **Pipeline + first response**: an "## Auto-help Context" block in the pipeline's first message (state, staged / sent answer fenced, requester replied); a noise verdict on a ticket with a SENT answer (or a reply to it) becomes `pending_review` + step `auto_help_guard`. First response counts only when a person sends it: `addReply(…, options.automatedReply)` stamps `tickets.first_automated_reply_at` for an automated answer and leaves `first_public_agent_reply_at` alone unless `auto_help_settings.counts_as_first_response` (default off); check-ins stamp neither. API v1 tickets carry `firstAutomatedReplyAt`.

### Knowledge-first answering (v4.2.40, 2026-10, plan `plans/KNOWLEDGE_SIMPLIFY_PLAN.md`)
- **Why:** a playbook used to be the door: no playbook fits = no answer, before any article was searched (IT, 30 days: 220 of 388 tickets stopped there). Knowledge-first turns that round. It is a **workspace switch** (`auto_help_settings.knowledge_first`, Knowledge → Answering); off = the playbook-gated order, untouched.
- **Order** (`autoHelpRunner._draft` with `kf`): safety skips (unchanged) → the category's dial (`Off` stops before any model call, gate `category_off`) → search (no model call) → **one triage call** (`submit_triage`: `selfService` yes/no/unclear + an optional special-handling playbook number; it sees the matched article TITLES, never their text; prompt key `triage`, editable) → `no` ends `no_match` / `needs_person` (not a gap) → nothing matched ends `not_answerable` / `no_sources` (a gap; the default rule never digs) → draft → the existing checks → confidence band → the dial decides. A failed triage reads as `unclear`. Knowledge-first runs get 15 s more than the 45 s budget.
- **The default rule**: one `auto_help_playbooks` row per workspace with `is_default` (made on first use by `autoHelpPlaybookService.ensureDefault`, always on, never a candidate, cannot be deleted). Runs always carry a real playbook id, so delivery, follow-up and run records are unchanged. Other playbooks are **special handling** only and may cover several top categories (`category_ids`).
- **The dial** (`knowledgeAnswerPolicy.js`, table `knowledge_category_policies`, `category_id` 0 = workspace default): `dayLevel` / `nightLevel` in `off | draft | suggest | send`, `bar`, `alwaysChecked`, `notes` (how to answer, never facts), `stayQuietWhen`. A NULL field inherits: subcategory → top category → default → built-in (`draft`). Levels map to the existing run modes (`shadow` / `approve` / `auto`), so `autoHelpDeliveryService` is reused; it takes the bar and the send permit from `policy` when the runner passes one.
- **Confidence band** (`confidenceBand`, stored on `auto_help_runs.confidence_band` + `evidence`): high / medium / low from the answer check, the best cited article's score (`STRONG_MATCH_SCORE`), whether that article was checked by a person (`lastVerifiedAt`) and is in date, solved-tickets-only answers, an unclear triage, and the model's own score against the bar. The model's score alone never makes an answer sure. **The band moves an answer down the dial, never up** (`decideAction`).
- **"Send when sure" is earned per top category** (`categoryReadiness`: the category's own reviewed runs and agent sends against `autoHelpOutcomes.READINESS`; test and backtest runs never count), refused for the default row and for always-checked categories, and re-checked on every run. Reads fail soft to `draft`: a broken table can never make Auto-help send.
- **Runs** store `category_id` / `subcategory_id` (the ticket's when the run answered). **Gaps** group by top category in knowledge-first workspaces (`knowledgeGapService`, `groupedBy`); `needs_person` and `category_off` are never gaps.
- **Tested on real tickets before the switch**: `backend/scripts` replay of IT's last 30 days through the new order, read-only (every write blocked by a client middleware). The first triage wording sent 81 % of tickets to "needs a person" and lost most existing drafts; showing the triage the matched titles fixed that. Re-run a replay before changing the triage prompt.

### Knowledge library, rights by skill and trust (v4.2.42, 2026-10, plan phase 2)
- **Rights by skill** (`knowledgeRights.js`): no longer admin-only. From `technician_competencies`: basic = propose, `knowledge_settings.publish_level` (intermediate) = write and publish as "Not checked yet", `check_level` (advanced) = confirm as Checked; workspace admins everything. A top-category skill covers its subcategories; a subcategory skill counts for that subcategory and for articles filed on the top category. In an "always checked" category (the dial) nobody but an admin confirms their own article (`selfCheck`). Lookups fail CLOSED (no rights). Article routes (`POST/PUT /knowledge/articles`, `verify`, `delete`, `versions/:v/restore`) check rights per article category; playbooks, the dial and settings stay with `canManageKnowledge`. `GET /knowledge/settings` returns `rights` (summary for the UI).
- **Trust** (`knowledge_articles.confidence`): `not_checked | checked | needs_look`, with `checked_by / checked_at`. A checker's publish or edit is Checked; anyone else's edit of title or text sets it back to Not checked yet; `verify` sets Checked. `healthOf()` gives the one word the UI shows (`draft | archived | needs_look | out_of_date | checked | not_checked`). The confidence band's "checked" signal reads this column (not `lastVerifiedAt`).
- **Versions** (`knowledge_article_versions`): one row per change of title, text, status, category or topics (`version` on the article). `restore` writes the old content as a NEW version. A version that cannot be recorded never blocks a save.
- **Signals** (`knowledgeSignals.js`, `knowledge_signals`): `good | partial | wrong` (a judged answer, written for every article the answer cited), `flagged`, `search_miss`, `demoted`. **The one automatic action:** two bad signals (`wrong` or `flagged`) from different tickets or people since the article was last checked set `needs_look`. Everything fails soft.
- **Judging an answer** (`POST /knowledge/runs/:id/review`): admins and reviewers, the ticket's assignee, and people who may write in the run's category (`canReviewRun`). The verdict is what lets a category earn "Send when sure".
- **Reads**: `GET /knowledge/library` (category tree with counts), `GET /knowledge/articles` (+ `subcategoryId`, `confidence`, `uncategorised`, `owner=me`), `GET /knowledge/articles/:id` (+ `use` stats and `my` rights), `/versions`, `POST /articles/:id/flag`, `GET /knowledge/tickets/:ticketId/knowledge` (articles that fit, the latest run, `canReview`).
- **UI**: tabs Library, Gaps, Answering, Activity, Settings (`TAB_OF` in `pages/Knowledge.jsx` maps the old URLs). `/knowledge/library` = `LibraryPanel` (tree + list + search, state in the URL: `c`, `s`, `view`, `health`, `q`), `/knowledge/library/:id` = `ArticleReader`, `/knowledge/articles/:id` = the editor, `/knowledge/articles` = the housekeeping list. `components/tickets/TicketKnowledgeCard.jsx` on the ticket's AI & Routing tab. Article text renders in `.tp-article` (index.css).
- **Local visual check recipe**: clone the dev DB into a scratch DB, `prisma db push` drops the `session` table (not in the schema): copy it back with `pg_dump -t session --schema-only`. Regenerate the shared Prisma client right before starting the backend; a stale client makes fail-soft reads return empty without an error.

### Knowledge inbox and contribution in the flow of work (v4.2.43, 2026-10, plan phase 3)
- **Suggestions** (`knowledgeSuggestionService.js`, table `knowledge_suggestions`): one shape for everything that needs a person. Kinds: `review` (a draft waiting for its author), `new_article`, `add_section`, `edit`, `merge`, `retire`, `flag`, `question`, `gap`. `accept` applies the change THROUGH `knowledgeArticleService` (so it is versioned, with the suggestion as the change note and the trust rules applied); `merge` / `retire` need check rights, the rest write rights. `dedupeKey` = one open suggestion per topic (more evidence refreshes it; a decided one is not raised again unless `reopen`). `route()` sends it to at most two skilled people under `knowledge_settings.inbox_weekly_cap`, fewest this week first, never the author. Expiry after 28 days (`expireOld`). Nothing changes a published article until a person with the skill accepts.
- **Routes**: `GET /knowledge/inbox` (`scope` mine | categories | all), `GET /knowledge/suggestions/:id`, `POST /knowledge/suggestions` (propose: needs any skill in the category), `/accept`, `/dismiss`, `/snooze`; `POST /knowledge/articles/:id/flag` now also makes a `flag` suggestion (`flag:article:<id>`); `GET /knowledge/home`; `GET /knowledge/settings` returns `inboxCount`.
- **Capture** (`knowledgeCaptureService.js`, loaded lazily by the routes): `shouldAsk` (pure rule `askDecision`: workspace switch `ask_at_close`, write skill, not noise / security / trusted intake, not asked for this ticket, under `ask_daily_cap`, no "Not now" for that subcategory in 30 days, a public agent reply of 200+ characters, best article score under 0.6, at least 3 similar tickets in 90 days; records `ask_shown` when it says yes; fails soft to "do not ask"), `capture` (drafts with the existing `articleDraftService.draftFromTickets`, kind `promote`, and files a `review` suggestion for the agent), `tidy` (rough notes to the drafter's structured article; HTML built server-side; nothing saved).
- **Reuse is review** (`knowledgeSignals.promoteIfReused`): a `not_checked` article becomes `checked` (`checked_by = 'reuse'`) once two different people gave a `good` signal and no bad signal exists since its text last changed. A `good` signal is written when a draft is judged Good and when an agent sends a suggested answer unchanged (`autoHelpDeliveryService._recordSent`, decision `agent_sent`). Never for auto-sent or edited answers.
- **Settings** (`knowledgeSettingsService`): `publishLevel`, `checkLevel` (never below publish), `askAtClose`, `askDailyCap`, `inboxWeeklyCap`, `stewardEnabled`.
- **UI**: tabs Home, Library, Inbox, Gaps for everyone; Answering, Activity, Settings only for people who run Auto-help (canManage / canReview / canApprove). `HomePanel`, `InboxPanel` (J/K/A/D), `NotesToArticle` at `/knowledge/articles/from-notes`, `SaveAsKnowledgePrompt` on the ticket's conversation tab (fires only on the open -> resolved transition inside the page), `ContributionSettings`. Words in `components/knowledge/inboxFormat.js`.
- **Test gotcha**: a route that statically imports a service whose own imports are named exports of a module that other route tests mock with a short export list fails those suites at load ("does not provide an export named ..."). Load such services lazily in the route, and in new tests spread the real module into the mock (`{ ...real, default: mock }`).

### Knowledge nightly review, coverage map and calibration (v4.2.44, 2026-10, plan phases 4 and 5)
- **The review** (`knowledgeStewardService.js`, run by `knowledgeGrowthWorker` in quiet hours for workspaces with `knowledge_settings.steward_enabled`; `POST /knowledge/steward/run` = every check that needs no model call, on demand; last run in `steward_state`). It writes suggestions (source `steward`) and NEVER edits an article. Checks, each with a dedupe key: `overlap:<a>:<b>` (section vectors of different articles at cosine 0.85+, kind `merge`), `unused:<id>` (published and untouched 180 days, never cited, kind `retire`), `flag:article:<id>` (confidence `needs_look`), `review:article:<id>` (past review date AND cited: review by use, never by calendar alone), `rules:<id>:<keys>` (no numbered steps, a price, a server address, very long), `gap:<cluster key>` (gap clusters of 3+ tickets with no draft), and drift (`drift:<id>:<ticket ids>`): for articles with 2+ tickets whose answers agents rewrote or judged partly, ONE model call (at most 6 a night) compares the article with the agents' public replies and returns `fine` (remembered as a dismissed row so the same evidence is not paid for twice), `edit` (the whole article rebuilt in the drafter's structure as `proposed.bodyHtml`) or `question`.
- **A merge with no merged text archives nothing** unless the person passes `keepAsIs` ("the kept article already covers it").
- **Coverage** (`GET /knowledge/coverage`): per top category for 30 days: tickets, answered, needs_person, not answered (gap gates), search misses, articles, not checked, attention, open inbox items, and how many people could write there (a count, never names). `CoverageTable` on the Gaps tab, biggest gap first (`coverageFormat.js`).
- **Calibration** (`knowledgeAnswerPolicy.calibration`, `GET /knowledge/calibration`): per top category and band, judged answers and how many were right (`judgedOf`: a review verdict wins, else `agent_sent` = right, `agent_edited_sent` / `agent_dismissed` = not right; auto-sent and unjudged do not count). With 10+ judged "sure" answers and under 80 % right, `highIsReliable` is false and the runner treats a sure answer as fairly sure (miss `sure_not_reliable`). Fails soft to reliable; the earned-send lock still holds.
- **Drafting from tickets** (`POST /knowledge/drafts`, `/drafts/from-ticket/:id`) is gated by `requireKnowledgeWriter` (manager, or may write somewhere).
- **Lesson**: after the unit tests, run new read paths once against a real database copy (the scratch-DB recipe above). The mocked suites passed while a stale shared Prisma client made a fail-soft read return nothing.

### Knowledge article history: the text before an edit is always kept (v4.2.68, 2026-10)
- `knowledgeArticleService.update` calls `_keepCurrent(existing)` before a versioned change: when `knowledge_article_versions` has no row for the version the article is on (every article written before 4.2.42, or a row that failed to save), it saves one from the existing row, dated `updatedAt`. Without it the first edit left History with one row and nothing to restore (QA 10-13).
- `versions()` always lists the version the article is on (a synthetic `current-<id>` item when its row is missing) and `getVersion()` answers for it from the article itself. No backfill is needed: articles heal at their next edit.
- `GET /knowledge/articles/:id` adds `my.asAdmin`: true when the person may write only because they are an admin (super admin list or workspace admin), not by skill. `ArticleReader` says so, and its History has Read (the version's text, sanitized, in place) and Restore.

### Knowledge Activity: pages, filters and the run page (v4.2.49, 2026-10)
- **List** (`GET /knowledge/runs`, `autoHelpRunner.listRuns`): besides `status`, `playbookId`, `from`/`to`, `limit` (max 200) and `offset`, it takes `q` (a number = FreshService id or TP number, otherwise words in the subject; resolved to at most 400 ticket ids first because runs have no ticket relation), `categoryId` (top or sub), `band` (high|medium|low), `review` (needs|done), `trigger` (live|test). Unknown values are ignored. The answer adds `needsReview` (live drafted/staged/sent runs with no verdict, under the time and rule filters) and each row `requesterName`, `categoryName`, `subcategoryName`.
- **Run** (`GET /knowledge/runs/:id`) adds `request`: the ticket's text with blank lines removed (6,000 characters at most), requester (name, job title, department), priority, category and assignee.
- **UI**: `ActivityPanel` keeps every filter and the page in the URL (`result`, `q`, `category`, `sure`, `review`, `from`, `playbook`, `range`, `page`, `size`). A run id renders `RunPage` (its own page, no drawer): request, answer, team reply (side by side on xl when the person asks), and a sticky rail with the review, "How sure" (`evidence.misses` + what the level did), the facts and the cited sources. `activityList.js` remembers the ids of the list page in sessionStorage for Back, Previous / Next (J / K) and "Save and next". The shared run pieces live in `runParts.jsx`.
- **Signature**: `auto_help_settings.signature_spacing` takes `exact` ("As pasted": `autoHelpSignature` returns the HTML untouched). `ticketService.extractInlineImages` never lifts pictures inside the `data-tp-signature="auto-help"` block, which `buildPreview` puts last in the body. The settings card edits a table or picture signature as HTML (`needsSource`), because the rich editor would flatten it.

### Availability (v4.2, 2026-10)
- **The native Vacation Tracker replacement.** Plan, research and Vahid's decisions are in `plans/AVAILABILITY_TRACKER_PLAN.md`. It's on the main rail as **Availability** (`/availability/:tab`: My time, Team calendar, Approvals, Settings).
- **Company-level, keyed by e-mail (not per workspace).** Mounted right after `requireAuth`, before workspace enforcement, so every Ticket Pulse user (agents included) can book time away. Admins: global admin or a `workspace_access` admin in any workspace.
- **Tables (`av_*`)**:
  - `av_settings`: year start month, Outlook switches (both OFF; the person confirms each time).
  - `av_offices`, `av_people`: office, start date, workdays, daily hours.
  - `av_leave_types`: unit day/hour, half days, needs-approval default, availability OFF/WFH/ONSITE/PARTIAL/NONE, visibility public/away/private, balance policy with tenure tiers, pro-rata and eligible-after-days, VT name mapping.
  - `av_approval_groups` + members + approvers: hand-made groups, auto-approve per type or `["*"]`, delegates with date windows. There are **no Entra managers**.
  - `av_rules`, `av_requests` + `av_request_events` (audit), `av_balance_adjustments`.
- **Rules engine** (`services/availability/availabilityRules.js`) is pure and deterministic with no LLM:
  - Scope is company / office / group / person.
  - Conditions: `always`, `advance_notice`, `capacity` (people per office/group/company per day or week, counting approved and pending), `duration`, `blackout`, `balance`, `past_dated`.
  - Outcomes: refuse > needs_approval > auto_approve > group auto-approve > the type default; `warn` never decides.
  - Every request stores the rules that fired.
- **Leave types per workspace + settings history (v4.4.27).** `av_leave_types` stays one shared list, changed only by super admins (`saveLeaveType` → `assertSuperAdmin`; false under View-as). `av_leave_type_workspaces (leave_type_id, workspace_id, enabled)` lets a super admin or an admin of THAT workspace (`workspaceAccess role admin`, View-as honoured; `canAdministerWorkspace`) switch a type off for one workspace: `PUT /api/availability/admin/leave-types/:id/workspaces/:workspaceId { enabled }`. No row = on. A type is bookable when active AND on in at least one workspace the person is an active agent in (nobody's agent: their workspace memberships; none: every active type). `GET /me` returns every active type with `bookable`; the form offers bookable ones (a waiting request keeps its own type); `_shape` refuses the rest in preview/submit/edit. Existing bookings, Overview and wallchart are unchanged. `av_settings_changes` (actor, workspace_id, entity, entity_id, action, before/after with only the changed fields) records leave types, the per-workspace switches, rules, offices, approval groups (members/approvers as lists), people, general settings, the shared-calendar mode and the VT retirement (`avSettingsChanges.recordChange`, never throws). `GET /api/availability/admin/changes?page=` (50 a page; super admins all, workspace admins their workspaces + company-wide); Settings → Recent changes. `av_settings_changes.workspace_ids int[]` (migration `20261126130000`) stamps person edits and office/group/person-scoped rules with every workspace their people belong to (`[0]` = nobody's workspace, super admins only); company-wide = no `workspace_id` and empty `workspace_ids`. **One workspace's admin never changes what other workspaces get:** general settings (`updateSettings`), offices (`saveOffice`), the shared leave types, rules for everyone (`scopeType company`) and the manual Vacation Tracker import are super admins only; a workspace admin may create/edit/delete an office-, group- or person-scoped rule only when everyone it reaches (before and after) belongs to a workspace they administer (empty office/group: refused), and may change or delete an approval group only when all its members (before and after) do. The UI shows these read-only with "Only super admins change shared settings".
- **Projection.** Approved requests write `technician_leaves` rows for every workspace the person is a technician in (`vt_leave_id = 'av:<request>:w<ws>'`; OFF→OFF, WFH→WFH, ONSITE/PARTIAL→OTHER, NONE skipped), so the dashboard, Analytics and AI assignment read them unchanged. Cancel or deny removes them.
  - The Vacation Tracker sync's stale-row delete skips `av:` rows.
  - Requests imported from VT (`source = vacation_tracker`, `external_id = vt:<id>`) are not projected while that workspace's VT sync is on. After cut-over, use **Settings → Import → Rebuild**.
- **Migration from Vacation Tracker.**
  - `POST /api/availability/admin/import/vacation-tracker` reads the VT v1 API (read-only). It's idempotent, unknown VT types become new types, and partial leaves of 3 h or more import as AM/PM.
  - `POST /admin/balances/import` takes VT's Leave Balance Report as CSV and writes `import` adjustments so remaining matches VT.
  - **Retire Vacation Tracker (v4.4.26).** `app_settings.vacation_tracker_retired` (JSON `{ retiredAt, retiredBy, retiredByName, syncedWorkspaceIds, report }`, no schema change), read through `services/availability/vtRetirement.js` → `isVacationTrackerRetired()`. When set, every VT caller logs once and returns (hourly legacy sync + its stale delete, leave-type/user syncs, connection tests, the 15-minute import, write-back and sweep). Switch: Vacation Pulse → Settings → Vacation Tracker; `GET /api/availability/settings/vacation-tracker` (Vacation Pulse admins), `POST /api/availability/settings/retire-vacation-tracker` (super admins only, idempotent). The handover projects every upcoming `source = vacation_tracker` request like an app booking (`av:` rows from the retirement day on; in the workspaces the old sync wrote, earlier days stay its rows), marks it `vt_handed_over`, deletes an upcoming old-sync row only where an `av:` row now stands for the same person, day, kind and part of the day (weekends/holidays inside a leave keep their old rows), and reports the rest (`keptUnmatched`). Single-flight; `project()` rewrites each workspace's rows in one transaction and fails closed if the switch can't be read. Past rows are never touched. After retiring, those bookings read "Booked in Vacation Tracker" and are changed/cancelled like any other.
  - The legacy sync never runs its stale delete on an empty listing while rows exist in the window (a cancelled VT account must not wipe leave).
- **Notifications.** Approvers get an e-mail when a request needs them; requesters get one on approve / deny / cancel-by-someone-else. The e-mails are Outlook-safe (no gradients). Teams cards and a daily "who's out" digest are v2.
- **Privacy (BC PIPA).** `away` types (sick, bereavement, appointment) show as "Away" to colleagues; the type is visible only to the person, their approvers and admins. `private` types are hidden from colleagues entirely.

### Access model, Super admins and View as (v4.2.34, QA 10-08)

- **Three layers.** (1) Super admin = `user.role === 'admin'`, from `app_settings.admin_emails` (else env `ADMIN_EMAILS`; production still uses the env list) — every gate short-circuits on it BEFORE the workspace role is read, so a super admin's row under Members is stored but never applied. (2) Workspace role = `workspace_access.role` (`readonly | viewer | reviewer | admin`), read live by `workspaceRepository.getAccessRole`. (3) Agent = an active technician with no access row. Settings → "Super admins" (was "Admins") edits (1); Members edits (2) and marks super admins (`isSuperAdmin` on `GET /workspaces/:id/members`).
- **Live list.** `/auth/session` re-reads the super-admin list for `authMethod: 'sso'` sessions (promote and demote on the next page load). Dev-login roles and a role view are left alone. Bearer-only clients still refresh at their next `/sso`.
- **View as** (`services/viewAsContext.js`, `POST|DELETE /api/auth/view-as`, super admins only, never nested). The marker `viewAs = { mode, by, byName, label, role?, workspaceId? }` lives on the session user AND in the JWT. `requireAuth` runs the request inside an AsyncLocalStorage context:
  - `mode: 'role'` — same e-mail (writes stay the admin's), global role `viewer`/`agent`, ONE workspace; `getAccessRole` answers from the context (`roleOverrideForRequest`), and `blockReadonlyWrites` (which runs before requireAuth) reads the marker directly. `resolveUserAccess(email, role, viewAs)` returns that single workspace.
  - `mode: 'person'` — the session user IS the target (their access); `requireAuth` refuses every non-GET (`view_as_read_only`), except quiet beacons (204) and reads sent as POST (`/preview`, `/search`, `/query`, `/validate`).
  - `/workspaces/select` re-signs the token WITH the marker. A fresh `/sso` ends a view. New code that signs a token or resolves access must carry `viewAs` through.
- Frontend: `components/ViewAsControl.jsx` (dialog from the profile menu + the bottom bar); it reloads the app on the new token. It imports `services/api` lazily because header test suites mock that module partially.

### On/Offboarding (v4.1.32; live in IT since v4.2.29, 8 Oct 2026)

`hrLifecycleService.js` + `utils/hrNoticeClassifier.js`, routes `/api/hr-lifecycle`, page `/onboarding`. Per workspace `mode` off | observe ("Shadow") | live; available only in `HR_LIFECYCLE_WORKSPACE_IDS` (default `1`). The HR notice ticket is the parent of a family; children are TP-born and come from three editable lists (offboarding 5, after the fact 3, onboarding Laptop + Workstation). Change notices move every open member, cancellations close the family. FreshService's departure workflow and the account script's NH tickets were switched off on 8 Oct 2026 — Ticket Pulse is the only organiser.

- **Several people per child (v4.2.29):** a template item carries `assigneeTechIds` (first one mirrored in `assigneeTechId`). `_pickAssignee` gives each new child to ONE of them: whoever had this kind of child longest ago, skipping anyone with a full-day OFF leave today. Blank list = AI routing.
- **Organise now (v4.2.29):** `candidates()` lists open departure / new-hire notices with no family; `organise(ticketId)` (Live only, `POST /organise`) builds the family with `plan(..., { adopt: true })`: existing tickets are taken in as `role: 'child'` members (FreshService "Child Ticket - <title> - <notice subject>", NH Laptop / NH Workstation matched by BambooHR id then name), only the missing children are created, and a notice that already has an owner or due date keeps them. Never quote an NH body (initial passwords).
- **New hires by office (v4.2.30):** `settings.officeRouting` = `{ offices: [{ key, label, match[], assigneeTechIds[] }], fallbackTechIds[] }`, stored inside the `templates` JSON under `__officeRouting` (no migration) and seeded by name from `DEFAULT_OFFICE_ROUTING`. An onboarding child with no assignee of its own goes to ONE person for the whole hire (`_pickForOffice`: first office whose `match` term is contained in the notice's office, else the fallback list; turns via `_takeTurn`). No list = AI routing. `rerouteFamily` (`POST /families/:id/reroute`) moves open children held outside the list. When every person on an office team is off today the fallback people take the hire; `rerouteFamily` picks by `_leastLoaded` (fewest open onboarding children), never by turn. The People list carries `personEmail` (requester by name, for the photo) and `assignees` (ids + names; photos come from the technicians list, never per ticket row). Whether the AI should assign people without a mapped skill is an open product question (Susan Xu, 8 Oct 2026).
- **Asleep = no owner (v4.2.33, Vahid 8 Oct 2026):** when the lead time has not begun (`hrWakeDate`: new hire 21 days, departure 14 days) children are created with NO assignee and no AI run, then parked. `ticketParkService._wake` / `unpark(reopen)` call `hrLifecycleService.onTicketAwake` -> `_settleChild`: restore the due date from the family date (a wake shifts TP-born due dates by the time parked), re-park when the park ran out before the lead time (parks hold 184 days), else assign now: the item's own people (`_leastLoaded` on that key, tie = least recent `assign_due` event), the office team for onboarding (one person per hire), or `_startAiTriage`. `assignDue()` runs from the park sweep (every 10th pass) as the safety net for awake, unassigned children older than 3 minutes. A date change re-parks and releases children; the notice keeps its owner. `parkFamily` parks + releases existing children.
- **Parks follow the family (v4.2.32):** created children (and a fresh notice) are parked via `_parkUntilNeeded` -> `ticketParkService.hrWakeFor(ws, kind, date)` (hrWakeDate lead time; parks hold at most 184 days, a later wake is simply not parked). `_moveFamily` moves due dates AND parks: a parked ticket follows the date, an awake one is re-parked only when the new wake is 14+ days away, and a parked ticket is woken when the lead time has begun. `parkFamily` (`POST /families/:id/park`) parks open awake children by hand. The classifier reads a no-year start up to 366 days ahead (`fromWeekdayMonthDay(..., { maxAheadDays })`; the park reader keeps 184), text that lost its spaces, `New Hire (<note>): <Name>`, a trailing `(<note>)` on the name, and the one-line transfer notice. Audit of 947 HR tickets (Aug 2025 - Oct 2026): 46 change notices (29 contract end, 11 start date, 2 departure date, 2 office, 2 cancellations).

### Site stats (v4.2.28, 2026-10)

Settings -> Site stats, **super admins only** (`requireGlobalAdmin`, nav `minRole: 'global'`). Measures use of the tool: who was last seen, active days, visits, which pages and actions, at which hours. Plan: `plans/SITE_STATS_PLAN.md` (continuous-dev worktree).

- **Sources**: (1) sign-ins from `POST /api/auth/sso` - only a call that arrives without a live session counts, the same endpoint serves silent renewals; (2) actions from `usageActionCapture()` in `app.js`, one event per finished 2xx write request keyed by method + matched route pattern (`usageCatalog.js` excludes housekeeping and names the common ones); (3) page views and time from the browser (`frontend/src/utils/usageTracker.js`, `components/UsageTracker.jsx`) to `POST /api/usage/batch`.
- **Rules**: a visit ends after 30 min without input or at 24 h and spans the tabs of one browser; "open" time = tab visible, "with input" = visible and input in the last 60 s. Page NAMES only (`tickets.detail`), never a URL; no ticket content, search text or IP. Public token pages are not tracked.
- **Write path**: in-memory buffer, one transaction every 15 s (`usageStatsService.flush`), capped at 5,000 events, never awaited by a request. Kill switch `USAGE_STATS_ENABLED=false`. Off under Jest.
- **Tables**: `usage_events` (raw, 90 days), `usage_daily_users` + `usage_daily_user_items` (per person per Pacific day, one year; rebuilt every 10 min for days with new events), `usage_people`, `usage_sign_ins`, `usage_stats_views` (who opened the stats). Distinct people are always counted over the range from the per-person rows, never by adding daily totals.
- **Product rule**: no ranking of people by time or clicks; counts are shown as "n of N with access". A new signed-in route needs an entry in `TRACKED_ROUTES` (a test fails otherwise).

### Ticket grouping (v4.2.41, 2026-10)

One ticket per problem. Plan and the research behind it: `plans/TICKET_GROUPING_PLAN.md`. Engine `backend/src/services/ticketGrouping/groupingService.js`, pure rules in `ticketGrouping/rules.js`, routes `/api/ticket-grouping`, tables `ticket_grouping_senders` and `ticket_grouping_events` (no FKs). Per-workspace setting `ticket_grouping_ws<id>` = `{ mode: off|on, peopleAuto }`; off by default, on in IT. Kill switch for the sweep: `TICKET_GROUPING_SWEEP_ENABLED=false`.

- **When it runs:** at arrival in `assignmentPipelineService.runPipeline`, after alert correlation and before the duplicate-burst guard and any AI run; and a 5-minute sweep over open tickets from the last 72 hours that have no `ticket_grouping_events` row (people's tickets only when younger than 24 hours).
- **Repeats (no model at run time):** key = sender + `rules.fineKey(subject)` (dates, clock times, long numbers, addresses and ids masked; server names keep their digits). An earlier open ticket with the same key is the root; there is no time window. Whether a sender repeats itself is asked of the cheap model ONCE per sender + `coarseTemplate` and stored in `ticket_grouping_senders` (`repeating | distinct | unsure`, admin-editable); a person's address is never `repeating`. A repeat gets a `duplicate_of` link, a pointer note, is Resolved (FS-born through the write-back), takes the root's internal category, and the root's `occurrence_count` / `last_occurrence_at` go up (the same fields the Sentinel API uses). The root is never closed by the engine; it gets a note at 2, 10, 25, 50, 100 repeats.
- **People:** candidates without a model (same requester 14 days, the person a Teams "sent a message" relay names, nearest open tickets by the stored embedding at 0.78+), then one cheap model call (`ticket_grouping` operation) returning same_request / update / related / unrelated with confidence, plus `retraction`. `rules.decide`: combine only when confidence is high AND same person AND the older ticket is open AND `peopleAuto`; otherwise a suggestion; related is only ever a suggestion to link.
- **Out of the totals:** a grouped copy is `is_noise = true` with `noise_rule_matched = 'Grouped: ...'`, because every count in the app already leaves noise out. The recorded pipeline run uses decision `duplicate_dismissed` (model `ticket-grouping`), so the sync's noise-verdict guard keeps the flag and the existing "Not a duplicate" action also undoes it.
- **Undo** (`groupingService.undo`): removes the link through `ticketLinkService.notDuplicate`, reopens the FS-born copy, clears the noise flag, takes one off the root's count.
- **Never grouped:** trusted intake, tickets with an `externalRef`, tickets a person worked (public agent message, hand assignment or status change), family children, tickets already linked away. A failed model call leaves no row, so the sweep retries.
- **Alert correlation:** where grouping is on, `alertCorrelationService._storm` returns false (storm windows made 11 parents for one hourly failure, 9-11 Oct 2026). Pair rules (Fired/Resolved) are untouched and run first.
- **Review:** Tickets rail -> Grouped (`GroupedTicketsPanel`), reviewers; settings and sender edits are admin-only. The weekday noise-close digest carries a "Grouped tickets" section (`noiseCloseDigestService.renderGrouping`) and is also sent for a workspace that has grouping on but no noise auto-close.
- **The mark is durable (v4.2.51):** `syncFreshServiceTicketSnapshot` leaves `is_noise` and `noise_rule_matched` alone on a row whose reason starts with `Grouped:` (a noise rule matching the same subject used to write its own name over it, because the NT-10 guard only runs when the flag would flip). The sweep's `_restoreMarks` puts the mark back on a copy that lost it while its `duplicate_of` link still stands (14-day lookback); Undo removes the link first.
- **Known limits:** FS-born tickets are created by FreshService, so a repeat still exists there (closed, with a pointer). Pair recovery is still regex rules. The requester of a combined copy is not told. Accounting has look-alike senders (549 Instacart invoices with one subject): review the sender list before turning it on there.

### Urgent response (v4.2.37, 2026-10)

The rule: **an Urgent ticket always has an owner who is at work, and somebody touches it within N minutes.** Deterministic (no LLM), per workspace, logged, undoable. Code in `backend/src/services/urgentResponse/` (`rules.js` pure, `settingsService.js`, `onCallService.js`, `urgentResponseService.js` = the engine, `notifier.js`, `urgentResponseDigestService.js`), routes `/api/urgent-response`, Settings -> Urgent Response, page `/on-call`. Plan: `plans/URGENT_RESPONSE_PLAN.md`.

- **Mode** per workspace: `off` | `observe` (label "Shadow": everything is computed and logged with `shadow = true`, nothing moves, nobody is told) | `live`. Off everywhere; IT starts in Shadow. Settings are admin-only and every change is recorded (`GET /settings/changes`: who, when, field, before, after).
- **Three layers**, each with its own switch and priorities (native `ticket.priority`, 3 High / 4 Urgent): (1) **When assigning** - `guardAutoAssignment` in the pipeline never auto-assigns an in-scope ticket to someone who is not at work (grace 30 min); it redirects, or holds for review when nobody is. (2) **When it becomes urgent** - an in-scope ticket whose owner is away is moved at once; a hand-assigned one is "tell only" by default (`raiseManualAction`). (3) **If nobody touches it** - a clock in business minutes: the team is told at `clockNotifyMinutes` (15), it moves at `clockMoveMinutes` (30), at most `maxMoves` (2) moves, then the coordinator. A touch is any action by any agent; nothing the requester or the system does counts. The requester is never told of a move.
- **Picking the next owner, fixed order** (`rules.rankResponders`): at work now and not on leave -> has the skill (subcategory, then category, then none) -> fewest open tickets -> least recently given a ticket. Nobody at work: `nobodyMode` `hold` (leave it, tell a contact, re-check every minute) or `on_call` (assign the on-call person and text them).
- **The sweep is a reconciler, not event-driven**: every 60 s `urgentResponseService.sweep` compares the in-scope tickets with `urgent_response_clocks`, because about ten code paths can raise a priority and most record no event. A switch-on or a widened scope baselines first (`baselined_at = null` -> existing tickets get a stopped clock), so there is no flood. Sequential, batches of 50, `updateMany` claims. Kill switch `URGENT_RESPONSE_SWEEP_ENABLED=false`.
- **Tables** (migration `20261010200000_urgent_response`, no foreign keys, reads through `soft()` so a missing table degrades): `urgent_response_settings`, `urgent_response_settings_changes`, `urgent_response_actions` (the log: `layer` assign | raise | clock | on_call | undo, `action`, `shadow`, one plain `sentence` from `rules.sentenceFor`), `urgent_response_clocks`, `urgent_response_on_call_covers`, `urgent_response_cover_requests`.
- **On-call**: a weekly rotation of existing agents (`onCallOrder`, handover day + time in the workspace zone, default Monday 17:00, `onCallAnchorDate` = the first handover of the first person). `PUT /settings` also takes `onCallCurrentTechnicianId` ("this person is on call this week") and saves the anchor it implies. A person on leave is **never skipped automatically**: the week shows "needs cover", and an admin sets a cover or sends a cover request (Teams + e-mail + in-app prompt); the first to accept takes it. `/on-call` is open to every member, agents included (schedule read-only, own cover requests). `urgentEscalationContactService` follows this rotation once an order is saved.
- **The `/on-call` page read** (4.2.38): `GET /api/urgent-response/on-call` answers from `onCallService.board()` (12 weeks by default, `?weeks=` up to 26; Settings asks for 8). On top of `schedule()` it returns `people` (id -> name, e-mail, office, ONE photo per person: never select `photoUrl` beside weeks or tickets), `order`, per-week `segments` (the stretches one person holds, cut by covers: `rules.weekSegments`), `days` (one per local date: who has the phone that night, who had it in the morning, holiday name, away, needsCover: `rules.onCallDays`), `holidays`, `previous`, `next` (the next change of hands), `now` (the page counts down from the server clock) and `me { technicianId, inRotation, canManage }`. All additive; the page still renders from the older shape.
- **Surfaces**: `ticket.urgentClock` on `GET /api/tickets/:id` (live, active clock only), `urgent_response` entries in the ticket activity, an optional `urgentResponse` block in Analytics -> Automation Ops (counts by layer for the range, live and Shadow apart, **no per-person numbers**), and a weekly admin e-mail (Mondays 08:10 Pacific, skipped when off or nothing happened, sandbox workspaces 6/7/8 excluded; kill switch `URGENT_RESPONSE_DIGEST=false`).
- **QA 12-21 (4.4.89)** (migration `20261221120000_urgent_response_ack_incident`): one **incident** per ticket (`urgent_response_clocks.incident_started_at`, `team_notified_at`): a move restarts the owner's clock but not the incident, the team is told **once**, at `clockNotifyMinutes` from the first clock start, and `clockMoveMinutes` may now be shorter than `clockNotifyMinutes` (the move comes first). A **person's assignment counts as a touch** (`_handAssignedRecently`: a human assignment activity or a hand-started episode within max(tell, move) minutes): the clock stops and never moves it back. **"I'm on it"** (`ackEnabled`, default on): the owner stops the clock (`stop_reason 'acknowledged'`, Log "<name> is on it", nobody told) from the ticket page (`POST /urgent-response/tickets/:id/ack`) or a signed single-use 12-hour link `/ack/<token>` (`ackToken.js`, public `GET|POST /api/urgent-ack/public/:token`, POST only) in the owner's copy of the e-mail, Teams card and on-call text. Optional **owner-view sensor** (`ownerViewAcks`, default off): 60 s of the owner's page visible and focused (heartbeats to `/urgent-response/tickets/:id/viewing`) pauses the clock 30 min once (`paused_until`). **After-hours auto page** (`afterHoursAutoPage`, on for ws1 by the migration): an after-hours Urgent rating pages the after-hours contacts once (`urgent_escalation_events.source 'ai_assessed'`, `triggered_by 'priority_assessment'`) and assigns on-call (`assignOnCallAfterHours`); the requester's later press says "already". Hand-assigning an Urgent/High ticket to someone on full-day leave answers 409 `assignee_on_leave` until `confirmOnLeave: true`. `awayPhrase` says "on leave until Thu 24 Dec" and both clocks for a start in another zone. Escalations skip the FS priority write-back when FS is off or there is no FS copy.
- **Renamed**: "Settings -> Urgent Escalation" is now the "Requester escalation" tab of "Settings -> Urgent Response" (tabs Rules, On-call, Log, Requester escalation); the old `#urgent-escalation` hash still opens it.

## Planned Architecture

### Directory Structure
```
ticket-pulse/
├── backend/
│   ├── src/
│   │   ├── app.js              # Express app initialization
│   │   ├── config/             # Configuration management
│   │   ├── controllers/        # Route handlers
│   │   ├── middleware/         # Auth, error handling, logging
│   │   ├── routes/             # API route definitions
│   │   ├── services/           # Business logic & repositories
│   │   └── utils/              # Helpers (logger, timezone utils)
│   ├── prisma/
│   │   ├── schema.prisma       # Database schema
│   │   └── migrations/         # Database migrations
│   └── tests/                  # Jest unit + integration tests
├── frontend/
│   ├── src/
│   │   ├── App.jsx             # Main React component
│   │   ├── components/         # Reusable UI components
│   │   ├── pages/              # Page-level components
│   │   ├── hooks/              # Custom hooks (useSSE)
│   │   ├── context/            # Global state (Auth, Dashboard, Settings)
│   │   └── utils/              # API client, formatting helpers
│   └── public/                 # Static assets
└── docs/
    ├── product.md              # Complete PRD (2,551 lines)
    └── todo.md                 # Development tasks (4,024 lines)
```

### Core Data Flow

1. **Background Sync Job** (node-cron, every 30s):
   - Polls FreshService API for tickets and agents
   - Analyzes ticket activities to detect self-picked vs assigned
   - Upserts data into PostgreSQL
   - Broadcasts updates via SSE

2. **Frontend Real-Time Updates**:
   - EventSource connects to `/api/dashboard/stream`
   - Receives SSE updates when data changes
   - React Context updates trigger component re-renders
   - Dashboard reflects changes within 2 seconds

3. **Self-Picked Detection Algorithm**:
   - Fetch ticket activities from FreshService
   - Find first "assigned to technician" activity
   - If performer == assignee → self-picked
   - If performer != assignee → coordinator-assigned

### Key Architectural Patterns

- **Repository Pattern**: Database abstraction (TechnicianRepository, TicketRepository)
- **Service Layer**: Business logic separation (TicketSyncService, TechnicianSyncService)
- **SSE (Server-Sent Events)**: Real-time push updates to frontend (not WebSockets)
- **Context API + useReducer**: Frontend global state management
- **Protected Routes**: Authentication middleware guards all non-public endpoints
- **Scheduled Jobs**: node-cron for background FreshService polling

## Database Schema (Prisma)

### Core Tables
- **workspaces / workspace_access**: Multi-workspace scoping and per-workspace access roles.
- **technicians**: Workspace-scoped agent records, including photo, timezone, map visibility, and work schedule fields.
- **requesters**: FreshService requester metadata connected to tickets.
- **tickets**: Main helpdesk record with FreshService IDs, subject/body, status/priority, assignment fields, requester, category/custom category, due dates, resolution timing, CSAT, noise, and bounce counters.
- **ticket_activities**: Assignment/status/group/rejection audit events from FreshService activity streams.
- **ticket_thread_entries**: Cached FreshService activity/conversation/thread content for analysis evidence.
- **ticket_assignment_episodes**: Ownership windows with start/end method, rejected/reassigned tracking, and active ownership state.
- **assignment_pipeline_runs / assignment_pipeline_steps**: AI assignment recommendation, decision, sync, error, and tool-step telemetry.
- **assignment_daily_review_runs / recommendations / consolidation tables**: Daily assignment review outputs, approval state, and consolidation workflow.
- **notification_workflows / versions / runs / step runs**: Workspace-scoped email workflow draft/published definitions and execution audit.
- **notification_deliveries**: Generic notification outbox/audit records for workflow emails and existing priority notifications.
- **sync_logs / backfill_runs**: Incremental sync, Vacation Tracker sync, and long-running historical backfill observability.
- **noise_rules**: Workspace-scoped noise matching rules.
- **technician_leaves / Vacation Tracker tables**: Leave and availability context.
- **competency tables**: Internal category taxonomy, technician competencies, prompt versions, analysis and calibration runs.
- **ai_provider_settings / ai_provider_attempts / ai_provider_health_events**: Workspace operation-level provider configuration, per-run attempt audit, fallback details, and rolling health event history.

### Important Relationships
- Tickets → Technicians (many-to-one via assignedTechId)
- Tickets → TicketActivities (one-to-many)
- Tickets → Requesters (many-to-one via requesterId)
- Tickets → AssignmentPipelineRuns / AssignmentEpisodes / TicketThreadEntries
- Workspaces scope all tenant-specific operational tables.
- Analytics caveat: some historical fields are sparse (`assignedAt`, `firstPublicAgentReplyAt`, `department`, `internalCategoryId`), so prefer populated fields documented above.
- Queue-row derived fields (computed per page, never stored — `ticketService.deriveStateChip` / `deriveQueueState`): `stateChip` = the SLA-clock state (overdue > response_due > requester_responded > new; CSV "SLA State"), `state` = the FreshService-style "who acts next" state (requester_responded > response_due > new; CSV "State", queue State column). `state` returns null for terminal/Deleted/Spam rows, for paused (Pending-base) rows unless the requester replied, and — the honesty guard — for FS-born rows with no known agent reply whose activities feed errored or never synced (`activitiesSyncError` / `activitiesSyncedAt`), because `firstPublicAgentReplyAt` is unknowable there. Neither field has a server-side sort.

## Development Commands

### Backend
```bash
# Development with nodemon auto-reload
npm run dev --prefix backend

# Run tests
npm test --prefix backend

# Run tests with coverage
npm run test:coverage --prefix backend

# Generate Prisma Client (after schema changes)
npx prisma generate --prefix backend

# Create migration
npx prisma migrate dev --name <migration_name> --prefix backend

# Run Prisma Studio (database GUI)
npx prisma studio --prefix backend

# Lint
npm run lint --prefix backend

# Format
npm run format --prefix backend
```

### Frontend
```bash
# Install/update frontend dependencies (repo uses pnpm lockfile)
pnpm install --dir frontend

# Development with Vite HMR
npm run dev --prefix frontend

# Production build
npm run build --prefix frontend

# Preview production build
npm run preview --prefix frontend

# Run tests
npm test --prefix frontend

# Lint
npm run lint --prefix frontend
```

### Full Stack
```bash
# Install all dependencies
npm install && npm install --prefix backend && npm install --prefix frontend

# Run both backend + frontend concurrently
npm run dev

# Run all tests
npm test

# Lint entire project
npm run lint
```

## API Endpoints

### Authentication
- `POST /api/auth/login` - Legacy password login when enabled
- `POST /api/auth/sso` - SSO login with ID token
- `POST /api/auth/logout` - Logout and destroy session
- `GET /api/auth/session` - Check active authenticated session

### Dashboard
- `GET /api/dashboard` - Get all technicians with stats (cached 5s)
- `GET /api/dashboard/weekly` - Weekly dashboard data
- `GET /api/dashboard/monthly` - Monthly dashboard data
- `GET /api/dashboard/technician/:id` - Get technician details + tickets (supports ?date= and ?timezone=)
- `GET /api/dashboard/technician/:id/weekly` - Get technician weekly stats (supports ?weekStart= and ?timezone=)
- `GET /api/dashboard/technician/:id/monthly` - Get technician monthly stats
- `GET /api/dashboard/weekly-stats` - Get weekly calendar day counts
- `GET /api/dashboard/timeline` - Timeline/coverage data
- `GET /api/dashboard/ticket/:id/history` - Ticket ownership/activity history

### Analytics
- `GET /api/analytics/overview` - KPI snapshot, assignment mix, data quality
- `GET /api/analytics/demand-flow` - Created/resolved trend, heatmap, source/category/requester breakdowns
- `GET /api/analytics/team-balance` - Team-safe distribution, load balance, open aging, leave context
- `GET /api/analytics/quality` - Resolution distributions, open aging, CSAT trends/drilldowns
- `GET /api/analytics/automation-ops` - Pipeline funnel, step failures/durations, sync/backfill/daily-review health
- `GET /api/analytics/insights` - Deterministic explainable insight cards
- Common params: `range=7d|30d|90d|12m|custom`, `start`, `end`, `compare=previous|none`, `timezone`, `excludeNoise=true|false`, `groupBy=day|week|month`

### Sync
- `POST /api/sync/trigger` - Trigger full incremental sync (30s timeout)
- `POST /api/sync/week` - Backfill historical week (15 min timeout, body: { startDate, endDate })
- `GET /api/sync/status` - Get current sync status and progress
- `GET /api/sync/logs` - Get sync execution logs
- `GET /api/sync/stats` - Get sync statistics
- `POST /api/sync/backfill` - Start historical backfill
- `GET /api/sync/backfill/current` - Get current backfill
- `GET /api/sync/backfill/history` - Get past backfill runs
- `POST /api/sync/backfill/:id/cancel` - Cancel running backfill

### Workspace, Assignment, Visuals, and Integrations
- `GET/POST/PUT /api/workspaces*` - Workspace selection, discovery, activation, and access management
- `GET/POST/PUT/DELETE /api/assignment*` - Review queue, assignment runs, prompt management, competencies, daily review, and consolidation workflows
- `GET/PUT/POST /api/ai-providers*` - Provider model metadata, workspace operation settings, health, and provider test calls
- `GET/POST/PUT /api/notification-workflows*` - Workspace-admin mail workflow drafts, publishing, enablement, previews, health, run audit, and delivery retry
- `GET/PATCH/POST /api/visuals*` - Agent map/location/visibility/schedule data
- `GET/POST/PUT /api/vacation-tracker*` - Vacation Tracker config, sync, leave types, and user mappings
- `/api/availability/*` - native Availability: `me`, `requests` (preview / submit / cancel / decision), `calendar`, `approvals`, `admin/*` (settings, offices, leave types, approval groups, rules, people, balances, VT import, reproject)
- `GET/POST/PUT/DELETE /api/noise-rules*` - Noise rule management, test, seed, and backfill
- `GET/POST /api/autoresponse*` - Auto-response tooling
- `GET /api/sse/events` - SSE stream for real-time updates

### Settings
- `GET /api/settings` - Get application settings
- `PUT /api/settings` - Update settings (body: { refreshInterval, defaultTimezone })

### Health
- `GET /api/health` - Health check (public, checks DB + FreshService API)

All endpoints except `/api/health` require authentication.

## Environment Variables

### Backend (.env)
```
NODE_ENV=development|production
PORT=3000
DATABASE_URL=postgresql://user:pass@host:5432/db
SESSION_SECRET=<random_string>
FRESHSERVICE_API_KEY=<api_key>
FRESHSERVICE_DOMAIN=<domain>.freshservice.com
FRESHSERVICE_WORKSPACE_ID=<workspace_id>
AZURE_KEY_VAULT_URL=https://<vault>.vault.azure.net/
APPLICATION_INSIGHTS_KEY=<insights_key>
ADMIN_PASSWORD_HASH=<bcrypt_hash>
```

### Frontend (.env)
```
VITE_API_URL=http://localhost:3000
```

## Key Implementation Details

### FreshService API Integration
- **Base URL**: `https://<domain>.freshservice.com/api/v2`
- **Auth**: Basic auth with API key (base64-encoded `<api_key>:X`)
- **Rate Limit**: 1 request/second safe threshold (official limit 5000 req/hour but bursts cause 429 errors)
- **Retry Logic**: Exponential backoff (5s, 10s, 20s) for HTTP 429 errors
- **Key Endpoints**:
  - `GET /tickets?workspace_id={id}&include=requester,stats&per_page=100` - Paginated (100/page max)
  - `GET /agents?workspace_id={id}&per_page=100` - Paginated
  - `GET /tickets/{id}/activities` - **No bulk endpoint**, must call per-ticket sequentially
- **Important Limitations**:
  - `updated_since` filter returns ALL tickets updated since that date (no `updated_before` parameter exists)
  - Activities must be fetched individually per ticket (major bottleneck for historical syncs)
  - Pagination required for all list endpoints (100 items per page maximum)

**See SYNC_OPERATIONS.md for detailed API integration guide and best practices.**

### Self-Picked Detection Logic
```javascript
// Pseudocode from PRD
function isSelfPicked(ticket) {
  activities = fetchActivities(ticket.id)
  firstAssignment = activities.find(a =>
    a.action === 'assigned' && a.field === 'agent_id'
  )

  if (!firstAssignment) return false

  performer = firstAssignment.performed_by.id
  assignee = firstAssignment.to_value

  return performer === assignee
}
```

### Workload Calculation
- **Light Load (Green)**: < 5 open tickets
- **Medium Load (Yellow)**: 5-9 open tickets
- **Heavy Load (Red)**: ≥ 10 open tickets

### Caching Strategy
- Dashboard data cached in-memory for 5 seconds
- Background sync every 30 seconds (configurable via settings)
- SSE broadcasts invalidate cache

## Testing Requirements

### Backend Tests
- Unit tests for all services and repositories
- Integration tests for API endpoints
- Mock FreshService API responses
- Test self-picked detection algorithm
- Coverage target: 80%+

### Frontend Tests
- Component tests with React Testing Library
- Hook tests (useSSE)
- Context provider tests
- Integration tests with MSW (Mock Service Worker)
- Accessibility tests (WCAG AA compliance)

## Deployment to Azure

### First-Time Setup
```bash
# 1. Create resource group
az group create --name rg-freshservice-dashboard --location eastus

# 2. Create PostgreSQL server
az postgres server create \
  --resource-group rg-freshservice-dashboard \
  --name pg-freshservice-dashboard \
  --sku-name B_Gen5_1 \
  --version 16

# 3. Create App Service plan
az appservice plan create \
  --resource-group rg-freshservice-dashboard \
  --name asp-freshservice-dashboard \
  --sku B1 --is-linux

# 4. Create web app
az webapp create \
  --resource-group rg-freshservice-dashboard \
  --plan asp-freshservice-dashboard \
  --name app-freshservice-dashboard \
  --runtime "NODE|20-lts"

# 5. Configure deployment from GitHub
az webapp deployment source config \
  --name app-freshservice-dashboard \
  --resource-group rg-freshservice-dashboard \
  --repo-url https://github.com/<org>/<repo> \
  --branch main --manual-integration
```

### CI/CD Pipeline (GitHub Actions)
- Triggers on push to `main` branch
- Runs linting, tests, build
- Deploys backend + frontend to Azure App Service
- Runs Prisma migrations
- Smoke tests health endpoint

## Performance Targets

- **Dashboard Load**: < 2 seconds (first paint)
- **API Response Time**: < 200ms (p95)
- **Data Freshness**: Updates visible within 30 seconds
- **Database Queries**: < 500ms (p95)
- **Uptime**: 99.5% during business hours (8am-6pm PST)

## Security Considerations

- **Authentication**: Single password (bcrypt hashed) for MVP
- **HTTPS Only**: All traffic over SSL/TLS
- **Secrets**: Stored in Azure Key Vault, never in code
- **Sessions**: HTTP-only cookies, 8-hour expiration, secure flag
- **CORS**: Restricted to app domain only
- **SQL Injection**: Prevented by Prisma parameterized queries
- **XSS**: React auto-escapes, CSP headers enforced

## Important Product Constraints

### MVP Scope (Must Have)
- Password-protected login
- Real-time dashboard with all techs + workload breakdown
- Self-picked vs assigned ticket counts
- Click-through to individual tech details
- Settings page (refresh interval, timezone)
- Auto-refresh every 30s
- Timezone support (PST default)

### Still Out of Scope / Treat Carefully
- **FS-born tickets stay read-mostly**: fields are FS-owned (edits would be clobbered by sync) — only assignment write-back and replies-via-FS-API are allowed. **TP-born tickets (native ticketing) are fully editable in-app** where `nativeTicketingEnabled` is on; never let FS ingest write to `origin='ticketpulse'` rows.
- Predictive ML and LLM-generated analytics summaries are out of scope for Analytics v1.
- Scheduled analytics report delivery is deferred.
- Historical first-response analytics should not be claimed until `firstPublicAgentReplyAt` is populated.
- Public technician leaderboards are intentionally avoided; frame people metrics as team balance and coaching signals.

## Success Metrics (30 Days Post-Launch)

- **Efficiency**: Assignment time reduced 70% (2 min → 30 sec)
- **Fairness**: Workload standard deviation reduced 40%
- **Satisfaction**: Coordinator NPS > 8/10
- **Reliability**: Uptime > 99.5%, data accuracy < 1% discrepancy
- **Adoption**: > 90% of assignments use dashboard

## Troubleshooting

### Dashboard shows stale data
1. Check `/api/health` endpoint status
2. Verify FreshService API connection in Application Insights
3. Review `sync_logs` table for recent errors
4. Confirm background job is running (check logs for cron execution)

### Slow performance
1. Check Application Insights for slow queries
2. Verify database connection pool size
3. Review API response times in `/api/dashboard`
4. Check FreshService API rate limiting

### Self-picked counts seem wrong
1. Verify FreshService activities API returns complete data
2. Check `ticket_activities` table for assignment records
3. Review self-picked detection logic in TicketSyncService
4. Compare with manual FreshService UI check

### Week sync failing with 429 errors
1. Check concurrency setting in `syncWeek()` (should be 1, not 3+)
2. Verify retry logic is enabled in `fetchTicketActivities()`
3. Check backend logs for exponential backoff delays (5s, 10s, 20s)
4. Review rate limiting section in SYNC_OPERATIONS.md

### Week sync taking longer than expected
1. Normal timing: 8-15 minutes for 300-400 tickets
2. 79% of time spent on sequential activity fetching (unavoidable)
3. Check progress in backend logs or frontend UI
4. If timeout after 9 minutes, increase frontend timeout to 15 minutes (see `api.js`)

### Historical week showing no data after sync
1. Verify correct week was synced (check backend logs for date range)
2. Check if `handleSyncWeek` uses correct date source (`selectedWeek` in weekly mode)
3. Review SYNC_WEEK_BUG_FIX.md for common date mismatch issues
4. Query database directly to confirm tickets were saved with correct dates

## Key Documentation

- **Sync Operations Guide**: `SYNC_OPERATIONS.md` (11,000+ words, comprehensive sync implementation guide)
- **Product Requirements**: `/docs/product.md` (2,551 lines, comprehensive PRD)
- **Development Tasks**: `/docs/todo.md` (4,024 lines, phase-by-phase breakdown)
- **FreshService API**: https://api.freshservice.com/v2/
- **Prisma Docs**: https://www.prisma.io/docs
- **React Context API**: https://react.dev/reference/react/useContext
- **Server-Sent Events**: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events

## Current Roadmap Notes

- The original MVP phase roadmap is complete and stale; do not treat it as the live implementation plan.
- Analytics & Insights v1 is implemented as deterministic live aggregation at `/analytics`.
- Future analytics work should focus on scheduled exports, materialized snapshots only if live aggregation becomes too slow, and first-response analytics after source data is populated.
- Keep AGENTS.md synchronized when new major surfaces are added; this repo evolves quickly and old MVP assumptions are actively misleading.
