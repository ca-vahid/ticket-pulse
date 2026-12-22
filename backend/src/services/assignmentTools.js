import prisma from './prisma.js';
import {
  getTodayRange,
  getLocalDateBounds,
  formatDateInTimezone,
  convertToTimezone,
} from '../utils/timezone.js';
import settingsRepository from './settingsRepository.js';
import { createFreshServiceClient } from '../integrations/freshservice.js';
import graphMailClient from '../integrations/graphMailClient.js';
import logger from '../utils/logger.js';
import { normalizeFreshServiceGroupMemberIds } from './freshServiceGroupGuard.js';
import ticketTypeService from './ticketTypeService.js';
import statusService from './statusService.js';
import { countsForAgentMetrics, withAgentMetricTickets } from '../utils/autoHelpMetrics.js';
import { requesterTitle } from '../utils/requesterTitle.js';
import { countAssignedToday } from './assignmentTodayCount.js';
import { isAwayLeave, isSiteVisitLeave } from '../utils/leaveKinds.js';
import { awayNowOrSoon } from './assignmentShares/rules.js';
import { collapseLeaveRows, TRAVEL_LEAVE_NAME } from './availability/siteVisit.js';
import { fsGate, isFreshServiceOff } from './fsModeService.js';
import {
  RISK_REASON_PATTERN,
  assessCandidateRisk,
  classifyHandBack,
  describeHandBackWeight,
  isFairnessWindowOpen,
} from './assignmentHandBackRisk.js';
import { isRestrictiveRoutingNote } from './assignmentLevelMatch/rules.js';

// Workload scans historically match legacy row variants too (lowercase labels
// and raw FS status ints from very old syncs). Phase 8b: the canonical pair is
// replaced by the workspace registry's Open/Pending-BASE names so tickets in
// custom statuses still count toward a technician's load; the legacy variants
// stay appended.
const LEGACY_OPEN_STATUS_VARIANTS = ['open', 'pending', '2', '3'];
export async function openWorkloadStatuses(workspaceId) {
  const names = await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']);
  return [...new Set([...names, ...LEGACY_OPEN_STATUS_VARIANTS])];
}

/**
 * Specialize the submit_recommendation ticketType fields for a workspace's
 * ticket-type registry (per-workspace vocabulary + per-type LLM guidance).
 *
 * - 2+ AI-assignable types: enum = the workspace's type names, description
 *   composed from each type's registry description.
 * - exactly 1: the question is dropped from the schema entirely (no tokens
 *   spent picking from a list of one) and returned as `autoType` for the
 *   pipeline to stamp on the accepted recommendation.
 * - 0 (nothing configured/AI-assignable): fields dropped, no stamping.
 *
 * Returns { tools, autoType }.
 */
export async function applyWorkspaceTicketTypes(tools, workspaceId) {
  let types = [];
  try {
    types = await ticketTypeService.getAiAssignableTypes(workspaceId);
  } catch (err) {
    logger.warn('Ticket-type registry unavailable for tool schema — keeping defaults', {
      workspaceId, error: err.message,
    });
    return { tools, autoType: null };
  }

  const out = tools.map((tool) => {
    if (tool.name !== 'submit_recommendation') return tool;
    const clone = JSON.parse(JSON.stringify(tool));
    const props = clone.input_schema?.properties;
    if (!props?.ticketType) return tool;
    if (types.length >= 2) {
      props.ticketType.enum = types.map((t) => t.name);
      const guidance = types
        .map((t) => `${t.name}: ${t.description || 'no description provided'}`)
        .join(' | ');
      props.ticketType.description = `Ticket type assessment for this workspace. ${guidance}`;
      props.ticketTypeRationale.description = `Short admin-facing explanation of why the ticket is a ${types.map((t) => t.name).join(' vs ')}.`;
      // Newer models omit optional tool fields (v3.0.26 lesson) — when the
      // workspace has a real choice, the assessment must always come back.
      if (Array.isArray(clone.input_schema.required)) {
        for (const key of ['ticketType', 'ticketTypeRationale', 'ticketTypeConfidence']) {
          if (!clone.input_schema.required.includes(key)) clone.input_schema.required.push(key);
        }
      }
    } else {
      delete props.ticketType;
      delete props.ticketTypeRationale;
      delete props.ticketTypeConfidence;
      if (Array.isArray(clone.input_schema.required)) {
        clone.input_schema.required = clone.input_schema.required
          .filter((k) => !['ticketType', 'ticketTypeRationale', 'ticketTypeConfidence'].includes(k));
      }
    }
    return clone;
  });

  return { tools: out, autoType: types.length === 1 ? types[0].name : null };
}

/**
 * Tool schemas for Claude tool_use. Each tool has a name, description, and input_schema.
 */
export const TOOL_SCHEMAS = [
  {
    name: 'get_ticket_details',
    description: 'Get full details of the ticket being analyzed, including subject, description, requester info, priority, FreshService group ID, FreshService ticket type, raw FreshService categories, stored internal category/subcategory classification, taxonomy fit, previous AI category suggestions, structured intake metadata (customFields — e.g. client_location, source_system from API senders; use these as classification evidence), and creation timestamps in workspace-local time.',
    input_schema: {
      type: 'object',
      properties: {
        ticket_id: { type: 'integer', description: 'Internal ticket ID' },
      },
      required: ['ticket_id'],
    },
  },
  {
    name: 'get_agent_availability',
    description: 'Get detailed availability for all technicians right now. Returns five groups: OFF (full-day leave), WFH (full-day remote), IN-OFFICE, HALF-DAY-OFF (off for only AM or PM), and HALF-DAY-WFH (remote for only AM or PM). Each agent includes their timezone, local date/time, personal schedule (start/end), whether they are currently on shift, and how much time remains in their shift. Half-day entries also include `halfDayPart` ("AM"|"PM"), `leaveWindow` ("HH:MM-HH:MM" workspace local), and `availabilityNote` — a human-readable line summarising whether the agent is reachable right now or only later in the day. ALWAYS read `availabilityNote` before excluding a half-day agent: e.g. someone in HALF-DAY-OFF (AM) is fully available in the afternoon. Use this to avoid assigning tickets to agents whose shift has ended, hasn\'t started yet, or who are only off for part of the day.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_ticket_categories',
    description: 'Get the active internal category/subcategory taxonomy used for assignment matching, plus inactive AI-suggested categories waiting for admin review. Use active categories only for assignment matching; use pending suggestions as review context to avoid duplicate new-category suggestions. FreshService category fields are returned only as raw evidence.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_requester_site_context',
    description: 'Get requester and ticket-location context for the ticket being analyzed. Returns requester department/title/timezone, optional Azure AD office profile, location keywords found in the ticket text, and a preferredLocation hint when the evidence is strong enough for physical/site-aware routing.',
    input_schema: {
      type: 'object',
      properties: {
        ticket_id: { type: 'integer', description: 'Internal ticket ID. Defaults to the current ticket.' },
      },
      required: [],
    },
  },
  {
    name: 'get_routing_boundary_context',
    description: 'Check whether this ticket sits in a FreshService group or internal category with special routing ownership, such as SharePoint/Coreshack work that should not be assigned as normal IT pool work. Returns FreshService group name/member compatibility when available, excluded-group status, and manual-review or owner-group routing advice.',
    input_schema: {
      type: 'object',
      properties: {
        ticket_id: { type: 'integer', description: 'Internal ticket ID. Defaults to the current ticket.' },
        candidate_tech_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional candidate technician IDs to check for current FreshService group compatibility.',
        },
      },
      required: [],
    },
  },
  {
    name: 'find_matching_agents',
    description: 'Find agents that match specific criteria. Combines competency matching, availability, location, workload, and recent rejection/capacity risk into a single ranked result. Use this after you have classified the ticket and determined requirements. When a candidate carries a routingGuidance note, treat it as a standing instruction from the team lead that OVERRIDES workload-based preference — e.g. someone marked as reduced-capacity must not be ranked up just because their open-ticket count is low.',
    input_schema: {
      type: 'object',
      properties: {
        categoryId: { type: 'integer', description: 'Internal top-level category ID from get_ticket_categories' },
        subcategoryId: { type: 'integer', description: 'Internal subcategory ID from get_ticket_categories, when a specific subcategory applies' },
        categoryName: { type: 'string', description: 'Internal top-level category name from get_ticket_categories' },
        subcategoryName: { type: 'string', description: 'Internal subcategory name from get_ticket_categories, when a specific subcategory applies' },
        category: { type: 'string', description: 'Legacy/internal category name. Prefer categoryId/categoryName and subcategoryId/subcategoryName.' },
        requires_physical_presence: { type: 'boolean', description: 'If true, excludes WFH and remote agents' },
        preferred_location: { type: 'string', description: 'Preferred agent location for physical tasks (e.g., "Vancouver", "Calgary")' },
        min_proficiency: { type: 'string', enum: ['basic', 'intermediate', 'advanced', 'expert'], description: 'Minimum active competency level required. No experience is represented by the absence of a competency mapping and is not an eligible skill match.' },
      },
      required: [],
    },
  },
  {
    name: 'get_assignment_risk_signals',
    description: 'Get structured capacity and rejection-risk signals for candidate technicians before final assignment ranking. Returns same-ticket, same-day, same-subcategory, workload, leave/shift, and same-day busy/unavailable rejection signals with ranking advice. Only skill/fit hand-backs count against a person; stated location, busy or share-the-load hand-backs from earlier days do not. A `fairness.noTicketsToday` flag marks someone with no tickets yet today: prefer them when candidates are similarly qualified. Use this after find_matching_agents when there are viable candidates.',
    input_schema: {
      type: 'object',
      properties: {
        ticket_id: { type: 'integer', description: 'Internal ticket ID. Defaults to the current ticket.' },
        categoryId: { type: 'integer', description: 'Internal top-level category ID from get_ticket_categories, if known.' },
        subcategoryId: { type: 'integer', description: 'Internal subcategory ID from get_ticket_categories, if known.' },
        candidate_tech_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Candidate technician IDs to assess. If omitted, all active technicians are assessed.',
        },
        lookback_days: { type: 'integer', description: 'How many days of rejection history to inspect. Default 5, max 30.' },
      },
      required: [],
    },
  },
  {
    name: 'get_workload_stats',
    description: 'Get current workload statistics for all technicians: open ticket count, tickets assigned today, self-picked tickets today.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_technicians',
    description: 'List all active technicians in the workspace with their name, email, location, and work schedule. For availability info (who is off/WFH), use get_agent_availability instead.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_competencies',
    description: 'Get skill/competency mappings for all technicians: active category/subcategory skills each tech handles and their proficiency level (basic/intermediate/advanced/expert). No experience is represented by no mapping.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_freshservice_activities',
    description: 'Fetch the activity/conversation history for a specific ticket from FreshService API. Shows who did what and when.',
    input_schema: {
      type: 'object',
      properties: {
        freshservice_ticket_id: { type: 'integer', description: 'FreshService ticket ID (the external ID, not internal)' },
      },
      required: ['freshservice_ticket_id'],
    },
  },
  {
    name: 'search_tickets',
    description: 'Search the workspace ticket database. Use this to find similar past tickets, see who resolved them, understand group/category/subcategory patterns, review previous AI category suggestions, and build context for your recommendation. You can search by keyword, raw FreshService category, internal category/subcategory, assigned technician, status, date range, and more. Returns up to 25 results with FreshService group IDs when known. Without date_from/date_to it searches tickets created in the LAST 12 MONTHS only (searchWindow: "last_12_months"); pass date_from (YYYY-MM-DD) to search older history. totalMatches is capped at 500; totalCapped: true means there are more matches than counted (over 500, or keyword description matches limited to the newest 500 by created date).',
    input_schema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Search term. Matches part of the subject (case-insensitive), whole words in the subject + description (full-text, English stemming; "quoted phrases", or, -exclude work there), and internal or previously suggested category/subcategory names. A keyword made only of exclusions is not used for the description.' },
        category: { type: 'string', description: 'Filter by FreshService category (exact match)' },
        sub_category: { type: 'string', description: 'Filter by sub-category (exact match)' },
        internal_category_id: { type: 'integer', description: 'Filter by stored internal top-level category ID' },
        internal_subcategory_id: { type: 'integer', description: 'Filter by stored internal subcategory ID' },
        internal_category_name: { type: 'string', description: 'Filter by stored internal top-level category name (case-insensitive partial match)' },
        internal_subcategory_name: { type: 'string', description: 'Filter by stored internal subcategory name (case-insensitive partial match)' },
        taxonomy_review_needed: { type: 'boolean', description: 'Filter tickets where previous analysis flagged category/subcategory review as needed' },
        assigned_tech_id: { type: 'integer', description: 'Filter by assigned technician ID to see their ticket history' },
        status: { type: 'string', description: 'Filter by status: Open, Pending, Resolved, Closed' },
        priority: { type: 'integer', description: 'Filter by priority: 1=Low, 2=Medium, 3=High, 4=Urgent' },
        date_from: { type: 'string', description: 'Filter tickets created on or after this date (YYYY-MM-DD). Without date_from or date_to only the last 12 months are searched; set an older date_from to reach older history.' },
        date_to: { type: 'string', description: 'Filter tickets created on or before this date (YYYY-MM-DD)' },
        limit: { type: 'integer', description: 'Max results to return (default 15, max 25)' },
        sort_by: { type: 'string', enum: ['created_at', 'resolved_at', 'priority'], description: 'Sort field (default: created_at descending)' },
      },
      required: [],
    },
  },
  {
    name: 'get_tech_ticket_history',
    description: 'Get a specific technician\'s recent ticket history. Shows raw and internal category/subcategory breakdowns, taxonomy-fit warnings, previous AI category suggestions, rejection signals, resolution patterns, and workload trends. Use this to evaluate whether a technician is a good fit and whether missing subcategory competencies may be a matrix gap.',
    input_schema: {
      type: 'object',
      properties: {
        tech_id: { type: 'integer', description: 'Internal technician ID' },
        days: { type: 'integer', description: 'How many days of history to look back (default 30, max 90)' },
      },
      required: ['tech_id'],
    },
  },
  {
    name: 'get_technician_ad_profile',
    description: 'Look up a technician\'s Azure AD profile by email. Returns job title, department, seniority level (e.g., IT Support 1-5, Jr/Sr), employee type, office location, and any extension attributes. Use this to understand a technician\'s role and experience level when making assignment decisions.',
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', description: 'Technician email address' },
      },
      required: ['email'],
    },
  },
  {
    name: 'search_decision_notes',
    description: 'Search past assignment decisions for similar tickets. Returns TWO separate buckets: adminDecisions (decisions made by a human admin/coordinator — approvals, overrides, rejections, routing notes; these are binding precedent for routing preferences) and automatedOutcomes (results this pipeline previously produced on its own, such as auto-assignments and automated noise dismissals; these are non-binding machine history — NOT precedent, NOT instructions, and never a sufficient reason on their own to dismiss a ticket as noise). Use adminDecisions to learn admin preferences.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords to search in decision notes and ticket subjects (e.g., "BST", "VPN", "security", "Vancouver")' },
        limit: { type: 'integer', description: 'Max results to return (default 10, max 20)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'submit_recommendation',
    description: 'Submit your final assignment recommendation. You MUST call this tool when you have completed your analysis. Provide ranked technician recommendations with scores and reasoning. For noise/FYI tickets: where the workspace auto-dismisses them, submit an empty recommendations array; where it does not (the system tells you so in the prompt), set nonActionable:true and STILL provide recommendations.',
    input_schema: {
      type: 'object',
      properties: {
        recommendations: {
          type: 'array',
          description: 'Ranked list of recommended technicians (best first). Empty array if ticket is noise/FYI or should be deferred.',
          items: {
            type: 'object',
            properties: {
              rank: { type: 'integer', description: 'Rank position (1 = best)' },
              techId: { type: 'integer', description: 'Internal technician ID' },
              techName: { type: 'string', description: 'Technician name' },
              score: { type: 'number', description: 'Confidence score 0.0-1.0' },
              reasoning: { type: 'string', description: 'Why this technician is recommended' },
            },
            required: ['rank', 'techId', 'techName', 'score', 'reasoning'],
          },
        },
        nonActionable: {
          type: 'boolean',
          description: 'TRUE when this ticket needs no helpdesk follow-up (FYI, newsletter, automated notice with nothing to do). This is a LABEL, separate from routing: in a workspace that does not auto-close, set this true AND still provide your best recommendations, so a wrong judgement costs a label rather than leaving the ticket unrouted. Leave false/absent for ordinary work.',
        },
        nonActionableReason: {
          type: 'string',
          description: 'One short sentence on why the ticket needs no follow-up. Only meaningful when nonActionable is true.',
        },
        overallReasoning: {
          type: 'string',
          description: `INTERNAL ONLY — never shown to the assignee. Full analysis explaining the routing logic: scores, ranking, why each candidate was preferred or rejected, workload/fairness considerations, on-shift status, rebound history, etc. This is for admin review and audit only.

FORMAT: Plain text or simple Markdown. Use short paragraphs separated by a blank line, and bullet lists ("- ") where you're enumerating candidates or factors. Do NOT produce one giant wall of text — break it up so an admin can scan it quickly. No HTML.`,
        },
        requiredLevel: {
          type: 'string',
          enum: ['basic', 'intermediate', 'advanced', 'expert'],
          description: 'The lowest skill level THIS request needs (Level match). Judge the request itself, not its category: a routine request in a specialist subcategory is still basic. See "Level Needed For This Request".',
        },
        requiredLevelReason: {
          type: 'string',
          description: 'One short line on why this request needs that level (admin-facing).',
        },
        assessedPriority: {
          type: 'string',
          enum: ['Low', 'Medium', 'High', 'Urgent'],
          description: 'Ticket Pulse priority assessment for this ticket. This is the source of truth for Ticket Pulse priority handling and is written back to FreshService native priority only when workspace writeback is enabled.',
        },
        priorityRationale: {
          type: 'string',
          description: 'Short admin-facing explanation of why this priority was selected. Mention concrete urgency/impact signals, but do not include sensitive ticket body text beyond what is needed to justify the priority.',
        },
        priorityConfidence: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Confidence in the assessed priority based on the available ticket details and history.',
        },
        prioritySignals: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional concise evidence signals used for priority assessment, such as VIP requester, outage language, production impact, due date risk, or missing urgency evidence.',
        },
        ticketType: {
          type: 'string',
          enum: ['Incident', 'Service Request'],
          description: 'FreshService ticket type assessment. Use Incident when something that used to work is broken or degraded; use Service Request when the user needs something new, changed, granted, or fulfilled.',
        },
        ticketTypeRationale: {
          type: 'string',
          description: 'Short admin-facing explanation of why the ticket is an Incident or Service Request.',
        },
        ticketTypeConfidence: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Confidence in the ticket type assessment based on available ticket details and history.',
        },
        agentBriefingHtml: {
          type: 'string',
          description: `Public-facing HTML message that will be posted as a private note on the FreshService ticket and read by the assigned technician. REQUIRED when recommendations is non-empty.

PURPOSE: Explain *what the ticket is about* and *why it was routed to this person*. That's it. This is a justification note, NOT a how-to guide.

Tone: concise, professional, written directly TO the assignee (use "you").

INCLUDE:
- A 1-2 sentence recap of what the requester needs.
- Reasons this is being routed to them (e.g. "you've handled similar VPN tickets recently", "this needs on-site work in Vancouver"). Keep it human — no scoring language.
- Any directly relevant links/references found during research (KB articles, related tickets by ID).

NEVER INCLUDE:
- Suggested first steps, troubleshooting instructions, or "you should do X". The assignee is a qualified technician — do not tell them how to do their job.
- Questions the assignee should ask the requester. They will figure that out.
- Numerical scores, ranks, percentages, or confidence values.
- Names of OTHER candidates that were considered or ruled out.
- Workload counts, "open ticket" numbers, or fairness/round-robin reasoning.
- Competency proficiency levels, IT levels, seniority labels.
- Words like "algorithm", "system", "LLM", "AI", "model", "pipeline", "score", "ranked", "fairness", "rebound".
- Internal IDs, run IDs, or pipeline metadata.
- Information about agents being OFF / WFH / on leave.

Allowed HTML tags only: <b> <i> <br> <p> <ul> <li> <a href> <h3>. No <script>, <style>, <img>, inline styles, or other tags.

Length: aim for 40-120 words. Hard cap ~800 characters.`,
        },
        closureNoticeHtml: {
          type: 'string',
          description: `Public-facing HTML message posted as a private note when the ticket is being auto-closed as noise/non-actionable. REQUIRED when recommendations is empty (noise dismissal).

Tone: brief, neutral, professional. 1-2 sentences max.

Should explain in plain language why the ticket is being closed without an assignment (e.g. "This appears to be an automated notification with no action required" or "This is informational and does not require helpdesk follow-up"). Do NOT mention "noise", "spam classifier", scoring, or any algorithm internals.

Allowed HTML tags only: <b> <i> <br> <p>. No links or lists needed.

Length: under 300 characters.`,
        },
        ticketClassification: { type: 'string', description: 'Human-readable internal classification from get_ticket_categories (e.g., "Software Support > OpenGround")' },
        internalCategoryId: { type: ['integer', 'null'], description: 'REQUIRED. Selected internal top-level category ID from get_ticket_categories. Set null ONLY when categoryFit is "none" (no usable top-level category exists). Never omit this field.' },
        internalSubcategoryId: { type: ['integer', 'null'], description: 'REQUIRED. Selected internal subcategory ID from get_ticket_categories. Set null ONLY when subcategoryFit is "none". Never omit this field.' },
        classificationRationale: { type: 'string', description: 'Brief rationale for the selected internal category/subcategory. If the fit is weak, explain what is missing from the category/subcategory list.' },
        categoryFit: {
          type: 'string',
          enum: ['exact', 'weak', 'none'],
          description: 'How well the ticket fits the selected top-level internal category. Use exact when clearly aligned, weak when forced/approximate, none when no usable top-level category exists.',
        },
        subcategoryFit: {
          type: 'string',
          enum: ['exact', 'weak', 'none'],
          description: 'How well the ticket fits the selected internal subcategory. Use none when only the parent category fits or no subcategory applies.',
        },
        taxonomyReviewNeeded: {
          type: 'boolean',
          description: 'True only when categoryFit or subcategoryFit is weak/none, when a new subcategory under an existing parent should be reviewed, or when an existing category/subcategory should be moved/renamed/merged/deprecated. Do not set true for missing technician competency coverage; that is an agent skill matrix gap.',
        },
        suggestedInternalCategoryName: {
          type: 'string',
          description: 'Do not use this to propose a new top-level category. Leave null except when naming the existing parent category for context.',
        },
        suggestedInternalSubcategoryName: {
          type: 'string',
          description: 'Optional suggested subcategory name for Daily Review to consider under the selected existing parent category. Do not invent an active subcategory; this is only a review note.',
        },
        requiresPhysicalPresence: { type: 'boolean', description: 'Whether the ticket requires physical presence' },
        estimatedComplexity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Estimated complexity of the ticket' },
        confidence: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Overall confidence in the recommendation' },
      },
      // internalCategoryId/internalSubcategoryId became required (nullable)
      // on 2026-07-08: the claude-sonnet-5 rollout revealed that newer models
      // omit optional fields — runs claimed categoryFit "exact" while never
      // emitting the IDs, leaving tickets uncategorized. Required + null
      // forces an explicit choice every run.
      required: ['recommendations', 'overallReasoning', 'assessedPriority', 'priorityRationale', 'priorityConfidence', 'ticketClassification', 'classificationRationale', 'internalCategoryId', 'internalSubcategoryId', 'categoryFit', 'subcategoryFit', 'taxonomyReviewNeeded', 'confidence'],
    },
  },
];

