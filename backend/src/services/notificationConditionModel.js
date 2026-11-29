/**
 * Structured condition model for notification workflows.
 *
 * The universal primitive every working rule builder uses (Zendesk, Jira,
 * Make, n8n): a `{ field, operator, value }` row, grouped under an ALL/ANY
 * selector, nestable exactly ONE level (a group of groups) with hard caps so
 * rules stay legible. Groups are stored declaratively on the condition node
 * (`node.data.conditionGroup`) and compiled to json-logic at evaluation time,
 * so the engine's existing evaluator is reused unchanged and saved
 * definitions never contain stale compiled output.
 *
 * Shape:
 *   { logic: 'all' | 'any', conditions: [ Row | Group ] }
 *   Row: { field: '<catalog key>', operator: '<op>', value?: any }
 */

import { BUILTIN_CHANGE_FIELDS, EVENT_ACTOR_KINDS } from './ticketChangeRenderer.js';
import { OPERATOR_WORDS, REPLY_VERDICT_OPTIONS, SENT_BY_OPTIONS } from './conditionRuleShared.js';

const MAX_TOTAL_ROWS = 20;
const MAX_DEPTH = 2; // root group + one nested level

/**
 * Field catalog — what a workflow author can match on. `path` is the
 * json-logic var path inside the engine's evaluation scope; `type` picks the
 * operator set + the value input the builder UI renders.
 */
