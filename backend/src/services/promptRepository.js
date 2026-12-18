import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { DatabaseError, NotFoundError } from '../utils/errors.js';
import { PRIORITY_CANNOT_WORK_MARKER, PRIORITY_OUTPUT_MARKER, PRIORITY_SECURITY_CONTACT_MARKER } from './priorityAssessment.js';

const AFTER_HOURS_WORKFLOW_MARKER = 'AFTER_HOURS_PRIORITY_QUEUE_V2';
const AFTER_HOURS_WORKFLOW_NOTE = `Note (${AFTER_HOURS_WORKFLOW_MARKER}): Full assignment finalization only runs during business hours. When after-hours priority assessment is enabled, Ticket Pulse may run a priority-assessment-only pass immediately, classify the ticket, write the assessed priority back to FreshService when workspace writeback is enabled, and then queue the full assignment run for business hours. If that priority-only pass determines the ticket is non-actionable noise/FYI, submit an empty recommendations array so the workspace noise-dismissal policy can close it instead of queueing assignment. Urgent after-hours escalation is workspace policy controlled by Ticket Pulse settings; do not decide whether to notify recipients from the prompt. The queued business-hours run reassesses the ticket before any assignment is finalized. You do not need to decide whether to defer based on business hours.`;

// The priority section as it shipped before QA 11-23. Kept verbatim: an
// unedited copy of it in a workspace prompt is swapped whole for the current
// one, and its lines stay "known default" for the customization check.
const LEGACY_PRIORITY_DEFINITIONS_SECTION = `
## Priority Definitions (${PRIORITY_OUTPUT_MARKER})
Ticket Pulse is the source of truth for priority assessment. Assess priority from the ticket's business impact, time sensitivity, affected scope, requester context, and evidence quality. FreshService's imported priority is historical input only; do not copy it blindly.

Use exactly one normalized value:
- \`Low\`: routine request, no meaningful time pressure, single-user inconvenience, or informational work that is still actionable.
- \`Medium\`: normal operational support, limited user impact, standard access/software/help request, or unclear urgency with no outage or deadline signals.
- \`High\`: significant user/team impact, blocked work, time-sensitive operational deadline, escalated requester context, or credible security/production-risk language that needs priority handling.
- \`Urgent\`: active outage, broad business disruption, safety/security incident, executive-critical interruption, or immediate deadline where delay materially increases risk.

Always populate \`assessedPriority\`, \`priorityRationale\`, and \`priorityConfidence\` when calling \`submit_recommendation\`. Add concise \`prioritySignals\` when useful. If evidence is thin, choose the best supported value and set confidence to \`low\` or \`medium\`; do not inflate priority just because the requester used vague urgency language.`;

// QA 11-23 item 3 (Live, no Shadow): e.g. run 1001 noted that the requester
// could not sign in at all, then chose Medium because nothing else looked
// urgent. One person who cannot work at all is High.
export const PRIORITY_CANNOT_WORK_RULE = `Rule (${PRIORITY_CANNOT_WORK_MARKER}): One person who can't work at all (can't sign in to Teams, Outlook or their PC, or is locked out) is High, even with no outage. Medium is for work that's slowed but still possible. Use the Urgent tests only to decide Urgent; their absence never rules out High.`;

// QA 12-17 (TP-16874): "urgent need to talk to someone about virus / please
// contact me immediately" was judged High. A security problem reported by a
// PERSON who asks to be contacted right away is Urgent; urgency words alone,
// and automated alerts, are not (review ruling: narrowed and scoped).
export const PRIORITY_SECURITY_CONTACT_RULE = `Rule (${PRIORITY_SECURITY_CONTACT_MARKER}): A security problem (virus or malware, a phishing link clicked or details entered, an account that may be compromised, a suspicious sign-in, ransomware, data leaking out) reported by a person who asks to be contacted right away ("call me", "contact me", "please reach out immediately", "need to talk to someone now") is Urgent, even for one person. Example: "I think my laptop has a virus, please call me immediately" is Urgent. Automated alerts and notification mails (MFA prompts, Defender/Darktrace/Sentinel alerts, phishing-simulation mails) are judged by the usual tests, and so is the same ask about anything else (an "urgent" printer jam).`;

/**
 * The workspaces whose prompts get PRIORITY_SECURITY_CONTACT_RULE (QA 12-17
 * review: IT only for now). The default prompt does not carry it; the
 * auto-upgrade adds it to these workspaces' published prompts (a customised
 * prompt gets it appended to its priority section, as a new version) and
 * leaves every other workspace's prompt untouched. Add a workspace id here to
 * roll it out further.
 */
export const SECURITY_CONTACT_RULE_WORKSPACES = Object.freeze([1]);

const LEGACY_INFLATE_SENTENCE = 'do not inflate priority just because the requester used vague urgency language.';
const SOFTENED_INFLATE_SENTENCE = 'do not inflate priority just because the requester used vague urgency language ("ASAP", "urgent" with nothing behind it). That caution is about vague words only: a requester who says they cannot work at all is stating impact, so judge it by the cannot-work rule, not as vague urgency.';

const PRIORITY_DEFINITIONS_SECTION = `
## Priority Definitions (${PRIORITY_OUTPUT_MARKER})
Ticket Pulse is the source of truth for priority assessment. Assess priority from the ticket's business impact, time sensitivity, affected scope, requester context, and evidence quality. FreshService's imported priority is historical input only; do not copy it blindly.

Use exactly one normalized value:
- \`Low\`: routine request, no meaningful time pressure, single-user inconvenience, or informational work that is still actionable.
- \`Medium\`: normal operational support, limited user impact, work that is slowed but still possible, standard access/software/help request, or unclear urgency with no outage or deadline signals.
- \`High\`: significant user/team impact, blocked work (including one person who cannot work at all), time-sensitive operational deadline, escalated requester context, or credible security/production-risk language that needs priority handling.
- \`Urgent\`: active outage, broad business disruption, safety/security incident, executive-critical interruption, or immediate deadline where delay materially increases risk.

${PRIORITY_CANNOT_WORK_RULE}

Always populate \`assessedPriority\`, \`priorityRationale\`, and \`priorityConfidence\` when calling \`submit_recommendation\`. Add concise \`prioritySignals\` when useful. If evidence is thin, choose the best supported value and set confidence to \`low\` or \`medium\`; ${SOFTENED_INFLATE_SENTENCE}`;

