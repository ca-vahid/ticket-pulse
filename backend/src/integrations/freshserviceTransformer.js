import { createHash } from 'crypto';
import logger from '../utils/logger.js';
import { FRESHSERVICE_TZ_TO_IANA } from '../config/constants.js';
import { cleanDisplayName } from '../utils/textEncoding.js';
import { fsConversationEntryId } from '../utils/fsEntryId.js';
import { fsSystemConversationKind } from '../utils/fsSystemConversation.js';
import { stripFlattenedQuoteHeader, stripQuotedHtml, stripQuotedText } from '../utils/replyQuoteStripper.js';
import { decodeEntities } from '../utils/htmlText.js';
import {
  FALLBACK_STATUS_LABELS,
  boundNameForFsStatus,
  boundFsStatusForName,
  fsLabelForStatus,
  titleCaseStatusLabel,
} from '../utils/fsStatusBindings.js';

/**
 * Transform FreshService API data to our database schema
 */

/**
 * Map FreshService status ID to status string. 2–5 are FreshService's fixed
 * statuses. Anything above is tenant-defined: the workspace's bound registry
 * name wins (utils/fsStatusBindings.js). 6 used to read "Waiting on Customer"
 * (FreshService's DEFAULT label), but this tenant calls it "Pending response",
 * and those tickets fell out of every open count (23 Sep 2026).
 */
const STATUS_MAP = {
  2: 'Open',
  3: 'Pending',
  4: 'Resolved',
  5: 'Closed',
  ...FALLBACK_STATUS_LABELS,
};

/**
 * Ticket Pulse status name for a FreshService status id, per workspace:
 * bound registry name → fixed map → FreshService's own label (title case,
 * from the last status-choice sync) → 'Open' (last resort, as before).
 * @param {number} statusId
 * @param {{ workspaceId?: number|null, fsWorkspaceId?: number|string|null }} [scope]
 */
export function statusNameForFsStatus(statusId, scope = {}) {
  const id = Number(statusId);
  const bound = boundNameForFsStatus(id, scope);
  if (bound) return bound;
  if (STATUS_MAP[id]) return STATUS_MAP[id];
  const label = fsLabelForStatus(id, scope);
  if (label) return titleCaseStatusLabel(label);
  return 'Open';
}

/**
 * Map FreshService priority ID to priority number
 */
const PRIORITY_MAP = {
  1: 1, // Low
  2: 2, // Medium
  3: 3, // High
  4: 4, // Urgent
};

function normalizeCustomFieldValue(value, lookupMap = null) {
  if (value === undefined || value === null || value === '') return null;
  const candidates = [];
  if (typeof value === 'object') {
    candidates.push(value.id, value.value, value.name, value.label, value.bo_display_id);
  } else {
    candidates.push(value);
  }

  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const mapped = lookupMap?.get(String(candidate));
    if (mapped) return mapped;
  }

  if (typeof value === 'object') {
    return value.value || value.name || value.label || null;
  }
  return String(value);
}

function normalizeEmailList(value) {
  const items = Array.isArray(value) ? value : [value];
  const emails = [];
  for (const item of items) {
    const email = String(item || '').trim();
    if (!email || !email.includes('@')) continue;
    if (emails.some((candidate) => candidate.toLowerCase() === email.toLowerCase())) continue;
    emails.push(email);
  }
  return emails;
}

/**
 * Transform FreshService ticket to our database format
 * @param {Object} fsTicket - FreshService ticket object
 * @returns {Object} Transformed ticket data
 */