export const CONDITION_FIELDS = Object.freeze({
  // Ticket status is per-workspace since Phase 8a (statusService registry).
  // `options` stays the canonical 4 as a static fallback; `dynamicOptions`
  // is the 8c hook point — the builder UI should fetch the workspace's
  // statuses (GET /api/ticket-statuses) and use them instead of `options`.
  // Values are NOT validated against `options` (validateConditionGroup is
  // value-lenient), so custom statuses already evaluate correctly today.
  'ticket.status': { label: 'Ticket status', type: 'enum', path: 'ticket.status', options: ['Open', 'Pending', 'Resolved', 'Closed'], dynamicOptions: 'ticket-statuses' },
  // Derived base (Phase 8c): every status label maps to one of the 4 canonical
  // bases via the workspace registry, so "any open-base status" is matchable
  // without enumerating custom labels. Populated on the event context by
  // ticketLifecycleNotificationService / the engine's statusBase enrichment.
  'ticket.statusBase': { label: 'Ticket status base', type: 'enum', path: 'ticket.statusBase', options: ['Open', 'Pending', 'Resolved', 'Closed'] },
  'ticket.priorityLabel': { label: 'Priority', type: 'enum', path: 'ticket.priorityLabel', options: ['Low', 'Medium', 'High', 'Urgent'] },
  'ticket.origin': { label: 'Ticket origin', type: 'enum', path: 'ticket.origin', options: ['ticketpulse', 'freshservice'] },
  // How the ticket came to exist (Phase RL, RL-6): app form, inbound email,
  // public API, FreshService sync-in, a hold-queue "Create ticket", an
  // agent's reply-all with the mailbox in Cc, or a forwarded email. Lets a
  // "Ticket arrived" ack skip FS sync-ins and hold-queue resolutions.
  'ticket.createdVia': { label: 'Created via', type: 'enum', path: 'ticket.createdVia', options: ['app', 'email', 'api', 'freshservice_sync', 'held_reply', 'agent_cc', 'forward'] },
  // Arrival channel (QA 07-07 #1) — how the ticket reached the helpdesk.
  'ticket.sourceLabel': { label: 'Ticket source', type: 'enum', path: 'ticket.sourceLabel', options: ['Email', 'Portal', 'Phone', 'Chat', 'API', 'Webhook', 'Agent'] },
  // QA 11-24 item 11: the connected mailbox the ticket came in through (its
  // address, lower-case), read on demand by the engine (intakeMailboxService).
  // Empty for a ticket that did not come by e-mail: "is X" fails, "is not X" passes.
  // The builder offers this workspace's mailbox connections as a pick-list.
  'ticket.intakeMailbox': { label: 'Intake mailbox', type: 'enum', path: 'ticket.intakeMailbox', options: [], dynamicOptions: 'mailboxes' },
  // Ticket type — per-workspace vocabulary (registry-driven), so the builder
  // treats it as free text; the UI offers the workspace's types as hints.
  'ticket.ticketType': { label: 'Ticket type', type: 'string', path: 'ticket.ticketType' },
  'ticket.subject': { label: 'Subject', type: 'string', path: 'ticket.subject' },
  'ticket.descriptionText': { label: 'Description', type: 'string', path: 'ticket.descriptionText' },
  'ticket.category': { label: 'Category (FS)', type: 'string', path: 'ticket.category' },
  'ticket.internalCategory': { label: 'Category', type: 'string', path: 'ticket.internalCategory.name', dynamicOptions: 'categories' },
  'ticket.internalSubcategory': { label: 'Subcategory', type: 'string', path: 'ticket.internalSubcategory.name', dynamicOptions: 'subcategories' },
  'ticket.tags': { label: 'Tags', type: 'list', path: 'ticket.tags', dynamicOptions: 'tags' },
  'ticket.impact': { label: 'Impact (1-3)', type: 'number', path: 'ticket.impact' },
  'ticket.urgency': { label: 'Urgency (1-3)', type: 'number', path: 'ticket.urgency' },
  // Requester sentiment (gap plan 2 P5.1) — the requester's state, team-safe.
  'ticket.sentiment': { label: 'Requester sentiment', type: 'enum', path: 'ticket.sentiment', options: ['positive', 'neutral', 'frustrated'] },
  'ticket.isNoise': { label: 'Is noise/spam', type: 'boolean', path: 'ticket.isNoise' },
  // 16 Nov 2026: a close made by grouping (or anyone) as a duplicate / merge.
  // Worked out on demand by the engine (withDuplicateFlag), like the reply clocks.
  'ticket.isDuplicate': { label: 'Closed as a duplicate or merged', type: 'boolean', path: 'ticket.isDuplicate' },
  // DS hand-over (Nov 2026): the team the ticket was handed over to (empty
  // when it was not), so a workflow can leave handed-over tickets alone.
  'ticket.handedOverTo': { label: 'Handed over to', type: 'string', path: 'ticket.handedOverTo' },
  // Parked (plans/PARKED_BUILD_PLAN.md)
  'ticket.isParked': { label: 'Is parked', type: 'boolean', path: 'ticket.isParked' },
  'ticket.parkKind': { label: 'Park kind', type: 'enum', path: 'ticket.parkKind', options: ['until_date', 'waiting_on', 'eta', 'auto_help'] },
  // Auto-help integration W3 (plans/AUTO_HELP_INTEGRATION_PLAN.md D). The
  // engine looks ticket.autoHelp up only for workflows that name it.
  'ticket.resolvedByKind': { label: 'Resolved by (kind)', type: 'enum', path: 'ticket.resolvedByKind', options: ['agent', 'workflow', 'api', 'automation', 'auto_help', 'handover'] },
  'ticket.autoHelp.state': { label: 'Auto-help state', type: 'enum', path: 'ticket.autoHelp.state', options: ['off', 'pending', 'skipped', 'no_match', 'not_answerable', 'drafted', 'staged', 'sent', 'dismissed', 'withdrawn', 'superseded', 'failed'] },
  'ticket.autoHelp.expected': { label: 'Auto-help will answer by itself', type: 'boolean', path: 'ticket.autoHelp.expected' },
  'ticket.autoHelp.mode': { label: 'Auto-help mode', type: 'enum', path: 'ticket.autoHelp.mode', options: ['shadow', 'approve', 'auto'] },
  'ticket.autoHelp.playbook': { label: 'Auto-help playbook', type: 'string', path: 'ticket.autoHelp.playbook' },
  'ticket.autoHelp.outcome': { label: 'Auto-help outcome', type: 'enum', path: 'ticket.autoHelp.outcome', options: ['resolved_silence', 'resolved_confirmed', 'help_requested', 'reopened', 'agent_took_over', 'no_reply_left_open', 'loop_stopped', 'withdrawn', 'superseded_by'] },
  'ticket.ageMinutes': { label: 'Ticket age', type: 'duration', path: 'ticket.ageMinutes' },
  'ticket.dueInMinutes': { label: 'Time until due', type: 'duration', path: 'ticket.dueInMinutes' },
  'ticket.frDueInMinutes': { label: 'Time until first-response due', type: 'duration', path: 'ticket.frDueInMinutes' },
  // QA 09-18 #5: reply clocks, read from the conversation when a condition
  // asks for them (the requester's original request counts as their first word).
  'ticket.lastRequesterReplyMinutes': { label: 'Time since the requester last wrote', type: 'duration', path: 'ticket.lastRequesterReplyMinutes' },
  'ticket.lastAgentReplyMinutes': { label: 'Time since an agent last replied', type: 'duration', path: 'ticket.lastAgentReplyMinutes' },
  // One reopen path (MEGA 11-14, A2): minutes since the ticket closed (close
  // time, else resolve time, else its last activity). Empty unless the ticket
  // is Resolved or Closed. Set on "Requester replied" (replyFacts.js).
  'ticket.closedMinutes': { label: 'Time since the ticket closed', type: 'duration', path: 'ticket.closedMinutes', triggers: ['ticket.reply_received'] },
  'assignedAgent.email': { label: 'Assigned agent email', type: 'string', path: 'assignedAgent.email', dynamicOptions: 'agent-emails' },
  'assignedAgent.name': { label: 'Assigned agent name', type: 'string', path: 'assignedAgent.name', dynamicOptions: 'agent-names' },
  'requester.email': { label: 'Requester email', type: 'string', path: 'requester.email' },
  'requester.department': { label: 'Requester department', type: 'string', path: 'requester.department' },
  'requester.officeLocation': { label: 'Requester office', type: 'string', path: 'requester.officeLocation' },
  'requester.city': { label: 'Requester city', type: 'string', path: 'requester.city' },
  // Tone of voice (QA 09-25 #5): the workspace Straight-Talk List.
  'requester.onStraightTalkList': { label: 'Requester is on the Straight-Talk List', type: 'boolean', path: 'requester.onStraightTalkList' },
  'event.statusFrom': { label: 'Status changed from', type: 'string', path: 'event.extra.from' },
  'event.statusTo': { label: 'Status changed to', type: 'string', path: 'event.extra.to' },
  // Event provenance flags (MEGA 09-01). Absent = false ("is false" passes),
  // so workflows built before these fields keep evaluating unchanged.
  //  - systemNote: the note_added entry was machine-written (API resubmission diff …)
  //  - senderIsAgent / isSurveyResponse: reply_received provenance from the FS
  //    conversation sync — the emitter already filters both out, the fields
  //    make the seeded reopen workflow's guard VISIBLE to admins.
  'event.systemNote': { label: 'Note was written by the system', type: 'boolean', path: 'event.extra.systemNote' },
  // "Ticket updated (fields)" payload (MEGA 09-01 Phase TU, TU-7). Options
  // for changedFields = built-in field keys + this workspace's custom-field
  // keys as `customFields.<key>` (the /condition-fields route resolves
  // `dynamicOptions: 'changed-fields'` the way it does ticket statuses).
  'event.changedFields': { label: 'Changed fields', type: 'list', path: 'event.extra.changedFields', options: [...BUILTIN_CHANGE_FIELDS], dynamicOptions: 'changed-fields' },
  'event.actorKind': { label: 'Updated by (kind)', type: 'enum', path: 'event.extra.actorKind', options: [...EVENT_ACTOR_KINDS] },
  'event.source': { label: 'Update source', type: 'string', path: 'event.extra.source' },
  'event.changedCount': { label: 'Changed field count', type: 'number', path: 'event.extra.changedCount' },
  'event.reopened': { label: 'Reopened by this update', type: 'boolean', path: 'event.extra.reopened' },
  'event.senderIsAgent': { label: 'Reply sender is an agent', type: 'boolean', path: 'event.extra.senderIsAgent' },
  'event.isSurveyResponse': { label: 'Reply is a survey response', type: 'boolean', path: 'event.extra.isSurveyResponse' },
  // "Ticket intake settled" payload (Auto-help integration W1).
  'event.intakeProvisional': { label: 'Intake verdict is provisional (night run)', type: 'boolean', path: 'event.extra.provisional' },
  'event.intakeDecision': { label: 'Intake decision', type: 'enum', path: 'event.extra.decision', options: ['pending_review', 'auto_assigned', 'classified_only', 'priority_only', 'noise_dismissed'] },
  'event.intakeNonActionable': { label: 'Intake judged not actionable', type: 'boolean', path: 'event.extra.nonActionable' },
  'event.intakeSource': { label: 'Intake settled by', type: 'enum', path: 'event.extra.source', options: ['pipeline', 'manual'] },
  // "Ticket ready" payload (30 Sep 2026).
  'event.readyReason': { label: 'Ticket ready because', type: 'enum', path: 'event.extra.readyReason', options: ['auto_help_answering', 'auto_help_done', 'auto_help_off', 'timeout'] },
  'event.autoHelpAnswered': { label: 'Auto-help answered the requester', type: 'boolean', path: 'event.extra.autoHelpAnswered' },
  // Reopen-on-reply guard (W3): how a reply after an Auto-help close read.
  'event.autoHelpReplyVerdict': { label: 'Reply after an Auto-help close reads as', type: 'enum', path: 'event.extra.autoHelpReplyVerdict', options: ['confirmed', 'help', 'auto_reply'] },
  // One reopen path (MEGA 11-14, A2/A3): facts about a reply, worked out once
  // per reply in emitTicketEvent (replyFacts.js) — the reading only when an
  // enabled reply workflow uses it or has the thank-you switch on.
  'event.replyVerdict': {
    label: 'Reply reads as', type: 'enum', path: 'event.extra.replyVerdict', triggers: ['ticket.reply_received'],
    options: REPLY_VERDICT_OPTIONS.map((o) => o.value),
    optionLabels: Object.fromEntries(REPLY_VERDICT_OPTIONS.map((o) => [o.value, o.label])),
  },
  'event.sentBy': {
    label: 'Reply sent by', type: 'enum', path: 'event.extra.sentBy', triggers: ['ticket.reply_received'],
    options: SENT_BY_OPTIONS.map((o) => o.value),
    optionLabels: Object.fromEntries(SENT_BY_OPTIONS.map((o) => [o.value, o.label])),
  },
  'event.replyReopens24h': { label: 'Reopened by replies in the last 24 hours', type: 'number', path: 'event.extra.replyReopens24h', triggers: ['ticket.reply_received'] },
  // QA 11-12 #2: "Requester replied" to an e-mail a workflow sent (anywhere in
  // the reply's thread). Absent = false, so older workflows read unchanged.
  'event.replyToWorkflowEmail': { label: 'Reply answers a workflow e-mail', type: 'boolean', path: 'event.extra.replyToWorkflowEmail', triggers: ['ticket.reply_received'] },
  'event.replyToWorkflow': { label: 'Workflow whose e-mail was answered', type: 'string', path: 'event.extra.replyToWorkflow' },
  // "Handed over to another team": the team row's "tell the requester" switch.
  'event.notifyRequester': { label: 'Tell the requester (hand-over)', type: 'boolean', path: 'event.extra.notifyRequester', triggers: ['ticket.handed_over'] },
  'availability.isBusinessHours': { label: 'During business hours', type: 'boolean', path: 'availability.isBusinessHours' },
  'availability.isAfterHours': { label: 'After hours', type: 'boolean', path: 'availability.isAfterHours' },
  'availability.isHoliday': { label: 'On a holiday', type: 'boolean', path: 'availability.isHoliday' },
  'workspace.name': { label: 'Workspace', type: 'string', path: 'workspace.name' },
});