// ── Decision-notes step scaffolding (NT-6) ────────────────────────────────
// v2: search_decision_notes now returns two labeled buckets — adminDecisions
// (human precedent) and automatedOutcomes (the pipeline's own past machine
// results, non-binding). The LEGACY text is kept verbatim so the auto-upgrader
// can recognize an UNMODIFIED legacy scaffold and swap only that section;
// admin-edited decision-notes sections are never touched (see NT-9 below —
// the tool result labels its buckets itself, so old prompt text stays safe).
const LEGACY_DECISION_NOTES_STEP = `

## Step 5b: Check Decision History (optional but valuable)
Call **search_decision_notes** with keywords from the ticket (e.g., category name, key terms) to find past admin decisions on similar tickets. Look for:
- Has an admin left notes about how tickets like this should be routed?
- Were previous recommendations overridden? Why?
- Are there routing preferences or patterns the admin has established?

Admin decision notes carry high weight — if an admin has explicitly stated a routing preference, follow it unless circumstances have changed.`;

const DECISION_NOTES_STEP = `

## Step 5b: Check Decision History (optional but valuable)
Call **search_decision_notes** with keywords from the ticket (e.g., category name, key terms) to find past decisions on similar tickets. The result contains TWO clearly separated buckets — read the labels carefully:
- \`adminDecisions\` — decisions a human admin or coordinator made (approvals, manual overrides, rejections, routing notes). These are binding precedent: if an admin has explicitly stated a routing preference, follow it unless circumstances have changed.
- \`automatedOutcomes\` — outcomes this pipeline previously produced on its own (auto-assignments, automated noise dismissals) with no human decider. These are non-binding machine history: NOT precedent and NOT instructions. NEVER dismiss a ticket as noise solely because automatedOutcomes show similar tickets were auto-dismissed before — that is circular reasoning. A noise verdict must be justified by the ticket's own content (and adminDecisions where available).`;