export function transformTicket(fsTicket, {
  categoryCustomField = 'security',
  tpSkillCustomField = 'lf_ticket_pulse_category',
  tpSubskillCustomField = 'lf_ticket_pulse_subcategory',
  tpSkillLookupMap = null,
  tpSubskillLookupMap = null,
  workspaceId = null,
} = {}) {
  if (!fsTicket || !fsTicket.id) {
    logger.warn('Invalid FreshService ticket data');
    return null;
  }

  try {
    return {
      freshserviceTicketId: fsTicket.id,
      subject: fsTicket.subject || 'No Subject',
      description: fsTicket.description || null,
      // FreshService's plain text keeps codes like &quot; (Dec 2026): decoded once here.
      descriptionText: decodeEntities(fsTicket.description_text || null) || null,
      status: fsTicket.deleted ? 'Deleted' : fsTicket.spam ? 'Spam'
        : statusNameForFsStatus(fsTicket.status, { workspaceId, fsWorkspaceId: fsTicket.workspace_id ?? null }),
      // Explicit FS flags (TU-3d): only detail payloads carry them. The
      // repository treats "absent" as "never downgrade a Spam/Deleted row".
      spam: typeof fsTicket.spam === 'boolean' ? fsTicket.spam : undefined,
      deleted: typeof fsTicket.deleted === 'boolean' ? fsTicket.deleted : undefined,
      priority: PRIORITY_MAP[fsTicket.priority] || 3,
      ticketType: fsTicket.type || null,
      assignedTechId: null,
      assignedFreshserviceId: fsTicket.responder_id || null,
      isSelfPicked: false,
      requesterName: fsTicket.requester?.name || null,
      requesterEmail: fsTicket.requester?.email || null,
      requesterId: fsTicket.requester_id ? BigInt(fsTicket.requester_id) : null,
      createdAt: fsTicket.created_at ? new Date(fsTicket.created_at) : new Date(),
      assignedAt: fsTicket.assigned_at ? new Date(fsTicket.assigned_at) : null,
      // FreshService v2 API puts these in `stats`, not at top-level. The
      // top-level fields are usually null, which previously broke the
      // CSAT sync's candidate query.
      resolvedAt: (fsTicket.stats?.resolved_at || fsTicket.resolved_at)
        ? new Date(fsTicket.stats?.resolved_at || fsTicket.resolved_at)
        : null,
      closedAt: (fsTicket.stats?.closed_at || fsTicket.closed_at)
        ? new Date(fsTicket.stats?.closed_at || fsTicket.closed_at)
        : null,
      dueBy: fsTicket.due_by ? new Date(fsTicket.due_by) : null,
      frDueBy: fsTicket.fr_due_by ? new Date(fsTicket.fr_due_by) : null,
      updatedAt: fsTicket.updated_at ? new Date(fsTicket.updated_at) : new Date(),
      freshserviceUpdatedAt: fsTicket.updated_at ? new Date(fsTicket.updated_at) : null,
      // FreshService approval status rides the ticket payload; a payload without the
      // field (undefined) leaves the stored value alone, an explicit null clears it.
      fsApprovalStatus: fsTicket.approval_status === undefined ? undefined : (fsTicket.approval_status ?? null),
      fsApprovalStatusName: fsTicket.approval_status_name === undefined ? undefined : (fsTicket.approval_status_name ?? null),
      source: fsTicket.source || null,
      toEmails: normalizeEmailList(fsTicket.to_emails),
      ccEmails: normalizeEmailList(fsTicket.cc_emails),
      replyCcEmails: normalizeEmailList(fsTicket.reply_cc_emails),
      fwdEmails: normalizeEmailList(fsTicket.fwd_emails),
      category: fsTicket.category || null,
      subCategory: fsTicket.sub_category || null,
      // QA 10-22 #2: FreshService tags (undefined when the payload has none, so nothing is cleared).
      fsTags: Array.isArray(fsTicket.tags) ? fsTicket.tags : undefined,
      ticketCategory: fsTicket.custom_fields?.[categoryCustomField] || null,
      tpSkill: normalizeCustomFieldValue(fsTicket.custom_fields?.[tpSkillCustomField], tpSkillLookupMap),
      tpSubskill: normalizeCustomFieldValue(fsTicket.custom_fields?.[tpSubskillCustomField], tpSubskillLookupMap),
      department: fsTicket.department?.name || null,
      isEscalated: fsTicket.is_escalated || false,
      groupId: fsTicket.group_id ? BigInt(fsTicket.group_id) : null,
      // Time tracking - Logged work hours (would need separate /time_entries API call)
      timeSpentMinutes: null,
      billableMinutes: null,
      nonBillableMinutes: null,
      // Resolution time - Available in stats field
      resolutionTimeSeconds: fsTicket.stats?.resolution_time_in_secs || null,
      // First response — FreshService's own stat (gap plan P4.1). This is the
      // authoritative source; unlocks the gated first-response analytics.
      firstPublicAgentReplyAt: fsTicket.stats?.first_responded_at
        ? new Date(fsTicket.stats.first_responded_at)
        : null,
      // First assigned time - Will be populated by activity analysis
      firstAssignedAt: null, // Populated later in sync process
    };
  } catch (error) {
    logger.error('Error transforming ticket:', error);
    return null;
  }
}