// Free-text fields that also carry `dynamicOptions` (categories, subcategories,
// tags, agent names / e-mails): the /condition-fields route serves this
// workspace's real values as `options` so the builder can offer a tick list.
// They stay type 'string' / 'list', so any typed value still evaluates.

/** Operators per field type. `value: false` = operator takes no value input. */
export const CONDITION_OPERATORS = Object.freeze({
  string: ['is', 'is_not', 'contains', 'not_contains', 'in', 'not_in', 'is_empty', 'is_not_empty', 'matches_regex'],
  enum: ['is', 'is_not', 'in', 'not_in', 'is_empty', 'is_not_empty'],
  boolean: ['is_true', 'is_false'],
  duration: ['gt', 'lt', 'gte', 'lte'],
  number: ['is', 'is_not', 'gt', 'lt', 'gte', 'lte'],
  // Date-typed custom fields (FR 08-05 Phase 1b): point-in-time comparisons.
  date: ['before', 'after', 'is_empty', 'is_not_empty'],
  // Array-valued fields (e.g. ticket.tags): membership tests over the list.
  list: ['has_any', 'has_all', 'has_none', 'is_empty', 'is_not_empty'],
});

export const VALUELESS_OPERATORS = new Set(['is_empty', 'is_not_empty', 'is_true', 'is_false']);