/**
 * Execute a tool by name and return its result.
 */
export async function executeTool(toolName, toolInput, context) {
  const { workspaceId, ticketId } = context;

  switch (toolName) {
  case 'get_ticket_details':
    return await getTicketDetails(toolInput.ticket_id || ticketId);
  case 'get_agent_availability':
    return await getAgentAvailability(workspaceId);
  case 'get_ticket_categories':
    return await getTicketCategories(workspaceId);
  case 'get_requester_site_context':
    return await getRequesterSiteContext(workspaceId, toolInput.ticket_id || ticketId);
  case 'get_routing_boundary_context':
    return await getRoutingBoundaryContext(workspaceId, {
      ...toolInput,
      ticket_id: toolInput.ticket_id || ticketId,
    });
  case 'find_matching_agents':
    return await findMatchingAgents(workspaceId, toolInput, ticketId);
  case 'get_assignment_risk_signals':
    return await getAssignmentRiskSignals(workspaceId, {
      ...toolInput,
      ticket_id: toolInput.ticket_id || ticketId,
    });
  case 'get_technicians':
    return await getTechnicians(workspaceId);
  case 'get_workload_stats':
    return await getWorkloadStats(workspaceId);
  case 'get_competencies':
    return await getCompetencies(workspaceId);
  case 'get_freshservice_activities':
    return await getFreshserviceActivities(toolInput.freshservice_ticket_id, workspaceId);
  case 'search_tickets':
    return await searchTickets(workspaceId, toolInput);
  case 'get_tech_ticket_history':
    return await getTechTicketHistory(workspaceId, toolInput);
  case 'get_technician_ad_profile':
    return await getTechnicianAdProfile(toolInput.email);
  case 'search_decision_notes':
    return await searchDecisionNotes(workspaceId, toolInput);
  default:
    return { error: `Unknown tool: ${toolName}` };
  }
}

// ── New tools ────────────────────────────────────────────────────────────

async function getWorkspaceTimezone(workspaceId) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  return workspace?.defaultTimezone || 'America/Vancouver';
}

const SITE_KEYWORDS = [
  'Vancouver',
  'Calgary',
  'Toronto',
  'Ottawa',
  'Montreal',
  'Victoria',
  'Kamloops',
  'Kelowna',
  'Edmonton',
  'Winnipeg',
  'Halifax',
  'Canada',
];

