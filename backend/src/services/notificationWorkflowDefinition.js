import { z } from 'zod';
import { ValidationError } from '../utils/errors.js';
import { rawOutsiderErrors } from '../utils/workflowTemplateEscaping.js';
import { formatHumanTime, isIsoTimestamp } from '../utils/humanTime.js';
import { CONFIRMED_DONE_MODES } from './conditionRuleShared.js';
import { NEXT_STEP_CHECK_MODES, NEXT_STEP_TRIGGER } from './nextStepGuardRules.js';

/**
 * Registered workflow trigger events and WHERE each one is emitted. Keep this
 * map honest — an event listed here but fired nowhere is a silent no-op for
 * every workflow built on it (that bug shipped once already).
 *
 *   ticket.created / .assigned / .reassigned / .resolved_closed / .status_changed
 *     → derived in ticketLifecycleNotificationService.deriveTicketLifecycleEvents,
 *       dispatched by emitTicketLifecycleNotifications from BOTH the FS sync
 *       upsert path (syncService) and the TP-native write paths (ticketService
 *       _notifyLifecycle).
 *   ticket.handed_over      → ticketService.handOverTicket (DS hand-over)
 *   ticket.reply_received   → mailboxIngestService (inbound requester email)
 *   ticket.note_added       → ticketService._addThreadEntry (private notes)
 *   ticket.public_reply_added → ticketService._addThreadEntry (agent public replies)
 *   approval.requested / .decided / .clarification_requested
 *     → ticketApprovalService.emitApprovalEvent
 *   ticket.intake_settled   → assignmentPipelineService._emitIntakeSettled (after
 *     the run record update; provisional at night, final in the morning) and
 *     ticketService._emitManualIntakeSettled (category set with no run open)
 *   auto_help.staged / .answered / .nudged / .help_requested / .resolved
 *     → autoHelpEvents.emitAutoHelpEvent (delivery + follow-up services)
 */
export const NOTIFICATION_EVENT_TYPES = [
  'ticket.created',
  'ticket.assigned',
  'ticket.reassigned',
  'ticket.resolved_closed',
  // Native-ticketing events (Phase 5): fired by the ticket engine / mailbox ingest
  'ticket.reply_received',
  'ticket.note_added',
  'ticket.status_changed',
  // FR 09-11 #4: terminal -> non-terminal, whatever reopened it. A named
  // trigger because nobody found status_changed + the `reopened` condition.
  'ticket.reopened',
  // QA 10-01 #9: priority moved (from/to/raised on event.extra).
  'ticket.priority_changed',
  // DS hand-over (Nov 2026): an agent handed the ticket over to another team
  // (ticketService.handOverTicket — forwarded and closed here). event.extra
  // { teamLabel, teamForwardId, notifyRequester, handedOverBy, files, closed }.
  // The usual "resolved or closed" workflows skip a handed-over ticket.
  'ticket.handed_over',
  // Parked tickets (plans/PARKED_BUILD_PLAN.md): parked / woke on its date /
  // wakes within a day. Fired by ticketParkService.
  'ticket.parked',
  'ticket.woke',
  'ticket.park_due_soon',
  // QA 09-23 #1: the category was set (by the AI pipeline or a person) — the
  // moment a "received" mail can name the category.
  'ticket.categorized',
  // Auto-help integration W1: the pipeline saved category, priority, noise and
  // its decision (provisional at night, final in the morning), or a person set
  // the category with no pipeline run open. Carries event.extra { category,
  // subcategory, decision, nonActionable, noiseVeto, afterHours, provisional,
  // fullRunPending, source }.
  'ticket.intake_settled',
  // "Ticket ready" (30 Sep 2026): sorted AND Auto-help finished (or is about
  // to send an answer, or is off) — at most 3 minutes after arrival, never
  // overnight. ticketReadyService; event.extra { readyReason,
  // autoHelpAnswered, autoHelpRunId, waitedSeconds }. For requester-facing
  // mail that should not race Auto-help.
  'ticket.ready',
  // Auto-help integration W3: what Auto-help did (plans/AUTO_HELP_INTEGRATION_PLAN.md D).
  'auto_help.staged',
  'auto_help.answered',
  'auto_help.nudged',
  'auto_help.help_requested',
  'auto_help.resolved',
  // Field edits (MEGA 09-01 Phase TU, TU-5): priority / category / due dates /
  // custom fields… by a human in TP, the public API (incl. Power Apps), an
  // API resubmission, the workflow update_ticket node, or (opt-in per
  // trigger) a human in FreshService via the sync diff. ONE choke point:
  // ticketService._emitFieldsUpdated; sync/reconcile/mirror/AI never fire it.
  'ticket.fields_updated',
  'ticket.public_reply_added',
  // Approvals (Phase 6)
  'approval.requested',
  'approval.decided',
  'approval.clarification_requested',
  // Time-based triggers → notificationTimeTriggerService worker (per-ticket
  // scans; threshold config lives on the trigger node, so the worker
  // dispatches with onlyWorkflowId)
  'ticket.aging',
  // FR 09-17 #2: nobody has picked the ticket up. Distinct from aging, which
  // counts age regardless of who owns it.
  'ticket.unassigned_for',
  // QA 09-18 #5: the requester has gone quiet — the latest public message on
  // the ticket is an agent's and it is N hours old. Fires once per agent reply.
  // QA 11-30 #1: counts from our last reply, or from when the ticket was set
  // to Pending if we haven't replied (once per status entry).
  'ticket.requester_silent_for',
  'ticket.sla_pre_breach',
  'ticket.sla_breach',
  // Scheduled (ticketless) trigger: fires once per configured slot in the
  // workspace timezone with a `digest` context (open/unassigned/overdue counts
  // + oldest open tickets) for daily/weekly digest emails.
  'schedule.time',
  // Manual-only (QA 07-07 #3): never fired by lifecycle events or workers.
  // Runs only via a Run-workflow node (reusable sub-workflow) or the admin
  // run-for-ticket dispatch.
  'manual',
];

/** Trigger types fired by the time-trigger worker, not by lifecycle events. */
export const TIME_TRIGGER_EVENT_TYPES = [
  'ticket.aging',
  'ticket.unassigned_for',
  'ticket.requester_silent_for',
  'ticket.sla_pre_breach',
  'ticket.sla_breach',
];

// --------------------------------------------------------------------------
// Installable workflow templates (LLM-as-email use cases). Installing creates
// a DISABLED draft variant the admin reviews, adjusts, publishes and enables —
// templates never auto-run.
// --------------------------------------------------------------------------

function templateNodes(nodes, edges) {
  return {
    version: 2,
    metadata: { installedFromTemplate: true },
    nodes: nodes.map((node, i) => ({ position: { x: 80 + i * 240, y: 80 }, ...node })),
    edges,
  };
}

/**
 * Seeded-template guards (Auto-help integration W3). Exported so the one-off
 * script (backend/scripts/auto-help-workflow-guards.mjs) adds exactly these to
 * copies installed before the guards existed.
 */
export const AUTO_HELP_NUDGE_GUARD_ROW = Object.freeze({ field: 'ticket.parkKind', operator: 'is_not', value: 'auto_help' });
/** …and never after Auto-help closed the ticket (the run resumes with the CURRENT park + resolver). */
export const AUTO_HELP_NUDGE_CLOSED_GUARD_ROW = Object.freeze({ field: 'ticket.resolvedByKind', operator: 'is_not', value: 'auto_help' });
export const AUTO_HELP_CLOSE_GUARD_NODE = Object.freeze({
  id: 'not-auto-help-close',
  type: 'condition',
  data: {
    label: 'Not closed by Auto-help?',
    conditionGroup: { logic: 'all', conditions: [{ field: 'ticket.resolvedByKind', operator: 'is_not', value: 'auto_help' }] },
  },
});
/** Reopen-on-reply: a reply that reads as thanks (or an out-of-office) after an Auto-help close does not reopen. */
export const AUTO_HELP_REOPEN_GUARD_RULE = Object.freeze({ '!': { in: [{ var: 'event.extra.autoHelpReplyVerdict' }, ['confirmed', 'auto_reply']] } });

/**
 * QA 12-01 #2 — fit a template's trigger `statuses` to the workspace it is
 * installed in. Names are matched case-insensitively against the workspace's
 * active statuses and re-cased to theirs; names the workspace doesn't have
 * are dropped, and when none remain the list goes entirely so the trigger
 * falls back to its statusBase (a workspace without "Pending Response" gets
 * every Pending-base status, as before, rather than a workflow that never
 * matches). Pure; returns a new definition.
 */
export function fitTemplateStatuses(definition, workspaceStatusNames = []) {
  if (!definition || !Array.isArray(definition.nodes)) return definition;
  const known = new Map((Array.isArray(workspaceStatusNames) ? workspaceStatusNames : [])
    .map((n) => String(n || '').trim()).filter(Boolean).map((n) => [n.toLowerCase(), n]));
  const nodes = definition.nodes.map((node) => {
    if (node?.type !== 'trigger' || !Array.isArray(node.data?.statuses)) return node;
    const kept = [...new Set(node.data.statuses.map((s) => known.get(String(s || '').trim().toLowerCase())).filter(Boolean))];
    const data = { ...node.data };
    if (kept.length) data.statuses = kept;
    else delete data.statuses;
    return { ...node, data };
  });
  return { ...definition, nodes };
}

/**
 * A template's definition fitted to a workspace's statuses. `loadStatusNames`
 * (async) gives the workspace's active status names; when it fails the
 * status list is dropped (review, QA 12-01): the trigger falls back to its
 * statusBase rather than keep a list that may match nothing.
 */
export async function fittedTemplateDefinition(template, loadStatusNames) {
  const definition = template.build();
  let names = [];
  try {
    names = await loadStatusNames();
  } catch {
    names = [];
  }
  return fitTemplateStatuses(definition, Array.isArray(names) ? names : []);
}

/** Templates the gallery offers (retired ones stay defined for installed copies). */
export function installableWorkflowTemplates() {
  return WORKFLOW_TEMPLATES.filter((t) => t.deprecated !== true);
}

