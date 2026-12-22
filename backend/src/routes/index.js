import express from 'express';
import authRoutes from './auth.routes.js';
import workspaceRoutes from './workspace.routes.js';
import fsModeRoutes from './fsMode.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import settingsRoutes from './settings.routes.js';
import syncRoutes from './sync.routes.js';
import sseRoutes from './sse.routes.js';
import photosRoutes from './photos.routes.js';
import webhookRoutes from './webhook.routes.js';
import freshserviceWebhookRoutes from './freshserviceWebhook.routes.js';
import { teamsBotRouter, teamsAdminRouter } from './teams.routes.js';
import teamsAutofillRoutes from './teamsAutofill.routes.js';
import availabilityRoutes from './availability.routes.js';
import autoresponseRoutes from './autoresponse.routes.js';
import llmAdminRoutes from './llmAdmin.routes.js';
import aiUsageRoutes from './aiUsage.routes.js';
import visualsRoutes from './visuals.routes.js';
import noiseRoutes from './noise.routes.js';
import alertCorrelationRoutes from './alertCorrelation.routes.js';
import vacationTrackerRoutes from './vacationTracker.routes.js';
import calendarLeaveRoutes from './calendarLeave.routes.js';
import notificationsRoutes from './notifications.routes.js';
import notificationWorkflowRoutes from './notificationWorkflow.routes.js';
import assignmentRoutes from './assignment.routes.js';
import aiProviderRoutes from './aiProvider.routes.js';
import analyticsRoutes from './analytics.routes.js';
import summitRoutes, { summitPublicRouter } from './summit.routes.js';
import { publicTicketStatusPublicRouter } from './publicTicketStatus.routes.js';
import { staffLinkRouter } from './publicTicketStatusStaffLink.routes.js';
import agentRoutes from './agent.routes.js';
import ticketsRoutes, { ticketApprovalPublicRouter, approvalReplyPublicRouter, approvalsRouter } from './tickets.routes.js';
import statusesRoutes from './statuses.routes.js';
import searchRoutes from './search.routes.js';
import apiV1Routes from './apiV1.routes.js';
import backupRoutes from './backup.routes.js';
import knowledgeRoutes from './knowledge.routes.js';
import toneRoutes from './tone.routes.js';
import handBacksRoutes from './handBacks.routes.js';
import teamRoutingSettingsRoutes from './teamRoutingSettings.routes.js';
import workspaceContactsRoutes from './workspaceContacts.routes.js';
import hrLifecycleRoutes from './hrLifecycle.routes.js';
import urgentResponseRoutes, { urgentAckPublicRouter } from './urgentResponse.routes.js';
import peopleRoutes from './people.routes.js';
import ticketGroupingRoutes from './ticketGrouping.routes.js';
import assignmentSpreadRoutes from './assignmentSpread.routes.js';
import assignmentLevelMatchRoutes from './assignmentLevelMatch.routes.js';
import assignmentSharesRoutes from './assignmentShares.routes.js';
import assignmentCrossTrainingRoutes from './assignmentCrossTraining.routes.js'; // QA 12-15 #2
import assignmentPriorityRaisesRoutes from './assignmentPriorityRaises.routes.js'; // QA 11-23
import invoiceMatchRoutes from './invoiceMatch.routes.js';
import { requireWorkspace } from '../middleware/workspace.js';
import usageRoutes from './usage.routes.js';
import siteStatsRoutes from './siteStats.routes.js';
import dashboardViewerRoutes from './dashboardViewer.routes.js';
import { personalKeysOwnerRouter, personalKeysAdminRouter } from './personalApiKeys.routes.js';
import { requireAdmin, requireAdminOrObserver, requireAuth, requireDashboardView, requireWorkspaceAccess, requireWorkspaceMemberOrAgent } from '../middleware/auth.js';

const router = express.Router();

// Redirect to the root /health endpoint (full monitoring response lives there)
router.get('/health', (req, res) => {
  res.redirect(307, '/health');
});

// Auth & workspace selection (handle their own auth internally)
router.use('/auth', authRoutes);
// FreshService switch (25 Nov 2026): /workspaces/:id/freshservice[/off] and
// /workspaces/freshservice-modes. Own auth + target-workspace admin gates.
router.use('/workspaces', fsModeRoutes);
router.use('/workspaces', workspaceRoutes);

// External webhooks: uses shared-secret auth, NOT session/JWT auth.
// Must be mounted BEFORE requireAuth so FreshService can reach them.
router.use('/webhook', webhookRoutes);