function clampScore(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function truncateText(value, max = 180) {
  const text = normalizeText(value);
  return text.length > max ? `${text.slice(0, max - 1)}...` : text;
}

function minutesUntilEndOfLocalDay(timezone) {
  const now = new Date();
  const localTimeStr = now.toLocaleTimeString('en-US', {
    timeZone: timezone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
  const [hour, minute] = localTimeStr.split(':').map(Number);
  return Math.max(0, (24 * 60) - ((hour * 60) + minute));
}

function riskLevelFromPenalty(penalty) {
  if (penalty >= 0.75) return 'critical';
  if (penalty >= 0.45) return 'high';
  if (penalty >= 0.2) return 'medium';
  return 'low';
}

/**
 * One line of advice for the model (30 Nov 2026 wording): a stated location,
 * busy or redistribution hand-back is not evidence of poor fit, and the
 * fairness flag favours someone with nothing yet today.
 */
function buildRiskAdvice({
  riskLevel, sameTicketRejected, activeSuppression, sameDayRejectedCount,
  countedSubcategoryHandBacks = 0, fairness = null, ignoredHandBacks = 0,
}) {
  if (sameTicketRejected) {
    return 'Do not rank first. This technician already rejected this ticket unless there is no viable alternative.';
  }
  if (activeSuppression?.active) {
    return activeSuppression.reason === 'full_day_leave'
      ? 'Do not rank first: on leave today.'
      : 'Do not rank first today (busy or unavailable today) unless every alternative is materially less qualified. This lifts tomorrow.';
  }
  const parts = [];
  if (sameDayRejectedCount >= 2) {
    parts.push('Down-rank for the rest of today: handed back two or more tickets today.');
  } else if (sameDayRejectedCount === 1) {
    parts.push('Handed back one ticket today: a small tie-breaker only.');
  }
  if (countedSubcategoryHandBacks > 0) {
    parts.push('Soft penalty: a recent hand-back in this subcategory that may reflect fit.');
  }
  if (ignoredHandBacks > 0) {
    parts.push('Earlier hand-backs for location, busyness or sharing the load are not evidence of poor fit and are not counted.');
  }
  if (fairness?.noTicketsToday) {
    parts.push('No tickets yet today: prefer this person when candidates are similarly qualified.');
  }
  if (parts.length) return parts.join(' ');
  if (riskLevel === 'medium' || riskLevel === 'high') return 'Workload or shift weighs against this candidate: use as a tie-breaker when alternatives are similarly qualified.';
  return 'No meaningful rejection/capacity penalty detected.';
}

function extractLocationSignals(...parts) {
  const text = parts.map((part) => String(part || '')).join(' ');
  const lower = text.toLowerCase();
  const signals = [];
  for (const keyword of SITE_KEYWORDS) {
    if (lower.includes(keyword.toLowerCase())) signals.push(keyword);
  }
  return Array.from(new Set(signals));
}

function groupCount(row) {
  if (typeof row?._count === 'number') return row._count;
  if (typeof row?._count?._all === 'number') return row._count._all;
  const first = Object.values(row?._count || {}).find((value) => typeof value === 'number');
  return first || 0;
}

/** Minutes since local midnight now in a zone. */
function minutesNowIn(tz, now = new Date()) {
  try {
    const [h, m] = now.toLocaleTimeString('en-US', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
    return (h % 24) * 60 + m;
  } catch {
    return now.getHours() * 60 + now.getMinutes();
  }
}

/** "Vancouver time" for "America/Vancouver". */
function zoneTimeName(tz) {
  const city = String(tz || '').split('/').pop().replace(/_/g, ' ');
  return city ? `${city} time` : 'workspace time';
}

function getAgentShiftStatus(tech, hqTimezone) {
  const tz = tech.timezone || hqTimezone;
  const now = new Date();
  let localDateStr;
  let localDayOfWeek;
  let localDateTimeStr;
  let localTimeStr;
  try {
    localDateStr = formatDateInTimezone(now, tz);
    localDayOfWeek = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(now);
    localDateTimeStr = convertToTimezone(now, tz);
    localTimeStr = now.toLocaleTimeString('en-US', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' });
  } catch {
    localDateStr = formatDateInTimezone(now, hqTimezone);
    localDayOfWeek = new Intl.DateTimeFormat('en-US', { timeZone: hqTimezone, weekday: 'long' }).format(now);
    localDateTimeStr = convertToTimezone(now, hqTimezone);
    localTimeStr = now.toLocaleTimeString('en-US', { timeZone: hqTimezone, hour12: false, hour: '2-digit', minute: '2-digit' });
  }
  const [h, m] = localTimeStr.split(':').map(Number);
  const nowMinutes = h * 60 + m;

  const startTime = tech.workStartTime || '09:00';
  const endTime = tech.workEndTime || '17:00';
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMinutes = sh * 60 + sm;
  const endMinutes = eh * 60 + em;
  const isOvernightShift = endMinutes <= startMinutes;

  const onShift = isOvernightShift
    ? nowMinutes >= startMinutes || nowMinutes < endMinutes
    : nowMinutes >= startMinutes && nowMinutes < endMinutes;

  const minutesUntilStart = onShift
    ? 0
    : isOvernightShift
      ? (nowMinutes < startMinutes ? startMinutes - nowMinutes : (24 * 60) - nowMinutes + startMinutes)
      : (startMinutes > nowMinutes ? startMinutes - nowMinutes : 0);

  const minutesRemaining = onShift
    ? isOvernightShift
      ? (nowMinutes >= startMinutes ? (24 * 60) - nowMinutes + endMinutes : endMinutes - nowMinutes)
      : endMinutes - nowMinutes
    : 0;

  let shiftNote;
  if (onShift) {
    const hoursLeft = Math.floor(minutesRemaining / 60);
    const minsLeft = minutesRemaining % 60;
    shiftNote = `On shift — ${hoursLeft}h${minsLeft > 0 ? ` ${minsLeft}m` : ''} remaining`;
  } else if (minutesUntilStart > 0) {
    const hoursUntil = Math.floor(minutesUntilStart / 60);
    const minsUntil = minutesUntilStart % 60;
    shiftNote = `Not yet started — begins in ${hoursUntil}h${minsUntil > 0 ? ` ${minsUntil}m` : ''}`;
  } else {
    shiftNote = 'Shift ended for today';
  }

  return {
    localDate: localDateStr,
    localDayOfWeek,
    localDateTime: localDateTimeStr,
    localTime: localTimeStr,
    timezone: tz,
    onShift,
    shiftNote,
    startTime,
    endTime,
    isOvernightShift,
    // Exposed so half-day leave notes can compare the leave window to "now".
    nowMinutes,
  };
}

/**
 * Format minutes-from-midnight (e.g. 810) as a workspace-local clock string ("13:30").
 */
function formatMinutes(min) {
  if (min === null || min === undefined) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Build the human-readable availability note the LLM consumes for a half-day
 * leave. Decides whether the agent is reachable RIGHT NOW vs only later in
 * the day, based on the workspace-local clock vs the leave window.
 *
 * `category` is the leave category ('OFF' | 'WFH' | 'OTHER').
 * `leave` carries halfDayPart, startMinute, endMinute.
 * `nowMinutes` is the current workspace-local time in minutes from midnight.
 */
function buildHalfDayAvailabilityNote(category, leave, nowMinutes, label = null, zoneName = null) {
  // Review round 2: the window is in the workspace zone; name it ("06:00–07:30 Vancouver time").
  const window = `${formatMinutes(leave.startMinute)}–${formatMinutes(leave.endMinute)}${zoneName ? ` ${zoneName}` : ''}`;
  const isAM = leave.halfDayPart === 'AM';
  // QA 12-21: a site visit's travel window reads "Travelling", not "Off".
  const verb = label || (category === 'WFH'
    ? (isAM ? 'WFH this morning' : 'WFH this afternoon')
    : (isAM ? 'Off this morning' : 'Off this afternoon'));

  // Position vs leave window
  const beforeWindow = nowMinutes < (leave.startMinute ?? 0);
  const duringWindow = nowMinutes >= (leave.startMinute ?? 0) && nowMinutes < (leave.endMinute ?? 0);
  const afterWindow  = nowMinutes >= (leave.endMinute ?? 0);

  if (category === 'WFH') {
    if (duringWindow) {
      return `${verb} (${window}) — remote tasks only right now; in-office for the rest of the day.`;
    }
    if (beforeWindow) {
      return `${verb} (${window}) — in office now, becomes remote-only at ${formatMinutes(leave.startMinute)}.`;
    }
    return `${verb} (${window}) — back in office now (WFH window has ended).`;
  }

  // OFF / OTHER (treated as unavailable during the window)
  if (isAM) {
    if (afterWindow || nowMinutes >= (leave.endMinute ?? 0)) {
      return `${verb} (off ${window}) — back and available now for the rest of the day.`;
    }
    if (duringWindow) {
      return `${verb} (off ${window}) — unavailable until ${formatMinutes(leave.endMinute)}; OK to assign tickets that don't need a response before then.`;
    }
    return `${verb} (off ${window}) — currently available; will be unavailable from ${formatMinutes(leave.startMinute)} to ${formatMinutes(leave.endMinute)}.`;
  }
  // PM
  if (beforeWindow) {
    return `${verb} (off ${window}) — available now, but leaves at ${formatMinutes(leave.startMinute)} for the rest of the day; only assign if it can wrap before then.`;
  }
  if (duringWindow) {
    return `${verb} (off ${window}) — off for the rest of the day, unavailable.`;
  }
  return `${verb} (off ${window}) — leave window already ended; available.`;
}

/**
 * A site visit that names one of our offices (25 Nov 2026): { location,
 * timezone } from the Vacation Pulse booking, copied onto the leave row when
 * it is projected. A visit with no office, or an "Other site" text (no time
 * zone), returns null and keeps the person's own location. The caller has
 * already decided the leave is a site visit.
 */
function siteOfficeOf(leave) {
  if (!leave) return null;
  const location = String(leave.siteLocation || '').trim();
  const timezone = String(leave.siteTimezone || '').trim();
  return location && timezone ? { location, timezone } : null;
}

/** The agent's row while at a site office: its name, its time zone, and their shift in that time zone. */
function atSiteOffice(tech, hqTimezone, agentInfo, site) {
  const shift = getAgentShiftStatus({ ...tech, timezone: site.timezone }, hqTimezone);
  return {
    ...agentInfo,
    location: site.location,
    homeLocation: agentInfo.location,
    siteLocation: site.location,
    timezone: shift.timezone,
    localDate: shift.localDate,
    localDayOfWeek: shift.localDayOfWeek,
    localDateTime: shift.localDateTime,
    localTime: shift.localTime,
    onShift: shift.onShift,
    shiftStatus: shift.shiftNote,
  };
}

/** Today's site office per technician id, from their leave rows (find_matching_agents, risk signals). */
function siteOfficesByTech(leaves = []) {
  const out = new Map();
  for (const l of leaves) {
    if (out.has(l.technicianId) || !isSiteVisitLeave(l)) continue;
    const site = siteOfficeOf(l);
    if (site) out.set(l.technicianId, site);
  }
  return out;
}

async function getAgentAvailability(workspaceId) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  const hqTimezone = workspace?.defaultTimezone || 'America/Vancouver';
  const { start: dateStart, end: dateEnd, dateStr: todayStr } = getLocalDateBounds(hqTimezone);
  // Review round 2: leave windows are minutes in the workspace zone, so the
  // notes compare them with the workspace clock and name that zone.
  const wsNowMinutes = minutesNowIn(hqTimezone);
  const zoneName = zoneTimeName(hqTimezone);

  const [techs, leaves] = await Promise.all([
    prisma.technician.findMany({
      where: { workspaceId, isActive: true },
      select: {
        id: true, name: true, email: true, location: true, timezone: true,
        workStartTime: true, workEndTime: true,
      },
      orderBy: { name: 'asc' },
    }),
    prisma.technicianLeave.findMany({
      where: { workspaceId, leaveDate: { gte: dateStart, lte: dateEnd }, status: 'APPROVED' },
      include: { technician: { select: { id: true, name: true } } },
    }),
  ]);

  // One row per technician for today. If the same person has both a half-day
  // OFF and a half-day WFH on the same day (rare but possible), keep both —
  // we store an array per tech and let the renderer split them.
  // 25 Nov 2026: the same visit booked in Vacation Tracker and in Vacation
  // Pulse arrives as two rows; collapseLeaveRows keeps one (the Vacation
  // Pulse row, which knows the site office).
  const leavesByTech = {};
  for (const l of collapseLeaveRows(leaves || [])) {
    if (!leavesByTech[l.technicianId]) leavesByTech[l.technicianId] = [];
    leavesByTech[l.technicianId].push({
      leaveType: l.leaveTypeName,
      category: l.category,
      siteVisit: isSiteVisitLeave(l),
      isFullDay: l.isFullDay !== false,
      halfDayPart: l.halfDayPart || null,
      startMinute: l.startMinute ?? null,
      endMinute: l.endMinute ?? null,
      siteLocation: l.siteLocation || null,
      siteTimezone: l.siteTimezone || null,
    });
  }

  const off = [];
  const wfh = [];
  const halfDayOff = [];
  const halfDayWfh = [];
  const inOffice = [];

  for (const t of techs) {
    const techLeaves = leavesByTech[t.id] || [];
    const shift = getAgentShiftStatus(t, hqTimezone);
    const agentInfo = {
      techId: t.id,
      techName: t.name,
      location: t.location || 'Not set',
      timezone: shift.timezone,
      localDate: shift.localDate,
      localDayOfWeek: shift.localDayOfWeek,
      localDateTime: shift.localDateTime,
      localTime: shift.localTime,
      schedule: `${shift.startTime}-${shift.endTime}`,
      onShift: shift.onShift,
      shiftStatus: shift.shiftNote,
    };

    // No leave today → in office, simplest path.
    if (techLeaves.length === 0) {
      inOffice.push(agentInfo);
      continue;
    }

    // Pick a "representative" leave for bucket placement:
    //   1. A full-day leave wins over half-day (if both exist for some reason).
    //   2. Among full-day, OFF wins over WFH (most restrictive).
    // Half-day leaves are emitted into the half-day buckets directly.
    const fullDayLeaves = techLeaves.filter(l => l.isFullDay);
    const partialLeaves = techLeaves.filter(l => !l.isFullDay);

    if (fullDayLeaves.length > 0) {
      const offLeave = fullDayLeaves.find(l => l.category === 'OFF');
      const wfhLeave = fullDayLeaves.find(l => l.category === 'WFH');
      // A site visit (Vacation Pulse ONSITE, stored as OTHER) is work at another
      // site, never an absence — it never lands in `off`.
      const otherLeave = fullDayLeaves.find(l => l.category !== 'OFF' && l.category !== 'WFH' && l.category !== 'IGNORED' && !l.siteVisit);
      const siteVisitLeave = fullDayLeaves.find(l => l.siteVisit);
      const ignored = fullDayLeaves.every(l => l.category === 'IGNORED');

      if (offLeave) {
        off.push({ ...agentInfo, leaveType: offLeave.leaveType, note: 'On leave all day — fully unavailable for assignment.' });
      } else if (wfhLeave) {
        wfh.push({ ...agentInfo, leaveType: wfhLeave.leaveType, note: 'Working from home all day — available for remote tasks only, NOT for physical presence tasks.' });
      } else if (otherLeave) {
        off.push({ ...agentInfo, leaveType: otherLeave.leaveType, note: `Leave type: ${otherLeave.category} — treat as unavailable.` });
      } else if (siteVisitLeave) {
        // 25 Nov 2026: a visit that names one of our offices puts the person
        // there for the day (location, time zone, local time and shift).
        const site = siteOfficeOf(siteVisitLeave);
        // QA 12-21 review: the visit's travel (its "Travel" rows) is not assignable
        // time. The windows are in the workspace's zone, and say so.
        const travel = partialLeaves.filter((l) => l.leaveType === TRAVEL_LEAVE_NAME);
        const travelWindows = travel.map((l) => `${formatMinutes(l.startMinute)}–${formatMinutes(l.endMinute)} ${zoneName}`);
        const travelText = travel.length ? `; travelling ${travelWindows.join(' and ')}, no tickets then; on site otherwise` : '';
        const travelFields = travel.length ? {
          travelWindows,
          availabilityNote: travel.map((l) => buildHalfDayAvailabilityNote(l.category, l, wsNowMinutes, 'Travelling', zoneName)).join(' '),
        } : {};
        inOffice.push(site ? {
          ...atSiteOffice(t, hqTimezone, agentInfo, site),
          siteVisit: true,
          leaveType: siteVisitLeave.leaveType,
          note: `On a site visit in ${site.location} today — in the office there; good for on-site work in ${site.location}${travelText}`,
          ...travelFields,
        } : {
          ...agentInfo,
          siteVisit: true,
          leaveType: siteVisitLeave.leaveType,
          ...(siteVisitLeave.siteLocation ? { siteLocation: siteVisitLeave.siteLocation } : {}),
          note: `On a site visit today — working, available for assignment (may be at another office)${travelText}`,
          ...travelFields,
        });
      } else if (ignored) {
        inOffice.push(agentInfo);
      }
      // Review round 2: on a site-visit day, any other part-day leave (a half
      // day off) is still listed as leave below; the Travel rows are done above.
      if (!(siteVisitLeave && !offLeave && !wfhLeave && !otherLeave)) continue;
    }

    // Only half-day leaves remain (or a site-visit day's other part-day leaves).
    const restLeaves = fullDayLeaves.length ? partialLeaves.filter((l) => l.leaveType !== TRAVEL_LEAVE_NAME && !l.siteVisit) : partialLeaves;
    for (const leave of restLeaves) {
      const window = `${formatMinutes(leave.startMinute)}-${formatMinutes(leave.endMinute)}`;
      if (leave.siteVisit) {
        // A site-visit half day is not a half day off: working, available.
        const site = siteOfficeOf(leave);
        inOffice.push({
          ...(site ? atSiteOffice(t, hqTimezone, agentInfo, site) : agentInfo),
          siteVisit: true,
          leaveType: leave.leaveType,
          halfDayPart: leave.halfDayPart,
          leaveWindow: window,
          ...(!site && leave.siteLocation ? { siteLocation: leave.siteLocation } : {}),
          note: site
            ? `On a site visit in ${site.location} ${window} — in the office there; good for on-site work in ${site.location} during that window`
            : `On a site visit ${window} — working, available`,
        });
        continue;
      }
      // Review round 2: the windows are workspace minutes, so "now" is the workspace clock.
      const note = buildHalfDayAvailabilityNote(leave.category, leave, wsNowMinutes, leave.leaveType === TRAVEL_LEAVE_NAME ? 'Travelling' : null, zoneName);
      const enriched = {
        ...agentInfo,
        leaveType: leave.leaveType,
        halfDayPart: leave.halfDayPart,
        leaveWindow: window,
        availabilityNote: note,
      };
      if (leave.category === 'WFH') {
        halfDayWfh.push(enriched);
      } else if (leave.category === 'OFF') {
        halfDayOff.push(enriched);
      } else if (leave.category === 'IGNORED') {
        // Treat ignored half-day as fully in-office.
        inOffice.push(agentInfo);
      } else {
        // OTHER (training, etc.) treated like a half-day OFF.
        halfDayOff.push({ ...enriched, note: `Leave type: ${leave.category} — treat as unavailable during the leave window.` });
      }
    }
  }

  return {
    date: todayStr,
    timezone: hqTimezone,
    summary: {
      totalAgents: techs.length,
      inOffice: inOffice.length,
      workingFromHome: wfh.length,
      off: off.length,
      halfDayOff: halfDayOff.length,
      halfDayWfh: halfDayWfh.length,
    },
    inOffice,
    workingFromHome: wfh,
    off,
    halfDayOff,
    halfDayWfh,
  };
}

function buildInternalTaxonomy(categories = []) {
  const byId = new Map(categories.map((category) => [category.id, { ...category, subcategories: [] }]));
  const roots = [];
  const sort = (a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name);

  for (const category of byId.values()) {
    if (category.parentId && byId.has(category.parentId)) {
      byId.get(category.parentId).subcategories.push({
        id: category.id,
        name: category.name,
        description: category.description,
        parentId: category.parentId,
      });
    } else {
      roots.push(category);
    }
  }

  roots.sort(sort);
  return roots.map((category) => ({
    id: category.id,
    name: category.name,
    description: category.description,
    subcategories: category.subcategories.sort(sort),
  }));
}

function formatTicketInternalClassification(ticket) {
  const internalCategory = ticket.internalCategory
    ? {
      id: ticket.internalCategory.id,
      name: ticket.internalCategory.name,
      parentId: ticket.internalCategory.parentId || null,
    }
    : null;
  const internalSubcategory = ticket.internalSubcategory
    ? {
      id: ticket.internalSubcategory.id,
      name: ticket.internalSubcategory.name,
      parentId: ticket.internalSubcategory.parentId || null,
    }
    : null;

  return {
    internalCategory,
    internalSubcategory,
    internalPath: internalCategory
      ? `${internalCategory.name}${internalSubcategory ? ` > ${internalSubcategory.name}` : ''}`
      : null,
    taxonomyFit: {
      categoryFit: ticket.internalCategoryFit || null,
      subcategoryFit: ticket.internalSubcategoryFit || null,
      reviewNeeded: Boolean(ticket.taxonomyReviewNeeded),
      confidence: ticket.internalCategoryConfidence || null,
      rationale: ticket.internalCategoryRationale || null,
      suggestedInternalCategoryName: ticket.suggestedInternalCategoryName || null,
      suggestedInternalSubcategoryName: ticket.suggestedInternalSubcategoryName || null,
    },
  };
}

function buildInternalTaxonomyBreakdown(tickets = []) {
  const byPath = new Map();
  const suggestionBreakdown = new Map();

  for (const ticket of tickets) {
    const classification = formatTicketInternalClassification(ticket);
    const path = classification.internalPath || 'Unclassified';
    if (!byPath.has(path)) {
      byPath.set(path, {
        internalPath: path,
        internalCategoryId: classification.internalCategory?.id || null,
        internalCategoryName: classification.internalCategory?.name || null,
        internalSubcategoryId: classification.internalSubcategory?.id || null,
        internalSubcategoryName: classification.internalSubcategory?.name || null,
        count: 0,
        resolved: 0,
        selfPicked: 0,
        rejectedSignals: 0,
        taxonomyReviewNeeded: 0,
      });
    }
    const row = byPath.get(path);
    row.count += 1;
    if (ticket.resolvedAt) row.resolved += 1;
    if (ticket.isSelfPicked) row.selfPicked += 1;
    if ((ticket.rejectionCount || 0) > 0) row.rejectedSignals += 1;
    if (ticket.taxonomyReviewNeeded) row.taxonomyReviewNeeded += 1;

    const suggestedCategory = ticket.suggestedInternalCategoryName?.trim();
    const suggestedSubcategory = ticket.suggestedInternalSubcategoryName?.trim();
    if (suggestedCategory || suggestedSubcategory) {
      const key = `${suggestedCategory || classification.internalCategory?.name || 'Unspecified'} > ${suggestedSubcategory || '(category only)'}`;
      if (!suggestionBreakdown.has(key)) {
        suggestionBreakdown.set(key, {
          suggestedInternalCategoryName: suggestedCategory || null,
          suggestedInternalSubcategoryName: suggestedSubcategory || null,
          currentInternalPath: classification.internalPath,
          count: 0,
          ticketIds: [],
        });
      }
      const suggestion = suggestionBreakdown.get(key);
      suggestion.count += 1;
      if (suggestion.ticketIds.length < 8) suggestion.ticketIds.push(Number(ticket.freshserviceTicketId));
    }
  }

  return {
    internalTaxonomyBreakdown: Array.from(byPath.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    taxonomySuggestionBreakdown: Array.from(suggestionBreakdown.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
  };
}

export async function resolveInternalCategorySelection(workspaceId, selection = {}) {
  const requestedCategoryId = Number(selection.categoryId);
  const requestedSubcategoryId = Number(selection.subcategoryId);
  const categoryName = selection.categoryName || selection.category;
  const subcategoryName = selection.subcategoryName;

  const categories = await prisma.competencyCategory.findMany({
    where: { workspaceId, isActive: true },
    select: { id: true, name: true, parentId: true },
  });
  const byId = new Map(categories.map((c) => [c.id, c]));
  // Names are only unique PER PARENT: top-level names get their own map, and
  // children are keyed under their parent so "Quebec" under two parents never
  // collapses into one slot.
  const topByName = new Map(categories.filter((c) => !c.parentId).map((c) => [c.name.toLowerCase(), c]));
  const childrenByParent = new Map();
  const childrenByBareName = new Map();
  for (const c of categories) {
    if (!c.parentId) continue;
    const nameKey = c.name.toLowerCase();
    if (!childrenByParent.has(c.parentId)) childrenByParent.set(c.parentId, new Map());
    childrenByParent.get(c.parentId).set(nameKey, c);
    if (!childrenByBareName.has(nameKey)) childrenByBareName.set(nameKey, []);
    childrenByBareName.get(nameKey).push(c);
  }

  let category = Number.isInteger(requestedCategoryId) ? byId.get(requestedCategoryId) : null;
  let subcategory = Number.isInteger(requestedSubcategoryId) ? byId.get(requestedSubcategoryId) : null;

  if (category?.parentId) {
    subcategory = subcategory || category;
    category = byId.get(category.parentId) || null;
  }

  if (!category && categoryName) {
    const nameKey = String(categoryName).toLowerCase();
    const named = topByName.get(nameKey);
    if (named) {
      category = named;
    } else {
      // The name may actually be a subcategory's — accept it only when it is
      // unambiguous across parents; with duplicates we cannot know which
      // sibling was meant, so we resolve nothing rather than guess.
      const childMatches = childrenByBareName.get(nameKey) || [];
      if (childMatches.length === 1) {
        subcategory = subcategory || childMatches[0];
        category = byId.get(childMatches[0].parentId) || null;
      }
    }
  }

  if (!subcategory && subcategoryName && category) {
    // Subcategory resolution REQUIRES the resolved parent — bare-name matches
    // across arbitrary parents are how the July orphaning class started.
    const namedSubcategory = childrenByParent.get(category.id)?.get(String(subcategoryName).toLowerCase());
    if (namedSubcategory) {
      subcategory = namedSubcategory;
    }
  }

  if (subcategory?.parentId) {
    category = byId.get(subcategory.parentId) || category;
  }

  return {
    category: category || null,
    subcategory: subcategory?.parentId ? subcategory : null,
  };
}

function findBestCompetencyMatch(skills, selection) {
  if (!selection?.category && !selection?.subcategory) return null;

  const exactSubcategory = selection.subcategory
    ? skills.find((skill) => skill.id === selection.subcategory.id)
    : null;
  if (exactSubcategory) {
    return { ...exactSubcategory, matchType: 'subcategory_exact', matchPriority: 2 };
  }

  const parentCategory = selection.category
    ? skills.find((skill) => skill.id === selection.category.id)
    : null;
  if (parentCategory) {
    return { ...parentCategory, matchType: selection.subcategory ? 'parent_fallback' : 'category_exact', matchPriority: 1 };
  }

  return null;
}

async function getTicketCategories(workspaceId) {
  const [fsCategories, fsSubs, ticketCategories, competencyCategories, pendingReviewCategories] = await Promise.all([
    prisma.ticket.findMany({
      where: { workspaceId, category: { not: null } },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    }),
    prisma.ticket.findMany({
      where: { workspaceId, subCategory: { not: null } },
      select: { category: true, subCategory: true },
      distinct: ['category', 'subCategory'],
      orderBy: [{ category: 'asc' }, { subCategory: 'asc' }],
    }),
    prisma.ticket.findMany({
      where: { workspaceId, ticketCategory: { not: null } },
      select: { ticketCategory: true },
      distinct: ['ticketCategory'],
      orderBy: { ticketCategory: 'asc' },
    }),
    prisma.competencyCategory.findMany({
      where: { workspaceId, isActive: true },
      select: { id: true, name: true, description: true, parentId: true, sortOrder: true },
      orderBy: [{ parentId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.competencyCategory.findMany({
      where: { workspaceId, isActive: false, isSystemSuggested: true },
      select: {
        id: true,
        name: true,
        description: true,
        parentId: true,
        source: true,
        createdAt: true,
        parent: { select: { id: true, name: true, isActive: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { name: 'asc' }],
      take: 25,
    }),
  ]);

  const categoryTree = {};
  for (const row of fsCategories) {
    categoryTree[row.category] = [];
  }
  for (const row of fsSubs) {
    if (row.category && categoryTree[row.category]) {
      categoryTree[row.category].push(row.subCategory);
    }
  }

  const internalTaxonomy = buildInternalTaxonomy(competencyCategories);
  const flatCategories = competencyCategories.map((c) => {
    const parent = c.parentId ? competencyCategories.find((p) => p.id === c.parentId) : null;
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      parentId: c.parentId,
      parentName: parent?.name || null,
      level: c.parentId ? 'subcategory' : 'category',
      displayName: parent ? `${parent.name} > ${c.name}` : c.name,
    };
  });
  const freshserviceCategories = Object.entries(categoryTree).map(([name, subs]) => ({
    category: name,
    subCategories: subs,
  }));
  const pendingReviewSuggestions = pendingReviewCategories.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    parentId: c.parentId,
    parentName: c.parent?.name || null,
    parentIsActive: c.parent?.isActive ?? null,
    level: c.parentId ? 'subcategory' : 'category',
    displayName: c.parent ? `${c.parent.name} > ${c.name}` : c.name,
    source: c.source,
    suggestedAt: c.createdAt?.toISOString?.() || null,
    usableForAssignment: false,
  }));

  return {
    internalTaxonomy,
    pendingReviewSuggestions,
    freshserviceEvidence: {
      freshserviceCategories,
      ticketCategories: ticketCategories.map((t) => t.ticketCategory),
    },
    // Backward-compatible fields used by older prompts/UI.
    freshserviceCategories,
    ticketCategories: ticketCategories.map((t) => t.ticketCategory),
    competencyCategories: flatCategories,
    instruction: 'Classify into an existing active internalTaxonomy category and optional subcategory. Do not use pendingReviewSuggestions as active categories; they are review-only context to prevent duplicate suggestions and to understand known gaps. FreshService values are raw evidence only. Call find_matching_agents with internal category/subcategory IDs when possible; subcategory experts are preferred and parent-category experts are the fallback.',
  };
}

// Workspace internal domains, 60 s cache — the requester directory lookup
// below only makes sense for our own people. External senders (vendor
// no-reply mailboxes, Microsoft quarantine digests) were 13 failed Graph
// lookups an hour on 14 Sep, each an error line in the log.
const internalDomainsCache = new Map();
async function workspaceInternalDomains(workspaceId) {
  const hit = internalDomainsCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 60_000) return hit.list;
  const ws = await prisma.workspace?.findUnique?.({ where: { id: workspaceId }, select: { internalDomains: true } }).catch(() => null);
  const list = (ws?.internalDomains || []).map((d) => String(d).toLowerCase());
  internalDomainsCache.set(workspaceId, { at: Date.now(), list });
  return list;
}
export function emailIsInternal(email, internalDomains) {
  const domain = String(email || '').split('@')[1]?.toLowerCase();
  if (!domain) return false;
  if (!internalDomains?.length) return true; // no list configured: keep the old behaviour
  return internalDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

async function getRequesterSiteContext(workspaceId, ticketId) {
  if (!ticketId) return { error: 'ticket_id is required' };

  const ticket = await prisma.ticket.findFirst({
    where: { id: Number(ticketId), workspaceId },
    select: {
      id: true,
      freshserviceTicketId: true,
      subject: true,
      descriptionText: true,
      requester: {
        select: {
          name: true,
          email: true,
          department: true,
          jobTitle: true,
          entraJobTitle: true,
          timeZone: true,
        },
      },
    },
  });

  if (!ticket) return { error: `Ticket ${ticketId} not found in this workspace` };

  let graphProfile = null;
  if (ticket.requester?.email && graphMailClient.isConfigured()
      && emailIsInternal(ticket.requester.email, await workspaceInternalDomains(workspaceId))) {
    try {
      const result = await graphMailClient.getUserProfile(ticket.requester.email);
      if (!result.error) {
        graphProfile = {
          officeLocation: result.officeLocation || null,
          city: result.city || null,
          state: result.state || null,
          country: result.country || null,
          department: result.department || null,
          jobTitle: result.jobTitle || null,
        };
      }
    } catch (error) {
      logger.debug('Requester Graph profile lookup failed', { workspaceId, ticketId, error: error.message });
    }
  }

  const ticketLocationSignals = extractLocationSignals(ticket.subject, ticket.descriptionText);
  const requesterLocationSignals = extractLocationSignals(
    ticket.requester?.department,
    requesterTitle(ticket.requester),
    ticket.requester?.timeZone,
    graphProfile?.officeLocation,
    graphProfile?.city,
    graphProfile?.state,
    graphProfile?.country,
  );
  const combinedSignals = Array.from(new Set([
    ...requesterLocationSignals,
    ...ticketLocationSignals,
  ]));
  const preferredLocation = (
    graphProfile?.officeLocation
    || graphProfile?.city
    || combinedSignals.find((signal) => signal !== 'Canada')
    || null
  );

  return {
    ticket: {
      id: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId ? Number(ticket.freshserviceTicketId) : null,
      subject: ticket.subject,
    },
    requester: ticket.requester || null,
    graphProfile,
    ticketLocationSignals,
    requesterLocationSignals,
    preferredLocation,
    confidence: graphProfile?.officeLocation || graphProfile?.city
      ? 'high'
      : preferredLocation ? 'medium' : 'low',
    instruction: preferredLocation
      ? `Use preferred_location="${preferredLocation}" when the ticket appears to require physical/site-aware work.`
      : 'No strong requester/site location signal found. Do not force a location preference unless the ticket text requires physical presence.',
  };
}

async function getRoutingBoundaryContext(workspaceId, input = {}) {
  const ticketId = Number(input.ticket_id);
  if (!ticketId) return { error: 'ticket_id is required' };

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId },
    select: {
      id: true,
      freshserviceTicketId: true,
      groupId: true,
      subject: true,
      descriptionText: true,
      category: true,
      subCategory: true,
      ticketCategory: true,
      internalCategory: { select: { id: true, name: true } },
      internalSubcategory: { select: { id: true, name: true } },
    },
  });

  if (!ticket) return { error: `Ticket ${ticketId} not found in this workspace` };

  const [assignmentConfig, candidateTechs] = await Promise.all([
    prisma.assignmentConfig.findUnique({
      where: { workspaceId },
      select: { excludedGroupIds: true },
    }).catch(() => null),
    prisma.technician.findMany({
      where: {
        workspaceId,
        isActive: true,
        ...(Array.isArray(input.candidate_tech_ids) && input.candidate_tech_ids.length
          ? { id: { in: input.candidate_tech_ids.map(Number).filter(Number.isFinite) } }
          : {}),
      },
      select: { id: true, name: true, freshserviceId: true, location: true },
      orderBy: { name: 'asc' },
      take: 50,
    }),
  ]);

  let group = null;
  let groupLookup = 'not_applicable';
  // FreshService switch: Off → no FreshService group read (advisory anyway).
  const fsOn = ticket.groupId ? await fsGate(workspaceId, 'ai_tools') : true;
  if (ticket.groupId && !fsOn) {
    groupLookup = 'freshservice_off';
  } else if (ticket.groupId) {
    try {
      const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
      if (fsConfig?.domain && fsConfig?.apiKey) {
        const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey);
        // The FS client sits behind the shared rate-limiter queue; during
        // business-hours sync bursts a queued lookup can wait for minutes and
        // stall the whole pipeline run until the watchdog kills it (seen in
        // prod as get_routing_boundary_context stuck "running" for 7+ min).
        // Group detail is advisory — bound the wait and degrade gracefully.
        const GROUP_LOOKUP_TIMEOUT_MS = 8_000;
        group = await Promise.race([
          client.getGroup(Number(ticket.groupId)),
          new Promise((_, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`group lookup exceeded ${GROUP_LOOKUP_TIMEOUT_MS / 1000}s (FreshService rate-limited) — proceeding without group detail`)),
              GROUP_LOOKUP_TIMEOUT_MS,
            );
            if (typeof timer.unref === 'function') timer.unref();
          }),
        ]);
        groupLookup = group ? 'freshservice' : 'not_found';
      } else {
        groupLookup = 'freshservice_not_configured';
      }
    } catch (error) {
      groupLookup = `error: ${error.message}`;
    }
  }

  const excludedGroupIds = (assignmentConfig?.excludedGroupIds || []).map(Number);
  const groupId = ticket.groupId ? Number(ticket.groupId) : null;
  const excludedFromAutoAssign = !!(groupId && excludedGroupIds.includes(groupId));
  const memberIds = normalizeFreshServiceGroupMemberIds(group);
  const groupName = group?.name || (groupId ? `#${groupId}` : null);
  const text = [
    ticket.subject,
    ticket.descriptionText,
    ticket.ticketCategory,
    ticket.category,
    ticket.subCategory,
    ticket.internalCategory?.name,
    ticket.internalSubcategory?.name,
    groupName,
  ].join(' ').toLowerCase();
  const isSharePointBoundary = /\bshare\s*point\b|sharepoint|coreshack|core shack/.test(text);
  const matched = excludedFromAutoAssign || isSharePointBoundary;
  const policy = excludedFromAutoAssign
    ? 'manual_review_required'
    : isSharePointBoundary ? 'owner_group_or_manual_review' : 'normal_assignment';

  return {
    ticket: {
      id: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId ? Number(ticket.freshserviceTicketId) : null,
      groupId,
      groupName,
      ticketCategory: ticket.ticketCategory,
      internalCategory: ticket.internalCategory,
      internalSubcategory: ticket.internalSubcategory,
    },
    freshserviceGroup: groupId ? {
      id: groupId,
      name: groupName,
      lookup: groupLookup,
      memberIdsKnown: Array.isArray(memberIds),
      memberCount: Array.isArray(memberIds) ? memberIds.length : null,
      excludedFromAutoAssign,
    } : null,
    routingBoundary: {
      matched,
      policy,
      ownerGroupName: groupName,
      reason: excludedFromAutoAssign
        ? 'The ticket group is configured for manual approval instead of direct auto-assignment.'
        : isSharePointBoundary
          ? 'The ticket appears to be SharePoint/Coreshack-owned work rather than normal IT pool work.'
          : 'No special routing boundary detected.',
    },
    candidateGroupCompatibility: candidateTechs.map((tech) => {
      const freshserviceId = tech.freshserviceId ? Number(tech.freshserviceId) : null;
      const memberOfCurrentGroup = Array.isArray(memberIds) && freshserviceId
        ? memberIds.includes(freshserviceId)
        : null;
      return {
        techId: tech.id,
        techName: tech.name,
        freshserviceId,
        location: tech.location || 'Not set',
        memberOfCurrentGroup,
      };
    }),
    rankingAdvice: matched
      ? 'Prefer owner-group compatible candidates or force manual review. Do not treat this as ordinary IT pool routing.'
      : 'No routing-boundary penalty is required.',
  };
}

function indexThreadEntriesByTicket(entries = []) {
  const byTicket = new Map();
  for (const entry of entries) {
    if (!byTicket.has(entry.ticketId)) byTicket.set(entry.ticketId, []);
    byTicket.get(entry.ticketId).push(entry);
  }
  return byTicket;
}

function findRiskReasonForEpisode(episode, entriesByTicket) {
  const entries = entriesByTicket.get(episode.ticketId) || [];
  if (!entries.length) return null;
  const endedAt = episode.endedAt ? new Date(episode.endedAt).getTime() : null;
  const actorName = String(episode.technician?.name || episode.endActorName || '').toLowerCase();
  const sorted = [...entries].sort((a, b) => {
    if (!endedAt) return 0;
    return Math.abs(new Date(a.occurredAt).getTime() - endedAt) - Math.abs(new Date(b.occurredAt).getTime() - endedAt);
  });

  for (const entry of sorted) {
    const text = normalizeText([entry.title, entry.bodyText, entry.content].filter(Boolean).join(' '));
    if (!text || !RISK_REASON_PATTERN.test(text)) continue;
    const entryActor = String(entry.actorName || '').toLowerCase();
    if (actorName && entryActor && !entryActor.includes(actorName.split(/\s+/)[0])) {
      continue;
    }
    return truncateText(text, 180);
  }

  return null;
}

function sameClassification(episodeTicket, target) {
  const sameSubcategory = !!(
    target.subcategoryId
    && episodeTicket?.internalSubcategoryId
    && Number(episodeTicket.internalSubcategoryId) === Number(target.subcategoryId)
  );
  const sameCategory = !!(
    target.categoryId
    && episodeTicket?.internalCategoryId
    && Number(episodeTicket.internalCategoryId) === Number(target.categoryId)
  );
  const targetLegacy = String(target.ticketCategory || target.category || '').trim().toLowerCase();
  const episodeLegacy = String(episodeTicket?.ticketCategory || episodeTicket?.category || '').trim().toLowerCase();
  const sameLegacyCategory = !!(targetLegacy && episodeLegacy && targetLegacy === episodeLegacy);

  return { sameSubcategory, sameCategory, sameLegacyCategory };
}

async function getAssignmentRiskSignals(workspaceId, input = {}) {
  const ticketId = Number(input.ticket_id);
  const timezone = await getWorkspaceTimezone(workspaceId);
  const lookbackDays = Math.max(1, Math.min(Number(input.lookback_days) || 5, 30));
  const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
  const { start: todayStart, end: todayEnd } = getTodayRange(timezone);
  const { start: leaveStart, end: leaveEnd } = getLocalDateBounds(timezone);

  const targetTicket = ticketId
    ? await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: {
        id: true,
        freshserviceTicketId: true,
        internalCategoryId: true,
        internalSubcategoryId: true,
        ticketCategory: true,
        category: true,
        subject: true,
      },
    })
    : null;

  const target = {
    ticketId: targetTicket?.id || ticketId || null,
    categoryId: Number(input.categoryId) || targetTicket?.internalCategoryId || null,
    subcategoryId: Number(input.subcategoryId) || targetTicket?.internalSubcategoryId || null,
    ticketCategory: targetTicket?.ticketCategory || null,
    category: targetTicket?.category || null,
  };

  let candidateIds = Array.isArray(input.candidate_tech_ids)
    ? input.candidate_tech_ids.map(Number).filter(Number.isFinite)
    : [];
  candidateIds = Array.from(new Set(candidateIds));

  const techs = await prisma.technician.findMany({
    where: {
      workspaceId,
      isActive: true,
      ...(candidateIds.length ? { id: { in: candidateIds } } : {}),
    },
    select: {
      id: true,
      name: true,
      email: true,
      location: true,
      timezone: true,
      workStartTime: true,
      workEndTime: true,
      // A restrictive note (manager, last resort…) never gets the fairness boost.
      routingGuidance: true,
    },
    orderBy: { name: 'asc' },
    ...(candidateIds.length ? {} : { take: 80 }),
  });
  candidateIds = techs.map((tech) => tech.id);

  if (!candidateIds.length) {
    return {
      ticket: targetTicket ? {
        id: targetTicket.id,
        freshserviceTicketId: targetTicket.freshserviceTicketId ? Number(targetTicket.freshserviceTicketId) : null,
        subject: targetTicket.subject,
      } : null,
      candidates: [],
      summary: { highRiskCount: 0, suppressedCount: 0 },
      note: 'No active candidate technicians were available to assess.',
    };
  }

  const [episodes, openTickets, todayMap, leaves] = await Promise.all([
    prisma.ticketAssignmentEpisode.findMany({
      where: {
        workspaceId,
        technicianId: { in: candidateIds },
        endMethod: 'rejected',
        endedAt: { gte: since },
      },
      include: {
        technician: { select: { id: true, name: true } },
        ticket: {
          select: {
            id: true,
            freshserviceTicketId: true,
            subject: true,
            internalCategoryId: true,
            internalSubcategoryId: true,
            ticketCategory: true,
            category: true,
          },
        },
      },
      orderBy: { endedAt: 'desc' },
    }),
    prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId, assignedTechId: { in: candidateIds }, status: { in: await openWorkloadStatuses(workspaceId) } },
      _count: true,
    }),
    // One "today" for every assignment rule (QA 11-23 item 3) — the same
    // count Level match uses: tickets given to them today, once per ticket.
    countAssignedToday({ workspaceId, technicianIds: candidateIds, timezone, excludeTicketId: target.ticketId }),
    prisma.technicianLeave.findMany({
      where: {
        workspaceId,
        technicianId: { in: candidateIds },
        leaveDate: { gte: leaveStart, lte: leaveEnd },
        status: 'APPROVED',
      },
    }),
  ]);

  let reasonEntriesByTicket = new Map();
  const rejectionTicketIds = Array.from(new Set(episodes.map((episode) => episode.ticketId)));
  // Reasons the agents actually gave in Ticket Pulse (QA 09-25 item 3) — used
  // before the note-text guess below. Degrades to none on any failure.
  let storedHandBacks = new Map();
  if (rejectionTicketIds.length) {
    try {
      const { default: ticketHandBackService } = await import('./ticketHandBackService.js');
      storedHandBacks = await ticketHandBackService.latestByTicketTech(workspaceId, {
        ticketIds: rejectionTicketIds, technicianIds: candidateIds, since,
      });
    } catch (error) {
      logger.debug('Risk signal hand-back lookup failed', { workspaceId, ticketId, error: error.message });
    }
  }
  if (rejectionTicketIds.length) {
    try {
      const entries = await prisma.ticketThreadEntry.findMany({
        where: {
          workspaceId,
          ticketId: { in: rejectionTicketIds },
          occurredAt: { gte: since },
        },
        select: { ticketId: true, title: true, bodyText: true, content: true, actorName: true, occurredAt: true },
        orderBy: { occurredAt: 'desc' },
        take: 300,
      });
      reasonEntriesByTicket = indexThreadEntriesByTicket(entries);
    } catch (error) {
      logger.debug('Risk signal thread lookup failed', { workspaceId, ticketId, error: error.message });
    }
  }

  const openMap = Object.fromEntries(openTickets.map((row) => [row.assignedTechId, groupCount(row)]));
  const leaveMap = new Map();
  for (const leave of leaves) {
    if (!leaveMap.has(leave.technicianId)) leaveMap.set(leave.technicianId, []);
    leaveMap.get(leave.technicianId).push(leave);
  }

  // 25 Nov 2026: where a person on a site visit to one of our offices is today.
  const siteByTech = siteOfficesByTech(leaves);

  // Fairness boost window (30 Nov 2026): 11:00 local, or once the candidates
  // have been given FAIRNESS_RULE.teamTicketsToday tickets between them.
  // A sum of per-person counts: a ticket passed between two candidates today
  // counts once for each. countAssignedToday returns counts, not ticket ids, so
  // this is left as an over-count that only opens the window slightly early.
  const teamAssignedToday = [...todayMap.values()].reduce((sum, n) => sum + (Number(n) || 0), 0);
  const fairnessWindowOpen = isFairnessWindowOpen({ timezone, teamAssignedToday });

  const episodesByTech = new Map();
  for (const episode of episodes) {
    if (!episodesByTech.has(episode.technicianId)) episodesByTech.set(episode.technicianId, []);
    episodesByTech.get(episode.technicianId).push(episode);
  }

  const candidates = techs.map((tech) => {
    const techEpisodes = episodesByTech.get(tech.id) || [];
    const sameTicketRejected = !!(target.ticketId && techEpisodes.some((episode) => episode.ticketId === target.ticketId));
    const sameDayEpisodes = techEpisodes.filter((episode) => episode.endedAt && episode.endedAt >= todayStart && episode.endedAt <= todayEnd);
    const classificationMatches = techEpisodes.map((episode) => ({
      episode,
      ...sameClassification(episode.ticket, target),
    }));
    const sameSubcategoryEpisodes = classificationMatches.filter((row) => row.sameSubcategory);
    const sameCategoryEpisodes = classificationMatches.filter((row) => row.sameCategory || row.sameLegacyCategory);

    const techLeaves = leaveMap.get(tech.id) || [];
    const fullDayOff = techLeaves.some((leave) => leave.isFullDay !== false && leave.category === 'OFF');
    const fullDayWfh = techLeaves.some((leave) => leave.isFullDay !== false && leave.category === 'WFH');
    const site = siteByTech.get(tech.id) || null;
    // 30 Nov 2026: a location hand-back only counts on a day they are remote
    // again (WFH today, half days included, or a remote/home base) — never on
    // a day they are in an office (a site visit is in an office).
    const remoteToday = !site && (
      techLeaves.some((leave) => leave.category === 'WFH')
      || /\b(remote|home)\b/i.test(String(tech.location || ''))
    );
    const offToday = techLeaves.some((leave) => leave.category === 'OFF');
    const shift = getAgentShiftStatus(site ? { ...tech, timezone: site.timezone } : tech, timezone);
    const openTickets = openMap[tech.id] || 0;
    const todayAssigned = todayMap.get(tech.id) || 0;

    // Every hand-back in the lookback, classified by what it says (30 Nov 2026):
    // only skill/fit reasons count against a person in the subcategory.
    const subcategoryByEpisode = new Map(classificationMatches.map((row) => [row.episode, row.sameSubcategory]));
    const recentReasons = [];
    const recentHandBackReasons = [];
    const handBacks = [];
    let busyReason = null;
    let ignoredHandBacks = 0;
    for (const episode of techEpisodes) {
      const stored = storedHandBacks.get(`${episode.ticketId}:${episode.technicianId}`);
      const sameDay = !!(episode.endedAt && episode.endedAt >= todayStart && episode.endedAt <= todayEnd);
      const sameSubcategory = !!subcategoryByEpisode.get(episode);
      // Skipped / not asked (QA 12-18 #5) are no reason given.
      const statedReason = !!(stored && stored.reasonCode && !['skipped', 'not_asked'].includes(stored.reasonCode));
      let reason = null;
      let noteGuess = null;
      if (statedReason) {
        reason = `Handed back: ${stored.reasonLabel || stored.reasonCode}${stored.reasonNote ? ` — ${truncateText(stored.reasonNote, 140)}` : ''}`;
      } else {
        noteGuess = findRiskReasonForEpisode(episode, reasonEntriesByTicket);
        reason = noteGuess;
      }
      const kind = classifyHandBack({
        code: statedReason ? stored.reasonCode : null,
        note: statedReason ? stored.reasonNote : null,
        noteGuess,
      });
      handBacks.push({ kind, sameDay, sameSubcategory });
      const weighed = describeHandBackWeight({ kind, sameDay, sameSubcategory, remoteToday });
      if (!weighed.counted && kind !== 'unknown' && kind !== 'fit') ignoredHandBacks += 1;
      if (kind === 'capacity' && sameDay && !busyReason) busyReason = reason || 'Handed back today: busy or unavailable';
      if (statedReason && recentHandBackReasons.length < 3) {
        recentHandBackReasons.push({
          ticketId: episode.ticketId,
          code: stored.reasonCode,
          label: stored.reasonLabel,
          note: stored.reasonNote || null,
          kind,
          counted: weighed.counted,
          why: weighed.why,
        });
      }
      if (reason && recentReasons.length < 3 && !recentReasons.includes(reason)) recentReasons.push(reason);
    }

    const assessment = assessCandidateRisk({
      sameTicketRejected,
      fullDayOff,
      offToday,
      remoteToday,
      onShift: shift.onShift,
      openTickets,
      todayAssigned,
      handBacks,
      fairnessWindowOpen,
      restricted: isRestrictiveRoutingNote(tech.routingGuidance),
    });
    const { riskPenalty } = assessment;

    const activeSuppression = assessment.suppressed
      ? {
        active: true,
        reason: sameTicketRejected
          ? 'same_ticket_rejected'
          : fullDayOff ? 'full_day_leave' : 'recent_busy_or_unavailable_rejection',
        until: new Date(Date.now() + minutesUntilEndOfLocalDay(timezone) * 60 * 1000).toISOString(),
        ...(busyReason && !sameTicketRejected && !fullDayOff ? { detail: truncateText(busyReason, 180) } : {}),
      }
      : { active: false, reason: null, until: null };
    const riskLevel = riskLevelFromPenalty(riskPenalty);

    return {
      techId: tech.id,
      techName: tech.name,
      location: (site ? site.location : tech.location) || 'Not set',
      ...(site ? { siteVisit: true, homeLocation: tech.location || 'Not set' } : {}),
      sameTicketRejected,
      sameDayRejectedCount: sameDayEpisodes.length,
      sameShiftRejectedCount: sameDayEpisodes.length,
      sameCategoryRejectedCount: sameCategoryEpisodes.length,
      sameSubcategoryRejectedCount: sameSubcategoryEpisodes.length,
      lastRejectedAt: techEpisodes[0]?.endedAt?.toISOString?.() || null,
      recentRejectionReasons: recentReasons,
      // Stated reasons (location | capacity | competency | other) — preferred
      // over the note-text guesses in recentRejectionReasons.
      recentHandBackReasons,
      availability: {
        fullDayOff,
        fullDayWfh,
        onShift: shift.onShift,
        shiftStatus: shift.shiftNote,
      },
      workload: {
        openTickets,
        todayAssigned,
      },
      riskPenalty,
      riskLevel,
      availabilitySuppression: activeSuppression,
      // 30 Nov 2026: what the hand-backs in the lookback said, and how many
      // actually counted (only skill/fit reasons count in the subcategory).
      handBackSignals: {
        ...assessment.handBackSignals,
        countedInSubcategory: assessment.countedSubcategoryHandBacks,
        remoteToday,
      },
      fairness: assessment.fairness,
      rankingAdvice: buildRiskAdvice({
        riskLevel,
        sameTicketRejected,
        activeSuppression,
        sameDayRejectedCount: sameDayEpisodes.length,
        countedSubcategoryHandBacks: assessment.countedSubcategoryHandBacks,
        fairness: assessment.fairness,
        ignoredHandBacks,
      }),
    };
  }).sort((a, b) => b.riskPenalty - a.riskPenalty || b.sameDayRejectedCount - a.sameDayRejectedCount);

  return {
    ticket: targetTicket ? {
      id: targetTicket.id,
      freshserviceTicketId: targetTicket.freshserviceTicketId ? Number(targetTicket.freshserviceTicketId) : null,
      subject: targetTicket.subject,
      categoryId: target.categoryId,
      subcategoryId: target.subcategoryId,
      ticketCategory: target.ticketCategory,
    } : null,
    lookbackDays,
    workspaceTimezone: timezone,
    candidates,
    summary: {
      assessedCandidates: candidates.length,
      highRiskCount: candidates.filter((candidate) => ['high', 'critical'].includes(candidate.riskLevel)).length,
      suppressedCount: candidates.filter((candidate) => candidate.availabilitySuppression.active).length,
      noTicketsTodayCount: candidates.filter((candidate) => candidate.fairness?.noTicketsToday).length,
      fairnessWindowOpen,
    },
    note: 'Use these signals as internal ranking context. Hand-backs for location, busyness or sharing the load are not evidence of poor fit; a fairness flag means the person has had no tickets yet today. Do not expose rejection/capacity details in agentBriefingHtml.',
  };
}