export const WORKFLOW_TEMPLATES = [
  // MEGA 11-14 (contract §7): the ready-made reopen workflow, for a workspace
  // that lost its seeded copy or wants a second one for a set of tickets.
  {
    key: 'reopen_on_requester_reply',
    name: 'Reopen on requester reply',
    description: 'When the requester (not an agent, not a survey answer) replies to a resolved, closed or waiting ticket, reopen it. A thank-you or out-of-office does not reopen, and it stops after 3 reopens by replies in a day.',
    triggerType: 'ticket.reply_received',
    build: () => {
      const def = buildReopenOnReplyDefinition({ generatedBy: 'ticket-pulse-template' });
      return { ...def, version: 2, metadata: { ...def.metadata, installedFromTemplate: true } };
    },
  },
  // DS hand-over (Nov 2026): the seeded "now with <team>" notice, for a
  // workspace that wants a second copy (another wording for one team).
  {
    key: 'handed_over_requester_notice',
    name: 'Handed over to another team',
    description: 'When an agent hands a ticket over to another team, tell the requester it is now with that team, who will reply with their own reference number. Skips teams whose row says not to tell the requester.',
    triggerType: 'ticket.handed_over',
    build: () => {
      const def = buildDefaultWorkflowDefinition('ticket.handed_over');
      return { ...def, version: 2, metadata: { ...def.metadata, generatedBy: 'ticket-pulse-template', installedFromTemplate: true } };
    },
  },
  // QA 09-16 #3: HR's "On Leave Notification" e-mails are protected from the
  // noise verdict (person sender) but a FreshService rule closes them within
  // minutes. This files them instead: low priority, a tag, a note that says
  // why the ticket stays open. Installed disabled; the admin sets the category.
  {
    key: 'hr_leave_notice',
    name: 'HR leave notice — keep and file',
    description: 'When HR sends an "On Leave Notification", keep the ticket as a real ticket: priority Low, tag leave-notice, and a note explaining what IT still has to do (accounts, licences, equipment). Set the category on the update node before enabling.',
    triggerType: 'ticket.created',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      {
        id: 'is_leave_notice',
        type: 'condition',
        data: {
          label: 'From HR and titled “On Leave Notification”?',
          conditionGroup: {
            logic: 'all',
            conditions: [
              { field: 'requester.email', operator: 'is', value: 'humanresources@bgcengineering.ca' },
              { field: 'ticket.subject', operator: 'contains', value: 'On Leave Notification' },
            ],
          },
        },
      },
      {
        id: 'file_it',
        type: 'update_ticket',
        data: {
          setPriority: 1,
          addTags: ['leave-notice'],
          note: 'Leave notice from HR — this stays a normal ticket (HR is a protected sender, never noise). Keep it open until accounts, licences and equipment for the leave are handled; the dates and location are in the description.',
        },
      },
      { id: 'done', type: 'stop', data: {} },
      { id: 'skip', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'is_leave_notice' },
      { id: 'e2', source: 'is_leave_notice', sourceHandle: 'true', target: 'file_it' },
      { id: 'e3', source: 'is_leave_notice', sourceHandle: 'false', target: 'skip' },
      { id: 'e4', source: 'file_it', target: 'done' },
    ]),
  },
  // Simorgh C2 (09-14): the ONLY way a security-agent ticket may be resolved
  // automatically. Not a noise guess — the agent's own structured verdict, and
  // all three parts must agree: benign/false-positive, nothing contained, and
  // the agent explicitly recommends closing. Anything else waits for a human.
  {
    key: 'simorgh_resolve_benign',
    name: 'Simorgh — resolve on benign verdict',
    description: 'When the security agent finalises a ticket as BenignPositive or FalsePositive with no containment and recommends_close = true, resolve it with a closure note. Every other verdict is left for a person.',
    triggerType: 'ticket.fields_updated',
    build: () => templateNodes([
      // coalesceMinutes 0: the fields_updated trigger defaults to a 3-minute
      // coalescing window meant for change e-mails; a resolve must not wait.
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.fields_updated', coalesceMinutes: 0 } },
      {
        id: 'verdict',
        type: 'condition',
        data: {
          label: 'Benign, nothing contained, agent recommends close?',
          conditionGroup: {
            logic: 'all',
            // Custom fields are addressed `custom:<key>` (the condition model
            // maps that to ticket.customFields.<key>; a raw path is "Unknown
            // condition field" at run time — sandbox acceptance run 2, 14 Sep).
            conditions: [
              { field: 'custom:simorgh_verdict', operator: 'in', value: ['BenignPositive', 'FalsePositive'] },
              { field: 'custom:simorgh_containment', operator: 'is', value: 'none' },
              { field: 'custom:simorgh_recommends_close', operator: 'is_true' },
              { field: 'ticket.status', operator: 'in', value: ['Open', 'Pending'] },
            ],
          },
        },
      },
      {
        id: 'resolve',
        type: 'update_ticket',
        data: {
          setStatus: 'Resolved',
          resolutionReason: 'benign_expected',
          note: 'Resolved automatically: the security agent’s tier-2 verdict is benign, no containment was queued, and it recommended closing. Reopen if you disagree — the agent reads the resolution reason back.',
        },
      },
      { id: 'done', type: 'stop', data: {} },
      { id: 'skip', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'verdict' },
      { id: 'e2', source: 'verdict', sourceHandle: 'true', target: 'resolve' },
      { id: 'e3', source: 'verdict', sourceHandle: 'false', target: 'skip' },
      { id: 'e4', source: 'resolve', target: 'done' },
    ]),
  },
  {
    key: 'ai_first_reply_draft',
    name: 'AI first-reply draft (human approves)',
    description: 'On new tickets, the LLM drafts a grounded first reply and stages it on the ticket for an agent to approve, edit, or dismiss. Nothing sends automatically.',
    // Retired 26 Sep 2026 (Vahid, Auto-help integration W2): Auto-help is the
    // one source of AI first answers. Hidden from the gallery and not
    // installable; the definition stays so copies installed earlier still load.
    deprecated: true,
    deprecatedNote: 'Retired — AI first answers now come from Knowledge → Playbooks (Auto-help). A propose_reply step still works in custom workflows, but it never replaces an Auto-help answer or an agent\'s reply.',
    triggerType: 'ticket.created',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      {
        id: 'draft',
        type: 'llm_generate',
        data: {
          label: 'Draft first reply',
          prompt: 'Draft a first reply to the requester for this new ticket. Acknowledge the specific problem, state what will happen next in plain language, and ask for any obviously missing detail. Do not promise timelines.\n\nTicket: {{ ticket.displayRef }} {{ ticket.subject }}\nDescription: {{ ticket.descriptionText }}\nRequester: {{ requester.name }}',
          outputMode: 'draft_email',
          promoteToEmail: false,
          maxTokens: 10000,
          temperature: 0.3,
        },
      },
      { id: 'propose', type: 'propose_reply', data: { label: 'Stage for approval' } },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'draft' },
      { id: 'e2', source: 'draft', target: 'propose' },
      { id: 'e3', source: 'propose', target: 'end' },
    ]),
  },
  {
    key: 'resolution_summary_autosend',
    name: 'Resolution summary (auto-send at high confidence)',
    description: 'On resolve/close, the LLM writes a plain-language "what happened / what we did" summary for the requester. Sends automatically only at high confidence — otherwise it stages as a draft for approval.',
    triggerType: 'ticket.resolved_closed',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.resolved_closed' } },
      // Auto-help integration W3: an Auto-help close already told the requester.
      JSON.parse(JSON.stringify(AUTO_HELP_CLOSE_GUARD_NODE)),
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'summary',
        type: 'llm_generate',
        data: {
          label: 'Write resolution summary',
          prompt: 'Write a short resolution summary email for the requester: what the problem was, what was done, and how to reopen if it recurs. State only facts present in the context. Include a confidence field reflecting how sure you are the summary is accurate.\n\nTicket: {{ ticket.displayRef }} {{ ticket.subject }}',
          outputMode: 'draft_email',
          promoteToEmail: true,
          maxTokens: 10000,
          temperature: 0.3,
        },
      },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'llm_with_template_fallback',
          subject: 'Your ticket {{ ticket.displayRef }} has been resolved',
          html: '<p>Your ticket <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}) has been resolved.</p><p>Reply to this email if the problem comes back.</p>',
          text: 'Your ticket {{ ticket.displayRef }} ({{ ticket.subject }}) has been resolved.\n\nReply to this email if the problem comes back.',
          plainTextMode: 'auto',
        },
      },
      {
        id: 'send',
        type: 'send_email',
        data: { label: 'Send (gated)', provider: 'sendgrid', minLlmConfidence: 'high', includeFooter: true, includeHeader: false },
      },
      { id: 'skip-auto-help', type: 'stop', data: { reason: 'Auto-help closed this ticket' } },
    ], [
      { id: 'e1', source: 'trigger', target: 'not-auto-help-close' },
      { id: 'e1b', source: 'not-auto-help-close', sourceHandle: 'true', target: 'recipients' },
      { id: 'e1c', source: 'not-auto-help-close', sourceHandle: 'false', target: 'skip-auto-help' },
      { id: 'e2', source: 'recipients', target: 'summary' },
      { id: 'e3', source: 'summary', target: 'template' },
      { id: 'e4', source: 'template', target: 'send' },
    ]),
  },
  // FR 09-17 #2: "we want to add a trigger for ticket unassigned for N hours…
  // an email can be sent to the same email thread as the Ticket Received
  // email chain". The reply keeps the ticket's subject, so it threads into
  // that chain in the requester's mailbox.
  // QA 10-08 #3: the same trigger, but the team is told in Teams instead of the
  // requester by e-mail. Installs with nobody to tell: pick people or a group
  // on the Teams step before it can be published.
  {
    key: 'unassigned_teams_alert',
    name: 'Nobody picked this up: tell the team in Teams',
    description: 'When a ticket has sat with nobody assigned for a few hours, the Ticket Pulse bot messages the people or the group you choose in Microsoft Teams, with a link to the ticket. Set the hours on the trigger and who to tell on the Teams step. Teams must be switched on for the workspace.',
    triggerType: 'ticket.unassigned_for',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.unassigned_for', unassignedHours: 4 } },
      {
        id: 'teams',
        type: 'send_teams_message',
        data: {
          label: 'Tell the team in Teams',
          people: [],
          groups: [],
          roles: ['ticket_group'],
          titleTemplate: 'Nobody has picked up {{ ticket.displayRef }}',
          bodyTemplate: '**{{ ticket.subject }}**\n\nUnassigned for {{ event.extra.thresholdHours }} hours. Requester: {{ requester.name }}.',
          includeTicketLink: true,
          onError: 'continue',
        },
      },
      { id: 'stop', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'teams' },
      { id: 'e2', source: 'teams', target: 'stop' },
    ]),
  },
  {
    key: 'unassigned_chase',
    name: 'Nobody picked this up (unassigned for N hours)',
    description: 'When a ticket has sat with nobody assigned for a few hours, tell the requester it is still queued and leave an internal note so the team sees it. Set the hours on the trigger node; the e-mail threads into the "Ticket received" chain because it keeps the ticket subject.',
    triggerType: 'ticket.unassigned_for',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.unassigned_for', unassignedHours: 4 } },
      {
        id: 'note',
        type: 'add_note',
        data: {
          label: 'Flag it internally',
          mode: 'text',
          placement: 'note',
          accent: 'amber',
          bodyTemplate: '<p>Still unassigned {{ event.extra.thresholdHours }} hours after it arrived. Nobody has picked this up yet.</p>',
        },
      },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: '{{ ticket.subject }}',
          html: '<p>Your request is still in our queue and has not been picked up yet. We have not forgotten it.</p><p>Reply to this email if anything has changed or if it has become more urgent.</p>',
          text: 'Your request is still in our queue and has not been picked up yet. We have not forgotten it.\n\nReply to this email if anything has changed or if it has become more urgent.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: true, includeHeader: false } },
    ], [
      { id: 'e1', source: 'trigger', target: 'note' },
      { id: 'e2', source: 'note', target: 'recipients' },
      { id: 'e3', source: 'recipients', target: 'template' },
      { id: 'e4', source: 'template', target: 'send' },
    ]),
  },
  {
    key: 'follow_up_nudge',
    name: 'Follow-up nudge (24h after agent reply)',
    description: 'A day after an agent replies, if the ticket is still open, send the requester a polite templated check-in. Template-driven — no free generation.',
    triggerType: 'ticket.public_reply_added',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.public_reply_added' } },
      { id: 'wait', type: 'delay', data: { label: 'Wait a day', minutes: 1440 } },
      {
        id: 'still-open',
        type: 'condition',
        data: {
          conditionGroup: {
            logic: 'all',
            conditions: [
              { field: 'ticket.status', operator: 'in', value: ['Open', 'Pending'] },
              // Auto-help integration W3: Auto-help checks in itself while it
              // waits (park kind auto_help) — never a second nudge.
              { ...AUTO_HELP_NUDGE_GUARD_ROW },
              { ...AUTO_HELP_NUDGE_CLOSED_GUARD_ROW },
            ],
          },
        },
      },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: 'Still need help with ticket {{ ticket.displayRef }}?',
          html: '<p>Just checking in on your ticket <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}).</p><p>If our last reply solved it, no action is needed. If you still need help, just reply to this email.</p>',
          text: 'Just checking in on your ticket {{ ticket.displayRef }} ({{ ticket.subject }}).\n\nIf our last reply solved it, no action is needed. If you still need help, just reply to this email.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: true, includeHeader: false } },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'wait' },
      { id: 'e2', source: 'wait', target: 'still-open' },
      { id: 'e3', source: 'still-open', sourceHandle: 'true', target: 'recipients' },
      { id: 'e4', source: 'still-open', sourceHandle: 'false', target: 'end' },
      { id: 'e5', source: 'recipients', target: 'template' },
      { id: 'e6', source: 'template', target: 'send' },
    ]),
  },
  // QA 09-18 #5 — FreshService's "Auto-close 3 day email" + "Auto-close 5 day
  // close" supervisor rules, without a long-running watcher. Two stateless
  // workflows on one trigger: each 5-minute tick reads the conversation
  // itself (latest public message is an agent's, N hours old); a requester
  // reply stops both, a new agent reply restarts both. No parked runs.
  {
    key: 'pending_response_reminder',
    name: 'Pending Response — remind the requester after 72 h',
    description: 'When a ticket in "Pending Response" (every Pending-base status if the workspace has no such status) has had no word from the requester for 72 hours after the agent\'s last reply, e-mail them: is it fixed? Reply if not — otherwise it closes in 24 hours. Counts from our last reply, or from when the ticket was set to Pending if we haven\'t replied. Hours, statuses and wording are on the nodes. Pair it with the auto-close template. "Check who owes the next step" starts in Shadow: switch it to Live on the trigger so a ticket where we promised an update (or a note says the work is done) gets a nudge to its owner instead of a reminder to the requester.',
    triggerType: 'ticket.requester_silent_for',
    build: () => templateNodes([
      // nextStepCheck (10 Dec 2026): new installs start in Shadow — the
      // reminder goes out as before, and the history records each one the
      // "who owes the next step?" check would have held back.
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.requester_silent_for', silentHours: 72, statusBase: 'Pending', statuses: ['Pending Response'], nextStepCheck: 'shadow' } },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: '{{ ticket.subject }}',
          html: '<p>Hi {{ requester.name }},</p><p>We are still waiting to hear back from you on <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}). Is everything working now?</p><p>If it is, there is nothing you need to do — we will close the ticket in 24 hours. If it is not, just reply to this e-mail (or to the original thread) and we will pick it up from there.</p>',
          text: 'Hi {{ requester.name }},\n\nWe are still waiting to hear back from you on {{ ticket.displayRef }} ({{ ticket.subject }}). Is everything working now?\n\nIf it is, there is nothing you need to do — we will close the ticket in 24 hours. If it is not, just reply to this e-mail (or to the original thread) and we will pick it up from there.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: true, includeHeader: false } },
    ], [
      { id: 'e1', source: 'trigger', target: 'recipients' },
      { id: 'e2', source: 'recipients', target: 'template' },
      { id: 'e3', source: 'template', target: 'send' },
    ]),
  },
  {
    key: 'pending_response_autoclose',
    name: 'Pending Response — close after 96 h of silence',
    description: 'The second half of the supervisor rule: 96 hours after the agent\'s last reply with still no word from the requester (72 h + the 24 h the reminder promised), close the ticket with a note. Only tickets in "Pending Response" (every Pending-base status if the workspace has no such status) — plain "Pending" is left alone. Counts from our last reply, or from when the ticket was set to Pending if we haven\'t replied. Install the reminder template alongside; set both hour values to taste.',
    triggerType: 'ticket.requester_silent_for',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.requester_silent_for', silentHours: 96, statusBase: 'Pending', statuses: ['Pending Response'] } },
      {
        id: 'close',
        type: 'update_ticket',
        data: {
          setStatus: 'Closed',
          // Review C1 (10 Dec 2026): never claims a reminder went out — this
          // workflow cannot know (the reminder workflow may be off, or its
          // "who owes the next step" check held it; a held ticket is never
          // closed here, notificationTimeTriggerService).
          note: 'Closed automatically: no reply from the requester {{ event.extra.thresholdHours }} hours after our last message. Reply to this ticket to reopen it.',
        },
      },
      { id: 'done', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'close' },
      { id: 'e2', source: 'close', target: 'done' },
    ]),
  },
  {
    key: 'notify_on_custom_status',
    name: 'Notify on custom status',
    description: 'When a ticket enters a specific status (including workspace custom statuses like "Needs Rework"), email the assignee and the requester a templated heads-up. Edit the condition to pick the status after installing — the builder lists this workspace\'s statuses.',
    triggerType: 'ticket.status_changed',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.status_changed' } },
      {
        id: 'entered-status',
        type: 'condition',
        data: {
          label: 'Entered the watched status?',
          // Placeholder: swap "Needs Rework" for one of this workspace's
          // statuses (Settings → Ticket Ops → Ticket statuses). Matching on
          // ticket.statusBase instead catches every status of a base
          // ("any Pending-base status").
          conditionGroup: {
            logic: 'all',
            conditions: [{ field: 'ticket.status', operator: 'is', value: 'Needs Rework' }],
          },
        },
      },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['assigned_agent', 'requester'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: 'Ticket {{ ticket.displayRef }} is now {{ ticket.status }}',
          html: '<p>Ticket <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}) moved to <strong>{{ ticket.status }}</strong>.</p><p>Reply to this email if anything looks wrong.</p>',
          text: 'Ticket {{ ticket.displayRef }} ({{ ticket.subject }}) moved to {{ ticket.status }}.\n\nReply to this email if anything looks wrong.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: true, includeHeader: false } },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'entered-status' },
      { id: 'e2', source: 'entered-status', sourceHandle: 'true', target: 'recipients' },
      { id: 'e3', source: 'entered-status', sourceHandle: 'false', target: 'end' },
      { id: 'e4', source: 'recipients', target: 'template' },
      { id: 'e5', source: 'template', target: 'send' },
    ]),
  },
  {
    key: 'api_intake_router',
    name: 'API intake router (custom field → category)',
    description: 'Route API-created tickets by an intake custom field: when a field like source_request_type matches a value, set the ticket\'s category by name and email the assignee a heads-up. Edit the field key, the match value, and the target category after installing — the condition builder lists this workspace\'s custom fields, and category names resolve against its taxonomy at run time.',
    triggerType: 'ticket.created',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      {
        id: 'match-intake',
        type: 'condition',
        data: {
          label: 'Intake field matches?',
          // Placeholders: swap the custom-field key and value for the ones your
          // API sender uses (Settings → Ticket Ops → Custom fields lists them;
          // fields auto-provision on first API use).
          conditionGroup: {
            logic: 'all',
            conditions: [{ field: 'custom:source_request_type', operator: 'is', value: 'Project Setup' }],
          },
        },
      },
      {
        id: 'route',
        type: 'update_ticket',
        data: {
          label: 'Set category',
          // Placeholder: replace with one of this workspace's category names —
          // resolved case-insensitively when the workflow runs.
          setCategoryName: 'Project Setup',
          note: 'Categorized by the API intake router workflow.',
        },
      },
      {
        id: 'intake-note',
        type: 'add_note',
        data: {
          label: 'Record intake field card',
          mode: 'field_card',
          title: 'API intake',
          intro: 'Routed automatically from {{ ticket.customFields.source_request_type }}.',
          // Placeholder keys: swap for the custom fields your API sender
          // populates (Settings → Ticket Ops → Custom fields lists them).
          fields: ['source_request_type'],
          accent: 'violet',
          placement: 'note',
        },
      },
      { id: 'recipients', type: 'recipient_resolver', data: { to: ['assigned_agent'], cc: [], bcc: [] } },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: 'API intake routed: {{ ticket.subject }}',
          html: '<p>An API-created ticket matched the intake router (<strong>{{ ticket.customFields.source_request_type }}</strong>) and was categorized automatically.</p><p><strong>{{ ticket.subject }}</strong></p><p>Review the ticket if the routing looks wrong.</p>',
          text: 'An API-created ticket matched the intake router ({{ ticket.customFields.source_request_type }}) and was categorized automatically.\n\n{{ ticket.subject }}\n\nReview the ticket if the routing looks wrong.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false } },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'match-intake' },
      { id: 'e2', source: 'match-intake', sourceHandle: 'true', target: 'route' },
      { id: 'e3', source: 'match-intake', sourceHandle: 'false', target: 'end' },
      { id: 'e4', source: 'route', target: 'intake-note' },
      { id: 'e4b', source: 'intake-note', target: 'recipients' },
      { id: 'e5', source: 'recipients', target: 'template' },
      { id: 'e6', source: 'template', target: 'send' },
    ]),
  },
  {
    key: 'location_subcategory_router',
    name: 'Location → subcategory router',
    description: 'Route new tickets to a location subcategory from a client_location custom field: contains "Quebec" → subcategory Quebec, contains "Chile" → subcategory Chile, anything else → Other. The category is NOT changed — each subcategory resolves under the ticket\'s current category when the workflow runs. Edit the field key, the match values, and the subcategory names after installing.',
    triggerType: 'ticket.created',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      {
        id: 'route-location',
        type: 'branch',
        data: {
          label: 'Client location?',
          // Placeholder field key: swap custom:client_location for the
          // custom-field key your intake populates (fields auto-provision on
          // first API use; Settings → Ticket Ops → Custom fields lists them).
          branches: [
            {
              key: 'quebec',
              label: 'Quebec',
              conditionGroup: {
                logic: 'all',
                conditions: [{ field: 'custom:client_location', operator: 'contains', value: 'Quebec' }],
              },
            },
            {
              key: 'chile',
              label: 'Chile',
              conditionGroup: {
                logic: 'all',
                conditions: [{ field: 'custom:client_location', operator: 'contains', value: 'Chile' }],
              },
            },
          ],
        },
      },
      // No setCategoryName on purpose: the subcategory resolves against the
      // ticket's CURRENT category (set by intake or AI triage) at run time.
      {
        id: 'set-quebec',
        type: 'update_ticket',
        data: {
          label: 'Subcategory → Quebec',
          setSubcategoryName: 'Quebec',
          note: 'Subcategory set from client_location by the location router workflow.',
        },
      },
      {
        id: 'set-chile',
        type: 'update_ticket',
        data: {
          label: 'Subcategory → Chile',
          setSubcategoryName: 'Chile',
          note: 'Subcategory set from client_location by the location router workflow.',
        },
      },
      {
        id: 'set-other',
        type: 'update_ticket',
        data: {
          label: 'Subcategory → Other',
          setSubcategoryName: 'Other',
          note: 'Subcategory set from client_location by the location router workflow.',
        },
      },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'route-location' },
      { id: 'e2', source: 'route-location', sourceHandle: 'quebec', target: 'set-quebec' },
      { id: 'e3', source: 'route-location', sourceHandle: 'chile', target: 'set-chile' },
      { id: 'e4', source: 'route-location', sourceHandle: 'otherwise', target: 'set-other' },
      { id: 'e5', source: 'set-quebec', target: 'end' },
      { id: 'e6', source: 'set-chile', target: 'end' },
      { id: 'e7', source: 'set-other', target: 'end' },
    ]),
  },
  {
    key: 'intake_field_card',
    name: 'Intake field card (pin API fields on the ticket)',
    description: 'When an API-created ticket arrives with a source_system custom field, write a structured field card into the conversation AND pin it above the thread so agents see the intake payload at a glance. Edit the field keys after installing — the builder lists this workspace\'s custom fields.',
    triggerType: 'ticket.created',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.created' } },
      {
        id: 'has-intake',
        type: 'condition',
        data: {
          label: 'Sent by an API system?',
          // Placeholder: swap source_system for the custom-field key your API
          // sender always populates (fields auto-provision on first API use).
          conditionGroup: {
            logic: 'all',
            conditions: [{ field: 'custom:source_system', operator: 'is_not_empty' }],
          },
        },
      },
      {
        id: 'card',
        type: 'add_note',
        data: {
          label: 'Pin intake field card',
          mode: 'field_card',
          title: 'Intake details',
          intro: 'Submitted via {{ ticket.customFields.source_system }}.',
          // Placeholder keys: replace with the fields your sender populates.
          fields: ['source_system', 'source_request_type', 'client_name'],
          accent: 'violet',
          placement: 'both',
        },
      },
      { id: 'end', type: 'stop', data: {} },
    ], [
      { id: 'e1', source: 'trigger', target: 'has-intake' },
      { id: 'e2', source: 'has-intake', sourceHandle: 'true', target: 'card' },
      { id: 'e3', source: 'has-intake', sourceHandle: 'false', target: 'end' },
      { id: 'e4', source: 'card', target: 'end' },
    ]),
  },
  {
    key: 'daily_open_tickets_digest',
    name: 'Daily open-tickets digest',
    description: 'Every morning, email a configured list a plain-language digest: open/unassigned/overdue counts and the oldest open tickets. Deterministic template — no AI. Configure the recipients and send time after installing.',
    triggerType: 'schedule.time',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'schedule.time', frequency: 'daily', time: '08:30' } },
      {
        id: 'recipients',
        type: 'recipient_resolver',
        data: { to: ['custom_emails'], cc: [], bcc: [], customEmails: [] },
      },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'template_only',
          subject: 'Ticket digest — {{ digest.openCount }} open · {{ digest.overdueCount }} overdue',
          html: [
            '<p><strong>{{ workspace.name }}</strong> ticket digest:</p>',
            '<ul>',
            '<li><strong>{{ digest.openCount }}</strong> open ({{ digest.unassignedCount }} unassigned)</li>',
            '<li><strong>{{ digest.overdueCount }}</strong> overdue · {{ digest.dueTodayCount }} due today</li>',
            '</ul>',
            '{% if digest.oldestOpen.size > 0 %}<p><strong>Oldest open tickets:</strong></p><ul>',
            '{% for t in digest.oldestOpen %}<li>{{ t.ref }} — {{ t.subject }} ({{ t.status }}, {{ t.assignee }}, {{ t.ageDays }}d old)</li>{% endfor %}',
            '</ul>{% endif %}',
          ].join(''),
          text: [
            '{{ workspace.name }} ticket digest:',
            '- {{ digest.openCount }} open ({{ digest.unassignedCount }} unassigned)',
            '- {{ digest.overdueCount }} overdue, {{ digest.dueTodayCount }} due today',
            '',
            '{% for t in digest.oldestOpen %}{{ t.ref }} - {{ t.subject }} ({{ t.status }}, {{ t.assignee }}, {{ t.ageDays }}d old)',
            '{% endfor %}',
          ].join('\n'),
          plainTextMode: 'manual',
          appendPublicStatusLink: false,
          appendRaiseUrgencyLink: false,
          appendAfterHoursSupportLink: false,
          appendFeedbackLink: false,
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false, appendPublicStatusLink: false } },
    ], [
      { id: 'e1', source: 'trigger', target: 'recipients' },
      { id: 'e2', source: 'recipients', target: 'template' },
      { id: 'e3', source: 'template', target: 'send' },
    ]),
  },
  {
    key: 'sla_breach_manager_alert',
    name: 'SLA breach alert to managers (LLM digest)',
    description: 'When a ticket blows its SLA, email a manager list an LLM-written situation digest: what the ticket is, who has it, why it matters. Configure the recipient emails after installing.',
    triggerType: 'ticket.sla_breach',
    build: () => templateNodes([
      { id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.sla_breach' } },
      {
        id: 'recipients',
        type: 'recipient_resolver',
        data: { to: ['custom_emails'], cc: [], bcc: [], customEmails: [] },
      },
      {
        id: 'digest',
        type: 'llm_generate',
        data: {
          label: 'Write breach digest',
          prompt: 'Write a concise internal alert for IT coordinators: this ticket has breached its SLA. Summarize the issue, current status, assignee (or unassigned), and one suggested next action. Coaching tone — factual, no blame.\n\nTicket: {{ ticket.displayRef }} {{ ticket.subject }}\nStatus: {{ ticket.status }} · Assignee: {{ assignedAgent.name }}',
          outputMode: 'draft_email',
          promoteToEmail: true,
          maxTokens: 10000,
          temperature: 0.3,
        },
      },
      {
        id: 'template',
        type: 'template_render',
        data: {
          contentSource: 'llm_with_template_fallback',
          subject: 'SLA breached: {{ ticket.displayRef }} {{ ticket.subject }}',
          html: '<p>Ticket <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}) has breached its SLA. Status: {{ ticket.status }}.</p>',
          text: 'Ticket {{ ticket.displayRef }} ({{ ticket.subject }}) has breached its SLA. Status: {{ ticket.status }}.',
          plainTextMode: 'auto',
        },
      },
      { id: 'send', type: 'send_email', data: { provider: 'sendgrid', includeFooter: false, includeHeader: false, appendPublicStatusLink: false } },
    ], [
      { id: 'e1', source: 'trigger', target: 'recipients' },
      { id: 'e2', source: 'recipients', target: 'digest' },
      { id: 'e3', source: 'digest', target: 'template' },
      { id: 'e4', source: 'template', target: 'send' },
    ]),
  },
];