/**
 * Transform FreshService agent to our database format
 * @param {Object} fsAgent - FreshService agent object
 * @param {number|string} workspaceId - Optional workspace ID
 * @returns {Object} Transformed technician data
 */
export function transformAgent(fsAgent, workspaceId = null) {
  if (!fsAgent || !fsAgent.id) {
    logger.warn('Invalid FreshService agent data');
    return null;
  }

  try {
    // Determine workspace ID from agent's workspace_ids array or use provided one
    let agentWorkspaceId = workspaceId;
    if (!agentWorkspaceId && fsAgent.workspace_ids && fsAgent.workspace_ids.length > 0) {
      agentWorkspaceId = fsAgent.workspace_ids[0]; // Use first workspace
    }

    // NOTE: We don't sync location from FreshService anymore
    // Location is manually managed in the Visuals page
    // This prevents FreshService syncs from overwriting manually set locations

    return {
      freshserviceId: fsAgent.id,
      name: `${fsAgent.first_name || ''} ${fsAgent.last_name || ''}`.trim() || 'Unknown',
      email: fsAgent.email || null,
      timezone: FRESHSERVICE_TZ_TO_IANA[fsAgent.time_zone] || fsAgent.time_zone || 'America/Vancouver',
      // location: explicitly NOT included - managed manually
      workspaceId: agentWorkspaceId ? BigInt(agentWorkspaceId) : null,
      isActive: fsAgent.active !== undefined ? fsAgent.active : true,
    };
  } catch (error) {
    logger.error('Error transforming agent:', error);
    return null;
  }
}

/**
 * Analyze ticket activities to determine full assignment history.
 *
 * Emits:
 *  - events[]    – every agent assign / unassign / group change as a typed event
 *  - episodes[]  – one entry per ownership period (assign → unassign/reassign/close)
 *  - legacy fields (isSelfPicked, assignedBy, firstAssignedAt, assignmentHistory)
 *    kept for backward-compat but isSelfPicked now reflects the CURRENT owner.
 *
 * @param {Array} activities - FreshService ticket activities
 * @returns {Object} Full assignment analysis
 */