// FreshService v2 ticket-ingest webhook: per-workspace secret auth, NOT
// session/JWT auth. Must stay before requireAuth for FreshService delivery.
router.use('/freshservice-webhooks', freshserviceWebhookRoutes);
// Teams bot messaging endpoint: Bot Framework JWT auth, NOT session auth.
router.use('/teams', teamsBotRouter);

// Temporary IT Summit voting links intentionally bypass app auth but require
// an expiring workshop token.
router.use('/summit/public', summitPublicRouter);

// Public requester-facing ticket status pages bypass app auth but require the
// per-ticket bearer token in the URL.
router.use('/ticket-status/public', publicTicketStatusPublicRouter);
// Q2 (18 Dec 2026): "Open in Ticket Pulse" for a signed-in person with access.
// Before requireAuth on purpose: no session is the same 404 as no access.
router.use('/ticket-status', staffLinkRouter);

// Approval magic links bypass app auth — the per-approval token is the credential.
router.use('/ticket-approvals/public', ticketApprovalPublicRouter);
router.use('/ticket-approvals/reply', approvalReplyPublicRouter);

// QA 12-21: "I'm on it" links in urgent alerts — the signed per-person token is the credential.
router.use('/urgent-ack/public', urgentAckPublicRouter);

// Public integration API: its own key auth (Authorization: Bearer tpk_…),
// workspace scoping comes from the key. Must stay before requireAuth.
router.use('/v1', apiV1Routes);

// Promote JWT from query param for SSE requests (EventSource can't set headers).
// Must run before requireAuth so the token is available for authentication.
router.use((req, _res, next) => {
  if (req.query.token && !req.headers.authorization) {
    req.headers.authorization = `Bearer ${req.query.token}`;
  }
  next();
});

// All routes below require authentication, a workspace, and access to it.
// requireAuth MUST run first so the identity (req.session.user for cookie
// sessions, req.user for Bearer JWTs) is populated before the access gates
// check the user's email against the DB.
router.use(requireAuth);
router.use('/agent', agentRoutes);
// QA 10-01 #3: the Teams Autofill draft for /tickets/new?autofill=… (the
// draft names its workspace; only its sender may read it).
router.use('/teams-autofill', teamsAutofillRoutes);
// Availability (Oct 2026): company-level time away, open to every signed-in
// Ticket Pulse user (agents included); admin and approver checks inside.
router.use('/availability', availabilityRoutes);
// Native ticketing: mounted before global workspace-access enforcement because
// agent-role users (no workspace_access rows) are first-class here — the router
// applies requireWorkspace + its own access resolution internally.
router.use('/tickets', ticketsRoutes);
// QA 12-01: GET /approvals/waiting-on-me, the same access model as /tickets.
router.use('/approvals', approvalsRouter);
// Multi-entity search (command palette): same access model as /tickets —
// agent-role users (no workspace_access rows) search too, so the router
// applies requireWorkspace + its own membership resolution internally.
router.use('/search', searchRoutes);
// Settings has both global app configuration and a few workspace-specific
// helpers. Mount it before global workspace enforcement so one-time global
// settings are not blocked by a stale selected workspace.
router.use('/settings', teamRoutingSettingsRoutes); // QA 09-25 item 6 (own paths)
// Settings → Contacts (QA 11-26 item 2): workspace admin of the selected workspace.
router.use('/settings/contacts', workspaceContactsRoutes);
router.use('/settings', settingsRoutes);
// Cross-workspace AI usage/cost report: super-admin gated inside the router,
// deliberately NOT behind workspace enforcement (it spans all workspaces).
router.use('/ai-usage', aiUsageRoutes);
// Site stats: the browser's page-view intake (any signed-in person) and the
// super-admin report. Both span workspaces, so they sit before enforcement.
router.use('/usage', usageRoutes);
router.use('/site-stats', siteStatsRoutes);
// SSE live events: agent-allowed READ tier (Mega 08-15 Phase A1). Global
// 'agent' users (no workspace_access rows) work the ticket queue, so their
// live updates must not 401/403 — active-technician membership grants access,
// same model as /tickets and /search above. Mounted before the strict
// requireWorkspaceAccess gate; everything below it stays members-only.
router.use('/sse', requireWorkspace, requireWorkspaceMemberOrAgent, sseRoutes);
// Urgent response (plans/URGENT_RESPONSE_PLAN.md): the same agent-allowed tier
// as /sse — agents read the on-call schedule and answer the cover requests
// sent to them. Rules, log, covers and settings are requireAdmin inside the router.
router.use('/urgent-response', requireWorkspace, requireWorkspaceMemberOrAgent, urgentResponseRoutes);
// QA 12-18 Q1: names for the To / Cc people on the ticket page — the same
// agent-allowed tier (agents work tickets with no workspace_access row).
router.use('/people', requireWorkspace, requireWorkspaceMemberOrAgent, peopleRoutes);
router.use('/ticket-grouping', requireWorkspace, ticketGroupingRoutes);
router.use('/assignment-spread', requireWorkspace, assignmentSpreadRoutes);
router.use('/assignment-level-match', requireWorkspace, assignmentLevelMatchRoutes);
router.use('/assignment-shares', requireWorkspace, assignmentSharesRoutes);
router.use('/assignment-cross-training', requireWorkspace, assignmentCrossTrainingRoutes);
// Dashboard view grant (QA 11-19 item 2): an admin may let a single agent open
// the Dashboard read-only (Settings → Members → "Can see the Dashboard"). A
// listed agent often has no workspace_access row, so the Dashboard mounts
// ABOVE the strict gate with its own tier — admins, the read-only observer
// (reads) and listed viewers (reads); everyone else 403. The small router
// beside it answers "may I?" and the two extra reads the page makes, for
// listed viewers only; all other callers fall through to the mounts below.
router.use(dashboardViewerRoutes);
router.use('/dashboard', requireWorkspace, requireDashboardView, dashboardRoutes);
// Personal API keys (4.4.05): a person's own key, and the admin view of
// everyone's. Above the strict gate because agents (no workspace_access row)
// own keys too; the admin router adds requireAdmin itself.
router.use('/me/api-keys', requireWorkspace, requireWorkspaceMemberOrAgent, personalKeysOwnerRouter);
router.use('/admin/personal-api-keys', requireWorkspace, requireWorkspaceMemberOrAgent, personalKeysAdminRouter);
router.use(requireWorkspace);
router.use(requireWorkspaceAccess);