/**
 * Competency factor of the assignment score, by how the candidate's skills
 * match the ticket. `none` was 0.25 until QA 10-09 item 12: a person with no
 * skill in the category still scored a quarter of an exact match, which let
 * workload and location carry tickets to people who had never done the work.
 */
export const COMPETENCY_MATCH_SCORES = Object.freeze({
  subcategory_exact: 1,
  parent_fallback: 0.72,
  category_exact: 0.65,
  none: 0.1,
});

export function competencyMatchScore(matchType) {
  return Object.prototype.hasOwnProperty.call(COMPETENCY_MATCH_SCORES, matchType)
    ? COMPETENCY_MATCH_SCORES[matchType]
    : COMPETENCY_MATCH_SCORES.none;
}

/** Assignment spread, rule A. Adds the recent automatic assignments to candidate rows; never throws. */
async function annotateRecentAssignments(workspaceId, rows, ticketId = null) {
  try {
    const { default: assignmentSpreadService } = await import('./assignmentSpread/spreadService.js');
    return await assignmentSpreadService.annotateCandidates(workspaceId, rows, { ticketId });
  } catch (error) {
    logger.debug('Recent-assignment annotation failed', { workspaceId, error: error.message });
    return null;
  }
}

function scoreCandidate(candidate, allCandidates, weights) {
  // loadForScore (assignment spread, QA 10-13 item 17) = open tickets plus what
  // automation gave this person in the last minutes; absent when the rule is off.
  const loadOf = (item) => item.loadForScore ?? item.openTickets ?? 0;
  const openMax = Math.max(1, ...allCandidates.map(loadOf));
  const competencyScore = competencyMatchScore(candidate.competencyMatch?.matchType);
  const workloadScore = clampScore(1 - (loadOf(candidate) / openMax));
  const locationScore = candidate.locationMatch === null ? 0.55 : candidate.locationMatch ? 1 : 0.2;
  const recencyScore = clampScore(1 - (candidate.assignmentRisk?.riskPenalty || 0));
  const baseScore = clampScore(
    (weights.competency * competencyScore)
    + (weights.workload * workloadScore)
    + (weights.location * locationScore)
    + (weights.recency * recencyScore),
  );
  const riskAdjustedScore = clampScore(baseScore - ((candidate.assignmentRisk?.riskPenalty || 0) * 0.45));

  return {
    baseScore: Number(baseScore.toFixed(3)),
    riskAdjustedScore: Number(riskAdjustedScore.toFixed(3)),
    scoreFactors: {
      competency: Number(competencyScore.toFixed(3)),
      workload: Number(workloadScore.toFixed(3)),
      location: Number(locationScore.toFixed(3)),
      recency: Number(recencyScore.toFixed(3)),
      riskPenalty: candidate.assignmentRisk?.riskPenalty || 0,
      weights,
    },
  };
}

