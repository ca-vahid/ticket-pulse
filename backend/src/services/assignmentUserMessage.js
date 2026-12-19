import { formatInTimeZone } from 'date-fns-tz';

/**
 * Build the first user message for the assignment-pipeline LLM. Pure function —
 * extracted from assignmentPipelineService so it can be unit-tested without
 * pulling in the full service (Prisma, Anthropic SDK, etc).
 *
 * When the run was created as a rebound (syncService persists `reboundFrom` on
 * the run record), prepend a "## Rebound Context" block so the LLM knows which
 * attempt this is and how to handle the agent-facing briefing.
 *
 * @param {object}  args
 * @param {number}  args.ticketId        Internal ticket id
 * @param {string}  args.dayOfWeek       e.g. "Monday"
 * @param {string}  args.localDate       e.g. "2026-04-21"
 * @param {string}  args.localTime       e.g. "14:32"
 * @param {string}  args.wsTz            IANA tz, e.g. "America/Vancouver"
 * @param {object}  [args.reboundFrom]   { previousTechName, unassignedAt, reboundCount }
 * @returns {string}
 */
function hasVerifiedReboundContext(reboundFrom) {
  return Boolean(
    reboundFrom
      && (
        reboundFrom.verifiedByFreshserviceActivity === true
        // Hand-back done in Ticket Pulse (QA 09-25 item 3) — our own record.
        || (reboundFrom.source === 'ticketpulse' && reboundFrom.unassignedAt)
        || (reboundFrom.unassignedAt && reboundFrom.previousTechName && reboundFrom.previousTechName !== 'Unknown')
      ),
  );
}

export function buildUserMessage({ ticketId, dayOfWeek, localDate, localTime, wsTz, reboundFrom, autoHelp = null }) {
  let userMessage = `Current date/time: ${dayOfWeek}, ${localDate} at ${localTime} (${wsTz})\n\nAnalyze ticket ID ${ticketId} (use get_ticket_details to read it) and recommend the best technician for assignment. When you have completed your analysis, you MUST call the submit_recommendation tool with your final recommendation.`;

  if (hasVerifiedReboundContext(reboundFrom)) {
    const reboundCount = reboundFrom.reboundCount || 1;
    const prevName = reboundFrom.previousTechName || 'a previous assignee';
    const whenStr = reboundFrom.unassignedAt
      ? formatInTimeZone(new Date(reboundFrom.unassignedAt), wsTz, 'yyyy-MM-dd HH:mm zzz')
      : 'recently';
    const ordinal = reboundCount === 1 ? '1st' : reboundCount === 2 ? '2nd' : reboundCount === 3 ? '3rd' : `${reboundCount}th`;
    // Surface the rebound state explicitly so the LLM (a) actively avoids the
    // prior rejecter via the previouslyRejectedThisTicket flag from
    // find_matching_agents, and (b) knows to acknowledge the re-routing in
    // agentBriefingHtml without naming the previous assignee.
    userMessage += `\n\n## Rebound Context\nThis ticket was previously assigned and returned to the queue. This is the ${ordinal} attempt to find an assignee. Most recently it was returned by ${prevName} at ${whenStr}.\n\nWhen calling find_matching_agents, expect to see \`previouslyRejectedThisTicket: true\` on at least one candidate. Avoid recommending any agent flagged as a prior rejecter unless they are genuinely the only qualified option (and explain why in overallReasoning if so).\n\nWhen writing the agentBriefingHtml, include a brief, neutral acknowledgement that this ticket was re-routed (e.g. "This ticket was returned to the queue and now needs your attention"). Do NOT name the previous assignee or explain why they returned it.`;
    userMessage += buildHandBackReasonBlock(reboundFrom.reason);
  }

  userMessage += buildAutoHelpBlock(autoHelp);
  return userMessage;
}

const AUTO_HELP_STATE_WORDS = {
  pending: 'Auto-help is still working on a draft',
  drafted: 'Auto-help drafted an answer (shadow only - nobody received it)',
  not_answerable: 'Auto-help looked but had no grounded answer',
  staged: 'Auto-help staged an answer on the ticket; it waits for an agent to send it - the requester has NOT received it',
  sent: 'Auto-help ANSWERED the requester',
  dismissed: 'An agent dismissed the Auto-help suggestion',
  withdrawn: 'Auto-help withdrew its suggestion (the ticket was recategorized)',
  superseded: 'An agent replied themselves; the Auto-help suggestion was set aside',
  failed: 'Auto-help failed to draft an answer',
};

/**
 * Auto-help integration W4: what Auto-help did on this ticket, as evidence.
 * Empty when Auto-help never drafted anything here, so existing prompts are
 * byte-for-byte unchanged. The answer text is requester-facing content we
 * wrote; it is fenced as data like any other ticket text.
 */