export function analyzeTicketActivities(activities) {
  const empty = {
    isSelfPicked: false,
    assignedBy: null,
    firstAssignedAt: null,
    assignmentHistory: [],
    firstPublicAgentReplyAt: null,
    events: [],
    episodes: [],
    currentEpisode: null,
    currentIsSelfPicked: false,
    rejectionCount: 0,
    groupChanges: [],
  };

  if (!activities || !Array.isArray(activities) || activities.length === 0) {
    return empty;
  }

  const sortedActivities = [...activities].sort(
    (a, b) => new Date(a.created_at) - new Date(b.created_at),
  );

  const events = [];
  const assignmentHistory = [];
  const groupChanges = [];
  let firstPublicAgentReplyAt = null;

  for (const activity of sortedActivities) {
    // Detect first public agent reply
    if (!firstPublicAgentReplyAt) {
      const isIncoming = activity.incoming === true;
      const isPrivate = activity.private === true;
      const hasMessageBody =
        (typeof activity.body_text === 'string' && activity.body_text.trim().length > 0) ||
        (typeof activity.body === 'string' && activity.body.trim().length > 0) ||
        (typeof activity.note === 'string' && activity.note.trim().length > 0);
      if (!isIncoming && !isPrivate && hasMessageBody && activity.created_at) {
        firstPublicAgentReplyAt = new Date(activity.created_at);
      }
    }

    if (!activity.content) continue;
    const content = activity.content;
    const actorName = activity.actor?.name || null;
    const actorFsId = activity.actor?.id || null;
    const timestamp = new Date(activity.created_at);

    // Agent assignments: "set Agent as <name>" or "set Agent as none"
    // FreshService often combines: "set Agent as X and set Group as Y"
    const agentMatch = content.match(/set Agent as (.+?)(?:\s+and\s+set\s+|$)/);
    if (agentMatch) {
      let assignedTo = agentMatch[1].trim();
      // Clean trailing "and set Group..." that may leak past the regex
      assignedTo = assignedTo.replace(/\s+and\s+set\s+.*/i, '').trim();

      if (assignedTo.toLowerCase() === 'none') {
        events.push({
          type: 'rejected',
          timestamp,
          actorName,
          actorFsId,
          agentName: null,
        });
        logger.debug(`Rejection detected: Actor="${actorName}" unassigned ticket at ${timestamp.toISOString()}`);
      } else {
        const isSelf = actorName && actorName === assignedTo;
        events.push({
          type: isSelf ? 'self_picked' : 'coordinator_assigned',
          timestamp,
          actorName,
          actorFsId,
          agentName: assignedTo,
        });

        assignmentHistory.push({
          timestamp,
          assignedBy: actorName,
          assignedTo,
        });

        logger.debug(`Assignment: Actor="${actorName}", Assigned="${assignedTo}" (${isSelf ? 'self' : 'coord'}) at ${timestamp.toISOString()}`);
      }
    }

    // Workflow-driven "set Agent as none" inside sub_contents (FS escalation workflows)
    if (activity.sub_contents && Array.isArray(activity.sub_contents)) {
      for (const sc of activity.sub_contents) {
        if (typeof sc === 'string' && /^set Agent as none$/i.test(sc.trim())) {
          // Only emit if we didn't already emit a rejection from the main content
          if (!agentMatch || agentMatch[1].trim().toLowerCase() !== 'none') {
            events.push({
              type: 'rejected',
              timestamp,
              actorName: actorName || 'Ticket Workflow',
              actorFsId,
              agentName: null,
              source: 'workflow_sub_content',
            });
          }
        }
      }
    }

    // Group changes: "set Group as <name>"
    const groupMatch = content.match(/set Group as (.+?)(?:\s+and\s+set\s+|$)/);
    if (groupMatch) {
      let groupName = groupMatch[1].trim();
      // FS chains several sets in one line — "set Group as Accounts Payable,
      // set Type as Incident" / "… and set Status as Open" (TU-3f): keep only
      // the group name.
      groupName = groupName.replace(/\s*,\s*(?:and\s+)?set\s+.*/i, '').replace(/\s+and\s+set\s+.*/i, '').trim();
      const isNone = groupName.toLowerCase() === 'none';
      events.push({
        type: 'group_changed',
        timestamp,
        actorName,
        actorFsId,
        groupName: isNone ? null : groupName,
      });
      groupChanges.push({
        timestamp,
        actorName,
        groupName: isNone ? null : groupName,
      });
    }
  }

  // --- Build episodes from events ---
  const episodes = [];
  let currentHolder = null; // { agentName, startedAt, startMethod, startAssignedByName }

  for (const evt of events) {
    if (evt.type === 'self_picked' || evt.type === 'coordinator_assigned') {
      // Close previous episode if open
      if (currentHolder) {
        episodes.push({
          ...currentHolder,
          endedAt: evt.timestamp,
          endMethod: 'reassigned',
          endActorName: evt.actorName,
        });
      }
      currentHolder = {
        agentName: evt.agentName,
        startedAt: evt.timestamp,
        startMethod: evt.type,
        startAssignedByName: evt.type === 'coordinator_assigned' ? evt.actorName : null,
      };
    } else if (evt.type === 'rejected') {
      if (currentHolder) {
        episodes.push({
          ...currentHolder,
          endedAt: evt.timestamp,
          endMethod: 'rejected',
          endActorName: evt.actorName,
        });
        currentHolder = null;
      }
    }
  }

  // If there is still an open holder, mark as still_active
  if (currentHolder) {
    episodes.push({
      ...currentHolder,
      endedAt: null,
      endMethod: 'still_active',
      endActorName: null,
    });
  }

  const currentEpisode = episodes.length > 0 ? episodes[episodes.length - 1] : null;
  const rejectionCount = episodes.filter((e) => e.endMethod === 'rejected').length;

  // --- Derive legacy fields for backward-compat ---
  // isSelfPicked now reflects the CURRENT owner's acquisition method
  const currentIsSelfPicked = currentEpisode?.endMethod === 'still_active' && currentEpisode?.startMethod === 'self_picked';

  const firstAssignment = assignmentHistory.length > 0 ? assignmentHistory[0] : null;
  const firstAssignedAt = firstAssignment ? firstAssignment.timestamp : null;

  // assignedBy: for the current episode (not the first one) if coordinator-assigned
  const assignedBy = currentIsSelfPicked
    ? null
    : (currentEpisode?.startAssignedByName || firstAssignment?.assignedBy || null);

  return {
    isSelfPicked: currentIsSelfPicked,
    assignedBy,
    firstAssignedAt,
    assignmentHistory,
    firstPublicAgentReplyAt,
    events,
    episodes,
    currentEpisode,
    currentIsSelfPicked,
    rejectionCount,
    groupChanges,
  };
}