/**
 * CustomFieldDefinition.type → condition field type (FR 08-05 Phase 1b).
 * Unknown/absent definitions fall back to 'string' so pre-typed workflows and
 * orphaned keys keep evaluating exactly as before.
 */
export const CUSTOM_FIELD_CONDITION_TYPES = Object.freeze({
  text: 'string',
  number: 'number',
  boolean: 'boolean',
  date: 'date',
  select: 'enum',
});

/**
 * Coercion ops for typed custom-field conditions. Custom-field values arrive
 * from arbitrary API senders, so BOTH sides of a comparison must be coerced
 * consistently ("1500" > 1000, ISO strings vs date pickers). Missing or
 * unparseable values coerce to NaN, which no comparison matches — a typed
 * condition on an absent field fails closed instead of accidentally matching.
 * Registered on the engine's json-logic instance (tests mirror via this same
 * export so compile→evaluate parity lives in one module).
 */
export function registerCustomFieldConditionOps(jsonLogicInstance) {
  jsonLogicInstance.add_operation('cf_number', (v) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  });
  jsonLogicInstance.add_operation('cf_epoch', (v) => {
    if (v === null || v === undefined || v === '') return NaN;
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    const t = Date.parse(String(v));
    return Number.isNaN(t) ? NaN : t;
  });
  // Mirrors customFieldService.coerceValue's boolean coercion.
  jsonLogicInstance.add_operation('cf_bool', (v) => v === true || String(v).toLowerCase() === 'true');
}