export function buildAutoHelpBlock(autoHelp) {
  if (!autoHelp || !autoHelp.state) return '';
  const lines = ['', '', '## Auto-help Context'];
  lines.push(`${AUTO_HELP_STATE_WORDS[autoHelp.state] || `Auto-help state: ${autoHelp.state}`}.`);
  if (autoHelp.sent && autoHelp.sentAt) lines.push(`Answer sent at ${autoHelp.sentAt}.`);
  if (autoHelp.requesterReplied) lines.push('The requester has replied to that answer since.');
  if (autoHelp.outcome) lines.push(`Follow-up outcome so far: ${autoHelp.outcome}.`);
  if (autoHelp.answerSummary && ['staged', 'sent'].includes(autoHelp.state)) {
    const summary = String(autoHelp.answerSummary).replace(/<\/?auto_help_answer[^>]*>/gi, ' ').slice(0, 400);
    lines.push('<auto_help_answer>', summary, '</auto_help_answer>');
  }
  if (autoHelp.sent || autoHelp.requesterReplied) {
    lines.push('Because the requester is engaging with an automated answer, do NOT treat this ticket as noise - route it so a person can follow up.');
  } else {
    lines.push('Treat this as context only; route the ticket as usual.');
  }
  return lines.join('\n');
}

const HAND_BACK_LABELS = {
  location: 'Location issue',
  capacity: 'Capacity full',
  competency: 'Competency mismatch',
  access: 'Access / permission limited',
  escalate: 'Escalate to Advanced Troubleshooting Team',
  other: 'Other',
};

const LEVEL_ORDER = ['basic', 'intermediate', 'advanced', 'expert'];

/** QA 10-16 item 1: the escalation instruction (level + scope from the hand-back snapshot). */
function escalationLines(escalation) {
  const who = escalation?.fromTechName || 'The previous assignee';
  const scope = escalation?.scope || [escalation?.categoryName, escalation?.subcategoryName].filter(Boolean).join(' / ') || null;
  const level = escalation?.level ? String(escalation.level).toLowerCase() : null;
  const above = level && LEVEL_ORDER.includes(level) ? LEVEL_ORDER.slice(LEVEL_ORDER.indexOf(level) + 1) : LEVEL_ORDER;
  const lines = [
    `\nThis is an ESCALATION. ${who} is at level "${level || 'no recorded skill'}"${scope ? ` in ${scope}` : ''} and needs someone more advanced.`,
    above.length
      ? `You MUST recommend a technician whose competency level${scope ? ` in ${scope}` : ' in this ticket\'s category / subcategory'} is higher: ${above.join(' or ')}. Rank by that level first (subcategory skill first, then the category), then availability and workload.`
      : 'They are already at the highest level; recommend another expert in this category if one is at work, and say in overallReasoning that nobody is more advanced.',
    'If nobody more advanced is at work, still rank the best people, and say so plainly in overallReasoning - a coordinator will decide. A check after your pick enforces this.',
  ];
  return lines.join('\n');
}

/**
 * The reason the previous assignee gave when handing the ticket back (QA 09-25
 * item 3). Guidance per reason tells the model what to weigh for the NEXT
 * candidate; the agent-facing briefing still never repeats it.
 */
export function buildHandBackReasonBlock(reason) {
  // Skipped / not asked (QA 12-18 #5) are no reason at all: never shown to the model.
  if (!reason || !reason.code || reason.code === 'skipped' || reason.code === 'not_asked') return '';
  const label = reason.label || HAND_BACK_LABELS[reason.code] || reason.code;
  const note = reason.note ? String(reason.note).replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  let block = `\n\nReason given: ${label}${note ? ` — "${note}"` : ''}`;
  if (reason.code === 'location') {
    block += '\nThe previous assignee could not handle this because of location. Weigh the ticket and requester location (office, city, on-site needs) against each candidate\'s location before recommending.';
  } else if (reason.code === 'competency') {
    block += '\nThe previous assignee did not have the skills for this ticket\'s category. Prefer candidates with a stronger competency match for this category and subcategory.';
  } else if (reason.code === 'capacity') {
    block += '\nThe previous assignee was at capacity. Weigh current open workload and today\'s assignments; prefer someone with room.';
  } else if (reason.code === 'access') {
    block += '\nThe previous assignee did not have the access or permissions this ticket needs (a system, an admin right, a site). Prefer candidates who are known to hold that access for this category, and say in overallReasoning what access the work needs.';
  } else if (reason.code === 'escalate') {
    block += escalationLines(reason.escalation || null);
  }
  block += '\nTreat this reason as context for choosing the next person — do not mention it in agentBriefingHtml.';
  return block;
}