/**
 * Transform FreshService ticket activity to our database format
 * @param {Object} fsActivity - FreshService activity/conversation object
 * @param {number} ticketId - Our internal ticket ID
 * @returns {Object} Transformed activity data
 */
export function transformTicketActivity(fsActivity, ticketId) {
  if (!fsActivity || !ticketId) {
    logger.warn('Invalid activity or ticket ID');
    return null;
  }

  try {
    // Determine activity type based on FreshService data
    let activityType = 'note';
    if (fsActivity.incoming) {
      activityType = 'customer_reply';
    } else if (fsActivity.private) {
      activityType = 'note';
    } else if (fsActivity.body_text?.includes('assigned')) {
      activityType = 'assigned';
    } else if (fsActivity.body_text?.includes('status')) {
      activityType = 'status_changed';
    }

    return {
      ticketId,
      activityType,
      fromTechId: null, // Will be resolved with tech mapping
      toTechId: null, // Will be resolved with tech mapping
      oldStatus: null,
      newStatus: null,
      oldPriority: null,
      newPriority: null,
      note: fsActivity.body_text || null,
      createdAt: fsActivity.created_at ? new Date(fsActivity.created_at) : new Date(),
    };
  } catch (error) {
    logger.error('Error transforming ticket activity:', error);
    return null;
  }
}

function inferThreadEventType(fsActivity) {
  const content = String(fsActivity?.content || '');
  if (fsActivity?.incoming) return 'customer_reply';
  if (fsActivity?.private) return 'private_note';
  if (/set Agent as /i.test(content)) return 'assignment_event';
  if (/set Group as /i.test(content)) return 'group_event';
  if (/set Status as /i.test(content)) return 'status_event';
  if (
    (typeof fsActivity?.body_text === 'string' && fsActivity.body_text.trim().length > 0)
    || (typeof fsActivity?.body === 'string' && fsActivity.body.trim().length > 0)
    || (typeof fsActivity?.note === 'string' && fsActivity.note.trim().length > 0)
  ) {
    return 'public_reply';
  }
  return 'activity';
}

function buildThreadExternalEntryId(fsActivity) {
  if (fsActivity?.id) {
    return `fs-activity:${fsActivity.id}`;
  }

  const fingerprint = {
    created_at: fsActivity?.created_at || null,
    content: fsActivity?.content || null,
    body_text: fsActivity?.body_text || null,
    actor_id: fsActivity?.actor?.id || null,
    actor_name: fsActivity?.actor?.name || null,
    incoming: fsActivity?.incoming === true,
    private: fsActivity?.private === true,
  };

  return `fs-fallback:${createHash('sha1').update(JSON.stringify(fingerprint)).digest('hex')}`;
}