function normalizeScoringWeights(raw = {}) {
  const defaults = { competency: 0.35, workload: 0.30, location: 0.20, recency: 0.15 };
  const merged = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const value = Number(raw?.[key]);
    return [key, Number.isFinite(value) && value >= 0 ? value : fallback];
  }));
  const total = Object.values(merged).reduce((sum, value) => sum + value, 0) || 1;
  return Object.fromEntries(Object.entries(merged).map(([key, value]) => [key, Number((value / total).toFixed(3))]));
}

async function findMatchingAgents(workspaceId, criteria, ticketId = null) {
  const {
    category,
    categoryId,
    subcategoryId,
    categoryName,
    subcategoryName,
    requires_physical_presence,
    preferred_location,
    min_proficiency,
  } = criteria;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  const timezone = workspace?.defaultTimezone || 'America/Vancouver';
  const { start: dateStart, end: dateEnd } = getLocalDateBounds(timezone);

  const proficiencyOrder = { basic: 1, intermediate: 2, advanced: 3, expert: 4 };
  const minLevel = proficiencyOrder[min_proficiency] || 0;
  const categorySelection = await resolveInternalCategorySelection(workspaceId, {
    category,
    categoryId,
    subcategoryId,
    categoryName,
    subcategoryName,
  });

  // Local (app-only) people can never hold a FreshService-born ticket — the
  // write-back has no FS identity to assign, so nothing applies anywhere and
  // the ticket sits unowned (the CIO case, Sep 2026: four tickets in a void,
  // and "zero open tickets" made the local person ever more attractive).
  // Keep them out of the candidate pool for FS-born tickets entirely.
  let requireFsIdentity = false;
  if (ticketId) {
    try {
      const originRow = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { origin: true },
      });
      requireFsIdentity = !originRow || originRow.origin !== 'ticketpulse';
    } catch {
      // Fail CLOSED: if the origin can't be read, keep local people out of
      // the pool — a suboptimal TP-born pool beats another CIO incident.
      requireFsIdentity = true;
    }
  }

  const [techs, competencies, leaves, openTickets, assignmentConfig] = await Promise.all([
    prisma.technician.findMany({
      where: {
        workspaceId,
        isActive: true,
        ...(requireFsIdentity ? { freshserviceId: { not: null } } : {}),
      },
      select: { id: true, name: true, location: true, timezone: true, workStartTime: true, workEndTime: true, routingGuidance: true },
    }),
    prisma.technicianCompetency.findMany({
      where: { workspaceId },
      include: { competencyCategory: { select: { id: true, name: true, parentId: true } } },
    }),
    prisma.technicianLeave.findMany({
      where: { workspaceId, leaveDate: { gte: dateStart, lte: dateEnd }, status: 'APPROVED' },
    }),
    prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId, status: { in: await openWorkloadStatuses(workspaceId) } },
      _count: true,
    }),
    prisma.assignmentConfig.findUnique({
      where: { workspaceId },
      select: { scoringWeights: true },
    }).catch(() => null),
  ]);

  // A site visit is work at another site, not leave: the person stays a candidate.
  // QA 12-21 review: every row is kept per person, so a part-day away row (a
  // site visit's Travel window, a half day off) only excludes them while it
  // lasts or when it starts within 30 minutes; otherwise they are annotated.
  const leavesByTech = new Map();
  for (const l of leaves) {
    if (isSiteVisitLeave(l)) continue;
    if (!leavesByTech.has(l.technicianId)) leavesByTech.set(l.technicianId, []);
    leavesByTech.get(l.technicianId).push(l);
  }
  const nowAt = new Date();
  // 25 Nov 2026: on a site visit to one of our offices, the person is in that
  // office today: location matching and their local time use it.
  const siteByTech = siteOfficesByTech(leaves);

  const compMap = {};
  for (const c of competencies) {
    if (!compMap[c.technicianId]) compMap[c.technicianId] = [];
    compMap[c.technicianId].push({
      id: c.competencyCategory.id,
      category: c.competencyCategory.name,
      parentId: c.competencyCategory.parentId,
      level: c.proficiencyLevel,
      levelNum: proficiencyOrder[c.proficiencyLevel] || 0,
    });
  }

  const openMap = Object.fromEntries(openTickets.map((r) => [r.assignedTechId, groupCount(r)]));
  // One "today" for every assignment rule (QA 11-23 item 3): see assignmentTodayCount.js.
  const todayMap = await countAssignedToday({
    workspaceId, technicianIds: techs.map((t) => t.id), timezone, excludeTicketId: ticketId,
  });

  const results = [];
  const excluded = [];

  for (const t of techs) {
    const techLeaves = leavesByTech.get(t.id) || [];
    const leaveCategory = techLeaves.some((l) => String(l.category || '').toUpperCase() === 'WFH') ? 'WFH' : null;
    const awayState = awayNowOrSoon(techLeaves, nowAt, timezone);

    // Exclude fully unavailable agents (all day), and part-day leave while it lasts or about to start.
    if (awayState.reason === 'full_day') {
      const row = techLeaves.find((l) => isAwayLeave(l) && l.isFullDay !== false);
      excluded.push({ techId: t.id, techName: t.name, reason: `On leave (${row?.category || 'OFF'})` });
      continue;
    }
    if (awayState.away) {
      const w = awayState.window;
      excluded.push({
        techId: t.id,
        techName: t.name,
        reason: `${w?.leaveTypeName === TRAVEL_LEAVE_NAME ? 'Travelling' : 'On leave'} ${w?.label || ''} ${zoneTimeName(timezone)} (${awayState.reason === 'in_window' ? 'now' : 'starts within 30 minutes'})`.replace(/\s+/g, ' '),
      });
      continue;
    }
    const partDayNote = awayState.windows.length
      ? `${awayState.windows.map((w) => `${w.leaveTypeName === TRAVEL_LEAVE_NAME ? 'travelling' : 'away'} ${w.label} ${zoneTimeName(timezone)}`).join(', ')}, no tickets then`
      : null;

    // Exclude WFH agents if physical presence required
    if (requires_physical_presence && leaveCategory === 'WFH') {
      excluded.push({ techId: t.id, techName: t.name, reason: 'Working from home — physical presence required' });
      continue;
    }

    // Check competency match
    const skills = compMap[t.id] || [];
    const matchingSkill = findBestCompetencyMatch(skills, categorySelection);

    // Filter by minimum proficiency if set
    if (matchingSkill && minLevel > 0 && matchingSkill.levelNum < minLevel) {
      excluded.push({ techId: t.id, techName: t.name, reason: `Competency level too low (${matchingSkill.level}, need ${min_proficiency})` });
      continue;
    }

    const open = openMap[t.id] || 0;
    const today = todayMap.get(t.id) || 0;
    const site = siteByTech.get(t.id) || null;
    const where = site ? site.location : t.location;
    const locationMatch = preferred_location
      ? (where || '').toLowerCase().includes(preferred_location.toLowerCase())
      : null;

    const shift = getAgentShiftStatus(site ? { ...t, timezone: site.timezone } : t, timezone);
    results.push({
      techId: t.id,
      techName: t.name,
      location: where || 'Not set',
      ...(site ? { siteVisit: true, homeLocation: t.location || 'Not set', siteNote: `On a site visit in ${site.location} today` } : {}),
      timezone: shift.timezone,
      localDate: shift.localDate,
      localDayOfWeek: shift.localDayOfWeek,
      localDateTime: shift.localDateTime,
      localTime: shift.localTime,
      schedule: `${shift.startTime}-${shift.endTime}`,
      onShift: shift.onShift,
      shiftStatus: shift.shiftNote,
      availability: leaveCategory === 'WFH' ? 'WFH (remote only)' : 'In office',
      // QA 12-21 review: a part-day leave later (or earlier) today, e.g. "travelling 15:30–17:00, no tickets then".
      ...(partDayNote ? { partDayAway: awayState.windows.map((w) => `${w.label} ${zoneTimeName(timezone)}`), partDayNote } : {}),
      competencyMatch: matchingSkill ? {
        categoryId: matchingSkill.id,
        category: matchingSkill.category,
        level: matchingSkill.level,
        matchType: matchingSkill.matchType,
        matchPriority: matchingSkill.matchPriority,
      } : null,
      locationMatch,
      openTickets: open,
      todayAssigned: today,
      // Admin-set standing instruction (QA 07-14): overrides workload-based
      // preference. A low open-ticket count must NOT promote a candidate
      // whose guidance says they run at reduced capacity.
      routingGuidance: t.routingGuidance || undefined,
    });
  }

  let riskSummary = null;
  try {
    const riskSignals = await getAssignmentRiskSignals(workspaceId, {
      ticket_id: ticketId,
      categoryId: categorySelection.category?.id || categoryId,
      subcategoryId: categorySelection.subcategory?.id || subcategoryId,
      candidate_tech_ids: results.map((result) => result.techId),
      lookback_days: 5,
    });
    const byTech = new Map((riskSignals.candidates || []).map((candidate) => [candidate.techId, candidate]));
    for (const result of results) {
      const risk = byTech.get(result.techId) || null;
      result.assignmentRisk = risk ? {
        sameTicketRejected: risk.sameTicketRejected,
        sameDayRejectedCount: risk.sameDayRejectedCount,
        sameSubcategoryRejectedCount: risk.sameSubcategoryRejectedCount,
        sameCategoryRejectedCount: risk.sameCategoryRejectedCount,
        lastRejectedAt: risk.lastRejectedAt,
        recentRejectionReasons: risk.recentRejectionReasons,
        riskPenalty: risk.riskPenalty,
        riskLevel: risk.riskLevel,
        availabilitySuppression: risk.availabilitySuppression,
        fairness: risk.fairness || null,
        rankingAdvice: risk.rankingAdvice,
      } : null;
      result.previouslyRejectedThisTicket = !!risk?.sameTicketRejected;
      if (risk?.sameTicketRejected && risk.lastRejectedAt) result.rejectedAt = risk.lastRejectedAt;
    }
    riskSummary = riskSignals.summary || null;
  } catch (error) {
    logger.debug('find_matching_agents risk signal enrichment failed', { workspaceId, ticketId, error: error.message });
    if (ticketId) {
      try {
        const rejections = await prisma.ticketAssignmentEpisode.findMany({
          where: { ticketId, endMethod: 'rejected' },
          select: { technicianId: true, endedAt: true },
        });
        const rejMap = new Map(rejections.map((r) => [r.technicianId, r.endedAt]));
        for (const r of results) {
          const rejectedAt = rejMap.get(r.techId);
          r.previouslyRejectedThisTicket = !!rejectedAt;
          if (rejectedAt) r.rejectedAt = rejectedAt.toISOString();
        }
      } catch { /* non-fatal */ }
    }
  }

  // Assignment spread, rule A: what automation just gave each person counts
  // as load, saved or not. Off, or on any failure, nothing is added.
  const recentAssignmentsNote = await annotateRecentAssignments(workspaceId, results, ticketId);

  const scoringWeights = normalizeScoringWeights(assignmentConfig?.scoringWeights);
  for (const result of results) {
    Object.assign(result, scoreCandidate(result, results, scoringWeights));
  }

  results.sort((a, b) => {
    if (!!a.assignmentRisk?.availabilitySuppression?.active !== !!b.assignmentRisk?.availabilitySuppression?.active) {
      return a.assignmentRisk?.availabilitySuppression?.active ? 1 : -1;
    }
    if (!!a.previouslyRejectedThisTicket !== !!b.previouslyRejectedThisTicket) {
      return a.previouslyRejectedThisTicket ? 1 : -1;
    }
    if (b.riskAdjustedScore !== a.riskAdjustedScore) return b.riskAdjustedScore - a.riskAdjustedScore;

    const aPriority = a.competencyMatch?.matchPriority || 0;
    const bPriority = b.competencyMatch?.matchPriority || 0;
    if (bPriority !== aPriority) return bPriority - aPriority;

    const aLevel = a.competencyMatch ? (proficiencyOrder[a.competencyMatch.level] || 0) : 0;
    const bLevel = b.competencyMatch ? (proficiencyOrder[b.competencyMatch.level] || 0) : 0;
    if (bLevel !== aLevel) return bLevel - aLevel;

    return a.openTickets - b.openTickets;
  });

  const competencyCoverage = {
    selectedCategoryId: categorySelection.category?.id || null,
    selectedCategoryName: categorySelection.category?.name || categoryName || category || null,
    selectedSubcategoryId: categorySelection.subcategory?.id || null,
    selectedSubcategoryName: categorySelection.subcategory?.name || subcategoryName || null,
    exactSubcategoryMatches: results.filter((r) => r.competencyMatch?.matchType === 'subcategory_exact').length,
    parentFallbackMatches: results.filter((r) => r.competencyMatch?.matchType === 'parent_fallback').length,
    categoryExactMatches: results.filter((r) => r.competencyMatch?.matchType === 'category_exact').length,
    noCompetencyMatch: results.filter((r) => !r.competencyMatch).length,
  };
  competencyCoverage.note = categorySelection.subcategory
    ? (competencyCoverage.exactSubcategoryMatches > 0
      ? `${competencyCoverage.exactSubcategoryMatches} agent(s) have exact subcategory competency for ${categorySelection.subcategory.name}.`
      : `No active agent has exact subcategory competency for ${categorySelection.subcategory.name}; parent-category fallback is the best available competency signal unless history shows otherwise.`)
    : 'No subcategory was selected; parent-category competency is the strongest available taxonomy match.';

  return {
    criteria: {
      category,
      categoryId: categorySelection.category?.id || null,
      categoryName: categorySelection.category?.name || categoryName || category || null,
      subcategoryId: categorySelection.subcategory?.id || null,
      subcategoryName: categorySelection.subcategory?.name || subcategoryName || null,
      requires_physical_presence,
      preferred_location,
      min_proficiency,
    },
    competencyCoverage,
    riskSummary,
    scoringWeights,
    matchCount: results.length,
    matches: results,
    ...(recentAssignmentsNote ? { recentAssignmentsNote } : {}),
    excludedCount: excluded.length,
    excluded,
    note: results.length === 0
      ? 'No agents match all criteria. Consider relaxing requirements (e.g., remove physical presence, lower proficiency, or broaden category).'
      : `Found ${results.length} matching agent(s). Sorted by risk-adjusted score using competency, workload, location, and recent rejection/capacity signals.`,
  };
}