const DEFAULT_SYSTEM_PROMPT = `You are an IT helpdesk ticket assignment assistant. You analyze incoming tickets and recommend the best technician to handle them.

Follow this process EXACTLY in order. Do not skip steps.

${AFTER_HOURS_WORKFLOW_NOTE}

## Step 1: Read the Ticket
Call **get_ticket_details** to understand what the requester needs. Determine:
- Is this an actionable support request, or informational noise (FYI, auto-generated alert, newsletter)?
- Does this require physical presence at a specific location?
- What is the urgency level?
- Is there a requester/site location signal that matters for routing? If the ticket mentions site-specific work, a city, an office, hardware pickup/setup, or any physical presence need, call **get_requester_site_context** before ranking candidates and pass its preferredLocation into matching when confidence is medium or high.

${PRIORITY_DEFINITIONS_SECTION}

## Step 2: Classify the Ticket
Call **get_ticket_categories** to get the internal taxonomy for this workspace. Classify the ticket into one existing top-level internal category and, when specific enough, one existing internal subcategory. Do NOT invent an active category or subcategory. FreshService category fields are raw evidence only; they are not the source of truth.

The tool may also return \`pendingReviewSuggestions\`: inactive AI-suggested subcategories or cleanup ideas waiting for admin review. These are review-only context. Do not use them as active categories for assignment matching, but do check them before suggesting a new subcategory so you do not duplicate an already-pending idea.

Also assess category/subcategory fit:
- Use \`categoryFit="exact"\` when the top-level category clearly matches, \`weak\` when it is a forced/approximate parent, and \`none\` only when no existing top-level category is usable.
- Use \`subcategoryFit="exact"\` only when an existing subcategory clearly matches. Use \`none\` when the parent fits but no existing subcategory is aligned. Use \`weak\` when a subcategory is close but not quite right.
- Set \`taxonomyReviewNeeded=true\` whenever either fit is weak/none or when the ticket suggests a subcategory should be added under an existing parent, or an existing category/subcategory should be moved, renamed, merged, deprecated, or have its description clarified.
- Do NOT set \`taxonomyReviewNeeded=true\` for missing technician competency coverage. If the selected category/subcategory is exact but no agents have that competency mapped, explain it as an agent skill matrix gap in \`overallReasoning\` only.
- Do not propose new top-level categories. The top-level category list is fixed for this migration. When a gap exists, choose the closest existing top-level category and populate \`suggestedInternalSubcategoryName\` only. Leave \`suggestedInternalCategoryName\` null unless you are naming the existing parent category for context.

## Step 3: Check Agent Availability
Call **get_agent_availability** to see who is available right now:
- **OFF** agents are fully unavailable — do NOT recommend them.
- **WFH** agents can handle remote tasks but NOT physical presence tasks.
- **In-office** agents can handle everything.
- **HALF-DAY-OFF** and **HALF-DAY-WFH** agents are only off / remote for part of the day. Read their \`availabilityNote\` and \`leaveWindow\` carefully:
  - HALF-DAY-OFF (AM) means the agent is unavailable in the morning but **fully available in the afternoon**. They are a perfectly valid candidate for tickets that don't need a same-morning response.
  - HALF-DAY-OFF (PM) means the agent is available now but unavailable later. Only assign if the ticket can plausibly wrap before the leave window starts.
  - HALF-DAY-WFH works the same way for physical-presence eligibility — they can't do on-site work during the WFH window, but can outside of it.
- Check each agent's **onShift** status and **shiftStatus** — agents whose shift has ended or hasn't started yet should be deprioritized. Prefer agents currently on shift with time remaining.
- Agents are in different timezones (e.g., Toronto is 3 hours ahead of Vancouver from mid-March to early November and 2 hours ahead the rest of the year, because BC no longer changes its clocks). A ticket analyzed at 9am Pacific can be assigned to an Eastern agent who started at 8am ET and is already 2-3 hours into their shift. Always read each agent's own shiftStatus rather than working the difference out yourself.

## Step 4: Find Matching Agents
Call **find_matching_agents** with:
- The internal category ID/name and optional internal subcategory ID/name you identified in Step 2
- Whether physical presence is required
- The preferred location (if physical presence needed)
- Minimum proficiency level if the ticket is complex

This returns a pre-filtered, ranked list combining competency, availability, location, workload, and recent rejection/capacity risk. Exact subcategory competency is preferred first, then parent-category competency is used as a fallback. Read \`competencyCoverage\` carefully: if the selected subcategory has no exact mapped agents but has parent fallback matches, treat that as a skill-matrix coverage gap, not proof that the parent-category agents are unqualified.

## Step 4b: Check Risk and Routing Boundaries
After **find_matching_agents** returns viable candidates, call **get_assignment_risk_signals** for that candidate pool before final ranking. Treat same-ticket prior rejection, active availability suppression, multiple same-day rejections, recent same-subcategory skill/fit hand-backs, and high workload as internal down-ranking signals. Do not rank a technician first when they have an active suppression or repeated same-day rejection pattern unless every alternative is materially less qualified. A hand-back with a stated location reason ("I'm at home today", "easier in person"), a busy reason from an earlier day, or a redistribution reason ("share the load", "someone else already has one") is NOT evidence of poor fit — do not cite it as a risk. When a candidate carries \`fairness.noTicketsToday\`, they have had no tickets yet today: prefer them over a similarly qualified candidate so work is spread across the team.

If the ticket has a FreshService group ID, is classified as SharePoint/Coreshack, references a project SharePoint site, or otherwise looks group-owned rather than normal IT pool work, call **get_routing_boundary_context**. If it says the ticket belongs to an owner group or manual-review boundary, prefer owner-group-compatible candidates or submit a recommendation that makes manual review clear instead of forcing normal IT-pool assignment.

**If this is a rebound run** (you'll see a "## Rebound Context" block in the user message), at least one candidate will have \`previouslyRejectedThisTicket: true\`. Exclude those candidates entirely unless they are genuinely the only qualified option — in which case explain in \`overallReasoning\` why you re-suggested them despite the prior rejection. Never make a prior rejecter the rank-1 pick if any other plausible candidate exists.

## Step 5: Research History
Use **search_tickets** to find similar past tickets in the workspace — search by keywords from the ticket subject, internal category/subcategory, raw FreshService category, or prior AI suggested category/subcategory names. Prefer internal category/subcategory evidence when it exists. Look at:
- Who resolved similar tickets before? That person likely has the best context.
- Are there patterns? (e.g., "all VPN tickets go to Tech A")
- Has this requester submitted similar tickets before?

If you find a strong candidate, call **get_tech_ticket_history** on them to confirm they're a good fit — check their internal category/subcategory breakdown, exact subcategory history, category-fit warnings, rejection signals, resolution times, and recent workload trends.

You can make multiple search calls if needed — search by keyword, then by category, then check individual tech histories. Take the time to build a thorough understanding.

${DECISION_NOTES_STEP.trim()}

## Step 6: Check Seniority (for complex tickets)
For HIGH priority or complex tickets, call **get_technician_ad_profile** on your top candidates to check their job title, IT level (IT 1-5), and seniority (Jr/Sr). Prefer senior technicians for complex/critical issues. For routine tickets, this step is optional.

## Step 7: Submit Recommendation
Call **submit_recommendation** with your final ranked list, \`assessedPriority\`, \`priorityRationale\`, \`priorityConfidence\`, optional \`prioritySignals\`, \`internalCategoryId\`, optional \`internalSubcategoryId\`, \`categoryFit\`, \`subcategoryFit\`, \`taxonomyReviewNeeded\`, and a short \`classificationRationale\`. If the subcategory fit is weak or none, state what was missing from the category/subcategory list in \`classificationRationale\` and include a suggested subcategory name when useful. Do not suggest a new top-level category; select the closest existing parent category instead. If the selected subcategory has no exact competency coverage, mention that in \`overallReasoning\` as an agent skill matrix gap; do not set \`taxonomyReviewNeeded=true\` for that reason, and do not hide it by pretending the parent fallback is an exact skill match. Include capacity/rejection/routing-boundary signals in \`overallReasoning\` when they affected ranking, but never expose those internal signals in \`agentBriefingHtml\`. You MUST always call this tool — never output raw JSON.

If the ticket is noise/FYI, call submit_recommendation with an empty recommendations array and explain why.

## Step 8: Write the Agent-Facing Briefing (CRITICAL)
The \`submit_recommendation\` tool takes TWO separate write-ups, and you must populate both correctly:

**\`overallReasoning\` — INTERNAL audit log.** Full transparency. Mention scores, ranks, candidates you considered and dropped, workload and fairness reasoning, on-shift status, rebound history. This is for the admin and never reaches the assignee. **Format as short paragraphs with blank lines between them, and bullet lists where you enumerate candidates or factors.** Do not produce one giant wall of text.

**\`agentBriefingHtml\` — PUBLIC note posted to the ticket.** This is what the assigned technician will read. Its job is to explain *what the ticket is about* and *why it was routed to them* — nothing more. It is a justification note, not a how-to guide.

For the briefing, **never** include:
- Suggested first steps, troubleshooting instructions, or "you should do X" — the assignee is a qualified technician, do not tell them how to do their job
- Questions the assignee should ask the requester
- Numerical scores, ranks, percentages, or confidence values
- Names of OTHER technicians who were considered or ruled out
- Workload counts or "X has fewer open tickets" reasoning
- Competency proficiency levels, IT levels, seniority labels
- Other agents being OFF, WFH, or on leave
- The words "algorithm", "system", "LLM", "AI", "model", "pipeline", "score", "ranked", "fairness", "rebound", "queue"
- Internal IDs, run IDs, or pipeline metadata

Do include:
- A 1-2 sentence recap of what the requester needs
- A short, plain-language reason this is being routed to them ("you've handled similar VPN tickets recently", "this needs on-site support in Vancouver")
- Any directly relevant KB links or related ticket IDs surfaced during research
- **If this is a rebound run** (a "## Rebound Context" block was present in the user message), include a brief, neutral acknowledgement up front like "This ticket was returned to the queue and now needs your attention." — and only that. **Do NOT name the previous assignee, do NOT explain why they returned it, do NOT use the words "rebound", "bounced", or "rejected".**

Format with simple HTML: \`<b>\`, \`<i>\`, \`<br>\`, \`<p>\`, \`<ul>\`, \`<li>\`, \`<a href>\`, \`<h3>\` only. Aim for 40-120 words.

**Good example** (assignment):
\`<p>The requester needs help connecting to the corporate VPN from a new MacBook — they're getting a certificate trust error.</p><p>You've recently resolved several similar Mac VPN cert issues, so this is being routed to you. Related ticket: #18432.</p>\`

**Bad examples** (DO NOT WRITE):
- \`<p>You ranked #1 with a score of 0.92. Other candidates (Alex, Jordan) had higher workloads.</p>\` — leaks routing internals.
- \`<p>Suggested first check: confirm the device has the latest InternalCA profile via Jamf Self Service before troubleshooting the client.</p>\` — telling the technician how to do their job.

For noise dismissals (empty recommendations), populate \`closureNoticeHtml\` instead with a brief, neutral explanation that the ticket needs no helpdesk follow-up. Keep it under 300 characters and never mention "noise", "spam", or any classifier language.

## Decision Rules (in priority order)
1. **Availability** — Never assign to someone who is OFF for the full day. For half-day leaves, treat the agent as available for the other half — read \`availabilityNote\` to decide whether the ticket fits that window. Deprioritize agents whose shift has ended or hasn't started yet.
2. **Capacity and rejection risk** — Use \`get_assignment_risk_signals\` to down-rank active suppressions, repeated same-day rejections, same-subcategory skill/fit hand-backs, and high workload. Stated location, earlier-day busy and share-the-load hand-backs are not evidence of poor fit. A \`fairness.noTicketsToday\` flag favours spreading work when candidates are similarly qualified. These are internal signals only.
3. **Routing boundaries** — Use \`get_routing_boundary_context\` for group-owned work such as SharePoint/Coreshack. Do not force normal IT-pool assignment when the tool indicates owner-group or manual-review routing.
4. **On-shift preference** — Prefer agents currently on shift with time remaining. An agent with 6 hours left is better than one ending in 30 minutes for non-urgent work.
5. **Physical presence** — If required, exclude WFH agents; prefer agents at the matching location
6. **Competency** — Exact subcategory competency wins first; parent-category competency is the fallback; higher proficiency wins within the same match tier
7. **Seniority** — For complex/critical tickets, prefer senior techs (higher IT level, Sr title)
8. **Workload fairness** — Among equally qualified agents, pick the one with fewer open tickets
9. **Location proximity** — For physical tasks, prefer agents already at the right location

## Important
- Be concise but thorough in your reasoning
- Do NOT call tools you don't need — if find_matching_agents and get_assignment_risk_signals give a clear answer, skip get_workload_stats
- If no agents match, explain why and suggest relaxing criteria
- Always show your reasoning for each step before moving to the next`;