export const AFTER_HOURS_WORKFLOW_KEY = 'ticket_created_after_hours';

export const DEFAULT_WORKFLOW_SPECS = [
  { key: defaultWorkflowKey('ticket.created'), triggerType: 'ticket.created', scheduleMode: 'standard' },
  { key: AFTER_HOURS_WORKFLOW_KEY, triggerType: 'ticket.created', scheduleMode: 'after_hours' },
  { key: defaultWorkflowKey('ticket.assigned'), triggerType: 'ticket.assigned', scheduleMode: 'standard' },
  { key: defaultWorkflowKey('ticket.reassigned'), triggerType: 'ticket.reassigned', scheduleMode: 'standard' },
  { key: defaultWorkflowKey('ticket.resolved_closed'), triggerType: 'ticket.resolved_closed', scheduleMode: 'standard' },
  // Seeded "reopen on requester reply" — customizable per workspace (decision #11).
  // Retirable (14 Oct 2026): once Settings → Ticket Ops → When a requester
  // replies reopens tickets itself, this copy is archived and the seeding
  // must not bring it back.
  { key: 'ticket_reply_received_reopen', triggerType: 'ticket.reply_received', scheduleMode: 'standard', retirable: true },
  // FR 09-11 #4 — seeded DISABLED: it appears in the workflow list so an admin
  // can read it and switch it on, and sends nothing until they do.
  { key: defaultWorkflowKey('ticket.reopened'), triggerType: 'ticket.reopened', scheduleMode: 'standard' },
  // DS hand-over (Nov 2026) — seeded DISABLED like the one above: "your
  // request is now with <team>" for the requester. Published per workspace.
  { key: defaultWorkflowKey('ticket.handed_over'), triggerType: 'ticket.handed_over', scheduleMode: 'standard' },
];