/**
 * Every custom json-logic operation a compiled condition group can use
 * (regex_match, list_has_any / list_has_all, the cf_* coercions). The engine
 * and the rule-conversion script register them on their json-logic instance
 * through this one function, so both evaluate a rule the same way.
 */
export function registerWorkflowConditionOps(jsonLogicInstance) {
  // json-logic has no regex support. Bad patterns fail closed.
  jsonLogicInstance.add_operation('regex_match', (value, pattern) => {
    try {
      return new RegExp(String(pattern), 'i').test(String(value ?? ''));
    } catch {
      return false;
    }
  });
  // List membership for array fields (ticket.tags), case-insensitive.
  const asLowerList = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]).map((x) => String(x).toLowerCase());
  jsonLogicInstance.add_operation('list_has_any', (haystack, wanted) => {
    const have = new Set(asLowerList(haystack));
    return asLowerList(wanted).some((w) => have.has(w));
  });
  jsonLogicInstance.add_operation('list_has_all', (haystack, wanted) => {
    const have = new Set(asLowerList(haystack));
    const want = asLowerList(wanted);
    return want.length > 0 && want.every((w) => have.has(w));
  });
  registerCustomFieldConditionOps(jsonLogicInstance);
}

function isGroup(entry) {
  return entry && typeof entry === 'object' && Array.isArray(entry.conditions);
}