// Mount route modules (individual route files no longer need requireAuth)
//
// ROLE MODEL (QA 08-24 #3, v3.7.02): viewers and reviewers are ticket-surface
// users — Tickets + Approvals (+ the reviewer-tier AI decide/override path in
// assignment.routes). Dashboard, Analytics, Agent Maps and the Summit
// workshop are workspace-admin only, the same as "No access" for everyone
// else. `/sse` stays ABOVE these gates on purpose — viewers need live queue
// updates. Global admins pass requireAdmin without a DB lookup.
// Dashboard + Analytics are the observer pages: the 'readonly' grant may READ
// them (requireAdminOrObserver); Agent Maps and Summit stay admin-only. The
// Dashboard itself is mounted above (requireDashboardView, QA 11-19 item 2).
router.use('/teams-notifications', teamsAdminRouter);
// Ticket-status registry (Phase 8a): Settings CRUD, admin-gated in the router.
router.use('/ticket-statuses', statusesRoutes);
router.use('/sync', syncRoutes);
router.use('/photos', photosRoutes);
router.use('/autoresponse', autoresponseRoutes);
router.use('/admin/llm-settings', llmAdminRoutes);
router.use('/visuals', requireAdmin, visualsRoutes);
router.use('/noise-rules', noiseRoutes);
router.use('/alert-correlation', alertCorrelationRoutes);
router.use('/vacation-tracker', vacationTrackerRoutes);
router.use('/calendar-leave', calendarLeaveRoutes);
router.use('/notifications', notificationsRoutes);
router.use('/notification-workflows', notificationWorkflowRoutes);
router.use('/ai-providers', aiProviderRoutes);
// QA 11-23: GET /assignment/priority-raises (also answered at /assignments/… — the QA contract's spelling).
router.use('/assignment', assignmentPriorityRaisesRoutes);
router.use('/assignments', assignmentPriorityRaisesRoutes);
router.use('/assignment', assignmentRoutes);
router.use('/analytics', requireAdminOrObserver, analyticsRoutes);
router.use('/summit', requireAdmin, summitRoutes);
router.use('/backup', backupRoutes);
// Knowledge + Auto-help (plans/AUTO_HELP_PLAN.md): member reads, one
// canManageKnowledge gate for writes inside the router.
router.use('/knowledge', knowledgeRoutes);
router.use('/tone', toneRoutes);
router.use('/hand-backs', handBacksRoutes); // QA 09-25 item 3
// Invoice-number matching for mail (24 Nov 2026): the Shadow report and the
// Off/Shadow/Live switch, workspace admins (requireAdmin inside the router).
router.use('/mail-triage', invoiceMatchRoutes);
// Onboarding / Offboarding (plans/HR_LIFECYCLE_PLAN.md): /status for members,
// everything else workspace-admin + HR_LIFECYCLE_WORKSPACE_IDS inside the router.
router.use('/hr-lifecycle', hrLifecycleRoutes);

export default router;