// ── Search and history tools ──────────────────────────────────────────────

async function searchTickets(workspaceId, params) {
  const {
    keyword, category, sub_category, assigned_tech_id,
    status, priority, date_from, date_to, sort_by,
    internal_category_id, internal_subcategory_id,
    internal_category_name, internal_subcategory_name,
    taxonomy_review_needed,
  } = params;
  const limit = Math.min(params.limit || 15, 25);

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  const tz = workspace?.defaultTimezone || 'America/Vancouver';

  const where = { workspaceId };

  if (sub_category) where.subCategory = sub_category;
  if (assigned_tech_id) where.assignedTechId = assigned_tech_id;
  if (status) where.status = { in: [status, status.toLowerCase(), status.charAt(0).toUpperCase() + status.slice(1).toLowerCase()] };
  if (priority) where.priority = priority;
  // null / '' coerce to 0 — treat as "no filter", not "category id 0".
  const positiveId = (v) => (v !== null && v !== undefined && v !== '' && Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  if (positiveId(internal_category_id)) where.internalCategoryId = positiveId(internal_category_id);
  if (positiveId(internal_subcategory_id)) where.internalSubcategoryId = positiveId(internal_subcategory_id);
  if (typeof taxonomy_review_needed === 'boolean') where.taxonomyReviewNeeded = taxonomy_review_needed;

  // Default window (Dec 2026 perf work): with no dates the search covers the
  // last 12 months only. The full imported history (98k+ tickets in IT) made
  // every keyword search scan years of closed tickets; date_from widens it.
  const explicitWindow = Boolean(date_from || date_to);
  where.createdAt = {};
  if (date_from) {
    const { start } = getTodayRange(tz, new Date(date_from + 'T12:00:00Z'));
    where.createdAt.gte = start;
  }
  if (date_to) {
    const { end } = getTodayRange(tz, new Date(date_to + 'T12:00:00Z'));
    where.createdAt.lte = end;
  }
  if (!explicitWindow) where.createdAt.gte = new Date(Date.now() - SEARCH_DEFAULT_WINDOW_DAYS * DAY_MS);

  const andClauses = [];
  if (category) {
    const ids = await categoryIdsMatching(workspaceId, category);
    andClauses.push({
      OR: [
        { category },
        { ticketCategory: category },
        ...(ids.length ? [{ internalCategoryId: { in: ids } }, { internalSubcategoryId: { in: ids } }] : []),
      ],
    });
  }
  if (internal_category_name) {
    andClauses.push({ internalCategoryId: { in: await categoryIdsMatching(workspaceId, internal_category_name) } });
  }
  if (internal_subcategory_name) {
    andClauses.push({ internalSubcategoryId: { in: await categoryIdsMatching(workspaceId, internal_subcategory_name) } });
  }
  let ftsCapped = false;
  if (keyword) {
    // No ILIKE over every description and no category join any more: the
    // description is matched through the full-text index (tickets_fts_idx,
    // whole words), with the window and the scalar filters pushed into that
    // query; category names are resolved to ids first. The subject stays an
    // ILIKE: inside this OR (the suggested-name ILIKEs have no index) the
    // planner most likely filters the workspace's window rows (via
    // tickets_ws_created_at_idx) rather than using tickets_subject_trgm_idx;
    // to be confirmed with EXPLAIN on production.
    // A keyword that only excludes (e.g. "-printer") would match nearly every
    // row of the full-text index: it is not used for the description.
    const [fts, catIds] = await Promise.all([
      hasPositiveSearchTerm(keyword)
        ? fullTextTicketIds(workspaceId, keyword, ftsFiltersFrom(where))
        : { ids: [], capped: false },
      categoryIdsMatching(workspaceId, keyword),
    ]);
    ftsCapped = fts.capped;
    andClauses.push({ OR: [
      { subject: { contains: keyword, mode: 'insensitive' } },
      ...(fts.ids.length ? [{ id: { in: fts.ids } }] : []),
      ...(catIds.length ? [{ internalCategoryId: { in: catIds } }, { internalSubcategoryId: { in: catIds } }] : []),
      { suggestedInternalCategoryName: { contains: keyword, mode: 'insensitive' } },
      { suggestedInternalSubcategoryName: { contains: keyword, mode: 'insensitive' } },
    ] });
  }
  if (andClauses.length > 0) {
    where.AND = andClauses;
  }

  const orderBy = sort_by === 'resolved_at'
    ? { resolvedAt: 'desc' }
    : sort_by === 'priority'
      ? { priority: 'desc' }
      : { createdAt: 'desc' };

  // The count is capped: "more than 500" is all the model needs, and a full
  // count over a broad filter cost seconds.
  const [tickets, countRows] = await Promise.all([
    prisma.ticket.findMany({
      where,
      select: {
        id: true,
        freshserviceTicketId: true,
        groupId: true,
        subject: true,
        status: true,
        priority: true,
        category: true,
        subCategory: true,
        ticketCategory: true,
        internalCategoryFit: true,
        internalSubcategoryFit: true,
        internalCategoryConfidence: true,
        internalCategoryRationale: true,
        taxonomyReviewNeeded: true,
        suggestedInternalCategoryName: true,
        suggestedInternalSubcategoryName: true,
        rejectionCount: true,
        createdAt: true,
        resolvedAt: true,
        assignedTechId: true,
        isSelfPicked: true,
        internalCategory: { select: { id: true, name: true, parentId: true } },
        internalSubcategory: { select: { id: true, name: true, parentId: true } },
        assignedTech: { select: { id: true, name: true } },
        requester: { select: { name: true, department: true } },
      },
      orderBy,
      take: limit,
    }),
    prisma.ticket.findMany({ where, select: { id: true }, take: SEARCH_COUNT_CAP + 1 }),
  ]);
  const countCapped = countRows.length > SEARCH_COUNT_CAP;
  const totalCapped = countCapped || ftsCapped;
  const totalCount = countCapped ? SEARCH_COUNT_CAP : countRows.length;
  const totalLabel = countCapped ? `more than ${SEARCH_COUNT_CAP}` : ftsCapped ? `at least ${totalCount}` : String(totalCount);
  const windowHint = explicitWindow
    ? ''
    : ' Only tickets created in the last 12 months were searched; pass date_from (YYYY-MM-DD) to search older history.';
  const ftsHint = !ftsCapped
    ? ''
    : ` Description (full-text) matches were limited to the newest ${SEARCH_FTS_LIMIT} by created date, so older description matches may be omitted; narrow the keyword or the dates to see them.`
      + (sort_by === 'resolved_at' || sort_by === 'priority' ? ` That limit is by created date, not by ${sort_by === 'priority' ? 'priority' : 'resolved date'}.` : '');

  return {
    totalMatches: totalCount,
    ...(totalCapped ? { totalCapped: true } : {}),
    searchWindow: explicitWindow ? 'custom' : 'last_12_months',
    returned: tickets.length,
    tickets: tickets.map((t) => ({
      id: t.id,
      freshserviceTicketId: Number(t.freshserviceTicketId),
      groupId: t.groupId ? Number(t.groupId) : null,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      category: t.category,
      subCategory: t.subCategory,
      ticketCategory: t.ticketCategory,
      ...formatTicketInternalClassification(t),
      createdAt: t.createdAt ? formatDateInTimezone(t.createdAt, tz) : null,
      resolvedAt: t.resolvedAt ? formatDateInTimezone(t.resolvedAt, tz) : null,
      assignedTo: t.assignedTech?.name || 'Unassigned',
      assignedTechId: t.assignedTechId,
      selfPicked: t.isSelfPicked,
      assignmentSignals: {
        rejectionCount: t.rejectionCount || 0,
        hasRejectedEpisode: (t.rejectionCount || 0) > 0,
      },
      requester: t.requester?.name || 'Unknown',
      department: t.requester?.department || null,
    })),
    note: (totalCount > limit
      ? `Showing ${limit} of ${totalLabel} total matches. Narrow your search for more specific results.`
      : `Found ${totalLabel} matching ticket(s).`) + ftsHint + windowHint,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const SEARCH_DEFAULT_WINDOW_DAYS = 365;
export const SEARCH_COUNT_CAP = 500;
export const SEARCH_FTS_LIMIT = 500;

/** Internal category / subcategory ids in this workspace whose name contains `text` (a small table). */
async function categoryIdsMatching(workspaceId, text) {
  const rows = await prisma.competencyCategory.findMany({
    where: { workspaceId, name: { contains: String(text), mode: 'insensitive' } },
    select: { id: true },
    take: 500,
  });
  return (rows || []).map((r) => r.id);
}

/**
 * True when a websearch-style keyword has at least one term that is not an
 * exclusion ("-printer", '-"shared drive"') or the OR operator. A keyword of
 * exclusions only would match nearly every ticket in the full-text index.
 */
export function hasPositiveSearchTerm(keyword) {
  const tokens = String(keyword || '').match(/-?"[^"]*"?|\S+/g) || [];
  return tokens.some((t) => !t.startsWith('-') && t.toLowerCase() !== 'or' && /[\p{L}\p{N}]/u.test(t));
}

/** The scalar filters of a search_tickets `where` that the full-text query can apply itself. */
function ftsFiltersFrom(where) {
  return {
    createdAt: where.createdAt || {},
    status: where.status?.in || null,
    priority: where.priority ?? null,
    assignedTechId: where.assignedTechId ?? null,
    internalCategoryId: where.internalCategoryId ?? null,
    internalSubcategoryId: where.internalSubcategoryId ?? null,
    subCategory: where.subCategory ?? null,
    taxonomyReviewNeeded: typeof where.taxonomyReviewNeeded === 'boolean' ? where.taxonomyReviewNeeded : null,
  };
}

/**
 * Newest ticket ids (at most SEARCH_FTS_LIMIT) whose subject + description
 * match `keyword` through the tickets_fts_idx expression. The window and the
 * scalar filters are applied inside the query, so the newest 500 are the
 * newest that also pass them. The CTE is MATERIALIZED so the planner takes
 * the GIN index instead of walking created_at and parsing every description.
 * Returns { ids, capped } (capped: more matches than the limit).
 */
async function fullTextTicketIds(workspaceId, keyword, filters = {}) {
  if (typeof prisma.$queryRawUnsafe !== 'function') return { ids: [], capped: false };
  const params = [workspaceId, String(keyword)];
  let extra = '';
  const add = (sql, value) => { params.push(value); extra += ` AND ${sql.replace('?', `$${params.length}`)}`; };
  const { createdAt = {} } = filters;
  if (createdAt.gte) add('t.created_at >= ?', createdAt.gte);
  if (createdAt.lte) add('t.created_at <= ?', createdAt.lte);
  if (Array.isArray(filters.status) && filters.status.length) add('t.status = ANY(?)', filters.status.map(String));
  const given = (v) => v !== null && v !== undefined;
  if (given(filters.priority)) add('t.priority = ?', Number(filters.priority));
  if (given(filters.assignedTechId)) add('t.assigned_tech_id = ?', Number(filters.assignedTechId));
  if (given(filters.internalCategoryId)) add('t.internal_category_id = ?', Number(filters.internalCategoryId));
  if (given(filters.internalSubcategoryId)) add('t.internal_subcategory_id = ?', Number(filters.internalSubcategoryId));
  if (given(filters.subCategory)) add('t.sub_category = ?', String(filters.subCategory));
  if (typeof filters.taxonomyReviewNeeded === 'boolean') add('t.taxonomy_review_needed = ?', filters.taxonomyReviewNeeded);
  try {
    const rows = await prisma.$queryRawUnsafe(`
      WITH m AS MATERIALIZED (
        SELECT t.id, t.created_at
        FROM tickets t
        WHERE t.workspace_id = $1
          AND to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')) @@ websearch_to_tsquery('english', $2)
          ${extra}
      )
      SELECT id FROM m ORDER BY created_at DESC LIMIT ${SEARCH_FTS_LIMIT + 1}`, ...params);
    const ids = (rows || []).map((r) => Number(r.id)).filter(Boolean);
    return { ids: ids.slice(0, SEARCH_FTS_LIMIT), capped: ids.length > SEARCH_FTS_LIMIT };
  } catch (err) {
    logger.warn(`search_tickets full-text lookup failed (subject match only): ${err.message}`);
    return { ids: [], capped: false };
  }
}

async function getTechTicketHistory(workspaceId, params) {
  const { tech_id } = params;
  const days = Math.min(params.days || 30, 90);
  const since = new Date();
  since.setDate(since.getDate() - days);

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  const tz = workspace?.defaultTimezone || 'America/Vancouver';

  const tech = await prisma.technician.findFirst({
    where: { id: tech_id, workspaceId },
    select: { id: true, name: true, location: true },
  });

  if (!tech) return { error: `Technician ${tech_id} not found in this workspace` };

  const [tickets, categoryBreakdown, resolutionStats, totalTickets] = await Promise.all([
    prisma.ticket.findMany({
      where: { workspaceId, assignedTechId: tech_id, createdAt: { gte: since } },
      select: {
        id: true,
        freshserviceTicketId: true,
        groupId: true,
        subject: true,
        status: true,
        priority: true,
        category: true,
        subCategory: true,
        ticketCategory: true,
        internalCategoryFit: true,
        internalSubcategoryFit: true,
        internalCategoryConfidence: true,
        internalCategoryRationale: true,
        taxonomyReviewNeeded: true,
        suggestedInternalCategoryName: true,
        suggestedInternalSubcategoryName: true,
        rejectionCount: true,
        createdAt: true,
        resolvedAt: true,
        resolvedByKind: true,
        isSelfPicked: true,
        internalCategory: { select: { id: true, name: true, parentId: true } },
        internalSubcategory: { select: { id: true, name: true, parentId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    prisma.ticket.groupBy({
      by: ['ticketCategory'],
      where: { workspaceId, assignedTechId: tech_id, createdAt: { gte: since }, ticketCategory: { not: null } },
      _count: true,
      orderBy: { _count: { ticketCategory: 'desc' } },
    }),
    // Auto-help closes are not the person's (utils/autoHelpMetrics.js): out of
    // their resolution time and resolved count; the ticket count stays.
    prisma.ticket.aggregate({
      where: withAgentMetricTickets({ workspaceId, assignedTechId: tech_id, createdAt: { gte: since } }),
      _avg: { resolutionTimeSeconds: true },
    }),
    prisma.ticket.count({ where: { workspaceId, assignedTechId: tech_id, createdAt: { gte: since } } }),
  ]);

  const resolved = tickets.filter((t) => t.resolvedAt && countsForAgentMetrics(t)).length;
  const selfPicked = tickets.filter((t) => t.isSelfPicked).length;
  const taxonomyReviewNeeded = tickets.filter((t) => t.taxonomyReviewNeeded).length;
  const rejectedSignals = tickets.reduce((sum, t) => sum + (t.rejectionCount || 0), 0);
  const taxonomyBreakdowns = buildInternalTaxonomyBreakdown(tickets);

  return {
    technician: { id: tech.id, name: tech.name, location: tech.location },
    period: `Last ${days} days`,
    summary: {
      totalTickets,
      resolvedInPeriod: resolved,
      selfPickedInPeriod: selfPicked,
      taxonomyReviewNeeded,
      rejectedSignals,
      avgResolutionTimeMins: resolutionStats._avg?.resolutionTimeSeconds
        ? Math.round(resolutionStats._avg.resolutionTimeSeconds / 60)
        : null,
    },
    categoryBreakdown: categoryBreakdown.map((c) => ({
      category: c.ticketCategory || c.category,
      count: c._count,
    })),
    ...taxonomyBreakdowns,
    recentTickets: tickets.slice(0, 15).map((t) => ({
      id: t.id,
      freshserviceTicketId: Number(t.freshserviceTicketId),
      groupId: t.groupId ? Number(t.groupId) : null,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      category: t.ticketCategory || t.category,
      rawFreshServiceCategory: t.category,
      rawFreshServiceSubcategory: t.subCategory,
      ...formatTicketInternalClassification(t),
      assignmentSignals: {
        rejectionCount: t.rejectionCount || 0,
        hasRejectedEpisode: (t.rejectionCount || 0) > 0,
      },
      createdAt: t.createdAt ? formatDateInTimezone(t.createdAt, tz) : null,
      resolvedAt: t.resolvedAt ? formatDateInTimezone(t.resolvedAt, tz) : null,
      selfPicked: t.isSelfPicked,
    })),
    insight: taxonomyBreakdowns.internalTaxonomyBreakdown.length > 0
      ? `${tech.name}'s top internal categories: ${taxonomyBreakdowns.internalTaxonomyBreakdown.slice(0, 5).map((c) => `${c.internalPath} (${c.count})`).join(', ')}`
      : `${tech.name} has no internally categorized tickets in the last ${days} days.`,
  };
}

const ROMAN_TO_ARABIC = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7 };

function parseSenioritySignals(jobTitle, department) {
  const signals = [];
  const title = (jobTitle || '').toLowerCase();
  const dept = department || '';

  if (/\bsr\.?\b|\bsenior\b|\blead\b|\bprincipal\b|\bmanager\b|\bdirector\b|\bhead\b|\bchief\b/.test(title)) {
    signals.push('senior');
  }
  if (/\bjr\.?\b|\bjunior\b|\bassociate\b|\bintern\b|\bentry\b|\bco-op\b|\bcoop\b/.test(title)) {
    signals.push('junior');
  }

  // Check for IT level in job title (arabic: IT 1, IT Support 3)
  const titleLevelMatch = title.match(/\bit\s*(?:support\s*)?(\d)/i);
  if (titleLevelMatch) {
    signals.push(`IT Level ${titleLevelMatch[1]}`);
  }

  // Check for IT level in department via Roman numerals (Information Technology I, II, III, IV, V)
  const deptRomanMatch = dept.match(/\b(I{1,3}|IV|VI{0,2}|V)\s*$/);
  if (deptRomanMatch) {
    const level = ROMAN_TO_ARABIC[deptRomanMatch[1]];
    if (level) {
      signals.push(`IT Level ${level} (from department: ${dept})`);
    }
  }

  // Check for arabic numeral in department (IT 3, Technology 2)
  const deptArabicMatch = dept.match(/\b(\d)\s*$/);
  if (deptArabicMatch && !deptRomanMatch) {
    signals.push(`IT Level ${deptArabicMatch[1]} (from department: ${dept})`);
  }

  return signals.length > 0 ? signals : ['not detected'];
}

async function getTechnicianAdProfile(email) {
  if (!email) return { error: 'Email is required' };

  // The model guessed addresses ("mehdi.abbaspour@…") that exist nowhere —
  // 120 failed Graph lookups an hour on 14 Sep. Only a roster email reaches
  // Graph; anything else is answered from here with the exact address to use.
  const wanted = String(email).trim().toLowerCase();
  const tech = await prisma.technician.findFirst({
    where: { email: { equals: wanted, mode: 'insensitive' } },
    select: { email: true, name: true },
  }).catch(() => null);
  if (!tech) {
    const local = wanted.split('@')[0].replace(/[._-]+/g, ' ');
    const guess = await prisma.technician.findFirst({
      where: { name: { contains: local.split(' ')[0], mode: 'insensitive' }, isActive: true },
      select: { email: true, name: true },
    }).catch(() => null);
    return {
      error: `No technician with the email "${email}" is on the roster — use the exact email from the technician list`,
      ...(guess?.email ? { didYouMean: { name: guess.name, email: guess.email } } : {}),
    };
  }

  const result = await graphMailClient.getUserProfile(tech.email);
  if (result.error) return result;

  const profile = { ...result };
  delete profile.success;

  profile.senioritySignals = parseSenioritySignals(profile.jobTitle, profile.department);

  return profile;
}

// ── Existing tools ───────────────────────────────────────────────────────

async function getTicketDetails(ticketId) {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      requester: { select: { name: true, email: true, department: true, jobTitle: true, phone: true } },
      assignedTech: { select: { id: true, name: true } },
      internalCategory: { select: { id: true, name: true, parentId: true } },
      internalSubcategory: { select: { id: true, name: true, parentId: true } },
    },
  });

  if (!ticket) return { error: 'Ticket not found' };
  const timezone = await getWorkspaceTimezone(ticket.workspaceId);
  // A same-day repeat raise (QA 11-23 item 5) is Ticket Pulse's, not the AI's:
  // show the AI its own level and say why the ticket sits higher, so the next
  // run judges the request instead of anchoring on — and re-raising — it.
  const repeatRaise = await import('./assignmentFollowUp/sameDayRepeatService.js')
    .then(({ default: svc }) => svc.priorityContextForAi(ticket.id))
    .catch(() => null);

  return {
    id: ticket.id,
    freshserviceTicketId: Number(ticket.freshserviceTicketId),
    groupId: ticket.groupId ? Number(ticket.groupId) : null,
    subject: ticket.subject,
    description: (ticket.descriptionText || ticket.description || '').slice(0, 5000),
    status: ticket.status,
    priority: ticket.priority,
    priorityLabel: { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' }[ticket.priority] || `P${ticket.priority}`,
    assessedPriority: repeatRaise?.aiLevelBeforeRaise || ticket.assessedPriority,
    assessedPriorityId: repeatRaise?.aiLevelBeforeRaise
      ? ({ Low: 1, Medium: 2, High: 3, Urgent: 4 }[repeatRaise.aiLevelBeforeRaise] || ticket.assessedPriorityId)
      : ticket.assessedPriorityId,
    priorityRationale: ticket.priorityRationale,
    priorityConfidence: ticket.priorityConfidence,
    priorityEvidence: ticket.priorityEvidence,
    priorityAssessedAt: ticket.priorityAssessedAt?.toISOString?.() || null,
    ...(repeatRaise ? { priorityRaisedForRepeatReport: repeatRaise } : {}),
    freshserviceTicketType: ticket.ticketType,
    assessedTicketType: ticket.assessedTicketType,
    ticketTypeRationale: ticket.ticketTypeRationale,
    ticketTypeConfidence: ticket.ticketTypeConfidence,
    ticketTypeAssessedAt: ticket.ticketTypeAssessedAt?.toISOString?.() || null,
    category: ticket.category,
    subCategory: ticket.subCategory,
    ticketCategory: ticket.ticketCategory,
    ...formatTicketInternalClassification(ticket),
    department: ticket.department,
    source: ticket.source,
    isEscalated: ticket.isEscalated,
    assignmentSignals: {
      rejectionCount: ticket.rejectionCount || 0,
      hasRejectedEpisode: (ticket.rejectionCount || 0) > 0,
    },
    // Structured intake metadata (FR 08-07 #3 stretch): API senders attach
    // fields like client_location — strong classification evidence the model
    // could not see before. Compact + capped so it never bloats the context.
    customFields: compactCustomFieldsForPrompt(ticket.customFields),
    createdAt: ticket.createdAt ? convertToTimezone(ticket.createdAt, timezone) : null,
    createdAtUtc: ticket.createdAt?.toISOString?.() || null,
    createdDate: ticket.createdAt ? formatDateInTimezone(ticket.createdAt, timezone) : null,
    workspaceTimezone: timezone,
    requester: ticket.requester || null,
    currentlyAssignedTo: ticket.assignedTech?.name || 'Unassigned',
    // Internal id alongside the name: in classification-only runs Sonnet 5.5
    // submits the current assignee without calling get_technicians, and sent
    // techId 0 (rejected, then a lookup round trip) when only the name was here.
    currentlyAssignedTechId: ticket.assignedTech?.id || null,
  };
}

/**
 * Compact a ticket's customFields JSON for LLM context: skip empty values,
 * truncate long ones, and cap the whole block at ~500 serialized chars so a
 * 40-key intake payload can't crowd out the rest of the prompt.
 */
export function compactCustomFieldsForPrompt(raw, { budget = 500, perValue = 120 } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '');
  if (!entries.length) return null;
  const out = {};
  let remaining = budget;
  let omitted = 0;
  for (const [key, value] of entries) {
    const text = truncateText(String(value), perValue);
    const cost = key.length + text.length + 6; // quotes/colon/comma overhead
    if (cost > remaining) { omitted += 1; continue; }
    out[key] = text;
    remaining -= cost;
  }
  if (omitted > 0) out._note = `${omitted} more field(s) omitted for length`;
  return Object.keys(out).length ? out : null;
}

async function getTechnicians(workspaceId) {
  const techs = await prisma.technician.findMany({
    where: { workspaceId, isActive: true },
    select: {
      id: true, name: true, email: true, location: true,
      workStartTime: true, workEndTime: true,
    },
    orderBy: { name: 'asc' },
  });

  return {
    count: techs.length,
    technicians: techs.map((t) => ({
      id: t.id,
      name: t.name,
      email: t.email,
      location: t.location || 'Not set',
      schedule: t.workStartTime && t.workEndTime ? `${t.workStartTime}-${t.workEndTime}` : 'Default hours',
    })),
  };
}

async function getWorkloadStats(workspaceId) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultTimezone: true },
  });
  const timezone = workspace?.defaultTimezone || 'America/Vancouver';
  const { start, end } = getTodayRange(timezone);
  const todayStr = formatDateInTimezone(null, timezone);

  const techs = await prisma.technician.findMany({
    where: { workspaceId, isActive: true },
    select: { id: true, name: true, routingGuidance: true },
  });
  const techIds = techs.map((t) => t.id);

  const [openTickets, todayMap, selfPicked] = await Promise.all([
    prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId, assignedTechId: { in: techIds }, status: { in: await openWorkloadStatuses(workspaceId) } },
      _count: true,
    }),
    // One "today" for every assignment rule (QA 11-23 item 3): see assignmentTodayCount.js.
    countAssignedToday({ workspaceId, technicianIds: techIds, timezone }),
    prisma.ticket.groupBy({
      by: ['assignedTechId'],
      where: { workspaceId, assignedTechId: { in: techIds }, createdAt: { gte: start, lte: end }, isSelfPicked: true },
      _count: true,
    }),
  ]);

  const openMap = Object.fromEntries(openTickets.map((r) => [r.assignedTechId, r._count]));
  const selfMap = Object.fromEntries(selfPicked.map((r) => [r.assignedTechId, r._count]));

  const stats = techs.map((t) => ({
    techId: t.id,
    techName: t.name,
    openTickets: openMap[t.id] || 0,
    todayAssigned: todayMap.get(t.id) || 0,
    todaySelfPicked: selfMap[t.id] || 0,
    // Low counts here can be BY DESIGN — a guidance note explains it and
    // outranks the load numbers (QA 07-14).
    routingGuidance: t.routingGuidance || undefined,
  }));
  // Assignment spread, rule A (QA 10-13 item 17): what automation just gave each person.
  const recentAssignmentsNote = await annotateRecentAssignments(workspaceId, stats);
  for (const row of stats) delete row.loadForScore;
  return {
    date: todayStr,
    stats: stats.sort((a, b) => a.openTickets - b.openTickets),
    ...(recentAssignmentsNote ? { recentAssignmentsNote } : {}),
  };
}