/** Does any row in the group target a `custom:<key>` field? (Cheap pre-check
 * so callers only load custom-field definitions when they matter.) */
export function groupReferencesCustomFields(group) {
  if (!isGroup(group)) return false;
  return group.conditions.some((entry) => (
    isGroup(entry)
      ? groupReferencesCustomFields(entry)
      : String(entry?.field || '').startsWith('custom:')
  ));
}

function fieldSpec(fieldKey, customFieldTypes = null) {
  const key = String(fieldKey || '');
  // Dynamic user-defined ticket fields: `custom:<key>` resolves to the value
  // stored in Ticket.customFields. When the caller supplies the workspace's
  // definition types ({ key: 'number' | 'date' | … }), the field is TYPED —
  // numeric/date/boolean operators become available and evaluation coerces
  // both sides. Without types (or for unknown keys) it stays a string field.
  const customMatch = key.match(/^custom:([a-z][a-z0-9_]{1,59})$/);
  if (customMatch) {
    const defType = customFieldTypes ? customFieldTypes[customMatch[1]] : null;
    const type = CUSTOM_FIELD_CONDITION_TYPES[defType]
      || (CONDITION_OPERATORS[defType] ? defType : 'string');
    return { label: `Custom: ${customMatch[1]}`, type, path: `ticket.customFields.${customMatch[1]}`, custom: true };
  }
  return CONDITION_FIELDS[key] || null;
}

/** Typed compile for custom-field rows — returns null when the operator isn't
 * one this type coerces, letting the generic (string-semantics) switch run. */
function compileTypedCustomRow(spec, v, row) {
  const value = row.value;
  if (spec.type === 'number') {
    const n = { cf_number: [v] };
    switch (row.operator) {
    case 'is': return { '==': [n, Number(value)] };
    case 'is_not': return { '!=': [n, Number(value)] };
    case 'gt': return { '>': [n, Number(value)] };
    case 'lt': return { '<': [n, Number(value)] };
    case 'gte': return { '>=': [n, Number(value)] };
    case 'lte': return { '<=': [n, Number(value)] };
    default: return null;
    }
  }
  if (spec.type === 'date') {
    const t = { cf_epoch: [v] };
    const target = Date.parse(String(value ?? ''));
    switch (row.operator) {
    case 'before': return { '<': [t, target] };
    case 'after': return { '>': [t, target] };
    default: return null;
    }
  }
  if (spec.type === 'boolean') {
    switch (row.operator) {
    case 'is_true': return { '==': [{ cf_bool: [v] }, true] };
    case 'is_false': return { '==': [{ cf_bool: [v] }, false] };
    default: return null;
    }
  }
  return null;
}