/**
 * Transform a FreshService activity into a durable thread-entry record.
 * Used for long-term review/analytics, not the lightweight TicketActivity table.
 *
 * @param {Object} fsActivity
 * @param {Object} context
 * @param {number} context.ticketId
 * @param {number} context.workspaceId
 * @returns {Object|null}
 */
export function transformTicketThreadEntry(fsActivity, { ticketId, workspaceId }) {
  if (!fsActivity || !ticketId || !workspaceId) {
    logger.warn('Invalid thread activity context');
    return null;
  }

  try {
    const visibility = fsActivity.private === true
      ? 'private'
      : fsActivity.incoming === true
        ? 'customer'
        : 'public';

    return {
      ticketId,
      workspaceId,
      externalEntryId: buildThreadExternalEntryId(fsActivity),
      source: 'freshservice_activity',
      eventType: inferThreadEventType(fsActivity),
      actorName: fsActivity.actor?.name || null,
      actorEmail: fsActivity.actor?.email || null,
      actorFreshserviceId: fsActivity.actor?.id ? BigInt(fsActivity.actor.id) : null,
      incoming: fsActivity.incoming === undefined ? null : fsActivity.incoming === true,
      isPrivate: fsActivity.private === undefined ? null : fsActivity.private === true,
      visibility,
      title: fsActivity.title || null,
      content: fsActivity.content || null,
      bodyHtml: fsActivity.body || null,
      bodyText: fsActivity.body_text || fsActivity.note || null,
      occurredAt: fsActivity.created_at ? new Date(fsActivity.created_at) : new Date(),
      rawPayload: fsActivity,
    };
  } catch (error) {
    logger.error('Error transforming ticket thread entry:', error);
    return null;
  }
}

export function transformTicketThreadEntries(fsActivities, context) {
  if (!Array.isArray(fsActivities)) {
    logger.warn('Invalid thread activities array');
    return [];
  }

  return fsActivities
    .map(activity => transformTicketThreadEntry(activity, context))
    .filter(Boolean);
}

/**
 * Transform a FreshService conversation entry (note or reply) into a
 * TicketThreadEntry row. Conversations carry the actual reply / note body
 * text — the `/activities` endpoint only carries the *event* of a note
 * being added, not its body. Both shapes converge on the same TicketThread
 * row so the daily review can read them uniformly.
 *
 * @param {Object} conversation - A FreshService conversation object
 * @param {Object} context
 * @param {number} context.ticketId
 * @param {number} context.workspaceId
 */
/**
 * FS conversation `from_email` is often a raw RFC-822 header like
 * `"Andrii Grynik" <it@bgcengineering.ca>` — storing it verbatim made agent
 * replies render with a quoted-junk name, a wrong avatar, and no technician
 * match (QA 07-08). Split it into { name, email }.
 */
export function parseRfc822Address(raw) {
  // Display names can arrive RFC 2047-encoded ('=?utf-8?Q?...?=') and/or as
  // UTF-8-mis-decoded mojibake ('RÃ³genes') — clean both before parsing
  // (FR 08-05 item 2).
  const value = cleanDisplayName(String(raw || '').trim());
  if (!value) return { name: null, email: null };
  const match = value.match(/^"?([^"<]*)"?\s*<([^>]+)>$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^['"]+|['"]+$/g, '') || null,
      email: match[2].trim().toLowerCase() || null,
    };
  }
  if (value.includes('@')) return { name: null, email: value.toLowerCase() };
  return { name: value, email: null };
}