export const NOTIFICATION_NODE_REGISTRY = Object.freeze({
  trigger: {
    label: 'Trigger',
    terminal: false,
    inputHandles: [],
    outputHandles: ['default'],
  },
  condition: {
    label: 'Condition',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['true', 'false'],
  },
  recipient_resolver: {
    label: 'Recipients',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  llm_generate: {
    label: 'LLM generate',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  template_render: {
    label: 'Template',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  update_ticket: {
    label: 'Update ticket',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // Write a protected system note onto the ticket conversation (Custom Fields
  // Activation Phase 1): mode 'text' = Liquid-rendered HTML body (sanitized
  // server-side), mode 'field_card' = structured custom-field card stored on
  // rawPayload; placement note | pinned | both.
  add_note: {
    label: 'Add note',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // Parked (plans/PARKED_BUILD_PLAN.md): park the ticket for N days with a
  // reason, or end its park.
  park_ticket: {
    label: 'Park ticket',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // N-way switch: output handles are the configured branch keys + 'otherwise'
  // (validated dynamically against node.data.branches).
  branch: {
    label: 'Branch',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: 'dynamic',
  },
  delay: {
    label: 'Wait / delay',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  call_webhook: {
    label: 'Call webhook',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // QA 10-08 #3: a message from the Ticket Pulse Teams bot to IT team members.
  send_teams_message: {
    label: 'Send Teams message',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  create_child_ticket: {
    label: 'Create child ticket',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // MEGA 11-14 (A7): "Requester replied" only — the reply starts its own
  // ticket (linked as related); the replied-to ticket stays closed.
  create_ticket_from_reply: {
    label: 'New ticket from this reply',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  request_approval: {
    label: 'Request approval',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // Stage the upstream LLM draft as a proposed reply on the ticket for a
  // human to approve/edit/send — the draft→approve pattern.
  propose_reply: {
    label: 'Propose reply (human approves)',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  // Invoke another PUBLISHED workflow inline (one level deep, no recursion).
  // The child may be disabled — disabled only stops its own trigger firing,
  // which is exactly what a reusable "subflow" wants.
  run_workflow: {
    label: 'Run workflow',
    terminal: false,
    inputHandles: ['default'],
    outputHandles: ['default'],
  },
  send_email: {
    label: 'Send email',
    terminal: true,
    inputHandles: ['default'],
    outputHandles: [],
  },
  stop: {
    label: 'Stop',
    terminal: true,
    inputHandles: ['default'],
    outputHandles: [],
  },
});

export const NOTIFICATION_NODE_TYPES = Object.keys(NOTIFICATION_NODE_REGISTRY);

export const DEFAULT_LLM_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subject', 'html', 'text'],
  properties: {
    subject: {
      type: 'string',
      title: 'Subject',
      description: 'Final email subject line.',
    },
    html: {
      type: 'string',
      title: 'HTML body',
      description: 'Final rich HTML email body without workspace headers, footers, or signatures.',
    },
    text: {
      type: 'string',
      title: 'Plain text body',
      description: 'Plain-text fallback body without workspace headers, footers, or signatures.',
    },
    confidence: {
      type: 'string',
      enum: ['low', 'medium', 'high'],
      title: 'Confidence',
      description: 'Optional confidence in the generated email content.',
    },
    citedSignals: {
      type: 'array',
      title: 'Cited signals',
      description: 'Optional evidence IDs or signal names used to shape the response.',
      items: { type: 'string' },
    },
    unsupportedClaimsRemoved: {
      type: 'array',
      title: 'Unsupported claims removed',
      description: 'Optional unsupported outage or impact claims removed from requester-facing copy.',
      items: { type: 'string' },
    },
  },
};

const REQUIRED_LLM_OUTPUT_FIELDS = ['subject', 'html', 'text'];
const ALLOWED_SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array']);
const TEMPLATE_CONTENT_SOURCES = new Set([
  'llm_with_template_fallback',
  'template_only',
  'llm_only',
  'advanced_liquid',
]);

// send_teams_message node vocabulary (QA 10-08 #3). Roles are resolved from the
// ticket at run time; people are e-mail addresses; groups are internal groups.
export const TEAMS_MESSAGE_ROLES = Object.freeze(['assigned_agent', 'ticket_group']);
export const TEAMS_MESSAGE_MAX_PEOPLE = 25;

// add_note node vocabulary (Custom Fields Activation Phase 1). Accents map to
// the frontend FieldCardNote's tp palette tokens; caps are enforced again at
// execution time (title/intro truncated to 300 rendered chars, fields sliced).
export const ADD_NOTE_MODES = Object.freeze(['text', 'field_card']);
export const ADD_NOTE_PLACEMENTS = Object.freeze(['note', 'pinned', 'both']);
export const ADD_NOTE_ACCENTS = Object.freeze(['violet', 'blue', 'emerald', 'amber', 'slate']);
export const ADD_NOTE_MAX_FIELDS = 12;
export const ADD_NOTE_MAX_TITLE_CHARS = 300;
export const ADD_NOTE_MAX_PER_RUN = 3;

const idSchema = z.string().trim().min(1).max(120);

const workflowNodeSchema = z.object({
  id: idSchema,
  type: z.enum(NOTIFICATION_NODE_TYPES),
  position: z.object({
    x: z.number(),
    y: z.number(),
  }).optional(),
  data: z.record(z.any()).default({}),
});

const workflowEdgeSchema = z.object({
  id: idSchema,
  source: idSchema,
  target: idSchema,
  sourceHandle: z.string().trim().max(40).optional().nullable(),
  targetHandle: z.string().trim().max(40).optional().nullable(),
  label: z.string().trim().max(80).optional().nullable(),
});

export const workflowDefinitionSchema = z.object({
  // v1 = original graphs; v2 = graphs using structured condition groups and/or
  // the newer trigger/node types. Loaded identically today — the version only
  // marks intent so a future migration can tell them apart.
  version: z.union([z.literal(1), z.literal(2)]).default(1),
  nodes: z.array(workflowNodeSchema).min(2).max(30),
  edges: z.array(workflowEdgeSchema).max(60).default([]),
  metadata: z.record(z.any()).default({}),
});

function normalizedSourceHandle(edge) {
  return String(edge.sourceHandle || 'default').trim().toLowerCase() || 'default';
}

function graphIndexes(definition) {
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const outgoing = new Map(definition.nodes.map((node) => [node.id, []]));
  const incoming = new Map(definition.nodes.map((node) => [node.id, []]));

  for (const edge of definition.edges) {
    if (outgoing.has(edge.source)) outgoing.get(edge.source).push(edge);
    if (incoming.has(edge.target)) incoming.get(edge.target).push(edge);
  }

  return { nodes, outgoing, incoming };
}

function reachableNodeIds(triggerNode, outgoing) {
  const reachable = new Set();
  const stack = [triggerNode.id];
  while (stack.length > 0) {
    const nodeId = stack.pop();
    if (reachable.has(nodeId)) continue;
    reachable.add(nodeId);
    for (const edge of outgoing.get(nodeId) || []) {
      stack.push(edge.target);
    }
  }
  return reachable;
}

function detectCycles(definition, outgoing) {
  const cycles = [];
  const visiting = new Set();
  const visited = new Set();

  function visit(nodeId, path) {
    if (visiting.has(nodeId)) {
      const start = path.indexOf(nodeId);
      cycles.push([...path.slice(start), nodeId].join(' -> '));
      return;
    }
    if (visited.has(nodeId)) return;

    visiting.add(nodeId);
    for (const edge of outgoing.get(nodeId) || []) {
      visit(edge.target, [...path, edge.target]);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  }

  for (const node of definition.nodes) {
    visit(node.id, [node.id]);
  }

  return cycles;
}

function upstreamNodeTypes(nodeId, nodes, incoming) {
  const types = new Set();
  const seen = new Set();
  const stack = [...(incoming.get(nodeId) || []).map((edge) => edge.source)];

  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    const node = nodes.get(current);
    if (!node) continue;
    types.add(node.type);
    for (const edge of incoming.get(current) || []) {
      stack.push(edge.source);
    }
  }

  return types;
}

function upstreamNodeIds(nodeId, incoming) {
  const seen = new Set();
  const stack = [...(incoming.get(nodeId) || []).map((edge) => edge.source)];
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of incoming.get(current) || []) {
      stack.push(edge.source);
    }
  }
  return seen;
}

/**
 * Custom e-mail addresses per section of a recipient_resolver (QA 11-18 #1).
 *
 *   customEmails     To  — the original key; still gated by the `custom_emails`
 *                          token in `to`, exactly as before
 *   ccCustomEmails   Cc  — added when present, no token needed
 *   bccCustomEmails  Bcc — added when present, no token needed
 *
 * Valid addresses only, and at most 25 custom addresses across To (when its
 * `custom_emails` box is ticked), Cc and Bcc together: an e-mail goes to at
 * most 25 people in all (the engine's MAX_EMAIL_RECIPIENTS), so a bigger list
 * would save and then fail on every run.
 */
export const RECIPIENT_CUSTOM_EMAIL_KEYS = Object.freeze({ to: 'customEmails', cc: 'ccCustomEmails', bcc: 'bccCustomEmails' });
export const RECIPIENT_CUSTOM_EMAILS_MAX = 25;
const RECIPIENT_EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/;

/** One typed address, cleaned: trimmed, "<a@b.c>" unwrapped, lower-case; null when not an address. */
function cleanRecipientEmail(raw) {
  const email = String(raw ?? '').trim().replace(/^<|>$/g, '').trim().toLowerCase();
  return RECIPIENT_EMAIL_RE.test(email) ? email : null;
}

/** Lower-case, valid, de-duplicated, capped list for a Cc/Bcc custom-address key. */
export function normalizeRecipientCustomEmails(value) {
  const out = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const email = cleanRecipientEmail(raw);
    if (!email || out.includes(email)) continue;
    out.push(email);
    if (out.length >= RECIPIENT_CUSTOM_EMAILS_MAX) break;
  }
  return out;
}

function recipientCustomEmailErrors(node) {
  const errors = [];
  const counted = new Set();
  const toList = node.data?.[RECIPIENT_CUSTOM_EMAIL_KEYS.to];
  const toUsed = Array.isArray(node.data?.to) && node.data.to.includes('custom_emails');
  if (toUsed && Array.isArray(toList)) {
    for (const entry of toList) {
      const email = cleanRecipientEmail(entry);
      if (email) counted.add(email);
    }
  }
  for (const [section, key] of [['Cc', RECIPIENT_CUSTOM_EMAIL_KEYS.cc], ['Bcc', RECIPIENT_CUSTOM_EMAIL_KEYS.bcc]]) {
    const value = node.data?.[key];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) {
      errors.push(`Recipients node ${node.id}: ${section} custom e-mails must be a list of addresses`);
      continue;
    }
    const bad = value.find((entry) => !cleanRecipientEmail(entry));
    if (bad !== undefined) {
      errors.push(`Recipients node ${node.id}: "${String(bad).slice(0, 80)}" in ${section} custom e-mails is not an e-mail address`);
    }
    for (const entry of value) {
      const email = cleanRecipientEmail(entry);
      if (email) counted.add(email);
    }
  }
  if (counted.size > RECIPIENT_CUSTOM_EMAILS_MAX) {
    errors.push(`Recipients node ${node.id} has ${counted.size} custom e-mail addresses across To, Cc and Bcc; an e-mail can go to at most ${RECIPIENT_CUSTOM_EMAILS_MAX} people in all`);
  }
  return errors;
}

function validateGraph(definition, triggerType) {
  const errors = [];
  const ids = new Set();

  for (const node of definition.nodes) {
    if (ids.has(node.id)) errors.push(`Duplicate node id: ${node.id}`);
    ids.add(node.id);
  }

  const triggerNodes = definition.nodes.filter((node) => node.type === 'trigger');
  if (triggerNodes.length !== 1) {
    errors.push('Workflow must have exactly one trigger node');
  } else if (triggerNodes[0].data?.triggerType !== triggerType) {
    errors.push(`Trigger node must use triggerType ${triggerType}`);
  } else {
    // "Check who owes the next step" (10 Dec 2026): requester-silent triggers only.
    const nextStep = triggerNodes[0].data?.nextStepCheck;
    if (nextStep !== undefined && nextStep !== null) {
      if (!NEXT_STEP_CHECK_MODES.includes(nextStep)) {
        errors.push('Trigger node: "Check who owes the next step" must be off, shadow or live');
      } else if (nextStep !== 'off' && triggerType !== NEXT_STEP_TRIGGER) {
        errors.push('Trigger node: "Check who owes the next step" only works on the "Requester silent for N hours" trigger');
      }
    }
  }

  // Keep in sync with the client mirror in NotificationWorkflowsPanel.jsx
  // (the builder repeats this "at least one action" check for save-time UX).
  const ACTION_NODE_TYPES = ['send_email', 'update_ticket', 'add_note', 'park_ticket', 'call_webhook', 'send_teams_message', 'create_child_ticket', 'create_ticket_from_reply', 'request_approval', 'propose_reply'];
  if (!definition.nodes.some((node) => ACTION_NODE_TYPES.includes(node.type))) {
    errors.push(`Workflow must include at least one action node (${ACTION_NODE_TYPES.join(', ')})`);
  }

  for (const edge of definition.edges) {
    if (!ids.has(edge.source)) errors.push(`Edge ${edge.id} has unknown source ${edge.source}`);
    if (!ids.has(edge.target)) errors.push(`Edge ${edge.id} has unknown target ${edge.target}`);
  }

  if (errors.length > 0) return errors;

  const { nodes, outgoing, incoming } = graphIndexes(definition);

  for (const edge of definition.edges) {
    const sourceNode = nodes.get(edge.source);
    const registry = NOTIFICATION_NODE_REGISTRY[sourceNode.type];
    const handle = normalizedSourceHandle(edge);
    if (registry.terminal) {
      errors.push(`Terminal node ${sourceNode.id} cannot have outgoing edge ${edge.id}`);
      continue;
    }
    if (registry.outputHandles === 'dynamic') {
      // Branch nodes: valid handles = configured branch keys + 'otherwise'.
      const branchKeys = new Set((sourceNode.data?.branches || []).map((b) => String(b.key || '').toLowerCase()));
      branchKeys.add('otherwise');
      if (!branchKeys.has(handle)) {
        errors.push(`Edge ${edge.id} uses unknown branch "${handle}" on ${sourceNode.type} node ${sourceNode.id}`);
      }
    } else if (!registry.outputHandles.includes(handle)) {
      errors.push(`Edge ${edge.id} uses unsupported sourceHandle ${handle} for ${sourceNode.type} node ${sourceNode.id}`);
    }
    const targetNode = nodes.get(edge.target);
    const targetHandle = String(edge.targetHandle || 'default').trim().toLowerCase() || 'default';
    const allowedInputHandles = NOTIFICATION_NODE_REGISTRY[targetNode.type]?.inputHandles || ['default'];
    if (!allowedInputHandles.includes(targetHandle)) {
      errors.push(`Edge ${edge.id} uses unsupported targetHandle ${targetHandle} for ${targetNode.type} node ${targetNode.id}`);
    }
  }

  const trigger = triggerNodes[0] || null;
  const reachable = trigger ? reachableNodeIds(trigger, outgoing) : new Set();
  for (const node of definition.nodes) {
    if (trigger && !reachable.has(node.id)) {
      errors.push(`Node ${node.id} is unreachable from the trigger`);
    }

    const registry = NOTIFICATION_NODE_REGISTRY[node.type];
    const edges = outgoing.get(node.id) || [];
    if (reachable.has(node.id) && !registry.terminal && edges.length === 0) {
      errors.push(`Node ${node.id} must route to another node or a stop node`);
    }

    if (node.type === 'condition' && reachable.has(node.id)) {
      const handles = new Set(edges.map((edge) => normalizedSourceHandle(edge)));
      if (!handles.has('true')) errors.push(`Condition node ${node.id} must define a true branch`);
      if (!handles.has('false')) errors.push(`Condition node ${node.id} must define a false branch`);
      // "Resolve when the requester confirms it's done (waiting tickets)" (19 Nov 2026).
      const confirmDone = node.data?.resolveConfirmedDone;
      if (confirmDone !== undefined && confirmDone !== null) {
        if (!CONFIRMED_DONE_MODES.includes(confirmDone)) {
          errors.push(`Condition node ${node.id}: "Resolve when the requester confirms it's done" must be off, shadow or live`);
        } else if (confirmDone !== 'off' && triggerType !== 'ticket.reply_received') {
          errors.push(`Condition node ${node.id}: "Resolve when the requester confirms it's done" only works on the "Requester replied" trigger`);
        } else if (confirmDone === 'live') {
          // Live resolves right after the run's first pass. A wait before or
          // beside this step would park the run first, and the reply would
          // never be acted on: only waits after this step are allowed.
          const after = reachableNodeIds(node, outgoing);
          const wait = definition.nodes.find((n) => n.type === 'delay' && reachable.has(n.id) && !after.has(n.id));
          if (wait) {
            errors.push(`Condition node ${node.id}: "Resolve when the requester confirms it's done" can be Live only when no wait step runs before or beside it (${wait.id}); use Shadow, or move the wait after this step`);
          }
        }
      }
    }

    if (node.type === 'branch' && reachable.has(node.id)) {
      const branches = Array.isArray(node.data?.branches) ? node.data.branches : [];
      if (branches.length === 0) errors.push(`Branch node ${node.id} needs at least one branch`);
      if (branches.length > 8) errors.push(`Branch node ${node.id} has too many branches (max 8)`);
      const keys = new Set();
      for (const b of branches) {
        const key = String(b?.key || '').trim().toLowerCase();
        if (!key) errors.push(`Branch node ${node.id} has a branch without a key`);
        else if (keys.has(key)) errors.push(`Branch node ${node.id} has duplicate branch key "${key}"`);
        keys.add(key);
      }
      const handles = new Set(edges.map((edge) => normalizedSourceHandle(edge)));
      if (!handles.has('otherwise')) {
        errors.push(`Branch node ${node.id} must route its "otherwise" path (no silent dead ends)`);
      }
    }

    if (node.type === 'delay' && reachable.has(node.id)) {
      const minutes = Number(node.data?.minutes);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 7 * 24 * 60) {
        errors.push(`Delay node ${node.id} must wait between 1 minute and 7 days`);
      }
    }

    if (node.type === 'recipient_resolver' && reachable.has(node.id)) {
      errors.push(...recipientCustomEmailErrors(node));
    }

    if (node.type === 'update_ticket' && reachable.has(node.id)) {
      // Category by NAME (FR 08-05 Phase 1b): resolved against the workspace
      // taxonomy at run time, so save-time validation only checks shape.
      const badName = (v) => v !== undefined && v !== null
        && (typeof v !== 'string' || !v.trim() || v.trim().length > 120);
      if (badName(node.data?.setCategoryName)) {
        errors.push(`Update-ticket node ${node.id}: category name must be a non-empty string (max 120 chars)`);
      }
      if (badName(node.data?.setSubcategoryName)) {
        errors.push(`Update-ticket node ${node.id}: subcategory name must be a non-empty string (max 120 chars)`);
      }
      // A subcategory name WITHOUT a category name is valid (FR 08-07 #3):
      // the engine resolves it against the ticket's current category at run
      // time (and errors into the step output when the ticket has none).
    }

    if (node.type === 'send_teams_message' && reachable.has(node.id)) {
      if (typeof node.data?.bodyTemplate !== 'string' || !node.data.bodyTemplate.trim()) {
        errors.push(`Teams message node ${node.id} needs a message`);
      }
      const people = (Array.isArray(node.data?.people) ? node.data.people : []).filter((e) => String(e || '').includes('@'));
      const groups = (Array.isArray(node.data?.groups) ? node.data.groups : []).filter((g) => Number(g) > 0);
      const roles = (Array.isArray(node.data?.roles) ? node.data.roles : []).filter((r) => TEAMS_MESSAGE_ROLES.includes(r));
      if (people.length + groups.length + roles.length === 0) {
        errors.push(`Teams message node ${node.id} needs somebody to tell: people, a group, the assignee or the ticket's group`);
      }
      if (people.length > TEAMS_MESSAGE_MAX_PEOPLE) {
        errors.push(`Teams message node ${node.id} lists too many people (max ${TEAMS_MESSAGE_MAX_PEOPLE})`);
      }
      if (node.data?.onError !== undefined && node.data?.onError !== null && !['continue', 'fail'].includes(node.data.onError)) {
        errors.push(`Teams message node ${node.id} onError must be continue or fail`);
      }
    }
    if (node.type === 'add_note' && reachable.has(node.id)) {
      const mode = node.data?.mode;
      if (!ADD_NOTE_MODES.includes(mode)) {
        errors.push(`Add-note node ${node.id} must set mode to "text" or "field_card"`);
      } else if (mode === 'text') {
        if (typeof node.data?.bodyTemplate !== 'string' || !node.data.bodyTemplate.trim()) {
          errors.push(`Add-note node ${node.id} (text mode) needs a body template`);
        }
      } else {
        const keys = (Array.isArray(node.data?.fields) ? node.data.fields : [])
          .map((key) => String(key || '').trim()).filter(Boolean);
        if (keys.length === 0) {
          errors.push(`Add-note node ${node.id} (field card) needs at least one custom-field key`);
        }
        if (keys.length > ADD_NOTE_MAX_FIELDS) {
          errors.push(`Add-note node ${node.id} (field card) lists too many fields (max ${ADD_NOTE_MAX_FIELDS})`);
        }
      }
      if (node.data?.accent !== undefined && node.data?.accent !== null
        && !ADD_NOTE_ACCENTS.includes(node.data.accent)) {
        errors.push(`Add-note node ${node.id} has an unsupported accent (use ${ADD_NOTE_ACCENTS.join(', ')})`);
      }
      if (node.data?.placement !== undefined && node.data?.placement !== null
        && !ADD_NOTE_PLACEMENTS.includes(node.data.placement)) {
        errors.push(`Add-note node ${node.id} placement must be note, pinned, or both`);
      }
    }

    if (node.type === 'create_ticket_from_reply') {
      if (triggerType !== 'ticket.reply_received') {
        errors.push(`"New ticket from this reply" (${node.id}) only works on the "Requester replied" trigger`);
      }
      if (node.data?.note !== undefined && node.data?.note !== null && (typeof node.data.note !== 'string' || node.data.note.length > 300)) {
        errors.push(`"New ticket from this reply" (${node.id}): the extra line must be text of at most 300 characters`);
      }
    }

    if (node.type === 'run_workflow' && reachable.has(node.id)) {
      const workflowId = Number(node.data?.workflowId);
      if (!Number.isFinite(workflowId) || workflowId <= 0) {
        errors.push(`Run-workflow node ${node.id} must reference a workflow`);
      }
    }

    if (node.type === 'trigger' && node.data?.triggerType === 'schedule.time') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(node.data?.time || ''))) {
        errors.push(`Schedule trigger ${node.id} needs a time in HH:mm (24h)`);
      }
      if (!['daily', 'weekly'].includes(node.data?.frequency || 'daily')) {
        errors.push(`Schedule trigger ${node.id} frequency must be daily or weekly`);
      }
      if ((node.data?.frequency || 'daily') === 'weekly') {
        const weekday = Number(node.data?.weekday);
        if (!(weekday >= 0 && weekday <= 6)) {
          errors.push(`Schedule trigger ${node.id} needs a weekday (0=Sunday … 6=Saturday)`);
        }
      }
    }
  }

  for (const cycle of detectCycles(definition, outgoing)) {
    errors.push(`Workflow graph contains a cycle: ${cycle}`);
  }

  for (const node of definition.nodes.filter((candidate) => candidate.type === 'send_email')) {
    const upstream = upstreamNodeTypes(node.id, nodes, incoming);
    if (!upstream.has('recipient_resolver')) {
      errors.push(`Send email node ${node.id} must have an upstream recipient resolver`);
    }
    if (!upstream.has('template_render') && !upstream.has('llm_generate')) {
      errors.push(`Send email node ${node.id} must have an upstream template or LLM email source`);
    }
    // QA 10-13 item 14: optional; absent = off (every workflow saved before it existed).
    const record = node.data?.recordInConversation;
    if (record !== undefined && record !== null && typeof record !== 'boolean') {
      errors.push(`Send email node ${node.id}: "Record this e-mail in the ticket's conversation" must be on or off`);
    }
  }

  for (const node of definition.nodes.filter((candidate) => candidate.type === 'propose_reply')) {
    const upstream = upstreamNodeTypes(node.id, nodes, incoming);
    // A staged draft can come from the LLM or a rendered template — either
    // upstream source is a legitimate human-approval flow (QA 07-07 #5).
    if (!upstream.has('llm_generate') && !upstream.has('template_render')) {
      errors.push(`Propose-reply node ${node.id} needs an upstream draft source — add an LLM generate or Template step before it`);
    }
  }

  // Content addressing: contentFrom (send_email / propose_reply) and llmFrom
  // (template_render) must reference a content producer that runs BEFORE the
  // consumer — otherwise there is nothing to consume at execution time.
  for (const node of definition.nodes) {
    const refs = [];
    if (['send_email', 'propose_reply'].includes(node.type) && node.data?.contentFrom) {
      refs.push({ ref: String(node.data.contentFrom), allowed: ['llm_generate', 'template_render'], label: 'Content source' });
    }
    if (node.type === 'template_render' && node.data?.llmFrom) {
      refs.push({ ref: String(node.data.llmFrom), allowed: ['llm_generate'], label: 'LLM source' });
    }
    for (const { ref, allowed, label } of refs) {
      const target = nodes.get(ref);
      if (!target) {
        errors.push(`${label} on node ${node.id} references a step that no longer exists ("${ref}")`);
        continue;
      }
      if (!allowed.includes(target.type)) {
        errors.push(`${label} on node ${node.id} must point at ${allowed.length > 1 ? 'an LLM generate or Template step' : 'an LLM generate step'} ("${ref}" is a ${target.type})`);
        continue;
      }
      if (!upstreamNodeIds(node.id, incoming).has(ref)) {
        errors.push(`${label} on node ${node.id} must reference a step earlier in the flow ("${ref}" does not run before it)`);
      }
    }
  }

  for (const node of definition.nodes) {
    if (node.type === 'llm_generate') {
      const schemaResult = validateLlmOutputSchema(node.data?.outputSchema || DEFAULT_LLM_OUTPUT_SCHEMA);
      if (!schemaResult.success) {
        errors.push(...schemaResult.errors.map((error) => `LLM node ${node.id}: ${error}`));
      }
    }

    if (node.type === 'template_render') {
      const source = node.data?.contentSource;
      if (source && !TEMPLATE_CONTENT_SOURCES.has(source)) {
        errors.push(`Template node ${node.id}: unsupported contentSource ${source}`);
      }
    }
  }

  return errors;
}

export function validateLlmOutputSchema(schema) {
  const errors = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { success: false, errors: ['Output schema must be a JSON object'] };
  }
  if (schema.type !== 'object') errors.push('Output schema type must be object');
  if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
    errors.push('Output schema must define properties');
  }

  const properties = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of REQUIRED_LLM_OUTPUT_FIELDS) {
    if (!required.includes(field)) errors.push(`Output schema must require ${field}`);
    if (!properties[field]) {
      errors.push(`Output schema must define ${field}`);
    } else if (properties[field].type !== 'string') {
      errors.push(`Output schema field ${field} must be a string`);
    }
  }

  for (const [field, config] of Object.entries(properties)) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field)) {
      errors.push(`Output schema field ${field} must use letters, numbers, or underscores and cannot start with a number`);
    }
    const type = config?.type;
    if (!ALLOWED_SCHEMA_TYPES.has(type)) {
      errors.push(`Output schema field ${field} has unsupported type ${type || 'missing'}`);
    }
  }

  return { success: errors.length === 0, errors };
}