function compileRow(row, customFieldTypes = null) {
  const spec = fieldSpec(row.field, customFieldTypes);
  if (!spec) throw new Error(`Unknown condition field: ${row.field}`);
  const v = { var: spec.path };
  if (spec.custom) {
    const typed = compileTypedCustomRow(spec, v, row);
    if (typed) return typed;
  }
  const value = row.value;
  switch (row.operator) {
  case 'is': return { '==': [v, value] };
  case 'is_not': return { '!=': [v, value] };
    // json-logic `in` doubles as substring test when the haystack is a string.
  case 'contains': return { in: [value, v] };
  case 'not_contains': return { '!': { in: [value, v] } };
  case 'in': return { in: [v, Array.isArray(value) ? value : [value]] };
  case 'not_in': return { '!': { in: [v, Array.isArray(value) ? value : [value]] } };
  case 'is_empty': return { '!': v };
  case 'is_not_empty': return { '!!': v };
  case 'is_true': return { '==': [v, true] };
  case 'is_false': return { '!=': [v, true] };
  case 'gt': return { '>': [v, Number(value)] };
  case 'lt': return { '<': [v, Number(value)] };
  case 'gte': return { '>=': [v, Number(value)] };
  case 'lte': return { '<=': [v, Number(value)] };
    // Custom op registered by the engine (json-logic has no regex built-in).
  case 'matches_regex': return { regex_match: [v, String(value ?? '')] };
    // List membership (custom engine ops; values compared case-insensitively).
  case 'has_any': return { list_has_any: [v, Array.isArray(value) ? value : [value]] };
  case 'has_all': return { list_has_all: [v, Array.isArray(value) ? value : [value]] };
  case 'has_none': return { '!': { list_has_any: [v, Array.isArray(value) ? value : [value]] } };
  default: throw new Error(`Unknown condition operator: ${row.operator}`);
  }
}

function compileGroup(group, depth, customFieldTypes) {
  if (depth > MAX_DEPTH) throw new Error(`Condition groups can nest at most ${MAX_DEPTH - 1} level`);
  const parts = (group.conditions || []).map((entry) => (
    isGroup(entry) ? compileGroup(entry, depth + 1, customFieldTypes) : compileRow(entry, customFieldTypes)
  ));
  if (parts.length === 0) return true; // empty group matches everything
  if (parts.length === 1) return parts[0];
  return group.logic === 'any' ? { or: parts } : { and: parts };
}

/**
 * Compile a stored condition group into a json-logic rule. Throws on invalid
 * input. `options.customFieldTypes` ({ key → CustomFieldDefinition.type })
 * types `custom:<key>` rows so their comparisons coerce (FR 08-05 Phase 1b).
 */
export function compileConditionGroup(group, { customFieldTypes = null } = {}) {
  if (!isGroup(group)) throw new Error('Condition group must have a conditions array');
  return compileGroup(group, 1, customFieldTypes);
}

// Operator words are shared with the builder's step sentences
// (conditionRuleShared.js, mirrored in the frontend).
export { OPERATOR_WORDS };

function valueAtPath(scope, path) {
  return String(path || '').split('.').reduce((acc, key) => (acc === null || acc === undefined ? undefined : acc[key]), scope);
}