export function transformTicketConversationEntry(conversation, { ticketId, workspaceId }) {
  if (!conversation || !ticketId || !workspaceId) return null;

  try {
    const isPrivate = conversation.private === true;
    // A line FreshService wrote itself ("<Name> has submitted the survey
    // response") arrives flagged incoming. It is a system event, not the
    // requester writing in (QA 10-13 #5).
    const systemKind = fsSystemConversationKind(conversation);
    const isIncoming = conversation.incoming === true && !systemKind;
    const visibility = isPrivate ? 'private' : (isIncoming ? 'customer' : 'public');
    const eventType = systemKind
      ? 'activity'
      : isPrivate
        ? 'private_note'
        : isIncoming
          ? 'customer_reply'
          : 'public_reply';

    // Canonical stamp shared with the live write + reconcile (Phase DR1) —
    // the SAME conversation must always land on the SAME row.
    const externalEntryId = conversation.id
      ? fsConversationEntryId(conversation.id)
      : `fs-conversation-fallback:${createHash('sha1').update(JSON.stringify({
        created_at: conversation.created_at || null,
        body: conversation.body || null,
        body_text: conversation.body_text || null,
        user_id: conversation.user_id || null,
      })).digest('hex')}`;

    // QA 10-16 (#245244): a requester's reply can carry the whole earlier
    // thread when FreshService does not find the cut. Keep what they wrote;
    // the full mail stays in rawPayload. Only incoming requester replies —
    // notes and forwards quote on purpose.
    const trimQuoted = eventType === 'customer_reply';
    const bodyHtml = trimQuoted ? stripQuotedHtml(conversation.body || '') || null : (conversation.body || null);
    // The plain text is cut only when the HTML showed a real quote block (or
    // there is no HTML): text alone can't tell a quote from a pasted bounce.
    const htmlCut = trimQuoted && bodyHtml !== (conversation.body || null);
    const bodyText = trimQuoted && (htmlCut || !conversation.body)
      ? stripFlattenedQuoteHeader(stripQuotedText(conversation.body_text || '')) || null
      : (conversation.body_text || null);
    const trimmed = trimQuoted && (bodyHtml !== (conversation.body || null) || bodyText !== (conversation.body_text || null));

    return {
      ticketId,
      workspaceId,
      externalEntryId,
      source: 'freshservice_conversation',
      eventType,
      // from_email can be a raw '"Name" <addr>' header — parse it; the FS user
      // object (when present) is the most authoritative identity.
      ...(() => {
        if (systemKind) return { actorName: 'FreshService', actorEmail: null, authorType: 'system' };
        const parsed = parseRfc822Address(conversation.from_email || conversation.support_email);
        return {
          actorName: cleanDisplayName(conversation.user?.name) || parsed.name || parsed.email || null,
          actorEmail: (conversation.user?.email || parsed.email || null),
        };
      })(),
      actorFreshserviceId: conversation.user_id && !systemKind ? BigInt(conversation.user_id) : null,
      incoming: isIncoming,
      isPrivate,
      visibility,
      title: conversation.subject || null,
      content: null,
      bodyHtml,
      bodyText: decodeEntities(bodyText),
      occurredAt: conversation.created_at ? new Date(conversation.created_at) : new Date(),
      rawPayload: systemKind
        ? { ...conversation, tpSystemKind: systemKind }
        : trimmed ? { ...conversation, tpQuotedHistoryTrimmed: true } : conversation,
    };
  } catch (error) {
    logger.error('Error transforming ticket conversation entry:', error);
    return null;
  }
}

export function transformTicketConversationEntries(conversations, context) {
  if (!Array.isArray(conversations)) {
    logger.warn('Invalid conversations array');
    return [];
  }
  return conversations
    .map((c) => transformTicketConversationEntry(c, context))
    .filter(Boolean);
}

/**
 * Batch transform tickets
 * @param {Array} fsTickets - Array of FreshService tickets
 * @returns {Array} Array of transformed tickets
 */
export function transformTickets(fsTickets, options = {}) {
  if (!Array.isArray(fsTickets)) {
    logger.warn('Invalid tickets array');
    return [];
  }

  return fsTickets
    .map(ticket => transformTicket(ticket, options))
    .filter(ticket => ticket !== null);
}

/**
 * Batch transform agents
 * @param {Array} fsAgents - Array of FreshService agents
 * @param {number|string} workspaceId - Optional workspace ID to filter by
 * @returns {Array} Array of transformed technicians
 */