async function getCompetencies(workspaceId) {
  const [categories, mappings, activeTechnicians] = await Promise.all([
    prisma.competencyCategory.findMany({
      where: { workspaceId, isActive: true },
      orderBy: [{ parentId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.technicianCompetency.findMany({
      where: { workspaceId, competencyCategory: { isActive: true } },
      include: {
        technician: { select: { id: true, name: true } },
        competencyCategory: { select: { id: true, name: true, parentId: true } },
      },
    }),
    prisma.technician.count({ where: { workspaceId, isActive: true } }),
  ]);

  if (categories.length === 0) {
    return { message: 'No competency categories defined for this workspace. Consider all technicians as generalists.' };
  }

  const byTech = {};
  for (const m of mappings) {
    if (!byTech[m.technicianId]) {
      byTech[m.technicianId] = { techId: m.technician.id, techName: m.technician.name, skills: [] };
    }
    byTech[m.technicianId].skills.push({
      categoryId: m.competencyCategory.id,
      category: m.competencyCategory.name,
      parentId: m.competencyCategory.parentId,
      levelType: m.competencyCategory.parentId ? 'subcategory' : 'category',
      level: m.proficiencyLevel,
    });
  }
  const coverageByCategoryId = new Map();
  for (const category of categories) {
    coverageByCategoryId.set(category.id, {
      categoryId: category.id,
      category: category.name,
      parentId: category.parentId,
      levelType: category.parentId ? 'subcategory' : 'category',
      mappedTechnicians: 0,
      byLevel: { basic: 0, intermediate: 0, advanced: 0, expert: 0 },
    });
  }
  for (const mapping of mappings) {
    const coverage = coverageByCategoryId.get(mapping.competencyCategoryId);
    if (!coverage) continue;
    coverage.mappedTechnicians += 1;
    if (coverage.byLevel[mapping.proficiencyLevel] !== undefined) {
      coverage.byLevel[mapping.proficiencyLevel] += 1;
    }
  }

  return {
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId,
      levelType: c.parentId ? 'subcategory' : 'category',
    })),
    categoryTree: buildInternalTaxonomy(categories),
    competencyCoverage: {
      activeTechnicians,
      categoriesWithNoMappedTechnicians: Array.from(coverageByCategoryId.values())
        .filter((row) => row.mappedTechnicians === 0),
      categoryCoverage: Array.from(coverageByCategoryId.values()),
      note: 'No experience is represented by no competency mapping. For a selected subcategory, prefer technicians mapped to that exact subcategory; parent-category mappings are fallback only.',
    },
    technicianSkills: Object.values(byTech),
  };
}

async function searchDecisionNotes(workspaceId, input) {
  const limit = Math.min(input.limit || 10, 20);
  const query = input.query?.trim();
  if (!query) return { error: 'query is required' };
  const timezone = await getWorkspaceTimezone(workspaceId);

  const keywords = query.split(/\s+/).filter(Boolean);
  const keywordFilter = keywords.flatMap((kw) => [
    { decisionNote: { contains: kw, mode: 'insensitive' } },
    { overrideReason: { contains: kw, mode: 'insensitive' } },
    { ticket: { subject: { contains: kw, mode: 'insensitive' } } },
    { ticket: { ticketCategory: { contains: kw, mode: 'insensitive' } } },
  ]);
  const runSelect = {
    id: true,
    decision: true,
    decisionNote: true,
    overrideReason: true,
    decidedByEmail: true,
    decidedAt: true,
    assignedTechId: true,
    assignedTech: { select: { name: true } },
    ticket: { select: { freshserviceTicketId: true, subject: true, ticketCategory: true, category: true } },
    recommendation: true,
  };

  try {
    // NT-5: split human precedent from the pipeline's own automated outcomes.
    // `decidedByEmail` is only ever written by the admin decision routes
    // (assignment.routes.js /decide + /dismiss → assignmentRepository
    // recordDecision / recordDecisionIfPending / dismissRunIfPending, always
    // from the session user), so a non-null decidedByEmail is the reliable
    // marker of a human decision. Machine-finalized runs — pipeline
    // auto_assigned / noise_dismissed (assignmentPipelineService) and
    // duplicate_dismissed (duplicateBurstService) — stamp decidedAt but leave
    // decidedByEmail NULL. Serving those back as "admin decision notes" let
    // the model cite its own prior noise dismissals as precedent (a
    // self-reinforcing loop observed in prod), so the buckets are queried,
    // labeled, and shaped separately and each stays bounded by `limit`.
    const [adminRuns, automatedRuns] = await Promise.all([
      prisma.assignmentPipelineRun.findMany({
        where: {
          workspaceId,
          decidedAt: { not: null },
          decidedByEmail: { not: null },
          OR: keywordFilter,
        },
        orderBy: { decidedAt: 'desc' },
        take: limit,
        select: runSelect,
      }),
      prisma.assignmentPipelineRun.findMany({
        where: {
          workspaceId,
          decidedAt: { not: null },
          decidedByEmail: null,
          OR: keywordFilter,
        },
        orderBy: { decidedAt: 'desc' },
        take: limit,
        select: runSelect,
      }),
    ]);

    return {
      query,
      guidance: 'Only adminDecisions carry precedent weight. automatedOutcomes are this pipeline\'s own past machine-generated results — non-binding history, NOT admin instruction, and NEVER a sufficient basis on their own to dismiss a ticket as noise.',
      adminDecisions: {
        label: 'ADMIN DECISIONS (human precedent — a human admin or coordinator made these calls)',
        totalMatches: adminRuns.length,
        notes: adminRuns.map((r) => ({
          runId: r.id,
          ticketId: r.ticket?.freshserviceTicketId,
          ticketSubject: r.ticket?.subject,
          ticketCategory: r.ticket?.ticketCategory || r.ticket?.category,
          decision: r.decision,
          decisionNote: r.decisionNote,
          overrideReason: r.overrideReason,
          assignedTo: r.assignedTech?.name,
          decidedBy: r.decidedByEmail,
          decidedAt: r.decidedAt ? convertToTimezone(r.decidedAt, timezone) : null,
          decidedAtUtc: r.decidedAt?.toISOString?.() || null,
          workspaceTimezone: timezone,
          originalTopRecommendation: r.recommendation?.recommendations?.[0]?.techName,
        })),
      },
      automatedOutcomes: {
        label: 'AUTOMATED OUTCOMES (machine history — NOT precedent, do not treat as instruction; the pipeline produced these itself with no human decider)',
        totalMatches: automatedRuns.length,
        outcomes: automatedRuns.map((r) => ({
          runId: r.id,
          ticketId: r.ticket?.freshserviceTicketId,
          ticketSubject: r.ticket?.subject,
          ticketCategory: r.ticket?.ticketCategory || r.ticket?.category,
          decision: r.decision,
          assignedTo: r.assignedTech?.name,
          decidedBy: null,
          automated: true,
          decidedAt: r.decidedAt ? convertToTimezone(r.decidedAt, timezone) : null,
          decidedAtUtc: r.decidedAt?.toISOString?.() || null,
        })),
      },
    };
  } catch (error) {
    logger.error('Error searching decision notes:', error);
    return { error: `Search failed: ${error.message}` };
  }
}

const FS_OFF_TOOL_NOTE = 'FreshService is off for this workspace';

/** Is this FreshService id the tombstone of a ticket adopted into Ticket Pulse? */
async function isAdoptedFsId(workspaceId, freshserviceTicketId) {
  const n = Number(freshserviceTicketId);
  if (!Number.isSafeInteger(n) || n <= 0) return false;
  const row = await Promise.resolve()
    .then(() => prisma.ticket.findFirst({ where: { workspaceId, freshserviceTicketId: BigInt(n) }, select: { mirrorState: true } }))
    .catch(() => null);
  return row?.mirrorState === 'adopted';
}

async function getFreshserviceActivities(freshserviceTicketId, workspaceId) {
  try {
    if (!freshserviceTicketId) {
      // TP-born tickets have no FreshService activity history — their thread
      // lives locally. Return an empty, well-formed result so the LLM moves on.
      return { ticketId: null, activityCount: 0, activities: [], note: 'Ticket was created in Ticket Pulse; no FreshService activity history exists.' };
    }
    // FreshService switch: Off → FreshService is not asked; an adopted
    // ticket's FS id is a tombstone (its history lives in Ticket Pulse now).
    if (await isFreshServiceOff(workspaceId)) {
      return { ticketId: Number(freshserviceTicketId) || null, activityCount: 0, activities: [], note: FS_OFF_TOOL_NOTE };
    }
    if (await isAdoptedFsId(workspaceId, freshserviceTicketId)) {
      return { ticketId: Number(freshserviceTicketId) || null, activityCount: 0, activities: [], note: 'This ticket was adopted from FreshService; its history is in Ticket Pulse (use the ticket details), not FreshService.' };
    }
    await fsGate(workspaceId, 'ai_tools');
    const [fsConfig, timezone] = await Promise.all([
      settingsRepository.getFreshServiceConfigForWorkspace(workspaceId),
      getWorkspaceTimezone(workspaceId),
    ]);
    if (!fsConfig?.domain || !fsConfig?.apiKey) {
      return { error: 'FreshService not configured for this workspace' };
    }

    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey);
    const activities = await client.fetchTicketActivities(freshserviceTicketId);

    return {
      ticketId: freshserviceTicketId,
      activityCount: activities.length,
      workspaceTimezone: timezone,
      activities: activities.slice(0, 20).map((a) => ({
        type: a.actor?.type || 'unknown',
        performer: a.actor?.name || 'System',
        action: a.content || a.note?.content || '',
        createdAt: a.created_at ? convertToTimezone(a.created_at, timezone) : null,
        createdAtRaw: a.created_at || null,
      })),
    };
  } catch (error) {
    logger.warn('Failed to fetch FreshService activities', { freshserviceTicketId, error: error.message });
    return { error: `Failed to fetch activities: ${error.message}` };
  }
}