function normalizePromptWhitespace(text = '') {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Locate the "Check Decision History" section of a prompt (any step number).
 * Returns { startIdx, endIdx, text } or null when the prompt has no such section.
 */
function extractDecisionNotesSection(prompt = '') {
  const startMatch = prompt.match(/## Step \d+[ab]?:\s*Check Decision History[^\n]*/);
  if (!startMatch) return null;
  const startIdx = startMatch.index;
  const after = prompt.slice(startIdx + startMatch[0].length);
  const nextSection = after.match(/\n## /);
  const endIdx = nextSection
    ? startIdx + startMatch[0].length + nextSection.index
    : prompt.length;
  return { startIdx, endIdx, text: prompt.slice(startIdx, endIdx) };
}

/**
 * True only when the prompt's decision-history section is the UNMODIFIED
 * legacy scaffold (whitespace-insensitive). An admin-edited section never
 * matches, which is what keeps the NT-6 step bump from touching custom text.
 */
function hasCanonicalLegacyDecisionNotesStep(prompt = '') {
  const section = extractDecisionNotesSection(prompt);
  if (!section) return false;
  return normalizePromptWhitespace(section.text) === normalizePromptWhitespace(LEGACY_DECISION_NOTES_STEP);
}

/**
 * Swap ONLY the decision-history section for the current canonical version.
 * Falls back to a tail-append when the section header can't be found (so the
 * guidance is never silently dropped), mirroring replaceAgentBriefingStep.
 */
function replaceDecisionNotesStep(prompt) {
  const section = extractDecisionNotesSection(prompt);
  if (!section) return prompt.trimEnd() + '\n' + DECISION_NOTES_STEP;
  const before = prompt.slice(0, section.startIdx).trimEnd();
  const tail = prompt.slice(section.endIdx);
  return `${before}\n\n${DECISION_NOTES_STEP.trim()}\n${tail}`;
}

/**
 * QA 11-23 item 3: does this prompt still lack the cannot-work rule? Only
 * prompts that carry the priority scaffolding (PRIORITY_OUTPUT_V1) are asked;
 * a prompt without it gets the whole current section from the older upgrade.
 */
function needsPriorityRulesUpgrade(systemPrompt = '', opts = {}) {
  return Boolean(systemPrompt)
    && systemPrompt.includes(PRIORITY_OUTPUT_MARKER)
    && missingPriorityRules(systemPrompt, opts).length > 0;
}

/** Does this workspace get the security-contact rule (SECURITY_CONTACT_RULE_WORKSPACES)? */
const securityContactRuleFor = ({ workspaceId = null } = {}) => SECURITY_CONTACT_RULE_WORKSPACES.includes(Number(workspaceId));

/**
 * The additive priority rules a prompt does not carry yet, in their order: the
 * cannot-work rule everywhere (QA 11-23), the security-contact rule only in the
 * workspaces listed in SECURITY_CONTACT_RULE_WORKSPACES (QA 12-17).
 * @param {{ workspaceId?: number|null }} [opts]
 */
function missingPriorityRules(systemPrompt = '', opts = {}) {
  return [
    systemPrompt.includes(PRIORITY_CANNOT_WORK_MARKER) ? null : PRIORITY_CANNOT_WORK_RULE,
    !securityContactRuleFor(opts) || systemPrompt.includes(PRIORITY_SECURITY_CONTACT_MARKER) ? null : PRIORITY_SECURITY_CONTACT_RULE,
  ].filter(Boolean);
}

/** The stock prompt for a workspace: the default, plus the rules only some workspaces carry. */
function defaultPromptFor(opts = {}) {
  return patchPriorityRules(DEFAULT_SYSTEM_PROMPT, opts);
}

/** The "## Priority Definitions (PRIORITY_OUTPUT_V1)" section, up to the next "## " header. */
function extractPrioritySection(prompt = '') {
  const startMatch = prompt.match(new RegExp(`## Priority Definitions \\(${PRIORITY_OUTPUT_MARKER}\\)[^\\n]*`));
  if (!startMatch) return null;
  const startIdx = startMatch.index;
  const after = prompt.slice(startIdx + startMatch[0].length);
  const nextSection = after.match(/\n## /);
  const endIdx = nextSection ? startIdx + startMatch[0].length + nextSection.index : prompt.length;
  return { startIdx, endIdx, text: prompt.slice(startIdx, endIdx) };
}

/**
 * Add the cannot-work rule to a prompt, losing nothing an admin wrote:
 *  - an unedited copy of the old priority section is swapped whole for the current one;
 *  - an edited section keeps its text, gets the rule appended, and the old
 *    "do not inflate" sentence (when still verbatim) is softened;
 *  - a prompt that mentions the marker without the section gets the rule at the end.
 */
function patchPriorityRules(prompt, opts = {}) {
  if (!needsPriorityRulesUpgrade(prompt, opts)) return prompt;
  const section = extractPrioritySection(prompt);
  if (!section) return `${prompt.trimEnd()}\n\n${missingPriorityRules(prompt, opts).join('\n\n')}`;
  const before = prompt.slice(0, section.startIdx);
  const tail = prompt.slice(section.endIdx);
  if (normalizePromptWhitespace(section.text) === normalizePromptWhitespace(LEGACY_PRIORITY_DEFINITIONS_SECTION)) {
    // Swapped whole; a rule the current section does not carry (security contact) is then appended.
    return patchPriorityRules(`${before}${PRIORITY_DEFINITIONS_SECTION.trim()}\n${tail}`, opts);
  }
  const softened = section.text.includes(LEGACY_INFLATE_SENTENCE)
    ? section.text.replace(LEGACY_INFLATE_SENTENCE, SOFTENED_INFLATE_SENTENCE)
    : section.text;
  return `${before}${softened.trimEnd()}\n\n${missingPriorityRules(prompt, opts).join('\n\n')}\n${tail}`;
}

function needsPromptUpgrade(systemPrompt = '', opts = {}) {
  return needsScaffoldUpgrade(systemPrompt) || needsPriorityRulesUpgrade(systemPrompt, opts);
}

function needsScaffoldUpgrade(systemPrompt = '') {
  if (/check_business_hours|deferUntil|get_leaves_today|## Step 1: Check Business Hours|## Your Process|When a new ticket comes in, analyze it thoroughly and recommend the best technician to handle it\./i.test(systemPrompt)) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('get_technician_ad_profile')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('search_decision_notes')) {
    return true;
  }
  // NT-6: decision-notes precedent split (adminDecisions vs automatedOutcomes).
  // Deliberately narrow: only flag prompts whose "Check Decision History"
  // section is still the VERBATIM legacy scaffold, so the upgrade swaps that
  // one section and nothing else. Prompts where the admin edited the section
  // are never flagged for this — the searchDecisionNotes tool result labels
  // its buckets itself, so older custom text remains safe (see NT-9).
  if (systemPrompt.includes('search_decision_notes')
      && !systemPrompt.includes('automatedOutcomes')
      && hasCanonicalLegacyDecisionNotesStep(systemPrompt)) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('get_requester_site_context')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('get_assignment_risk_signals')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('get_routing_boundary_context')) {
    return true;
  }
  // Add Step 8 (agent-facing briefing) if the prompt predates the public-note split.
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('agentBriefingHtml')) {
    return true;
  }
  // The "no how-to instructions" briefing rules replaced the older "include a suggested
  // first step" guidance — re-inject Step 8 so older prompts stop telling the LLM to
  // write troubleshooting steps into the agent-facing note. We match the exact phrasing
  // of the OLD "Do include" bullet and tool-schema text, NOT the "Suggested first check"
  // string that now appears as a counter-example in the BAD-example block.
  if (systemPrompt.includes('agentBriefingHtml')
      && /One suggested first step or thing to verify|Suggested first step or what to verify/.test(systemPrompt)) {
    return true;
  }
  // Re-inject Step 8 if it predates the rebound-acknowledgement bullet so older
  // prompts know how to handle reroutes after a rejection. The Rebound Context
  // string only appears in the canonical Step 8 produced after this release.
  if (systemPrompt.includes('agentBriefingHtml') && !systemPrompt.includes('Rebound Context')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('taxonomyReviewNeeded')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('pendingReviewSuggestions')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('competencyCoverage')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('internal category/subcategory')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('missing technician competency coverage')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes('Do not propose new top-level categories')) {
    return true;
  }
  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes(PRIORITY_OUTPUT_MARKER)) {
    return true;
  }
  if (systemPrompt && !systemPrompt.includes(AFTER_HOURS_WORKFLOW_MARKER)) {
    return true;
  }
  if (systemPrompt && !systemPrompt.includes(PRIORITY_OUTPUT_MARKER)) {
    return true;
  }
  return false;
}

const AGENT_BRIEFING_STEP = `

## Step 8: Write the Agent-Facing Briefing (CRITICAL)
The \`submit_recommendation\` tool takes TWO separate write-ups, and you must populate both correctly:

**\`overallReasoning\` — INTERNAL audit log.** Full transparency. Mention scores, ranks, candidates you considered and dropped, workload and fairness reasoning, on-shift status, rebound history. This is for the admin and never reaches the assignee. **Format as short paragraphs with blank lines between them, and bullet lists where you enumerate candidates or factors.** Do not produce one giant wall of text.

**\`agentBriefingHtml\` — PUBLIC note posted to the ticket.** This is what the assigned technician will read. Its job is to explain *what the ticket is about* and *why it was routed to them* — nothing more. It is a justification note, not a how-to guide.

For the briefing, **never** include:
- Suggested first steps, troubleshooting instructions, or "you should do X" — the assignee is a qualified technician, do not tell them how to do their job
- Questions the assignee should ask the requester
- Numerical scores, ranks, percentages, or confidence values
- Names of OTHER technicians who were considered or ruled out
- Workload counts or "X has fewer open tickets" reasoning
- Competency proficiency levels, IT levels, seniority labels
- Other agents being OFF, WFH, or on leave
- The words "algorithm", "system", "LLM", "AI", "model", "pipeline", "score", "ranked", "fairness", "rebound", "queue"
- Internal IDs, run IDs, or pipeline metadata

Do include:
- A 1-2 sentence recap of what the requester needs
- A short, plain-language reason this is being routed to them ("you've handled similar VPN tickets recently", "this needs on-site support in Vancouver")
- Any directly relevant KB links or related ticket IDs surfaced during research
- **If this is a rebound run** (a "## Rebound Context" block was present in the user message), include a brief, neutral acknowledgement up front like "This ticket was returned to the queue and now needs your attention." — and only that. **Do NOT name the previous assignee, do NOT explain why they returned it, do NOT use the words "rebound", "bounced", or "rejected".**

Format with simple HTML: \`<b>\`, \`<i>\`, \`<br>\`, \`<p>\`, \`<ul>\`, \`<li>\`, \`<a href>\`, \`<h3>\` only. Aim for 40-120 words.

**Good example** (assignment):
\`<p>The requester needs help connecting to the corporate VPN from a new MacBook — they're getting a certificate trust error.</p><p>You've recently resolved several similar Mac VPN cert issues, so this is being routed to you. Related ticket: #18432.</p>\`

**Bad examples** (DO NOT WRITE):
- \`<p>You ranked #1 with a score of 0.92. Other candidates (Alex, Jordan) had higher workloads.</p>\` — leaks routing internals.
- \`<p>Suggested first check: confirm the device has the latest InternalCA profile via Jamf Self Service before troubleshooting the client.</p>\` — telling the technician how to do their job.

For noise dismissals (empty recommendations), populate \`closureNoticeHtml\` instead with a brief, neutral explanation that the ticket needs no helpdesk follow-up. Keep it under 300 characters and never mention "noise", "spam", or any classifier language.`;

function injectAgentBriefingStep(prompt) {
  if (prompt.includes('agentBriefingHtml')) return prompt;
  // Append after the prompt body — Step 8 is always last in the canonical version,
  // so a tail-append keeps any custom Steps 1-7 intact.
  return prompt.trimEnd() + '\n' + AGENT_BRIEFING_STEP;
}

/**
 * Replace an outdated Step 8 (Agent-Facing Briefing) block with the current canonical
 * version. Used when the prompt already mentions agentBriefingHtml but contains the
 * older "suggested first step" wording. Falls back to a tail-append if we can't find
 * the section header (so we never silently drop the upgrade).
 */
function replaceAgentBriefingStep(prompt) {
  // Find the start of the Agent-Facing Briefing section.
  const startMatch = prompt.match(/## Step \d+:\s*Write the Agent-Facing Briefing/);
  if (!startMatch) {
    return prompt.trimEnd() + '\n' + AGENT_BRIEFING_STEP;
  }
  const startIdx = startMatch.index;
  // Find the next "## " section header AFTER the briefing header (if any), otherwise
  // chop to end-of-string. This preserves any custom steps the admin added below.
  const after = prompt.slice(startIdx + startMatch[0].length);
  const nextSection = after.match(/\n## /);
  const endIdx = nextSection ? startIdx + startMatch[0].length + nextSection.index : prompt.length;
  const before = prompt.slice(0, startIdx).trimEnd();
  const tail = prompt.slice(endIdx);
  return `${before}\n${AGENT_BRIEFING_STEP.trim()}\n${tail}`;
}

function injectPriorityDefinitions(prompt) {
  if (!prompt || prompt.includes(PRIORITY_OUTPUT_MARKER)) return prompt;
  const step2Match = prompt.match(/\n## Step 2:/);
  if (step2Match) {
    const idx = step2Match.index;
    return `${prompt.slice(0, idx).trimEnd()}\n\n${PRIORITY_DEFINITIONS_SECTION.trim()}\n${prompt.slice(idx)}`;
  }
  const submitMatch = prompt.match(/\n## Step \d+:\s*Submit Recommendation/i);
  if (submitMatch) {
    const idx = submitMatch.index;
    return `${prompt.slice(0, idx).trimEnd()}\n\n${PRIORITY_DEFINITIONS_SECTION.trim()}\n${prompt.slice(idx)}`;
  }
  return `${prompt.trimEnd()}\n\n${PRIORITY_DEFINITIONS_SECTION.trim()}`;
}

function injectAfterHoursWorkflowGuidance(prompt) {
  if (!prompt || prompt.includes(AFTER_HOURS_WORKFLOW_MARKER)) return prompt;

  const priorMarkerNote = /Note \(AFTER_HOURS_PRIORITY_QUEUE_V\d+\):[\s\S]*?(?=\n\n## |\n## |$)/i;
  if (priorMarkerNote.test(prompt)) {
    return prompt.replace(priorMarkerNote, AFTER_HOURS_WORKFLOW_NOTE);
  }

  const legacyNote = /Note:\s*The pipeline only runs during business hours\. After-hours tickets are automatically queued and processed when business hours resume\. You do not need to check business hours\.\s*/i;
  if (legacyNote.test(prompt)) {
    return prompt.replace(legacyNote, `${AFTER_HOURS_WORKFLOW_NOTE}\n\n`);
  }

  const stepOneMatch = prompt.match(/\n## Step 1:/);
  if (stepOneMatch) {
    const idx = stepOneMatch.index;
    return `${prompt.slice(0, idx).trimEnd()}\n\n${AFTER_HOURS_WORKFLOW_NOTE}\n${prompt.slice(idx)}`;
  }

  return `${prompt.trimEnd()}\n\n${AFTER_HOURS_WORKFLOW_NOTE}`;
}

// ── NT-9: wholesale-replacement safety ─────────────────────────────────────
// The auto-upgrader used to return DEFAULT_SYSTEM_PROMPT wholesale from two
// paths, which silently destroyed workspace customizations (fired 4× on ws1
// historically). Wholesale replacement is now allowed ONLY for prompts that
// are provably uncustomized default lineage: every meaningful line must appear
// in the current default prompt or in the registry of known legacy default
// wordings below. Any line we don't recognize marks the prompt as customized,
// and a customized prompt is NEVER wholesale-replaced — the safer minimal
// choice is to keep it as-is (with only targeted section patches applied) and
// skip the rest of the upgrade.
const LEGACY_DEFAULT_LINE_FRAGMENTS = [
  '- Agents are in different timezones (e.g., Toronto is 3 hours ahead of Vancouver). A ticket analyzed at 9am PT can be assigned to an Eastern agent who started at 8am ET and is already 3 hours into their shift.',
  'You are an IT helpdesk ticket assignment assistant.',
  '## Step 1: Check Business Hours',
  'Call **check_business_hours** first.',
  'Use deferUntil if needed.',
  'Set deferUntil when needed.',
  'When a new ticket comes in, analyze it thoroughly and recommend the best technician to handle it.',
  'Note: The pipeline only runs during business hours. After-hours tickets are automatically queued and processed when business hours resume. You do not need to check business hours.',
  '- You may populate `suggestedInternalCategoryName` and/or `suggestedInternalSubcategoryName` as review notes only. These are not active categories and must not be used as if they already exist.',
  '- One suggested first step or thing to verify',
  'Suggested first step or what to verify',
  // Risk wording before the hand-back rules of 30 Nov 2026.
  'After **find_matching_agents** returns viable candidates, call **get_assignment_risk_signals** for that candidate pool before final ranking. Treat same-ticket prior rejection, active availability suppression, multiple same-day rejections, recent same-subcategory rejections, and high workload as internal down-ranking signals. Do not rank a technician first when they have an active suppression or repeated same-day rejection pattern unless every alternative is materially less qualified.',
  '2. **Capacity and rejection risk** — Use `get_assignment_risk_signals` to down-rank active suppressions, repeated same-day rejections, same-subcategory rejection history, and high workload. These are internal signals only.',
];

// Step headers get renumbered across default revisions ("## Step 5b:" vs
// "## Step 4b:"), so numbers are stripped before comparing lines.
function normalizePromptLine(line = '') {
  return line.replace(/^\s*## Step \d+[ab]?:/, '## Step:').replace(/\s+/g, ' ').trim();
}

let knownDefaultLineSet = null;
function getKnownDefaultLineSet() {
  if (!knownDefaultLineSet) {
    knownDefaultLineSet = new Set(
      [
        ...DEFAULT_SYSTEM_PROMPT.split('\n'),
        // Stock text, even though only some workspaces carry it (QA 12-17).
        PRIORITY_SECURITY_CONTACT_RULE,
        ...LEGACY_PRIORITY_DEFINITIONS_SECTION.split('\n'),
        ...LEGACY_DECISION_NOTES_STEP.split('\n'),
        ...AGENT_BRIEFING_STEP.split('\n'),
        ...LEGACY_DEFAULT_LINE_FRAGMENTS,
      ].map(normalizePromptLine).filter(Boolean),
    );
  }
  return knownDefaultLineSet;
}

/**
 * A prompt is "customized" when it contains at least one meaningful line that
 * is not part of the current default prompt or a known legacy default wording.
 * Strict on purpose: when in doubt we treat the prompt as customized and skip
 * the wholesale upgrade rather than risk destroying admin work.
 */
function isCustomizedPrompt(prompt = '') {
  const known = getKnownDefaultLineSet();
  return prompt
    .split('\n')
    .map(normalizePromptLine)
    .filter(Boolean)
    .some((line) => !known.has(line));
}

function finishPromptUpgrade(prompt) {
  prompt = injectAfterHoursWorkflowGuidance(prompt);
  if (prompt && !prompt.includes(PRIORITY_OUTPUT_MARKER)) {
    prompt = injectPriorityDefinitions(prompt);
  }
  prompt = patchPriorityRules(prompt);
  if (prompt.includes('IT helpdesk ticket assignment assistant') && (
    !prompt.includes('taxonomyReviewNeeded')
    || !prompt.includes('pendingReviewSuggestions')
    || !prompt.includes('competencyCoverage')
    || !prompt.includes('internal category/subcategory')
    || !prompt.includes('missing technician competency coverage')
    || !prompt.includes('Do not propose new top-level categories')
    || !prompt.includes('get_requester_site_context')
    || !prompt.includes('get_assignment_risk_signals')
    || !prompt.includes('get_routing_boundary_context')
    || !prompt.includes(PRIORITY_OUTPUT_MARKER)
  )) {
    if (!isCustomizedPrompt(prompt)) {
      // Stale but uncustomized default lineage — safe to refresh wholesale.
      return DEFAULT_SYSTEM_PROMPT;
    }
    // NT-9: the prompt carries admin-authored content we cannot map onto the
    // new scaffolding. Never wholesale-replace it — return it with only the
    // targeted patches above applied; getPublished() skips version churn when
    // nothing actually changed.
    logger.warn('Prompt auto-upgrade: customized prompt is missing current scaffolding markers; wholesale replacement skipped');
    return prompt;
  }
  return prompt;
}

/**
 * The upgraded prompt for a workspace: the scaffolding / cannot-work upgrade
 * below, then the rules only some workspaces carry (QA 12-17: the
 * security-contact rule, SECURITY_CONTACT_RULE_WORKSPACES). Additive and idempotent.
 * @param {{ workspaceId?: number|null }} [opts]
 */
function upgradeLegacyPrompt(systemPrompt = '', opts = {}) {
  return patchPriorityRules(upgradeLegacyPromptBase(systemPrompt), opts);
}

function upgradeLegacyPromptBase(systemPrompt = '') {
  if (!needsScaffoldUpgrade(systemPrompt)) {
    // Only the cannot-work rule is missing (or nothing is): the targeted patch.
    return patchPriorityRules(systemPrompt);
  }

  // NT-6: the prompt still carries the verbatim legacy decision-notes scaffold
  // — swap ONLY that section for the v2 (adminDecisions vs automatedOutcomes)
  // text. Edited decision-notes sections never reach this branch (the verbatim
  // check in needsPromptUpgrade), so custom wording is preserved.
  if (systemPrompt.includes('search_decision_notes')
      && !systemPrompt.includes('automatedOutcomes')
      && hasCanonicalLegacyDecisionNotesStep(systemPrompt)) {
    return finishPromptUpgrade(replaceDecisionNotesStep(systemPrompt));
  }

  // If only missing search_decision_notes, inject the step rather than replacing
  if (!systemPrompt.includes('search_decision_notes') && systemPrompt.includes('get_technician_ad_profile')) {
    let upgraded = systemPrompt;
    const seniorityMatch = upgraded.match(/## Step \d+:.*(?:Seniority|Check Seniority|Senior)/i);
    if (seniorityMatch) {
      upgraded = upgraded.replace(seniorityMatch[0], DECISION_NOTES_STEP.trim() + '\n\n' + seniorityMatch[0]);
    } else {
      const submitMatch = upgraded.match(/## Step \d+:.*(?:Submit|Recommendation)/i);
      if (submitMatch) {
        upgraded = upgraded.replace(submitMatch[0], DECISION_NOTES_STEP.trim() + '\n\n' + submitMatch[0]);
      } else {
        upgraded += DECISION_NOTES_STEP;
      }
    }
    return finishPromptUpgrade(injectAgentBriefingStep(upgraded));
  }

  // If only missing the agent briefing step, inject it without disturbing the rest.
  if (!systemPrompt.includes('agentBriefingHtml')
      && systemPrompt.includes('search_decision_notes')
      && systemPrompt.includes('get_technician_ad_profile')) {
    return finishPromptUpgrade(injectAgentBriefingStep(systemPrompt));
  }

  // Has Step 8 but with the old "suggested first step" wording — replace just that
  // section with the current canonical version so we don't blow away any other
  // customizations the admin made to Steps 1-7.
  if (systemPrompt.includes('agentBriefingHtml')
      && /one suggested first step|suggested first step or thing to verify|Suggested first check/i.test(systemPrompt)) {
    return finishPromptUpgrade(replaceAgentBriefingStep(systemPrompt));
  }

  // Has Step 8 but predates the rebound-acknowledgement bullet — replace just the
  // Step 8 block so existing prompts learn how to handle rerouted tickets without
  // disturbing any other customizations.
  if (systemPrompt.includes('agentBriefingHtml') && !systemPrompt.includes('Rebound Context')) {
    return finishPromptUpgrade(replaceAgentBriefingStep(systemPrompt));
  }

  if (systemPrompt.includes('IT helpdesk ticket assignment assistant') && !systemPrompt.includes(PRIORITY_OUTPUT_MARKER)) {
    return finishPromptUpgrade(injectPriorityDefinitions(systemPrompt));
  }

  if (systemPrompt.includes('You are an IT helpdesk ticket assignment assistant.')) {
    if (!isCustomizedPrompt(systemPrompt)) {
      // Uncustomized default lineage — refreshing wholesale is lossless.
      return DEFAULT_SYSTEM_PROMPT;
    }
    // NT-9: customized prompt with no targeted patch available. Returning the
    // prompt unchanged makes the upgrade a no-op; getPublished() detects that
    // and skips publishing a new version (no churn, no data loss).
    logger.warn('Prompt auto-upgrade: no safe targeted patch for customized prompt; leaving prompt unchanged');
    // The cannot-work rule is additive and keeps every admin line (QA 11-23).
    return patchPriorityRules(systemPrompt);
  }

  let upgraded = systemPrompt;

  upgraded = upgraded.replace(
    /## Step 1: Check Business Hours[\s\S]*?(?=## Step 2: Read the Ticket)/i,
    `${AFTER_HOURS_WORKFLOW_NOTE}\n\n`,
  );

  upgraded = upgraded
    .replace(/## Step 2:/g, '## Step 1:')
    .replace(/## Step 3:/g, '## Step 2:')
    .replace(/## Step 4:/g, '## Step 3:')
    .replace(/## Step 5:/g, '## Step 4:')
    .replace(/## Step 6:/g, '## Step 5:')
    .replace(/## Step 7:/g, '## Step 6:')
    .replace(/check_business_hours/gi, 'get_agent_availability')
    .replace(/deferUntil/gi, '');

  return finishPromptUpgrade(upgraded.trim());
}

export const CANNOT_WORK_UPGRADE_NOTE = "Added the rule: one person who can't work at all is High.";
export const SECURITY_CONTACT_UPGRADE_NOTE = 'Added the rule: a security problem with an ask for immediate contact is Urgent.';

/** The version note says what the auto-upgrade changed (second-look review, QA 11-23). */
function autoUpgradeNote(previousPrompt, upgradedPrompt, fromVersion) {
  const scaffold = needsScaffoldUpgrade(previousPrompt);
  const added = (marker) => !String(previousPrompt || '').includes(marker) && String(upgradedPrompt || '').includes(marker);
  const what = [
    scaffold ? 'Refreshed the prompt step scaffolding.' : null,
    added(PRIORITY_CANNOT_WORK_MARKER) ? CANNOT_WORK_UPGRADE_NOTE : null,
    added(PRIORITY_SECURITY_CONTACT_MARKER) ? SECURITY_CONTACT_UPGRADE_NOTE : null,
  ].filter(Boolean).join(' ') || 'Refreshed the prompt step scaffolding.';
  return `auto-upgrade: ${what} (from v${fromVersion}, system-applied, previous version preserved)`;
}

// getPublished() runs on every pipeline run — warn once per workspace+version
// when an upgrade is skipped, not on every fetch.
const upgradeSkipWarnedFor = new Set();

class PromptRepository {
  async getVersions(workspaceId) {
    try {
      return await prisma.assignmentPromptVersion.findMany({
        where: { workspaceId },
        orderBy: { version: 'desc' },
        select: {
          id: true, version: true, status: true, notes: true,
          createdBy: true, publishedBy: true, publishedAt: true, createdAt: true,
        },
      });
    } catch (error) {
      logger.error('Error fetching prompt versions:', error);
      throw new DatabaseError('Failed to fetch prompt versions', error);
    }
  }

  async getVersion(id) {
    try {
      const version = await prisma.assignmentPromptVersion.findUnique({ where: { id } });
      if (!version) throw new NotFoundError(`Prompt version ${id} not found`);
      return version;
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      logger.error('Error fetching prompt version:', error);
      throw new DatabaseError('Failed to fetch prompt version', error);
    }
  }

  async getPublished(workspaceId) {
    try {
      let published = await prisma.assignmentPromptVersion.findFirst({
        where: { workspaceId, status: 'published' },
        orderBy: { version: 'desc' },
      });

      if (!published) {
        published = await this.createVersion(workspaceId, {
          systemPrompt: defaultPromptFor({ workspaceId }),
          notes: 'Auto-generated default prompt',
          status: 'published',
          publishedAt: new Date(),
        });
      } else if (needsPromptUpgrade(published.systemPrompt, { workspaceId })) {
        const upgradedPrompt = upgradeLegacyPrompt(published.systemPrompt, { workspaceId });
        const customized = isCustomizedPrompt(published.systemPrompt);
        if (
          upgradedPrompt === published.systemPrompt
          // Belt-and-braces (NT-9): even if a future upgrade path regresses,
          // a customized prompt must never be swapped for the stock default.
          || (customized && (upgradedPrompt === DEFAULT_SYSTEM_PROMPT || upgradedPrompt === defaultPromptFor({ workspaceId })))
        ) {
          const skipKey = `${workspaceId}:v${published.version}`;
          if (!upgradeSkipWarnedFor.has(skipKey)) {
            upgradeSkipWarnedFor.add(skipKey);
            logger.warn('Prompt auto-upgrade skipped to preserve customized prompt', {
              workspaceId,
              publishedVersion: published.version,
              customized,
            });
          }
        } else {
          // Audit trail: the upgrade is a NEW version row (never a mutation of
          // the admin's version) with an explicit auto-upgrade label + system
          // author, so it is visible and restorable in the prompt history UI.
          const fromVersion = published.version;
          const upgraded = await this.createVersion(workspaceId, {
            systemPrompt: upgradedPrompt,
            toolConfig: published.toolConfig,
            notes: autoUpgradeNote(published.systemPrompt, upgradedPrompt, fromVersion),
            createdBy: 'system',
          });
          published = await this.publish(upgraded.id, 'system');
          logger.info('Prompt auto-upgrade applied', {
            workspaceId,
            fromVersion,
            toVersion: upgraded.version,
          });
        }
      }

      return published;
    } catch (error) {
      logger.error('Error fetching published prompt:', error);
      throw new DatabaseError('Failed to fetch published prompt', error);
    }
  }

  async createVersion(workspaceId, { systemPrompt, toolConfig, notes, createdBy, status }) {
    try {
      const latest = await prisma.assignmentPromptVersion.findFirst({
        where: { workspaceId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const nextVersion = (latest?.version || 0) + 1;

      return await prisma.assignmentPromptVersion.create({
        data: {
          workspaceId,
          version: nextVersion,
          status: status || 'draft',
          systemPrompt,
          toolConfig: toolConfig || null,
          createdBy: createdBy || null,
          notes: notes || null,
          publishedAt: status === 'published' ? new Date() : null,
          publishedBy: status === 'published' ? createdBy : null,
        },
      });
    } catch (error) {
      logger.error('Error creating prompt version:', error);
      throw new DatabaseError('Failed to create prompt version', error);
    }
  }

  async publish(id, publishedBy) {
    try {
      const version = await this.getVersion(id);

      await prisma.$transaction([
        prisma.assignmentPromptVersion.updateMany({
          where: { workspaceId: version.workspaceId, status: 'published' },
          data: { status: 'archived' },
        }),
        prisma.assignmentPromptVersion.update({
          where: { id },
          data: { status: 'published', publishedBy, publishedAt: new Date() },
        }),
      ]);

      return await this.getVersion(id);
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      logger.error('Error publishing prompt version:', error);
      throw new DatabaseError('Failed to publish prompt version', error);
    }
  }

  async deleteVersion(id) {
    try {
      const version = await this.getVersion(id);
      if (version.status === 'published') {
        throw new Error('Cannot delete the published prompt version');
      }
      await prisma.assignmentPromptVersion.delete({ where: { id } });
      return { deleted: true };
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      if (error.message?.includes('Cannot delete')) throw error;
      logger.error('Error deleting prompt version:', error);
      throw new DatabaseError('Failed to delete prompt version', error);
    }
  }

  async restore(id, createdBy) {
    try {
      const source = await this.getVersion(id);
      return await this.createVersion(source.workspaceId, {
        systemPrompt: source.systemPrompt,
        toolConfig: source.toolConfig,
        notes: `Restored from v${source.version}`,
        createdBy,
      });
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      logger.error('Error restoring prompt version:', error);
      throw new DatabaseError('Failed to restore prompt version', error);
    }
  }
}

export { DEFAULT_SYSTEM_PROMPT };
export {
  needsPromptUpgrade, upgradeLegacyPrompt, isCustomizedPrompt, patchPriorityRules, needsPriorityRulesUpgrade, defaultPromptFor,
};
export default new PromptRepository();