export function transformAgents(fsAgents, workspaceId = null) {
  if (!Array.isArray(fsAgents)) {
    logger.warn('Invalid agents array');
    return [];
  }

  // Filter by workspace if specified
  let filteredAgents = fsAgents;
  if (workspaceId !== null) {
    const workspaceIdNum = Number(workspaceId);
    filteredAgents = fsAgents.filter(agent => {
      return agent.workspace_ids && agent.workspace_ids.includes(workspaceIdNum);
    });
    logger.info(`Filtered ${filteredAgents.length} agents from ${fsAgents.length} by workspace ${workspaceIdNum}`);
  }

  return filteredAgents
    .map(agent => transformAgent(agent, workspaceId))
    .filter(agent => agent !== null);
}

/**
 * Map FreshService responder IDs to our internal technician IDs
 * @param {Array} tickets - Tickets with assignedFreshserviceId
 * @param {Map} freshserviceIdToInternalIdMap - Map of FreshService ID to internal ID
 * @returns {Array} Tickets with assignedTechId populated
 */
export function mapTechnicianIds(tickets, freshserviceIdToInternalIdMap) {
  if (!Array.isArray(tickets) || !freshserviceIdToInternalIdMap) {
    return tickets;
  }

  return tickets.map(ticket => {
    if (ticket.assignedFreshserviceId) {
      const internalId = freshserviceIdToInternalIdMap.get(
        Number(ticket.assignedFreshserviceId),
      );
      if (internalId) {
        ticket.assignedTechId = internalId;
      }
    }
    return ticket;
  });
}

/**
 * Get status string from FreshService status ID
 * @param {number} statusId - FreshService status ID
 * @param {{ workspaceId?: number|null, fsWorkspaceId?: number|string|null }} [scope] - binds tenant statuses (6 → "Pending Response")
 * @returns {string} Status string
 */
export function getStatusString(statusId, scope = {}) {
  return statusNameForFsStatus(statusId, scope);
}

/**
 * Get priority number from FreshService priority ID
 * @param {number} priorityId - FreshService priority ID
 * @returns {number} Priority number
 */
export function getPriorityNumber(priorityId) {
  return PRIORITY_MAP[priorityId] || 3;
}

/**
 * Convert a status label to a FreshService status ID. This module is
 * workspace-less, so custom labels resolve via the caller-supplied BASE
 * status (Phase 8c — callers look it up in the workspace registry:
 * statusService.baseStatusOf/resolveBaseStatus). Unknown labels with no
 * resolvable base return null — callers must OMIT the field, never ship the
 * old silent Open(2) fallback (it reopened tickets whose label FS didn't
 * know).
 * @param {string} status - Status label ('Open', 'Needs Rework', …)
 * @param {{ baseStatus?: string|null }} [options] - registry-resolved base
 * @returns {number|null} FreshService status ID, or null when unmappable
 */
export function getStatusId(status, { baseStatus = null, workspaceId = null } = {}) {
  // A registry row bound to a FreshService status sends THAT id: "Pending
  // Response" → 6, so FreshService's own pending-response rules run (it used
  // to fall back to its base and send 3, 23 Sep 2026).
  const bound = boundFsStatusForName(status, { workspaceId });
  if (bound !== null) return bound;
  const key = String(status ?? '').trim().toLowerCase();
  const direct = Object.entries(STATUS_MAP).find(([_id, str]) => str.toLowerCase() === key);
  if (direct) return Number(direct[0]);
  if (baseStatus) {
    const viaBase = Object.entries(STATUS_MAP).find(([id, str]) => Number(id) <= 5 && str === baseStatus);
    if (viaBase) return Number(viaBase[0]);
  }
  return null;
}

/**
 * Convert priority number to FreshService priority ID
 * @param {number} priority - Priority number
 * @returns {number} FreshService priority ID
 */
export function getPriorityId(priority) {
  return priority >= 1 && priority <= 4 ? priority : 3; // Default to High
}