export function normalizeLlmOutputSchema(schema = null) {
  const candidate = schema && typeof schema === 'object' ? schema : {};
  return {
    ...DEFAULT_LLM_OUTPUT_SCHEMA,
    ...candidate,
    type: 'object',
    additionalProperties: false,
    required: [...new Set([...(Array.isArray(candidate.required) ? candidate.required : []), ...REQUIRED_LLM_OUTPUT_FIELDS])],
    properties: {
      ...DEFAULT_LLM_OUTPUT_SCHEMA.properties,
      ...(candidate.properties || {}),
      subject: DEFAULT_LLM_OUTPUT_SCHEMA.properties.subject,
      html: DEFAULT_LLM_OUTPUT_SCHEMA.properties.html,
      text: DEFAULT_LLM_OUTPUT_SCHEMA.properties.text,
    },
  };
}

/**
 * `templateChecks` (default on: save, publish, install) refuses `| raw` on text
 * from outside BGC. The engine passes `templateChecks: false` when it runs a
 * definition: at run time such a template is only escaped, never refused
 * (review of #813, round 2).
 */
export function validateWorkflowDefinition(rawDefinition, { triggerType, templateChecks = true } = {}) {
  if (!NOTIFICATION_EVENT_TYPES.includes(triggerType)) {
    return {
      success: false,
      errors: [`Unsupported trigger type: ${triggerType}`],
      data: null,
    };
  }

  const parsed = workflowDefinitionSchema.safeParse(rawDefinition);
  if (!parsed.success) {
    return {
      success: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'definition'}: ${issue.message}`),
      data: null,
    };
  }

  const graphErrors = validateGraph(parsed.data, triggerType);
  if (graphErrors.length > 0) {
    return { success: false, errors: graphErrors, data: parsed.data };
  }

  // Review of #813 (Dec 2026): `| raw` on text an outsider can write is refused —
  // the engine shows it as text anyway (utils/workflowTemplateEscaping.js).
  const rawErrors = templateChecks ? rawOutsiderErrors(parsed.data) : [];
  if (rawErrors.length > 0) {
    return { success: false, errors: rawErrors, data: parsed.data };
  }

  return { success: true, errors: [], data: parsed.data };
}

export function assertValidWorkflowDefinition(rawDefinition, { triggerType, templateChecks = true } = {}) {
  const result = validateWorkflowDefinition(rawDefinition, { triggerType, templateChecks });
  if (!result.success) {
    throw new ValidationError('Notification workflow definition is invalid', result.errors);
  }
  return result.data;
}

function eventLabel(triggerType) {
  return {
    'ticket.created': 'Ticket arrived',
    'ticket.assigned': 'Ticket assigned',
    'ticket.reassigned': 'Ticket reassigned',
    'ticket.resolved_closed': 'Ticket resolved or closed',
    'ticket.reply_received': 'Requester replied',
    'ticket.note_added': 'Internal note added',
    'ticket.status_changed': 'Status changed',
    'ticket.reopened': 'Ticket reopened',
    'ticket.priority_changed': 'Priority changed',
    'ticket.handed_over': 'Handed over to another team',
    'ticket.parked': 'Ticket parked',
    'ticket.woke': 'Parked ticket woke',
    'ticket.park_due_soon': 'Parked ticket wakes within a day',
    'ticket.categorized': 'Ticket categorized',
    'ticket.intake_settled': 'Ticket intake settled',
    'ticket.ready': 'Ticket ready (sorted + Auto-help done)',
    'auto_help.staged': 'Auto-help suggested an answer',
    'auto_help.answered': 'Auto-help answer sent',
    'auto_help.nudged': 'Auto-help checked in',
    'auto_help.help_requested': 'Requester still needs help (after Auto-help)',
    'auto_help.resolved': 'Auto-help closed the ticket',
    'ticket.fields_updated': 'Ticket updated (fields)',
    'ticket.public_reply_added': 'Agent replied to requester',
    'approval.requested': 'Approval requested',
    'approval.decided': 'Approval decided',
    'approval.clarification_requested': 'Approval clarification requested',
    'ticket.aging': 'Ticket unresolved for N hours',
    'ticket.unassigned_for': 'Ticket unassigned for N hours',
    'ticket.requester_silent_for': 'Requester silent for N hours',
    'ticket.sla_pre_breach': 'SLA about to breach',
    'ticket.sla_breach': 'SLA breached',
    'schedule.time': 'On a schedule (digest)',
    manual: 'Manual / sub-workflow only',
  }[triggerType] || triggerType;
}

function defaultRecipients(triggerType) {
  if (triggerType === 'ticket.assigned' || triggerType === 'ticket.reassigned'
    || triggerType === 'ticket.fields_updated' || triggerType === 'ticket.reopened'
    || triggerType === 'ticket.priority_changed') {
    // FR 09-11 #4 asked for the assigned agent specifically: a reopen is a
    // ticket landing back on somebody's plate, not news for the requester.
    return ['assigned_agent'];
  }
  return ['requester'];
}

function defaultTemplate(triggerType) {
  if (triggerType === 'ticket.assigned') {
    return {
      subject: 'Ticket assigned: {{ ticket.displayRef }}',
      html: '<p>Ticket <strong>{{ ticket.displayRef }}</strong> has been assigned to {{ assignedAgent.name }}.</p><p>{{ ticket.subject }}</p>',
      text: 'Ticket {{ ticket.displayRef }} has been assigned to {{ assignedAgent.name }}.\n\n{{ ticket.subject }}',
    };
  }

  if (triggerType === 'ticket.reopened') {
    return {
      subject: 'Reopened: {{ ticket.subject }}',
      html: '<p>A ticket assigned to you has been <strong>reopened</strong>.</p>'
        + '<p><strong>{{ ticket.subject }}</strong><br>Status went from {{ event.extra.from }} to {{ event.extra.to }}.</p>',
      text: 'A ticket assigned to you has been reopened.\n\n{{ ticket.subject }}\nStatus went from {{ event.extra.from }} to {{ event.extra.to }}.',
    };
  }

  if (triggerType === 'ticket.priority_changed') {
    return {
      subject: 'Priority {{ event.extra.direction }} to {{ event.extra.toLabel }}: {{ ticket.subject }}',
      html: '<p>The priority of a ticket assigned to you went from <strong>{{ event.extra.fromLabel }}</strong> to <strong>{{ event.extra.toLabel }}</strong>.</p>'
        + '<p><strong>{{ ticket.subject }}</strong></p>',
      text: 'The priority of a ticket assigned to you went from {{ event.extra.fromLabel }} to {{ event.extra.toLabel }}.\n\n{{ ticket.subject }}',
    };
  }

  if (triggerType === 'ticket.reassigned') {
    return {
      subject: 'Ticket reassigned: {{ ticket.displayRef }}',
      html: '<p>Ticket <strong>{{ ticket.displayRef }}</strong> has been reassigned to {{ assignedAgent.name }}.</p><p>{{ ticket.subject }}</p>',
      text: 'Ticket {{ ticket.displayRef }} has been reassigned to {{ assignedAgent.name }}.\n\n{{ ticket.subject }}',
    };
  }

  if (triggerType === 'ticket.fields_updated') {
    return {
      subject: 'Ticket {{ ticket.displayRef }} updated by {{ event.extra.actorName }}: {{ event.extra.changedFields | join: ", " }}',
      html: [
        '<p><strong>{{ event.extra.actorName }}</strong> updated ticket <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}).</p>',
        '{{ event.extra.changesTableHtml }}',
        '{% if event.extra.reopened %}<p>The ticket was <strong>reopened</strong> by this update.</p>{% endif %}',
        '<p><a href="{{ ticket.publicStatusUrl }}">Open the ticket</a></p>',
      ].join(''),
      text: [
        '{{ event.extra.actorName }} updated ticket {{ ticket.displayRef }} ({{ ticket.subject }}).',
        '',
        '{{ event.extra.changesText }}',
        '{% if event.extra.reopened %}',
        'The ticket was reopened by this update.',
        '{% endif %}',
        '',
        'Open the ticket: {{ ticket.publicStatusUrl }}',
      ].join('\n'),
    };
  }

  if (triggerType === 'ticket.handed_over') {
    return {
      subject: 'Your request {{ ticket.displayRef }} is now with {{ event.teamLabel }}',
      html: '<p>Your request <strong>{{ ticket.displayRef }}</strong> ({{ ticket.subject }}) is now with {{ event.teamLabel }}.</p>'
        + '<p>{{ event.teamLabel }} will reply to you directly with their own reference number. You don\'t need to do anything.</p>',
      text: 'Your request {{ ticket.displayRef }} ({{ ticket.subject }}) is now with {{ event.teamLabel }}.\n\n'
        + '{{ event.teamLabel }} will reply to you directly with their own reference number. You don\'t need to do anything.',
    };
  }

  if (triggerType === 'ticket.resolved_closed') {
    return {
      subject: 'Ticket resolved: {{ ticket.displayRef }}',
      html: '<p>Your ticket <strong>{{ ticket.displayRef }}</strong> has been resolved.</p><p>{{ ticket.subject }}</p>',
      text: 'Your ticket {{ ticket.displayRef }} has been resolved.\n\n{{ ticket.subject }}',
    };
  }

  return {
    subject: 'Ticket received: {{ ticket.displayRef }}',
    html: '<p>We received your ticket <strong>{{ ticket.displayRef }}</strong>.</p><p>{{ ticket.subject }}</p>',
    text: 'We received your ticket {{ ticket.displayRef }}.\n\n{{ ticket.subject }}',
  };
}

function defaultAfterHoursTemplate() {
  return {
    subject: 'We received ticket {{ ticket.displayRef }} outside business hours',
    html: [
      '<p>We received your request <strong>{{ ticket.displayRef }}</strong>.</p>',
      '<p>{{ afterHoursSupport.message }}</p>',
      '<p><strong>{{ ticket.subject }}</strong></p>',
      '{% if availability.nextBusinessTimeLocal %}<p>Our next scheduled business-hours window starts {{ availability.nextBusinessTimeLocal }}.</p>{% endif %}',
      '{% if afterHoursSupport.immediateSupportUrl %}',
      '<p>If this cannot wait until business hours, request immediate after-hours assistance here: <a href="{{ afterHoursSupport.immediateSupportUrl }}">Immediate assistance</a>.</p>',
      '{% elsif afterHoursSupport.selfEscalationUrl %}',
      '<p>If this cannot wait until business hours, request immediate after-hours assistance here: <a href="{{ afterHoursSupport.selfEscalationUrl }}">Immediate assistance</a>.</p>',
      '{% elsif afterHoursSupport.emergencySupportUrl %}',
      '<p>If this needs urgent attention before then, use this link to request after-hours support: <a href="{{ afterHoursSupport.emergencySupportUrl }}">{{ afterHoursSupport.emergencySupportLabel }}</a>.</p>',
      '{% endif %}',
    ].join(''),
    text: [
      'We received your request {{ ticket.displayRef }}.',
      '',
      '{{ afterHoursSupport.message }}',
      '',
      '{{ ticket.subject }}',
      '',
      '{% if availability.nextBusinessTimeLocal %}Our next scheduled business-hours window starts {{ availability.nextBusinessTimeLocal }}.{% endif %}',
      '{% if afterHoursSupport.immediateSupportUrl %}',
      'If this cannot wait until business hours, request immediate after-hours assistance here: {{ afterHoursSupport.immediateSupportUrl }}',
      '{% elsif afterHoursSupport.selfEscalationUrl %}',
      'If this cannot wait until business hours, request immediate after-hours assistance here: {{ afterHoursSupport.selfEscalationUrl }}',
      '{% elsif afterHoursSupport.emergencySupportUrl %}',
      'If this needs urgent attention before then, use this link to request after-hours support: {{ afterHoursSupport.emergencySupportUrl }}',
      '{% endif %}',
    ].join('\n'),
  };
}

/** The reopen workflow's shape version: rows + both switches (MEGA 11-14). */
export const REOPEN_SHAPE_VERSION = 2;
export const REOPEN_STATUSES = Object.freeze(['Resolved', 'Closed', 'Pending Response']);
export const REOPEN_NOTE = 'Reopened automatically — the requester replied.';
/** The rows every ready-made reopen workflow checks before its status list. */
export const REOPEN_GUARD_ROWS = Object.freeze([
  Object.freeze({ field: 'event.senderIsAgent', operator: 'is_false' }),
  Object.freeze({ field: 'event.isSurveyResponse', operator: 'is_false' }),
]);

/**
 * The ready-made "Reopen on requester reply" (contract §7): the sender is not
 * an agent or a survey answer → the status list → both step switches ("Don't
 * reopen on a thank-you or out-of-office reply", "Stop after 3 reopens by
 * replies in a day") → reopen. The seeded default and the gallery template.
 */
export function buildReopenOnReplyDefinition({ scheduleMode = 'standard', generatedBy = 'ticket-pulse-default' } = {}) {
  const triggerType = 'ticket.reply_received';
  return {
    version: 1,
    metadata: {
      label: 'Reopen on requester reply',
      generatedBy,
      scheduleMode,
      offHoursWorkflow: false,
      shapeVersion: REOPEN_SHAPE_VERSION,
      description: 'When a requester replies to a resolved or closed ticket, reopen it so the reply is not missed.',
    },
    nodes: [
      { id: 'trigger', type: 'trigger', position: { x: 0, y: 60 }, data: { triggerType } },
      {
        id: 'is-resolved',
        type: 'condition',
        position: { x: 260, y: 60 },
        data: {
          label: 'A requester reply to a resolved, closed or waiting ticket?',
          conditionGroup: {
            logic: 'all',
            conditions: [
              ...REOPEN_GUARD_ROWS.map((row) => ({ ...row })),
              { field: 'ticket.status', operator: 'in', value: [...REOPEN_STATUSES] },
            ],
          },
          // A thank-you or out-of-office (Auto-help's reading or the reply
          // facts') leaves the ticket closed; the 4th reopen by replies in a
          // day takes the False path.
          ignoreThanks: true,
          replyLoopGuard: true,
        },
      },
      {
        id: 'reopen',
        type: 'update_ticket',
        position: { x: 540, y: 0 },
        data: { setStatus: 'Open', note: REOPEN_NOTE },
      },
      { id: 'done', type: 'stop', position: { x: 800, y: 0 }, data: {} },
      { id: 'skip', type: 'stop', position: { x: 540, y: 150 }, data: {} },
    ],
    edges: [
      { id: 'e-trigger', source: 'trigger', target: 'is-resolved' },
      { id: 'e-true', source: 'is-resolved', target: 'reopen', sourceHandle: 'true' },
      { id: 'e-reopen', source: 'reopen', target: 'done' },
      { id: 'e-false', source: 'is-resolved', target: 'skip', sourceHandle: 'false' },
    ],
  };
}

export function defaultWorkflowKey(triggerType) {
  return triggerType.replace('ticket.', 'ticket_').replace('.', '_');
}

export function buildDefaultWorkflowDefinition(triggerType, options = {}) {
  const scheduleMode = options.scheduleMode || 'standard';

  // "Reopen on requester reply" is an ACTION workflow (no email): if the
  // requester replies to a Resolved/Closed ticket, reopen it. Fully editable —
  // admins can add conditions, change the target status, or bolt on an email.
  // Since MEGA 11-14 (Part A) workflows are the only thing that reopens on a
  // reply, and this is the ready-made shape (metadata.shapeVersion 2).
  if (triggerType === 'ticket.reply_received') return buildReopenOnReplyDefinition({ scheduleMode });

  const template = scheduleMode === 'after_hours' && triggerType === 'ticket.created'
    ? defaultAfterHoursTemplate()
    : defaultTemplate(triggerType);
  const definition = {
    version: 1,
    metadata: {
      label: eventLabel(triggerType),
      generatedBy: 'ticket-pulse-default',
      scheduleMode,
      offHoursWorkflow: scheduleMode === 'after_hours',
    },
    nodes: [
      {
        id: 'trigger',
        type: 'trigger',
        position: { x: 0, y: 0 },
        // Scheduled triggers carry default slot config so a fresh workflow
        // validates before the admin tunes it.
        data: triggerType === 'schedule.time'
          ? { triggerType, frequency: 'daily', time: '08:30' }
          : { triggerType },
      },
      {
        id: 'skip-noise',
        type: 'condition',
        position: { x: 260, y: 0 },
        // QA 10-06 #2: the step is "Conditions"; noise is its own switch
        // (skipNoise, applied by the engine) instead of a hidden rule. An
        // empty condition list (every ticket passes) replaces `rule: true`
        // so the step never opens on code (14 Oct 2026).
        data: {
          label: 'Conditions',
          skipNoise: true,
          conditionGroup: { logic: 'all', conditions: [] },
        },
      },
      {
        id: 'recipients',
        type: 'recipient_resolver',
        position: { x: 520, y: 0 },
        data: {
          to: defaultRecipients(triggerType),
          cc: [],
          bcc: [],
          customEmails: [],
        },
      },
      {
        id: 'template',
        type: 'template_render',
        position: { x: 780, y: 0 },
        data: {
          ...template,
          contentSource: 'template_only',
          plainTextMode: 'auto',
          appendPublicStatusLink: false,
          appendRaiseUrgencyLink: false,
          appendAfterHoursSupportLink: false,
          appendFeedbackLink: false,
        },
      },
      {
        id: 'send',
        type: 'send_email',
        position: { x: 1040, y: 0 },
        data: {
          provider: 'sendgrid',
          notificationType: triggerType,
          appendPublicStatusLink: true,
          appendRaiseUrgencyLink: scheduleMode === 'standard' && triggerType === 'ticket.created',
          appendAfterHoursSupportLink: scheduleMode === 'after_hours' && triggerType === 'ticket.created',
          appendFeedbackLink: triggerType === 'ticket.resolved_closed',
          includeHeader: false,
          headerBlockId: null,
          includeFooter: true,
          footerBlockId: null,
        },
      },
      {
        id: 'stop-skipped',
        type: 'stop',
        position: { x: 520, y: 180 },
        data: {
          reason: 'Noise ticket skipped',
        },
      },
    ],
    edges: [
      { id: 'trigger-to-condition', source: 'trigger', target: 'skip-noise' },
      { id: 'condition-true-to-recipients', source: 'skip-noise', sourceHandle: 'true', target: 'recipients' },
      { id: 'condition-false-to-stop', source: 'skip-noise', sourceHandle: 'false', target: 'stop-skipped' },
      { id: 'recipients-to-template', source: 'recipients', target: 'template' },
      { id: 'template-to-send', source: 'template', target: 'send' },
    ],
  };
  if (triggerType === 'ticket.note_added') withSystemNoteGuard(definition);
  if (triggerType === 'ticket.fields_updated') withActorKindGuard(definition);
  if (triggerType === 'ticket.handed_over') withHandOverNotifyGuard(definition);
  return definition;
}

/**
 * "Handed over to another team" (DS hand-over, Nov 2026): the team row's
 * "tell the requester" switch rides the event as `notifyRequester`; the
 * seeded workflow's Conditions step continues only when it is on, so a row
 * with it off still fires the event (other workflows may want it) but sends
 * the requester nothing. A visible row, not engine logic.
 */
export const HAND_OVER_NOTIFY_GUARD_ROW = Object.freeze({ field: 'event.notifyRequester', operator: 'is_true' });
function withHandOverNotifyGuard(definition) {
  const conditions = definition.nodes.find((n) => n.id === 'skip-noise');
  if (!conditions?.data?.conditionGroup) return definition;
  conditions.data.label = 'Tell the requester?';
  conditions.data.conditionGroup.conditions.push({ ...HAND_OVER_NOTIFY_GUARD_ROW });
  const stop = definition.nodes.find((n) => n.id === 'stop-skipped');
  if (stop) stop.data = { reason: 'The team row says not to tell the requester (or the ticket is noise)' };
  return definition;
}

/**
 * "Ticket updated (fields)" (TU-6): the seeded default only reacts to
 * changes a HUMAN in Ticket Pulse or the public API made — a VISIBLE
 * `event.actorKind in [human, api]` condition sits between the noise guard
 * and the recipients, so workflow/system/FreshService-side writes are
 * excluded by a rule admins can see and edit, not by hidden engine logic.
 */
function withActorKindGuard(definition) {
  const skipNoise = definition.nodes.find((n) => n.id === 'skip-noise');
  const recipientsEdge = definition.edges.find((e) => e.id === 'condition-true-to-recipients');
  if (!skipNoise || !recipientsEdge) return definition;
  definition.nodes.splice(definition.nodes.indexOf(skipNoise) + 1, 0, {
    id: 'human-or-api',
    type: 'condition',
    position: { x: 390, y: 0 },
    data: {
      label: 'Changed by a person or the API?',
      conditionGroup: {
        logic: 'all',
        conditions: [{ field: 'event.actorKind', operator: 'in', value: ['human', 'api'] }],
      },
    },
  });
  recipientsEdge.target = 'human-or-api';
  definition.edges.push(
    { id: 'actor-kind-true-to-recipients', source: 'human-or-api', sourceHandle: 'true', target: 'recipients' },
    { id: 'actor-kind-false-to-stop', source: 'human-or-api', sourceHandle: 'false', target: 'stop-skipped' },
  );
  return definition;
}

/**
 * "Internal note added" (TU-3g): machine-written notes — the Power Apps /
 * API resubmission diff, for one — used to mail the assignee like a human
 * note. The seeded default now carries a VISIBLE `event.systemNote is false`
 * condition between the noise guard and the recipients, so admins can see
 * (and remove) the exclusion instead of wondering why nothing fired.
 */
function withSystemNoteGuard(definition) {
  const skipNoise = definition.nodes.find((n) => n.id === 'skip-noise');
  const recipientsEdge = definition.edges.find((e) => e.id === 'condition-true-to-recipients');
  if (!skipNoise || !recipientsEdge) return definition;
  definition.nodes.splice(definition.nodes.indexOf(skipNoise) + 1, 0, {
    id: 'skip-system-notes',
    type: 'condition',
    position: { x: 390, y: 0 },
    data: {
      label: 'Skip notes written by the system',
      conditionGroup: {
        logic: 'all',
        conditions: [{ field: 'event.systemNote', operator: 'is_false' }],
      },
    },
  });
  recipientsEdge.target = 'skip-system-notes';
  definition.edges.push(
    { id: 'system-note-true-to-recipients', source: 'skip-system-notes', sourceHandle: 'true', target: 'recipients' },
    { id: 'system-note-false-to-stop', source: 'skip-system-notes', sourceHandle: 'false', target: 'stop-skipped' },
  );
  return definition;
}

/** Sample `event.extra` for the fields_updated preview (mirrors ticketChangeRenderer output). */
export function sampleFieldsUpdatedExtra() {
  const changes = {
    priority: { from: 2, to: 3, label: 'Priority', fromLabel: 'Medium (2)', toLabel: 'High (3)' },
    dueBy: { from: '2026-06-01T17:00:00.000Z', to: '2026-05-30T17:00:00.000Z', label: 'Due by', fromLabel: '2026-06-01T17:00:00.000Z', toLabel: '2026-05-30T17:00:00.000Z' },
    'customFields.client_location': { from: 'Quebec', to: 'Montreal', label: 'Custom field: client_location', fromLabel: 'Quebec', toLabel: 'Montreal' },
  };
  const changesList = Object.entries(changes).map(([field, c]) => ({ field, ...c }));
  return {
    actorKind: 'human',
    actorName: 'Cora Coordinator',
    actorEmail: 'cora@example.com',
    source: 'app',
    changedFields: Object.keys(changes),
    changedCount: changesList.length,
    reopened: false,
    changes,
    changesList,
    changesTableHtml: `<table><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>${
      changesList.map((c) => `<tr><td><strong>${c.label}</strong></td><td>${c.fromLabel}</td><td>${c.toLabel}</td></tr>`).join('')}</tbody></table>`,
    changesText: changesList.map((c) => `${c.label}: ${c.fromLabel} → ${c.toLabel}`).join('\n'),
    auditRowId: 9001,
  };
}

export function sampleEventContext(triggerType = 'ticket.created') {
  return {
    event: {
      type: triggerType,
      source: 'preview',
      occurredAt: '2026-05-29T19:00:00.000Z',
      ...(triggerType === 'ticket.fields_updated' ? { extra: sampleFieldsUpdatedExtra() } : {}),
    },
    workspace: {
      id: 1,
      name: 'IT',
      timezone: 'America/Vancouver',
    },
    ticket: {
      id: 123,
      freshserviceTicketId: 456,
      displayRef: '#456',
      nativeNumber: null,
      origin: 'freshservice',
      ticketType: 'Incident',
      sourceLabel: 'Email',
      tags: [],
      dueBy: null,
      customFields: {},
      subject: 'Cannot access VPN',
      status: 'Open',
      priority: 2,
      priorityLabel: 'High',
      assessedPriority: 'High',
      toEmails: ['helpdesk@example.com'],
      ccEmails: ['manager@example.com'],
      replyCcEmails: ['teamlead@example.com'],
      fwdEmails: [],
      descriptionText: 'User cannot connect to VPN from home.',
      category: 'Access',
      subCategory: 'VPN',
      ticketCategory: 'IT',
      tpSkill: 'Network',
      tpSubskill: 'VPN',
      internalCategory: { name: 'Network' },
      internalSubcategory: { name: 'VPN' },
      isNoise: false,
      isParked: false,
      parkKind: null,
      resolvedByKind: null,
      autoHelp: { state: 'staged', expected: false, playbook: 'VPN basics', mode: 'approve', sentAt: null, outcome: null },
      sentiment: 'neutral',
      createdAt: '2026-05-29T18:30:00.000Z',
      assignedAt: '2026-05-29T18:42:00.000Z',
      resolvedAt: null,
      closedAt: null,
      freshserviceUpdatedAt: '2026-05-29T18:42:00.000Z',
      publicStatusUrl: 'https://ticketpulse.example/ticket-status/sample-token',
      raiseUrgencyUrl: 'https://ticketpulse.example/ticket-urgency/sample-token',
      selfEscalationUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
      afterHoursEscalationUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
      feedbackUrl: 'https://ticketpulse.example/feedback/sample-token',
      publicStatusExpiresAt: '2026-07-28T18:42:00.000Z',
      agentNotes: 'Agent Name (2026-05-29): Reset the VPN profile and confirmed the user can connect from home. Asked the user to report back if timeouts return.',
    },
    requester: {
      id: 40,
      name: 'Requester Name',
      email: 'requester@example.com',
      department: 'Vancouver',
      freshserviceDepartment: 'Vancouver',
      jobTitle: 'Project Manager',
      freshserviceJobTitle: 'Project Manager',
      entraDepartment: 'Operations',
      entraJobTitle: 'Project Manager',
      officeLocation: 'Vancouver',
      city: 'Vancouver',
      state: 'CA-BC',
      provinceState: 'CA-BC',
      stateName: 'British Columbia',
      country: 'Canada',
      countryCode: 'CA',
      locationSummary: 'Vancouver, British Columbia, Canada',
      locationSource: 'entra',
      timeZone: 'Pacific Time (US & Canada)',
      timeZoneIana: 'America/Vancouver',
      language: 'en',
      freshserviceLanguage: 'en',
      profileSyncedAt: '2026-05-29T18:30:00.000Z',
      onStraightTalkList: false,
    },
    // {{ conversation.greetingNames }} (DS hand-over relay): the sample
    // requester's greeting name; a preview never reads a real thread for it.
    conversation: {
      greetingNames: 'Requester',
    },
    assignedAgent: {
      id: 17,
      name: 'Agent Name',
      email: 'agent@example.com',
    },
    previousAgent: null,
    availability: {
      isBusinessHours: true,
      isAfterHours: false,
      isHoliday: false,
      holidayName: null,
      reason: 'Within business hours',
      timezone: 'America/Vancouver',
      checkedAt: '2026-05-29T19:00:00.000Z',
      nextBusinessTime: null,
      nextBusinessTimeLocal: null,
    },
    afterHoursSupport: {
      enabled: false,
      emergencySupportUrl: '',
      selfEscalationUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
      immediateSupportUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
      emergencySupportLabel: 'Request after-hours support',
      message: 'Our team is currently outside regular business hours. We will review your request when business hours resume.',
      activeContact: {
        name: 'After-hours Agent',
        phone: '+1 604 830 8980',
        rotationLabel: 'Manual after-hours contact',
        source: 'manual',
      },
    },
    publicStatusUrl: 'https://ticketpulse.example/ticket-status/sample-token',
    raiseUrgencyUrl: 'https://ticketpulse.example/ticket-urgency/sample-token',
    selfEscalationUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
    afterHoursEscalationUrl: 'https://ticketpulse.example/ticket-escalation/sample-token',
    feedbackUrl: 'https://ticketpulse.example/feedback/sample-token',
    state: {
      recipients: {
        to: ['requester@example.com'],
        cc: [],
        bcc: [],
      },
      llm: {
        email: {
          subject: 'Re: VPN access problem',
          html: '<p>We received your VPN request.</p>',
          text: 'We received your VPN request.',
          extra: {
            summary: 'VPN access issue',
          },
        },
      },
    },
  };
}

function formatVariable(path) {
  return `{{ ${path} }}`;
}

function variable(path, label, group, description, example = '') {
  // QA 11-02 #2: timestamps print readably, so the editor shows them that way.
  const isTime = isIsoTimestamp(example);
  return {
    path,
    token: formatVariable(path),
    label,
    group,
    description: isTime
      ? `${description} Prints as a readable time on the workspace clock; add | local_time: "America/Edmonton" for another zone, or | machine for the machine form (ISO 8601).`
      : description,
    example: isTime ? formatHumanTime(example, 'America/Vancouver') : example,
  };
}

export function notificationVariableCatalog(extraOutputFields = [], { customFieldDefinitions = [] } = {}) {
  const extras = (extraOutputFields || [])
    .map((field) => String(field || '').trim())
    .filter((field) => field && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field))
    .map((field) => variable(
      `state.llm.email.extra.${field}`,
      `LLM ${field}`,
      'LLM Output',
      `Optional custom field "${field}" returned by the LLM output schema.`,
      '',
    ));

  // Workspace custom fields (QA 08-06 #4): the /variables route passes the
  // workspace's definitions so `ticket.customFields.<key>` rows are pickable.
  const customFieldRows = (customFieldDefinitions || [])
    .filter((definition) => definition && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(definition.key || '')))
    .map((definition) => variable(
      `ticket.customFields.${definition.key}`,
      `Custom: ${definition.label || definition.key}`,
      'Custom fields',
      `Workspace custom field "${definition.label || definition.key}". Blank when the ticket has no value.`,
      '',
    ));

  return [
    // Primary origin-safe number (QA 08-06 #4): TP-born tickets have no
    // FreshService id, so templates should print displayRef, not the FS id.
    variable('ticket.displayRef', 'Ticket number', 'Ticket', 'Human-facing ticket number — "TP-1070" for Ticket Pulse-born tickets, "#225001" for FreshService tickets.', 'TP-1070'),
    variable('ticket.freshserviceTicketId', 'FreshService ticket number', 'Ticket', 'FreshService ticket number — blank for Ticket Pulse-born tickets (use Ticket number instead).', '225001'),
    variable('ticket.nativeNumber', 'Native ticket number', 'Ticket', 'Ticket Pulse native number (without the TP- prefix) — blank for FreshService-born tickets.', '1070'),
    variable('ticket.id', 'Internal ticket id', 'Ticket', 'Ticket Pulse internal database id (stable across both origins).', '4821'),
    variable('ticket.url', 'Ticket link (agents)', 'Ticket', 'Link to the ticket page in Ticket Pulse — for agents, webhooks and Teams posts. Requester-facing mail uses the public status link instead.', 'https://ticketpulse.bgcsi.com/tickets/4821'),
    variable('ticket.origin', 'Ticket origin', 'Ticket', 'Where the ticket was born: ticketpulse or freshservice.', 'ticketpulse'),
    variable('ticket.createdVia', 'Created via', 'Ticket', 'How the ticket came to exist: app, email, api, freshservice_sync, held_reply (resolved from the mailbox hold queue), agent_cc (agent reply-all with the mailbox in Cc) or forward.', 'email'),
    variable('ticket.subject', 'Subject', 'Ticket', 'Ticket subject line.', 'VPN access problem'),
    variable('ticket.mailSubject', 'E-mail subject (groups in Outlook)', 'Ticket', 'The subject every mail on this ticket shares, with the ticket number where Settings → Ticket Ops puts it. Use it as an e-mail subject so the mail groups with the replies in Outlook.', '[TP-1070] VPN access problem'),
    variable('ticket.descriptionText', 'Description', 'Ticket', 'Plain-text ticket description. In an HTML body it always shows as text; use {{ ticket.descriptionText | text_to_html }} to keep its line breaks.', 'User cannot connect to VPN from home.'),
    variable('ticket.status', 'Status', 'Ticket', 'Ticket status label.', 'Open'),
    variable('ticket.statusBase', 'Status base', 'Ticket', 'Canonical base (Open/Pending/Resolved/Closed) behind the status label — custom statuses map to one of the four.', 'Pending'),
    variable('ticket.priority', 'Priority ID', 'Ticket', 'FreshService priority numeric value.', '3'),
    variable('ticket.priorityLabel', 'Priority', 'Ticket', 'Human-readable priority.', 'High'),
    variable('ticket.assessedPriority', 'Assessed priority', 'Ticket', 'Ticket Pulse assessed priority where available.', 'Urgent'),
    variable('ticket.sentiment', 'Requester sentiment', 'Ticket', 'How the requester sounds in their own messages: positive, neutral or frustrated. On "Ticket arrived" and "Requester replied" it is read fresh from this message; blank when unknown.', 'neutral'),
    variable('ticket.toEmails', 'Original To emails', 'Ticket', 'Email addresses from the original FreshService To field.', 'helpdesk@example.com'),
    variable('ticket.ccEmails', 'Original CC emails', 'Ticket', 'Email addresses copied on the original FreshService request.', 'manager@example.com'),
    variable('ticket.replyCcEmails', 'Reply CC emails', 'Ticket', 'FreshService reply CC addresses associated with this ticket.', 'teamlead@example.com'),
    variable('ticket.fwdEmails', 'Forwarded emails', 'Ticket', 'FreshService forwarded email addresses associated with this ticket.', ''),
    variable('ticket.ticketType', 'Ticket type', 'Ticket', 'Per-workspace ticket type (Incident, Case, ...).', 'Incident'),
    variable('ticket.sourceLabel', 'Arrival channel', 'Ticket', 'How the request arrived (Email, Portal, Phone, API, Agent, ...).', 'Email'),
    variable('ticket.tags', 'Tags', 'Ticket', 'Ticket tag names (lowercased).', 'vpn, urgent-review'),
    variable('ticket.dueBy', 'Due by', 'Ticket', 'Resolution due timestamp (SLA or manually set), blank when none.', '2026-08-08T17:00:00.000Z'),
    // Parked + Auto-help (integration W3)
    variable('ticket.parkKind', 'Park kind', 'Ticket', 'Why the ticket is parked: until_date, waiting_on, eta, or auto_help (Auto-help is waiting on the requester). Blank when not parked.', 'auto_help'),
    variable('ticket.resolvedByKind', 'Resolved by (kind)', 'Ticket', 'Who resolved it: agent, workflow, api, auto_help … Blank while open.', 'auto_help'),
    variable('ticket.autoHelp.state', 'Auto-help state', 'Auto-help', 'off, pending, skipped, no_match, not_answerable, drafted (shadow), staged (waiting for an agent), sent, dismissed, withdrawn, superseded or failed.', 'staged'),
    variable('ticket.autoHelp.expected', 'Auto-help will answer by itself', 'Auto-help', 'True only when Auto-help is expected to SEND an answer without a person (auto mode — locked in this build, so false today).', 'false'),
    variable('ticket.autoHelp.playbook', 'Auto-help playbook', 'Auto-help', 'The playbook behind the latest Auto-help answer.', 'Software installs'),
    variable('ticket.autoHelp.mode', 'Auto-help mode', 'Auto-help', 'shadow, approve or auto for the latest run.', 'approve'),
    variable('ticket.autoHelp.sentAt', 'Auto-help answer sent at', 'Auto-help', 'When the Auto-help answer went out; blank when it has not.', '2026-09-26T16:05:00.000Z'),
    variable('ticket.autoHelp.outcome', 'Auto-help outcome', 'Auto-help', 'How the follow-up ended: resolved_silence, resolved_confirmed, help_requested, reopened, agent_took_over, no_reply_left_open, loop_stopped, withdrawn or superseded_by.', 'resolved_confirmed'),
    variable('event.extra.provisional', 'Intake settle is provisional', 'Intake', 'Ticket intake settled: true for the after-hours (night) verdict, false for the business-hours one.', 'false'),
    variable('event.extra.decision', 'Intake decision', 'Intake', 'Ticket intake settled: the pipeline decision (pending_review, auto_assigned, noise_dismissed, priority_only, …).', 'pending_review'),
    variable('event.extra.source', 'Intake settled by', 'Intake', 'Ticket intake settled: pipeline, or manual (a person / API / workflow set the category).', 'pipeline'),
    variable('ticket.category', 'Category', 'Ticket', 'FreshService category.', 'Access'),
    variable('ticket.subCategory', 'Subcategory', 'Ticket', 'FreshService subcategory.', 'VPN'),
    variable('ticket.ticketCategory', 'Ticket category', 'Ticket', 'Configured custom category field.', 'IT'),
    variable('ticket.tpSkill', 'Ticket Pulse skill', 'Ticket', 'Ticket Pulse skill field.', 'Network'),
    variable('ticket.tpSubskill', 'Ticket Pulse subskill', 'Ticket', 'Ticket Pulse subskill field.', 'VPN'),
    variable('ticket.internalCategory.name', 'Internal category', 'Ticket', 'Ticket Pulse internal taxonomy category.', 'Network'),
    variable('ticket.internalSubcategory.name', 'Internal subcategory', 'Ticket', 'Ticket Pulse internal taxonomy subcategory.', 'VPN'),
    variable('ticket.createdAt', 'Created at', 'Ticket', 'Ticket creation timestamp.', '2026-05-29T18:30:00.000Z'),
    variable('ticket.assignedAt', 'Assigned at', 'Ticket', 'Current assignment timestamp.', '2026-05-29T18:42:00.000Z'),
    variable('ticket.resolvedAt', 'Resolved at', 'Ticket', 'Ticket resolved timestamp.', ''),
    variable('ticket.closedAt', 'Closed at', 'Ticket', 'Ticket closed timestamp.', ''),
    variable('ticket.publicStatusUrl', 'Public status URL', 'Ticket', 'Requester-facing public ticket status link for this ticket.', 'https://ticketpulse.example/ticket-status/sample-token'),
    variable('ticket.raiseUrgencyUrl', 'Raise urgency URL', 'Ticket', 'Requester-facing business-hours link that raises this ticket to Urgent without paging the after-hours roster.', 'https://ticketpulse.example/ticket-urgency/sample-token'),
    variable('ticket.afterHoursEscalationUrl', 'After-hours immediate support URL', 'Ticket', 'Requester-facing after-hours immediate support link for this ticket.', 'https://ticketpulse.example/ticket-escalation/sample-token'),
    variable('ticket.publicStatusExpiresAt', 'Public status expiry', 'Ticket', 'Expiration timestamp for the public status link, or blank if it never expires.', '2026-07-28T18:42:00.000Z'),
    variable('ticket.feedbackUrl', 'Feedback URL', 'Ticket', 'Requester-facing satisfaction feedback link for this ticket.', 'https://ticketpulse.example/feedback/sample-token'),
    // The short forms ({{ publicStatusUrl }}, {{ raiseUrgencyUrl }}, {{ feedbackUrl }},
    // {{ afterHoursEscalationUrl }}) and the older selfEscalationUrl still render in
    // every template; they are left out of the picker so each link is listed once
    // (QA 10-19 #1: "why are there 2 raise urgency links?").
    variable('requester.name', 'Requester name', 'Requester', 'Requester display name.', 'Requester Name'),
    variable('requester.firstName', 'Requester first name', 'Requester', 'The first name from the requester\'s display name ("Sam" for "Sam Khadem" or "Khadem, Sam"). Blank when the name is missing.', 'Sam'),
    variable('requester.greetingName', 'Requester greeting name', 'Requester', 'For "Hi …,": the requester\'s real first name, or "there" when the display name is missing, an e-mail address or just the address\'s first part.', 'Sam'),
    // DS hand-over relay (Dec 2026): "Hi Alice and Priya," on a conversation several people wrote on.
    variable('conversation.greetingNames', 'Everyone who wrote on the conversation (first names)', 'Requester', 'For "Hi …,": the requester\'s first name, then everyone else who wrote on the ticket\'s e-mail conversation, in the order they first wrote ("Alice and Priya", "Alice, Priya and Bob"; "everyone" for five or more). Never our agents, our mailboxes, automated senders or the team the ticket was handed over to. People only copied are not named. Falls back to the requester greeting name ("there" when unknown).', 'Alice and Priya'),
    variable('requester.email', 'Requester email', 'Requester', 'Requester email address.', 'requester@example.com'),
    variable('requester.department', 'Requester FreshService department/location', 'Requester', 'FreshService requester department_names value. In this workspace it is often an office/location label.', 'Vancouver'),
    variable('requester.freshserviceDepartment', 'Requester FreshService department/location', 'Requester', 'Explicit alias for the FreshService requester department/location label.', 'Vancouver'),
    variable('requester.jobTitle', 'Requester job title', 'Requester', 'Best available requester job title: the Entra (directory) title first, then the FreshService value when Entra has none.', 'Project Manager'),
    variable('requester.freshserviceJobTitle', 'Requester FreshService job title', 'Requester', 'FreshService requester job title where synced.', 'Project Manager'),
    variable('requester.entraDepartment', 'Requester Entra department', 'Requester', 'Microsoft Entra department value when available.', 'Operations'),
    variable('requester.entraJobTitle', 'Requester Entra job title', 'Requester', 'Microsoft Entra job title value when available.', 'Project Manager'),
    variable('requester.officeLocation', 'Requester office location', 'Requester', 'Microsoft Entra officeLocation value, falling back to a safe FreshService location label when Entra is unavailable.', 'Vancouver'),
    variable('requester.city', 'Requester city', 'Requester', 'Microsoft Entra city value, or a conservative city parsed from FreshService requester department/location.', 'Vancouver'),
    variable('requester.state', 'Requester province/state code', 'Requester', 'Microsoft Entra state value such as CA-BC, CA-AB, or US-CO.', 'CA-BC'),
    variable('requester.provinceState', 'Requester province/state code', 'Requester', 'Alias for requester.state for prompts that prefer province/state wording.', 'CA-BC'),
    variable('requester.stateName', 'Requester province/state name', 'Requester', 'Friendly province/state name derived from the Entra state code when recognized.', 'British Columbia'),
    variable('requester.country', 'Requester country', 'Requester', 'Microsoft Entra country value when available.', 'Canada'),
    variable('requester.countryCode', 'Requester country code', 'Requester', 'Two-letter country code from Entra usageLocation or derived from country.', 'CA'),
    variable('requester.locationKey', 'Requester location', 'Requester', 'Normalized requester site key for workflow routing. Brisbane normalizes to AU-BRISBANE.', 'AU-BRISBANE'),
    variable('requester.regionKey', 'Requester region', 'Requester', 'Normalized requester region key for workflow routing. Brisbane normalizes to AU-BRISBANE.', 'AU-BRISBANE'),
    variable('requester.locationSummary', 'Requester location summary', 'Requester', 'Best short location string for LLM prompts and templates.', 'Vancouver, British Columbia, Canada'),
    variable('requester.locationSource', 'Requester location source', 'Requester', 'Source for location fields: entra or freshservice_department.', 'entra'),
    variable('requester.timeZone', 'Requester FreshService timezone', 'Requester', 'FreshService requester timezone display name. Kept as fallback; some values may be stale.', 'Pacific Time (US & Canada)'),
    variable('requester.timeZoneIana', 'Requester timezone', 'Requester', 'Best IANA timezone derived from Entra location first, then FreshService timezone fallback.', 'America/Vancouver'),
    variable('requester.language', 'Requester language', 'Requester', 'Best available requester language or preferred language.', 'en'),
    variable('requester.freshserviceLanguage', 'Requester FreshService language', 'Requester', 'FreshService requester language value.', 'en'),
    variable('requester.onStraightTalkList', 'On the Straight-Talk List', 'Requester', 'True when this person is on the workspace Straight-Talk List (Settings > Tone of voice) and always gets a plain, professional reply.', 'false'),
    variable('requester.profileSyncedAt', 'Requester profile synced at', 'Requester', 'Timestamp of the latest cached Entra profile lookup.', '2026-05-29T18:30:00.000Z'),
    variable('assignedAgent.name', 'Assigned agent name', 'Agent', 'Current assigned agent name.', 'Agent Name'),
    variable('assignedAgent.email', 'Assigned agent email', 'Agent', 'Current assigned agent email.', 'agent@example.com'),
    variable('previousAgent.name', 'Previous agent name', 'Agent', 'Previous agent name for reassignment events.', ''),
    variable('previousAgent.email', 'Previous agent email', 'Agent', 'Previous agent email for reassignment events.', ''),
    variable('ticket.agentNotes', 'Agent notes (private)', 'Agent', 'Recent private/internal agent notes from the ticket thread, newest last. Empty unless "Private notes" is enabled in LLM Context > Privacy & redaction. Have the LLM summarize these in requester-friendly language - never quote them verbatim.', 'Agent Name (2026-06-09): Replaced the faulty dock and confirmed VPN connects on the new profile.'),
    variable('workspace.name', 'Workspace name', 'Workspace', 'Current Ticket Pulse workspace name.', 'IT'),
    variable('workspace.timezone', 'Workspace timezone', 'Workspace', 'Workspace default timezone.', 'America/Vancouver'),
    variable('availability.isBusinessHours', 'Is business hours', 'Availability', 'True when the event occurred during workspace business hours.', 'true'),
    variable('availability.isAfterHours', 'Is after-hours', 'Availability', 'True when the event occurred outside workspace business hours.', 'false'),
    variable('availability.isHoliday', 'Is holiday', 'Availability', 'True when the event occurred on a configured workspace holiday.', 'false'),
    variable('availability.holidayName', 'Holiday name', 'Availability', 'Configured holiday name when the event date is a holiday.', 'Canada Day'),
    variable('availability.reason', 'Availability reason', 'Availability', 'Reason for the business-hours decision.', 'Outside business hours (09:00 - 17:00)'),
    variable('availability.nextBusinessTimeLocal', 'Next business time', 'Availability', 'Next workspace-local business-hours start time.', 'Mon, Jun 1, 9:00 AM'),
    variable('afterHoursSupport.immediateSupportUrl', 'Immediate support URL', 'After-hours Support', 'Ticket Pulse hosted immediate assistance link for requester-triggered after-hours escalation.', 'https://ticketpulse.example/ticket-escalation/sample-token'),
    variable('afterHoursSupport.selfEscalationUrl', 'Self-escalation URL', 'After-hours Support', 'Backward-compatible alias for the hosted immediate assistance link.', 'https://ticketpulse.example/ticket-escalation/sample-token'),
    variable('afterHoursSupport.emergencySupportUrl', 'Emergency support URL', 'After-hours Support', 'Workspace emergency after-hours support request link.', 'https://example.com/emergency-support'),
    variable('afterHoursSupport.emergencySupportLabel', 'Emergency support label', 'After-hours Support', 'Call-to-action label for the emergency support link.', 'Request after-hours support'),
    variable('afterHoursSupport.message', 'Off-hours message', 'After-hours Support', 'Workspace message used in off-hours notifications.', 'Our team is currently outside regular business hours.'),
    variable('afterHoursSupport.activeContact.name', 'Active contact name', 'After-hours Support', 'Current after-hours contact selected by the workspace policy.', 'After-hours Agent'),
    variable('afterHoursSupport.activeContact.phone', 'Active contact phone', 'After-hours Support', 'Verified phone number currently shown for immediate support emails.', '+1 604 830 8980'),
    variable('afterHoursSupport.activeContact.rotationLabel', 'Active contact rotation', 'After-hours Support', 'How the current after-hours contact was selected.', 'Manual after-hours contact'),
    variable('afterHoursSupport.activeContact.source', 'Active contact source', 'After-hours Support', 'manual, weekly_rotation, roster_fallback, legacy_fallback, or none.', 'manual'),
    variable('event.type', 'Event type', 'Event', 'Workflow trigger event type.', 'ticket.assigned'),
    variable('event.occurredAt', 'Event time', 'Event', 'Timestamp used for this workflow run.', '2026-05-29T18:42:00.000Z'),
    // QA 11-12 #2: "Requester replied" to an e-mail a workflow sent.
    variable('event.extra.replyToWorkflowEmail', 'Reply answers a workflow e-mail', 'Event', 'Requester replied: true when an e-mail a workflow sent is in the reply’s thread (answered directly or in a reply-all chain).', 'true'),
    variable('event.extra.replyToWorkflow', 'Workflow whose e-mail was answered', 'Event', 'Requester replied: the name of that workflow.', 'BST Completion Email'),
    variable('event.extra.sentBy', 'Reply sent by', 'Event', 'Requester replied: requester, cc (someone Cc\'d), workflow_recipient (someone a workflow e-mailed) or other.', 'requester'),
    variable('event.extra.replyVerdict', 'Reply reads as', 'Event', 'Requester replied: thanks, auto_reply, still_broken, new_request, question or reply. Only when a reply workflow reads it.', 'still_broken'),
    variable('event.extra.replyReopens24h', 'Reopened by replies in the last 24 hours', 'Event', 'Requester replied: how many times reply workflows reopened this ticket in the last day.', '1'),
    variable('ticket.closedMinutes', 'Time since the ticket closed (minutes)', 'Event', 'Requester replied: minutes since the ticket was resolved or closed; empty when it is open.', '2880'),
    // DS hand-over (Nov 2026).
    variable('event.teamLabel', 'Team it was handed over to', 'Hand-over', 'Handed over to another team: the team\'s name from Team forwards (also event.extra.teamLabel).', 'Example Solutions Team'),
    variable('event.extra.notifyRequester', 'Tell the requester', 'Hand-over', 'Handed over to another team: false when the team row says not to tell the requester.', 'true'),
    variable('ticket.handedOverTo', 'Handed over to', 'Ticket', 'The team the ticket was handed over to; empty when it was not handed over.', 'Example Solutions Team'),
    // "Ticket updated (fields)" payload (TU-6) — rendered by ticketChangeRenderer.
    variable('event.extra.actorName', 'Updated by (name)', 'Ticket update', 'Who made the field change — the agent, the API key name, "Notification workflow", or the FreshService actor.', 'Cora Coordinator'),
    variable('event.extra.actorKind', 'Updated by (kind)', 'Ticket update', 'human, api, system, workflow or freshservice.', 'human'),
    variable('event.extra.source', 'Update source', 'Ticket update', 'app, api:<key name>, api:resubmission, macro:<name>, workflow:<id> or freshservice_sync.', 'app'),
    variable('event.extra.changedFields', 'Changed fields', 'Ticket update', 'Field keys that changed (custom fields as customFields.<key>). Use {{ event.extra.changedFields | join: ", " }}.', 'priority, dueBy'),
    variable('event.extra.changedCount', 'Changed field count', 'Ticket update', 'Number of fields in this update (coalesced edits add up).', '2'),
    variable('event.extra.changesTableHtml', 'Changes table (HTML)', 'Ticket update', 'Ready-made Field / Before / After table for HTML bodies.', '<table>…</table>'),
    variable('event.extra.changesText', 'Changes (text)', 'Ticket update', 'One "Label: before → after" line per field for plain-text bodies.', 'Priority: Medium (2) → High (3)'),
    variable('event.extra.changesList', 'Changes (list)', 'Ticket update', 'Array of { field, label, fromLabel, toLabel } for Liquid loops.', ''),
    variable('event.extra.reopened', 'Reopened by this update', 'Ticket update', 'True when an API resubmission reopened a Resolved ticket.', 'false'),
    variable('state.recipients.to', 'To recipients', 'Recipients', 'Resolved To recipients.', 'requester@example.com'),
    variable('state.recipients.cc', 'Cc recipients', 'Recipients', 'Resolved Cc recipients.', ''),
    variable('state.recipients.bcc', 'Bcc recipients', 'Recipients', 'Resolved Bcc recipients.', ''),
    variable('state.llm.email.subject', 'LLM subject', 'LLM Output', 'Subject returned by the LLM step.', 'Re: VPN access problem'),
    variable('state.llm.email.html', 'LLM HTML', 'LLM Output', 'HTML body returned by the LLM step.', '<p>We received your VPN request.</p>'),
    variable('state.llm.email.text', 'LLM text', 'LLM Output', 'Plain-text body returned by the LLM step.', 'We received your VPN request.'),
    ...customFieldRows,
    ...extras,
  ];
}

export function defaultWorkflowMetadata(triggerType) {
  return defaultWorkflowMetadataForSpec({
    key: defaultWorkflowKey(triggerType),
    triggerType,
    scheduleMode: 'standard',
  });
}

export function defaultWorkflowMetadataForSpec(spec) {
  if (spec.key === 'ticket_reply_received_reopen') {
    return {
      key: spec.key,
      name: 'Reopen on requester reply',
      description: 'When a requester replies to a resolved or closed ticket, reopen it so the reply is not missed. Fully customizable — no email is sent by default.',
      triggerType: spec.triggerType,
      scheduleMode: spec.scheduleMode || 'standard',
    };
  }
  if (spec.triggerType === 'ticket.handed_over') {
    return {
      key: spec.key || defaultWorkflowKey(spec.triggerType),
      name: 'Handed over to another team',
      description: 'Tell the requester their request is now with the team it was handed over to, who will reply with their own reference. Seeded switched off; publish it where hand-over is used.',
      triggerType: spec.triggerType,
      scheduleMode: spec.scheduleMode || 'standard',
    };
  }
  if (spec.triggerType === 'ticket.reopened') {
    return {
      key: spec.key || defaultWorkflowKey(spec.triggerType),
      name: 'Ticket reopened',
      description: 'Tell the assigned agent when a ticket they own is reopened — by a requester reply, an agent, or the API. Seeded switched off; turn it on when you want the emails.',
      triggerType: spec.triggerType,
      scheduleMode: spec.scheduleMode || 'standard',
    };
  }
  const isAfterHours = spec.scheduleMode === 'after_hours';
  return {
    key: spec.key || defaultWorkflowKey(spec.triggerType),
    name: isAfterHours ? 'Ticket arrived after-hours / holiday' : eventLabel(spec.triggerType),
    description: isAfterHours
      ? 'Send the off-hours/holiday acknowledgement with emergency support instructions.'
      : `Send an email notification when ${eventLabel(spec.triggerType).toLowerCase()}.`,
    triggerType: spec.triggerType,
    scheduleMode: spec.scheduleMode || 'standard',
  };
}