function shortValue(value) {
  if (value === undefined || value === null || value === '') return 'empty';
  if (Array.isArray(value)) return value.length ? value.map((v) => String(v)).join(', ').slice(0, 80) : 'empty';
  if (typeof value === 'object') return JSON.stringify(value).slice(0, 80);
  const text = String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * Say what a condition group checked and what the ticket actually had
 * (QA 10-05 #5: a run that stopped at a condition only said "false", and the
 * Stop step's fixed note — "Noise ticket skipped" — was read as the cause).
 * `apply` is the engine's jsonLogic.apply (it carries the custom operators).
 * Returns { logic, passed, clauses: [{ label, operator, expected, actual, passed, text }] };
 * a nested group is one clause with its own `clauses`. Never throws.
 */
export function explainConditionGroup(group, scope, { customFieldTypes = null, apply } = {}) {
  const walk = (g, depth) => {
    const clauses = (g?.conditions || []).map((entry) => {
      if (isGroup(entry)) {
        const inner = walk(entry, depth + 1);
        return { label: entry.logic === 'any' ? 'Any of' : 'All of', passed: inner.passed, clauses: inner.clauses, text: `${entry.logic === 'any' ? 'any of' : 'all of'}: ${inner.clauses.map((c) => c.text).join('; ')}` };
      }
      try {
        const spec = fieldSpec(entry.field, customFieldTypes);
        const rule = compileRow(entry, customFieldTypes);
        const passed = Boolean(apply(rule, scope));
        const actual = shortValue(valueAtPath(scope, spec.path));
        const word = OPERATOR_WORDS[entry.operator] || entry.operator;
        const expected = VALUELESS_OPERATORS.has(entry.operator) ? null : shortValue(entry.value);
        const text = `${spec.label} ${word}${expected === null ? '' : ` ${expected}`} (this ticket: ${actual})`;
        return { field: entry.field, label: spec.label, operator: entry.operator, expected, actual, passed, text };
      } catch (error) {
        return { field: entry?.field || null, label: String(entry?.field || 'condition'), operator: entry?.operator || null, expected: null, actual: null, passed: false, text: `could not be checked (${error.message})` };
      }
    });
    const passed = clauses.length === 0 ? true : g.logic === 'any' ? clauses.some((c) => c.passed) : clauses.every((c) => c.passed);
    return { logic: g.logic === 'any' ? 'any' : 'all', passed, clauses };
  };
  try {
    return walk(group, 1);
  } catch {
    return { logic: 'all', passed: false, clauses: [] };
  }
}

/** Every `{ var: 'a.b' }` path a raw json-logic rule reads. */
export function ruleVarPaths(rule, out = new Set()) {
  if (Array.isArray(rule)) rule.forEach((r) => ruleVarPaths(r, out));
  else if (rule && typeof rule === 'object') {
    for (const [op, arg] of Object.entries(rule)) {
      if (op === 'var') out.add(String(Array.isArray(arg) ? arg[0] : arg));
      else ruleVarPaths(arg, out);
    }
  }
  return [...out];
}

/**
 * Validate a condition group for save-time feedback. Returns a string[] of
 * problems (empty = valid). Lenient about value shapes — the compiler coerces.
 */
export function validateConditionGroup(group, { customFieldTypes = null } = {}) {
  const errors = [];
  let rowCount = 0;

  const walk = (entry, depth, path) => {
    if (isGroup(entry)) {
      if (depth > MAX_DEPTH) {
        errors.push(`${path}: groups can nest at most ${MAX_DEPTH - 1} level deep`);
        return;
      }
      if (!['all', 'any'].includes(entry.logic)) {
        errors.push(`${path}: group logic must be "all" or "any"`);
      }
      entry.conditions.forEach((child, i) => walk(child, depth + 1, `${path}.${i}`));
      return;
    }
    rowCount += 1;
    const spec = fieldSpec(entry?.field, customFieldTypes);
    if (!spec) {
      errors.push(`${path}: unknown field "${entry?.field}"`);
      return;
    }
    const allowed = CONDITION_OPERATORS[spec.type] || [];
    if (!allowed.includes(entry.operator)) {
      errors.push(`${path}: operator "${entry.operator}" is not valid for ${spec.type} field "${entry.field}"`);
    }
    if (!VALUELESS_OPERATORS.has(entry.operator)
      && (entry.value === undefined || entry.value === null || entry.value === '')) {
      errors.push(`${path}: operator "${entry.operator}" needs a value`);
    }
    if (entry.operator === 'matches_regex') {
      try { RegExp(String(entry.value ?? '')); } catch { errors.push(`${path}: invalid regular expression`); }
    }
  };

  if (!isGroup(group)) return ['Condition group must have a conditions array'];
  walk(group, 1, 'conditions');
  if (rowCount > MAX_TOTAL_ROWS) errors.push(`Too many conditions (${rowCount} > ${MAX_TOTAL_ROWS})`);
  return errors;
}

export default {
  CONDITION_FIELDS,
  CONDITION_OPERATORS,
  CUSTOM_FIELD_CONDITION_TYPES,
  VALUELESS_OPERATORS,
  compileConditionGroup,
  validateConditionGroup,
  groupReferencesCustomFields,
  registerCustomFieldConditionOps,
  registerWorkflowConditionOps,
};
