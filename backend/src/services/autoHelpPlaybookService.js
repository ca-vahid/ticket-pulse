/**
 * Auto-help playbooks + per-workspace settings (Auto-help P0,
 * plans/AUTO_HELP_PLAN.md).
 *
 * A playbook is "how we answer this kind of request": the category (and
 * optionally subcategories) it covers, keyword include/exclude rules, the
 * instructions the model follows, which read-only tools it may call, which
 * knowledge it may quote, and the follow-up rhythm used once sending exists.
 *
 * Modes (P1, plans/AUTO_HELP_P1_PLAN.md):
 *   shadow   drafted and recorded, never sent (the default)
 *   approve  staged on the ticket for an agent to send — needs the
 *            workspace's approve switch (settings.approveModeEnabled)
 *   auto     sent without a person — refused unless auto sending is allowed
 *            in this build (AUTO_MODE_BUILD_ENABLED, false) AND the playbook
 *            meets the readiness gate AND it is not sensitive.
 * Sensitive playbooks (password / MFA / access / security) are approve-only.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { decodeEntities } from '../utils/htmlText.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { AUTO_HELP_TOOL_NAMES } from './autoHelpTools.js';
import { containsWordVariant, wordTokens } from '../utils/wordMatch.js';
import { READINESS, evaluateReadiness, readinessEvidence, SENT_DECISIONS } from './autoHelpOutcomes.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { sanitizeSignatureHtml } from './notificationWorkflowSignatureService.js';

/** The schedule re-reads a playbook's readiness at most this often. */
const READINESS_CACHE_MS = 10 * 60 * 1000;
const MAX_SUMMARY_RECIPIENTS = 10;

/** Morning-summary recipients: a list or a comma/space separated string of e-mail addresses. */
export function cleanSummaryRecipients(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,;]+/);
  const out = [];
  for (const item of list) {
    const email = String(item || '').trim().toLowerCase();
    if (!email) continue;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ValidationError(`"${email}" is not an e-mail address`);
    if (!out.includes(email)) out.push(email);
  }
  if (out.length > MAX_SUMMARY_RECIPIENTS) throw new ValidationError(`At most ${MAX_SUMMARY_RECIPIENTS} people can get the morning summary`);
  return out;
}

// Auto-help e-mail signature (30 Sep 2026): the same spacing choices as a
// person's own signature (userSignatureService), applied when appended.
// 'exact' (12 Oct 2026): the signature goes out exactly as pasted, margins included
// (a designed table signature with its own spacing).
export const SIGNATURE_SPACINGS = Object.freeze(['tight', 'normal', 'relaxed', 'exact']);
export const SIGNATURE_WITH = Object.freeze(['replace', 'both']);
const SIGNATURE_MARGIN = Object.freeze({ tight: '0', normal: '0 0 4px', relaxed: '0 0 10px' });

// The signature's plain-text part. Entities decoded once, after the tags go (shared decoder, Dec 2026).
function htmlToPlain(html) {
  return decodeEntities(String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The Auto-help signature to append, or null when it is off or empty:
 * { html (spacing applied), text }. Pure.
 */
export function autoHelpSignature(settings) {
  if (!settings?.signatureEnabled) return null;
  const raw = String(settings.signatureHtml || '').trim();
  const text = String(settings.signatureText || '').trim() || htmlToPlain(raw);
  if (!raw && !text) return null;
  if (settings.signatureSpacing === 'exact') return { html: raw, text };
  const margin = SIGNATURE_MARGIN[settings.signatureSpacing] ?? SIGNATURE_MARGIN.tight;
  const html = raw.replace(/<p\b([^>]*)>/gi, (match, attrs) => {
    const styleMatch = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const existing = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : '';
    const kept = existing.split(';').map((d) => d.trim()).filter((d) => d && !/^margin/i.test(d)).join('; ');
    const rest = styleMatch ? attrs.replace(styleMatch[0], '') : attrs;
    return `<p${rest.trimEnd()} style="margin: ${margin}${kept ? `; ${kept}` : ''}">`;
  });
  return { html, text };
}

export const AUTO_HELP_MODES = Object.freeze(['shadow', 'approve', 'auto']);
export const DEFAULT_MODE = 'shadow';
/** @deprecated P0 name for DEFAULT_MODE. */
export const P0_MODE = DEFAULT_MODE;
/**
 * Nothing sends on its own until Vahid switches this on in code (P1 review,
 * 26 Sep 2026). The readiness gate is enforced on top of it.
 */
export const AUTO_MODE_BUILD_ENABLED = false;
export const AUTO_MODE_LOCKED_MESSAGE = 'Auto sending is switched off in this build';
export const APPROVE_OFF_MESSAGE = 'Switch approve mode on for this workspace first (the Auto-help switches at the top of Knowledge)';
export const SENSITIVE_AUTO_MESSAGE = 'A sensitive playbook (password, MFA, access, security) is approve-only — it never sends on its own';
export const AUTO_NOT_READY_MESSAGE = 'This playbook has not met the readiness bar for auto mode yet';
/** @deprecated kept for older callers; the P1 locks carry their own messages. */
export const MODE_LOCKED_MESSAGE = AUTO_MODE_LOCKED_MESSAGE;
export const MAX_MONTHLY_COST_CAP_USD = 100000;
export const ON_SILENCE = Object.freeze(['resolve', 'leave_open']);
// {{days}} is filled from followUp.closeAfterBusinessDays ("2 business days").
export const DEFAULT_NUDGE_TEXT = 'Hope that sorted it out. If we don\'t hear back, we\'ll close this ticket in {{days}} — just reply if you still need a hand.';
export const DEFAULT_FOLLOW_UP = Object.freeze({
  nudgeAfterBusinessDays: 2,
  closeAfterBusinessDays: 2,
  nudgeText: DEFAULT_NUDGE_TEXT,
  onSilence: 'resolve',
});
export const DEFAULT_DISCLOSURE_TEXT = 'This is an automated first answer from the {{workspace}} team. Reply any time to reach a person.';
export const DEFAULT_KB_SCOPE = Object.freeze({ mode: 'all', tags: [], includeVerifiedSolutions: true });
// find_similar_resolved_tickets joined the defaults 30 Sep 2026: runs rely on
// the knowledge (articles + solved tickets), not on the playbook's category.
export const DEFAULT_ALLOWED_TOOLS = Object.freeze(['search_knowledge', 'get_article', 'get_ticket_details', 'find_similar_resolved_tickets']);
/**
 * "Always stay quiet when" (26 Sep 2026): the workspace's hard stops, given to
 * the model before every playbook's own list. Same three lines as the SQL
 * column default (migration 20260926020000) and the Prisma @default.
 */
export const DEFAULT_ALWAYS_STAY_QUIET = Object.freeze([
  'Any sign of a security incident or a possibly compromised account (phishing, suspicious sign-ins, hacked, breach)',
  'The requester is complaining about IT or is frustrated with a previous answer',
  'HR, legal, or personal matters',
]);
export const MAX_STAY_QUIET = 20;
/** Effect preview (Knowledge v2): how far back, how many tickets, how many examples. */
export const PREVIEW_DAYS = 30;
export const PREVIEW_MAX_TICKETS = 4000;
export const PREVIEW_EXAMPLES = 5;
/** Playbook summary: at most this many articles listed by name. */
export const SUMMARY_ARTICLES = 10;
/** The name of the workspace's "everything else" rule (knowledge-first). */
export const DEFAULT_RULE_NAME = 'Knowledge answers';
/** How long enabledState() trusts its per-workspace read. */
export const ENABLED_CACHE_MS = 60e3;
export const MAX_STAY_QUIET_CHARS = 300;

const MAX_KEYWORDS = 30;
/** "When this playbook helps" (Knowledge v2): plain words the AI fit check reads. */
export const MAX_WHEN_TO_HELP = 600;
const MAX_INSTRUCTIONS = 8000;
// Fields whose change makes a different playbook (runs record the version).
const VERSIONED_FIELDS = ['name', 'categoryId', 'subcategoryIds', 'match', 'instructions', 'instructionsAreSource', 'stayQuietWhen', 'allowedTools', 'kbScope', 'minConfidence', 'followUp', 'onHelp'];

function lockError(message, code) {
  const err = new ValidationError(message);
  err.code = code;
  return err;
}

function intOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function cleanWords(list) {
  const raw = Array.isArray(list) ? list : String(list || '').split(/[\n,]/);
  const out = [];
  for (const item of raw) {
    const w = String(item || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (w && !out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

/**
 * A "stay quiet when" list: one condition per entry (a string array, or text
 * with one per line), trimmed, whitespace collapsed, a leading "- " / "1." / "•"
 * dropped, case-insensitive duplicates removed, at most MAX_STAY_QUIET entries
 * of MAX_STAY_QUIET_CHARS each. Exported for tests.
 */
export function cleanStayQuiet(list) {
  const raw = Array.isArray(list) ? list : String(list || '').split(/\r?\n/);
  const out = [];
  for (const item of raw) {
    const line = String(item ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(?:[-*•]|\d{1,2}[.)])\s*/, '')
      .trim()
      .slice(0, MAX_STAY_QUIET_CHARS);
    if (line && !out.some((x) => x.toLowerCase() === line.toLowerCase())) out.push(line);
    if (out.length >= MAX_STAY_QUIET) break;
  }
  return out;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeFollowUp(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nudgeText = String(src.nudgeText ?? '').trim().slice(0, 2000);
  return {
    nudgeAfterBusinessDays: clampInt(src.nudgeAfterBusinessDays, 1, 30, DEFAULT_FOLLOW_UP.nudgeAfterBusinessDays),
    closeAfterBusinessDays: clampInt(src.closeAfterBusinessDays, 1, 30, DEFAULT_FOLLOW_UP.closeAfterBusinessDays),
    nudgeText: nudgeText || DEFAULT_FOLLOW_UP.nudgeText,
    onSilence: ON_SILENCE.includes(src.onSilence) ? src.onSilence : DEFAULT_FOLLOW_UP.onSilence,
  };
}

function businessDays(n) {
  return `${n} business day${n === 1 ? '' : 's'}`;
}

/** The check-in message with {{days}} filled from closeAfterBusinessDays. */
export function renderNudgeText(followUp) {
  const fu = normalizeFollowUp(followUp);
  return fu.nudgeText.replace(/\{\{\s*days\s*\}\}/gi, businessDays(fu.closeAfterBusinessDays));
}

export function normalizeKbScope(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const tags = cleanWords(src.tags);
  return {
    mode: src.mode === 'tags' && tags.length ? 'tags' : 'all',
    tags,
    includeVerifiedSolutions: src.includeVerifiedSolutions !== false,
  };
}

/**
 * A playbook's match rules (Knowledge v2, "scope, then let the AI judge"):
 *   whenToHelp       plain words for the AI fit check ("" = no fit check)
 *   useWords         whether the word rules below gate at all (Advanced).
 *                    Absent = true when a legacy row has words, so playbooks
 *                    saved before v2 keep behaving exactly as they did.
 *   keywords         at least one must appear (when useWords)
 *   excludeKeywords  none may appear (when useWords)
 */
export function normalizeMatch(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const keywords = cleanWords(src.keywords);
  const excludeKeywords = cleanWords(src.excludeKeywords);
  const whenToHelp = String(src.whenToHelp ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_WHEN_TO_HELP).trim();
  const useWords = typeof src.useWords === 'boolean' ? src.useWords : (keywords.length > 0 || excludeKeywords.length > 0);
  return { keywords, excludeKeywords, whenToHelp, useWords };
}

/**
 * Validated create/update data. The mode is only checked for shape here —
 * whether approve / auto are allowed depends on the workspace and the
 * playbook's record (AutoHelpPlaybookService._assertModeAllowed).
 */
export function normalizePlaybookInput(input = {}, { partial = false } = {}) {
  const data = {};
  if (input.mode !== undefined && input.mode !== null) {
    if (!AUTO_HELP_MODES.includes(input.mode)) throw new ValidationError(`mode must be one of: ${AUTO_HELP_MODES.join(', ')}`);
    data.mode = input.mode;
  } else if (!partial) {
    data.mode = DEFAULT_MODE;
  }
  if (!partial || input.sensitive !== undefined) data.sensitive = input.sensitive === true;
  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw new ValidationError('Give the playbook a name');
    data.name = name.slice(0, 200);
  }
  if (!partial || input.enabled !== undefined) data.enabled = input.enabled === true;
  if (!partial || input.categoryId !== undefined) data.categoryId = intOrNull(input.categoryId);
  if (!partial || input.subcategoryIds !== undefined) {
    data.subcategoryIds = [...new Set((Array.isArray(input.subcategoryIds) ? input.subcategoryIds : []).map(intOrNull).filter(Boolean))];
  }
  if (input.categoryIds !== undefined) {
    data.categoryIds = [...new Set((Array.isArray(input.categoryIds) ? input.categoryIds : []).map(intOrNull).filter(Boolean))].slice(0, 50);
  }
  if (!partial || input.match !== undefined) data.match = normalizeMatch(input.match);
  if (!partial || input.instructions !== undefined) data.instructions = String(input.instructions ?? '').trim().slice(0, MAX_INSTRUCTIONS);
  if (!partial || input.instructionsAreSource !== undefined) data.instructionsAreSource = input.instructionsAreSource === true;
  if (!partial || input.stayQuietWhen !== undefined) data.stayQuietWhen = cleanStayQuiet(input.stayQuietWhen);
  if (!partial || input.allowedTools !== undefined) {
    const tools = Array.isArray(input.allowedTools) ? input.allowedTools : [...DEFAULT_ALLOWED_TOOLS];
    data.allowedTools = [...new Set(tools.map(String).filter((t) => AUTO_HELP_TOOL_NAMES.includes(t)))];
  }
  if (!partial || input.kbScope !== undefined) data.kbScope = normalizeKbScope(input.kbScope);
  if (!partial || input.minConfidence !== undefined) {
    const n = Number(input.minConfidence ?? 0.8);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new ValidationError('minConfidence must be between 0 and 1');
    data.minConfidence = Math.round(n * 100) / 100;
  }
  if (!partial || input.followUp !== undefined) data.followUp = normalizeFollowUp(input.followUp);
  if (!partial || input.onHelp !== undefined) {
    const onHelp = String(input.onHelp ?? 'assign_normally').trim();
    if (onHelp !== 'assign_normally' && !/^group:\d+$/.test(onHelp)) throw new ValidationError('onHelp must be assign_normally or group:<id>');
    data.onHelp = onHelp;
  }
  if (!partial || input.priority !== undefined) data.priority = clampInt(input.priority, 0, 1000, 100);
  if (data.enabled && data.categoryId === null) throw new ValidationError('Pick a category before switching the playbook on');
  return data;
}

/** API shape with defaults filled in (rows written before a field existed). */
export function playbookView(row) {
  if (!row) return null;
  return {
    ...row,
    mode: AUTO_HELP_MODES.includes(row.mode) ? row.mode : DEFAULT_MODE,
    sensitive: row.sensitive === true,
    instructionsAreSource: row.instructionsAreSource === true,
    stayQuietWhen: Array.isArray(row.stayQuietWhen) ? row.stayQuietWhen : [],
    match: normalizeMatch(row.match),
    kbScope: normalizeKbScope(row.kbScope),
    followUp: normalizeFollowUp(row.followUp),
    allowedTools: Array.isArray(row.allowedTools) ? row.allowedTools : [],
    subcategoryIds: Array.isArray(row.subcategoryIds) ? row.subcategoryIds : [],
    // Knowledge-first: extra top categories, and the "everything else" rule.
    categoryIds: Array.isArray(row.categoryIds) ? row.categoryIds : [],
    isDefault: row.isDefault === true,
  };
}

/** Every top category a playbook covers: its own plus the extra ones. */
export function playbookCategoryIds(pb) {
  return [...new Set([pb?.categoryId, ...(Array.isArray(pb?.categoryIds) ? pb.categoryIds : [])].map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

// Legal footers under a signature ("If you received this in error…") are not
// the request: without this cut, "error" in BGC's own disclaimer kept the
// install playbook off a plain "please install Bluebeam" ticket (QA 09-25).
const DISCLAIMER_START = /^.*\b(?:privacy policy|confidentiality notice|disclaimer:|the information (?:transmitted|contained) (?:herein|in this)|this (?:e-?mail|message|communication)(?: and any attachments)? (?:is|are|may be|may contain) (?:confidential|intended|privileged)|if you (?:have )?received this (?:e-?mail |message |communication )?in error)/im;

/** Subject + description, minus a trailing legal disclaimer. Exported for tests. */
export function matchText(ticket) {
  const body = String(ticket?.descriptionText || ticket?.description || '');
  const cut = body.search(DISCLAIMER_START);
  return `${ticket?.subject || ''}\n${cut > 0 ? body.slice(0, cut) : body}`;
}

function haystack(ticket) {
  return matchText(ticket);
}

/**
 * Why a playbook does or does not fit a ticket. Pure.
 * @returns {{ matches: boolean, reason: string }}
 */
export function explainMatch(playbook, ticket, { ignoreEnabled = false } = {}) {
  const pb = playbookView(playbook);
  if (!ignoreEnabled && !pb.enabled) return { matches: false, reason: 'Playbook is off' };
  const covered = playbookCategoryIds(pb);
  if (!covered.length) return { matches: false, reason: 'Playbook has no category' };
  if (!covered.includes(Number(ticket?.internalCategoryId))) return { matches: false, reason: 'Different category' };
  // A subcategory list only narrows the playbook's own first category.
  if (Number(ticket?.internalCategoryId) === pb.categoryId && pb.subcategoryIds.length && !pb.subcategoryIds.includes(Number(ticket?.internalSubcategoryId))) {
    return { matches: false, reason: 'Subcategory not covered' };
  }
  const { keywords, excludeKeywords, useWords } = pb.match;
  // Knowledge v2: scope is category + subcategories; words gate only when the
  // playbook opts in (Advanced) — the AI fit check reads "When to help".
  if (!useWords) return { matches: true, reason: 'Matches' };
  const text = haystack(ticket);
  const tokens = wordTokens(text);
  // Whole words, case-insensitive ("app" never matches "approval"), plus
  // endings, UK/US spellings, set up/setup and one typo in longer words.
  const has = (k) => containsWordVariant(text, k, { tokens });
  if (keywords.length && !keywords.some(has)) {
    return { matches: false, reason: 'None of the keywords appear' };
  }
  const excluded = excludeKeywords.find(has);
  if (excluded) return { matches: false, reason: `Excluded word "${excluded}" appears` };
  return { matches: true, reason: 'Matches' };
}

/**
 * The playbook that answers this ticket: enabled, category equal, subcategory
 * covered (or none listed), keyword rules pass. Highest priority wins; ties
 * go to the older playbook (lower id). Pure.
 */
export function matchPlaybook(ticket, playbooks = []) {
  const fits = (playbooks || []).filter((pb) => explainMatch(pb, ticket).matches);
  fits.sort((a, b) => (Number(b.priority ?? 100) - Number(a.priority ?? 100)) || (a.id - b.id));
  return fits[0] || null;
}

/**
 * Knowledge v3 routing (30 Sep 2026): the playbooks an AI may choose from for
 * this ticket, best first. The ticket's category is a hint, not a gate —
 * a miscategorised ticket can still reach the playbook that fits it.
 *   scope 'exact'    category + subcategory in the playbook's scope
 *   scope 'category' same category, subcategory outside the list
 *   scope 'other'    any other enabled playbook
 * Word lists the playbook switched on (Advanced) stay hard rules: a required
 * word missing or an excluded word present removes the playbook. Within a
 * scope, higher priority first, then the older playbook. Pure.
 * @returns {Array<{ playbook, scope }>}
 */
export function routeCandidates(ticket, playbooks = []) {
  const rank = { exact: 0, category: 1, other: 2 };
  const out = [];
  for (const row of playbooks || []) {
    const pb = playbookView(row);
    if (!pb.enabled || pb.isDefault) continue;
    if (pb.match.useWords) {
      const text = haystack(ticket);
      const tokens = wordTokens(text);
      const has = (k) => containsWordVariant(text, k, { tokens });
      if (pb.match.keywords.length && !pb.match.keywords.some(has)) continue;
      if (pb.match.excludeKeywords.some(has)) continue;
    }
    const sameCategory = playbookCategoryIds(pb).includes(Number(ticket?.internalCategoryId));
    const subOk = Number(ticket?.internalCategoryId) !== pb.categoryId
      || !pb.subcategoryIds.length || pb.subcategoryIds.includes(Number(ticket?.internalSubcategoryId));
    const scope = sameCategory && subOk ? 'exact' : sameCategory ? 'category' : 'other';
    out.push({ playbook: row, scope });
  }
  out.sort((a, b) => (rank[a.scope] - rank[b.scope])
    || (Number(b.playbook.priority ?? 100) - Number(a.playbook.priority ?? 100))
    || (a.playbook.id - b.playbook.id));
  return out;
}

/**
 * The plain-language summary line of a playbook (Knowledge v2): "Answers
 * tickets in 7 subcategories. Stays quiet for ... and 6 workspace rules. Can
 * quote 5 articles." `articlesByCategory` = Map(categoryId -> [{id, title}])
 * of the workspace's published articles. Pure; exported for tests.
 */
export function playbookSummary(pb, { workspaceRuleCount = 0, articlesByCategory = new Map(), articleTotalPublished = 0 } = {}) {
  const view = playbookView(pb);
  const articles = view.categoryId ? (articlesByCategory.get(view.categoryId) || []) : [];
  return {
    subcategoryCount: view.subcategoryIds.length,
    whenToHelp: view.match.whenToHelp,
    useWords: view.match.useWords,
    stayQuietCount: view.stayQuietWhen.length,
    workspaceRuleCount,
    articles: articles.slice(0, SUMMARY_ARTICLES).map((a) => ({ id: a.id, title: a.title })),
    articleCount: articles.length,
    articleTotalPublished,
  };
}

class AutoHelpPlaybookService {
  _enabledCache = new Map();

  _afterHoursCache = new Map();

  _readinessCache = new Map();

  /**
   * Adds `summary` (playbookSummary) to playbook views: one settings read and
   * one published-article read for the whole list, never one per playbook.
   * Fails soft: a failed read leaves zeros / empty lists.
   */
  async _withSummaries(workspaceId, views) {
    if (!views.length) return views;
    const ws = Number(workspaceId);
    const categoryIds = [...new Set(views.map((v) => v.categoryId).filter(Boolean))];
    const [settings, articles, total] = await Promise.all([
      Promise.resolve().then(() => this.getSettings(ws)).catch(() => null),
      categoryIds.length
        ? Promise.resolve().then(() => prisma.knowledgeArticle.findMany({
          where: { workspaceId: ws, status: 'published', categoryId: { in: categoryIds } },
          select: { id: true, title: true, categoryId: true },
          orderBy: { title: 'asc' },
          take: 2000,
        })).catch(() => [])
        : [],
      Promise.resolve().then(() => prisma.knowledgeArticle.count({ where: { workspaceId: ws, status: 'published' } })).catch(() => 0),
    ]);
    const articlesByCategory = new Map();
    for (const a of Array.isArray(articles) ? articles : []) {
      if (!articlesByCategory.has(a.categoryId)) articlesByCategory.set(a.categoryId, []);
      articlesByCategory.get(a.categoryId).push(a);
    }
    const workspaceRuleCount = Array.isArray(settings?.alwaysStayQuietWhen) ? settings.alwaysStayQuietWhen.length : 0;
    const articleTotalPublished = Number(total) || 0;
    return views.map((v) => ({ ...v, summary: playbookSummary(v, { workspaceRuleCount, articlesByCategory, articleTotalPublished }) }));
  }

  async list(workspaceId) {
    const ws = Number(workspaceId);
    const [rows, lastRuns] = await Promise.all([
      Promise.resolve().then(() => prisma.autoHelpPlaybook.findMany({ where: { workspaceId: ws }, orderBy: [{ priority: 'desc' }, { id: 'asc' }] }))
        .catch((err) => { logger.warn(`Auto-help playbook list failed (ws ${ws}): ${err.message}`); return []; }),
      Promise.resolve().then(() => prisma.autoHelpRun.groupBy({
        by: ['playbookId'],
        where: { workspaceId: ws, playbookId: { not: null } },
        _max: { createdAt: true },
        _count: { _all: true },
      })).catch(() => []),
    ]);
    const byId = new Map((lastRuns || []).map((r) => [r.playbookId, { lastRunAt: r._max?.createdAt || null, runCount: r._count?._all || 0 }]));
    const views = rows.map((r) => ({ ...playbookView(r), lastRunAt: byId.get(r.id)?.lastRunAt || null, runCount: byId.get(r.id)?.runCount || 0 }));
    return this._withSummaries(ws, views);
  }

  async get(workspaceId, id) {
    const row = await Promise.resolve()
      .then(() => prisma.autoHelpPlaybook.findFirst({ where: { id: Number(id), workspaceId: Number(workspaceId) } }))
      .catch(() => null);
    if (!row) throw new NotFoundError('Playbook not found');
    return playbookView(row);
  }

  /** get() plus the summary line (the API's single-playbook read). */
  async getWithSummary(workspaceId, id) {
    const [view] = await this._withSummaries(workspaceId, [await this.get(workspaceId, id)]);
    return view;
  }

  /**
   * "Show the effect before saving" (Knowledge v2): the unsaved playbook body
   * against the saved one (none for a new playbook) on the last PREVIEW_DAYS
   * of the workspace's non-noise tickets in either playbook's category.
   * Scope + word rules only (explainMatch, on or off alike) - the AI fit
   * check is NOT run here, so the real take can only be the same or lower.
   */
  async previewMatch(workspaceId, { id = null, draft = {}, now = Date.now() } = {}) {
    const ws = Number(workspaceId);
    const saved = id ? await this.get(ws, id) : null;
    // Preview only: never trip "pick a category before switching on".
    const body = { ...(draft && typeof draft === 'object' ? draft : {}) };
    delete body.enabled;
    const draftPb = playbookView({ ...(saved || {}), ...normalizePlaybookInput(body, { partial: true }), id: saved?.id ?? 0 });
    const categoryIds = [...new Set([draftPb.categoryId, saved?.categoryId].filter(Boolean).map(Number))];
    const base = { days: PREVIEW_DAYS, inScope: 0, draftTakes: 0, savedTakes: 0, gained: [], lost: [], scanned: 0, capped: false, aiFitCheckNotRun: true };
    if (!categoryIds.length) return base;
    const rows = await Promise.resolve().then(() => prisma.ticket.findMany({
      where: {
        workspaceId: ws,
        createdAt: { gte: new Date(now - PREVIEW_DAYS * 86400e3) },
        internalCategoryId: { in: categoryIds },
        isNoise: false,
        status: { notIn: ['Deleted', 'Spam'] },
      },
      orderBy: { createdAt: 'desc' },
      take: PREVIEW_MAX_TICKETS,
      // Never photoUrl or other wide columns: this can be thousands of rows.
      select: {
        id: true, freshserviceTicketId: true, nativeNumber: true, origin: true, subject: true, descriptionText: true,
        internalCategoryId: true, internalSubcategoryId: true,
      },
    })).catch((err) => { logger.warn(`Playbook preview-match failed (ws ${ws}): ${err.message}`); return []; });
    const tickets = Array.isArray(rows) ? rows : [];
    const out = { ...base, scanned: tickets.length, capped: tickets.length >= PREVIEW_MAX_TICKETS };
    const scopeOnly = { ...draftPb, match: { ...draftPb.match, useWords: false } };
    const example = (t) => ({ id: t.id, ref: ticketDisplayRef(t), subject: t.subject || '(no subject)' });
    for (const t of tickets) {
      if (explainMatch(scopeOnly, t, { ignoreEnabled: true }).matches) out.inScope += 1;
      const d = explainMatch(draftPb, t, { ignoreEnabled: true }).matches;
      const s = saved ? explainMatch(saved, t, { ignoreEnabled: true }).matches : false;
      if (d) out.draftTakes += 1;
      if (s) out.savedTakes += 1;
      if (d && !s && out.gained.length < PREVIEW_EXAMPLES) out.gained.push(example(t));
      if (s && !d && out.lost.length < PREVIEW_EXAMPLES) out.lost.push(example(t));
    }
    return out;
  }

  /**
   * Server-side mode rules (P1). approve needs the workspace switch; auto
   * needs the build switch, a non-sensitive playbook and the readiness gate.
   */
  async _assertModeAllowed(workspaceId, { mode, sensitive, playbookId = null }) {
    if (mode === 'approve' || mode === 'auto') {
      const settings = await this.getSettings(workspaceId);
      if (!settings.approveModeEnabled) throw lockError(APPROVE_OFF_MESSAGE, 'auto_help_approve_off');
    }
    if (mode !== 'auto') return;
    if (sensitive) throw lockError(SENSITIVE_AUTO_MESSAGE, 'auto_help_sensitive');
    if (!this.autoModeAllowed()) throw lockError(AUTO_MODE_LOCKED_MESSAGE, 'auto_help_auto_locked');
    const readiness = playbookId ? await this.readiness(workspaceId, playbookId, { sensitive }) : { met: false };
    if (!readiness.met) {
      const err = lockError(AUTO_NOT_READY_MESSAGE, 'auto_help_not_ready');
      err.details = { readiness };
      throw err;
    }
  }

  /** The build switch for auto sending (a method so tests can stub it). */
  autoModeAllowed() {
    return AUTO_MODE_BUILD_ENABLED === true;
  }

  /**
   * The auto-mode readiness gate for one playbook, from its recorded runs
   * (autoHelpOutcomes.evaluateReadiness). Never throws: a missing table reads
   * as "no evidence" (not met).
   */
  async readiness(workspaceId, playbookId, { sensitive = null } = {}) {
    const ws = Number(workspaceId);
    const pid = Number(playbookId);
    const [rows, pb] = await Promise.all([
      Promise.resolve().then(() => prisma.autoHelpRun.findMany({
        where: { workspaceId: ws, playbookId: pid, OR: [{ reviewVerdict: { not: null } }, { decision: { not: null } }] },
        select: { reviewVerdict: true, reviewedAt: true, decision: true, outcome: true, trigger: true, playbookVersion: true },
        orderBy: { createdAt: 'desc' },
        take: 2000,
      })).catch(() => []),
      Promise.resolve().then(() => prisma.autoHelpPlaybook.findFirst({ where: { id: pid, workspaceId: ws }, select: { sensitive: true, version: true } })).catch(() => null),
    ]);
    // Only the current version's evidence, and never backtest / test runs
    // (autoHelpOutcomes.readinessEvidence). No playbook row = no evidence.
    const evidence = pb
      ? readinessEvidence(rows || [], { currentVersion: pb.version ?? 1 })
      : readinessEvidence([], {});
    return evaluateReadiness({
      ...evidence,
      sensitive: sensitive === null ? pb?.sensitive === true : sensitive === true,
    }, READINESS);
  }

  /**
   * What a playbook actually does right now: its saved mode, narrowed by the
   * workspace switches and the build / readiness / sensitive rules. Auto that
   * is not allowed falls back to approve (a person sends), never to silence.
   */
  async effectiveMode(workspaceId, playbook, settings = null, { at = new Date() } = {}) {
    const s = settings || await this.getSettings(workspaceId);
    const mode = playbookView(playbook).mode;
    if (mode === 'shadow' || !s.approveModeEnabled) return 'shadow';
    // Approve by day, auto by night (30 Sep 2026): the schedule is the only
    // way to auto while the build switch is off.
    if (mode === 'approve' || playbook.sensitive === true || !this.autoModeAllowed()) {
      return (await this.scheduledAuto(workspaceId, playbook, s, { at })) ? 'auto' : 'approve';
    }
    const readiness = await this.readiness(workspaceId, playbook.id, { sensitive: playbook.sensitive === true });
    return readiness.met ? 'auto' : 'approve';
  }

  /**
   * Approve by day, auto by night (30 Sep 2026, Vahid): true when this
   * playbook may send by itself right now because the workspace is outside
   * business hours (or on a holiday) and "auto after hours" is on. Only a
   * proven playbook: approve or auto mode, not sensitive, readiness met.
   * (Clean answers only — no partial, at the bar — is checked where the
   * answer is staged.) Never throws: any doubt reads as false (a person sends).
   */
  async scheduledAuto(workspaceId, playbook, settings = null, { at = new Date() } = {}) {
    try {
      const s = settings || await this.getSettings(workspaceId);
      if (!s?.enabled || !s.approveModeEnabled || s.autoAfterHours !== true) return false;
      if (!playbook || playbook.sensitive === true || playbook.enabled === false) return false;
      const mode = playbookView(playbook).mode;
      if (mode !== 'approve' && mode !== 'auto') return false;
      if (!(await this.isAfterHours(workspaceId, { at }))) return false;
      const readiness = await this.cachedReadiness(workspaceId, playbook.id);
      return readiness?.met === true;
    } catch (err) {
      logger.warn(`Auto-help schedule check failed (ws ${workspaceId}): ${err.message}`);
      return false;
    }
  }

  /**
   * Outside business hours or a holiday in the workspace's own calendar (the
   * same test the assignment pipeline queues on). Cached a minute per
   * workspace; fails soft to "business hours" (nothing sends by itself).
   */
  async isAfterHours(workspaceId, { at = new Date() } = {}) {
    const ws = Number(workspaceId);
    const minute = Math.floor(new Date(at).getTime() / 60e3);
    const hit = this._afterHoursCache.get(ws);
    if (hit && hit.minute === minute) return hit.value;
    const value = await Promise.resolve()
      .then(async () => {
        const workspace = await prisma.workspace.findUnique({ where: { id: ws }, select: { defaultTimezone: true } });
        const { default: availabilityService } = await import('./availabilityService.js');
        const bh = await availabilityService.isBusinessHours(new Date(at), workspace?.defaultTimezone || 'America/Vancouver', ws);
        return bh?.isBusinessHours === false;
      })
      .catch((err) => { logger.warn(`Auto-help after-hours check failed (ws ${ws}): ${err.message}`); return false; });
    this._afterHoursCache.set(ws, { minute, value });
    return value;
  }

  /**
   * For Knowledge → Settings: is it after hours right now, and which enabled
   * playbooks would send by themselves after hours (approve/auto mode, not
   * sensitive, readiness met). Never throws.
   */
  async afterHoursStatus(workspaceId) {
    const ws = Number(workspaceId);
    const rows = await Promise.resolve()
      .then(() => prisma.autoHelpPlaybook.findMany({ where: { workspaceId: ws, enabled: true }, orderBy: { name: 'asc' }, take: 100 }))
      .catch(() => []);
    const playbooks = [];
    for (const row of rows || []) {
      const view = playbookView(row);
      if (view.mode === 'shadow') continue;
      const readiness = row.sensitive === true ? { met: false } : await this.cachedReadiness(ws, row.id).catch(() => ({ met: false }));
      playbooks.push({ id: row.id, name: row.name, mode: view.mode, sensitive: row.sensitive === true, readinessMet: readiness?.met === true });
    }
    return { afterHoursNow: await this.isAfterHours(ws), playbooks };
  }

  /** readiness(), cached 10 minutes per playbook (the schedule asks on every run and ack). */
  async cachedReadiness(workspaceId, playbookId, { now = Date.now() } = {}) {
    const key = `${Number(workspaceId)}:${Number(playbookId)}`;
    const hit = this._readinessCache.get(key);
    if (hit && now - hit.at < READINESS_CACHE_MS) return hit.value;
    const value = await this.readiness(workspaceId, playbookId);
    this._readinessCache.set(key, { at: now, value });
    return value;
  }

  async create(workspaceId, input, actor = null) {
    const data = normalizePlaybookInput(input);
    await this._assertModeAllowed(workspaceId, { mode: data.mode, sensitive: data.sensitive, playbookId: null });
    const row = await prisma.autoHelpPlaybook.create({
      data: {
        ...data,
        workspaceId: Number(workspaceId),
        version: 1,
        createdBy: actor?.email || actor?.name || null,
        updatedBy: actor?.email || actor?.name || null,
      },
    });
    return playbookView(row);
  }

  async update(workspaceId, id, input, actor = null) {
    const existing = await this.get(workspaceId, id);
    const data = normalizePlaybookInput(input, { partial: true });
    // The "everything else" rule has no scope and no mode of its own: the
    // category dial decides what its answers may do, and it is always on.
    if (existing.isDefault) {
      for (const f of ['enabled', 'categoryId', 'subcategoryIds', 'categoryIds', 'mode', 'match', 'sensitive', 'priority']) delete data[f];
    }
    const merged = { ...existing, ...data };
    if (!existing.isDefault && merged.enabled && !merged.categoryId) throw new ValidationError('Pick a category before switching the playbook on');
    // Mode rules apply when the mode changes, or when a change makes the
    // current mode invalid (marking an auto playbook sensitive).
    if (data.mode !== undefined && data.mode !== existing.mode) {
      await this._assertModeAllowed(workspaceId, { mode: merged.mode, sensitive: merged.sensitive, playbookId: existing.id });
    } else if (merged.mode === 'auto' && merged.sensitive) {
      throw lockError(SENSITIVE_AUTO_MESSAGE, 'auto_help_sensitive');
    }
    const changed = VERSIONED_FIELDS.some((f) => data[f] !== undefined && JSON.stringify(data[f]) !== JSON.stringify(existing[f]));
    const row = await prisma.autoHelpPlaybook.update({
      where: { id: existing.id },
      data: {
        ...data,
        ...(changed ? { version: (existing.version || 1) + 1 } : {}),
        updatedBy: actor?.email || actor?.name || null,
      },
    });
    return playbookView(row);
  }

  /**
   * Delete a playbook — refused while answers it sent are still in their
   * follow-up loop (a deleted playbook must never leave a loop without its
   * rules; loops freeze their plan at send, and the sweep stops a loop whose
   * playbook is gone). Switch it off instead; delete once they finish.
   */
  async remove(workspaceId, id) {
    const existing = await this.get(workspaceId, id);
    if (existing.isDefault) throw lockError('This is the rule for everything that has no special handling. It cannot be deleted.', 'auto_help_default_rule');
    const openLoops = await Promise.resolve()
      .then(() => prisma.autoHelpRun.count({
        where: { workspaceId: Number(workspaceId), playbookId: existing.id, decision: { in: SENT_DECISIONS }, outcome: null },
      }))
      .catch(() => null);
    if (openLoops === null) {
      throw lockError('Could not check this playbook for answers still waiting on requesters — try again, or switch it off instead', 'auto_help_playbook_in_use');
    }
    if (openLoops > 0) {
      throw lockError(
        `${openLoops} answer${openLoops === 1 ? ' from this playbook is' : 's from this playbook are'} still waiting on the requester. Switch the playbook off instead — it can be deleted once those finish.`,
        'auto_help_playbook_in_use',
      );
    }
    await prisma.autoHelpPlaybook.delete({ where: { id: existing.id } });
    return { id: existing.id, deleted: true };
  }

  /** Enabled playbooks of the workspace, then matchPlaybook. */
  async matchForTicket(workspaceId, ticket) {
    const rows = await Promise.resolve()
      .then(() => prisma.autoHelpPlaybook.findMany({ where: { workspaceId: Number(workspaceId), enabled: true, isDefault: false } }))
      .catch((err) => { logger.warn(`Auto-help playbook match failed (ws ${workspaceId}): ${err.message}`); return []; });
    const hit = matchPlaybook(ticket, rows);
    return hit ? playbookView(hit) : null;
  }

  /** routeCandidates over this workspace's enabled playbooks, as views ({ playbook, scope }). */
  async candidatesForTicket(workspaceId, ticket) {
    const rows = await Promise.resolve()
      .then(() => prisma.autoHelpPlaybook.findMany({ where: { workspaceId: Number(workspaceId), enabled: true, isDefault: false } }))
      .catch((err) => { logger.warn(`Auto-help playbook candidates failed (ws ${workspaceId}): ${err.message}`); return []; });
    return routeCandidates(ticket, rows).map((c) => ({ playbook: playbookView(c.playbook), scope: c.scope }));
  }

  /**
   * The workspace's "everything else" rule (knowledge-first): the playbook a
   * run carries when no special handling applies, so delivery, follow-up and
   * the run records keep working on a real row. Made on first use, always on,
   * never a candidate in the playbook choice. Never throws: null when the
   * row can be neither read nor made (the run then records no match).
   */
  async ensureDefault(workspaceId) {
    const ws = Number(workspaceId);
    const find = () => prisma.autoHelpPlaybook.findFirst({ where: { workspaceId: ws, isDefault: true }, orderBy: { id: 'asc' } });
    try {
      const existing = await find();
      if (existing) return playbookView(existing);
      await prisma.autoHelpPlaybook.create({
        data: {
          workspaceId: ws,
          name: DEFAULT_RULE_NAME,
          enabled: true,
          isDefault: true,
          mode: DEFAULT_MODE,
          categoryId: null,
          subcategoryIds: [],
          match: normalizeMatch({}),
          instructions: '',
          allowedTools: [...DEFAULT_ALLOWED_TOOLS],
          kbScope: normalizeKbScope({}),
          minConfidence: 0.85,
          followUp: normalizeFollowUp({}),
          priority: 0,
          createdBy: 'system',
          updatedBy: 'system',
        },
      });
      // Two first runs at once could both create one: the oldest row wins.
      const row = await find();
      return row ? playbookView(row) : null;
    } catch (err) {
      logger.warn(`Auto-help default rule unavailable (ws ${ws}): ${err.message}`);
      return null;
    }
  }

  // ---------- settings ----------

  async getSettings(workspaceId) {
    const row = await Promise.resolve()
      .then(() => prisma.autoHelpSettings.findUnique({ where: { workspaceId: Number(workspaceId) } }))
      .catch(() => null);
    const cap = row?.monthlyCostCapUsd;
    return {
      workspaceId: Number(workspaceId),
      enabled: row?.enabled === true,
      enabledAt: row?.enabledAt || null,
      disclosureEnabled: row ? row.disclosureEnabled !== false : true,
      disclosureText: row?.disclosureText || DEFAULT_DISCLOSURE_TEXT,
      approveModeEnabled: row?.approveModeEnabled === true,
      monthlyCostCapUsd: cap !== null && cap !== undefined && Number.isFinite(Number(cap)) ? Number(cap) : null,
      thankOnConfirm: row?.thankOnConfirm === true,
      // W4: an auto-sent answer stops the first-response clock only when on (off).
      countsAsFirstResponse: row?.countsAsFirstResponse === true,
      // No row yet = the seeded defaults; a list someone emptied stays empty.
      alwaysStayQuietWhen: Array.isArray(row?.alwaysStayQuietWhen) ? row.alwaysStayQuietWhen : [...DEFAULT_ALWAYS_STAY_QUIET],
      // Auto-help e-mail signature (30 Sep 2026).
      signatureEnabled: row?.signatureEnabled === true,
      signatureHtml: row?.signatureHtml || '',
      signatureText: row?.signatureText || '',
      signatureSpacing: SIGNATURE_SPACINGS.includes(row?.signatureSpacing) ? row.signatureSpacing : 'tight',
      signatureWith: SIGNATURE_WITH.includes(row?.signatureWith) ? row.signatureWith : 'replace',
      // Approve by day, auto by night (30 Sep 2026).
      autoAfterHours: row?.autoAfterHours === true,
      afterHoursSummaryTo: Array.isArray(row?.afterHoursSummaryTo) ? row.afterHoursSummaryTo : [],
      afterHoursSummarySentFor: row?.afterHoursSummarySentFor || null,
      // Knowledge-first order (plans/KNOWLEDGE_SIMPLIFY_PLAN.md): the category
      // dial replaces playbook modes and the approve / after-hours switches.
      knowledgeFirst: row?.knowledgeFirst === true,
      // Not a setting anyone can flip: the build decides (AUTO_MODE_BUILD_ENABLED).
      autoModeAllowed: this.autoModeAllowed(),
      autoModeLockedMessage: this.autoModeAllowed() ? null : AUTO_MODE_LOCKED_MESSAGE,
      mode: DEFAULT_MODE,
      updatedBy: row?.updatedBy || null,
      updatedAt: row?.updatedAt || null,
    };
  }

  async updateSettings(workspaceId, input = {}, actor = null) {
    // Modes are per playbook; the build decides whether auto can exist at all.
    if (input.mode !== undefined && input.mode !== null && input.mode !== DEFAULT_MODE) {
      throw lockError('Modes are chosen per playbook', 'auto_help_mode_per_playbook');
    }
    if (input.autoModeAllowed === true && !this.autoModeAllowed()) throw lockError(AUTO_MODE_LOCKED_MESSAGE, 'auto_help_auto_locked');
    const data = {};
    if (input.enabled !== undefined) data.enabled = input.enabled === true;
    if (input.approveModeEnabled !== undefined) data.approveModeEnabled = input.approveModeEnabled === true;
    if (input.knowledgeFirst !== undefined) data.knowledgeFirst = input.knowledgeFirst === true;
    if (input.thankOnConfirm !== undefined) data.thankOnConfirm = input.thankOnConfirm === true;
    if (input.countsAsFirstResponse !== undefined) data.countsAsFirstResponse = input.countsAsFirstResponse === true;
    if (input.alwaysStayQuietWhen !== undefined) data.alwaysStayQuietWhen = cleanStayQuiet(input.alwaysStayQuietWhen);
    if (input.monthlyCostCapUsd !== undefined) {
      if (input.monthlyCostCapUsd === null || input.monthlyCostCapUsd === '') {
        data.monthlyCostCapUsd = null;
      } else {
        const n = Number(input.monthlyCostCapUsd);
        if (!Number.isFinite(n) || n < 0 || n > MAX_MONTHLY_COST_CAP_USD) {
          throw new ValidationError(`The monthly cost cap must be between 0 and ${MAX_MONTHLY_COST_CAP_USD} US dollars (empty = no cap)`);
        }
        data.monthlyCostCapUsd = Math.round(n * 100) / 100;
      }
    }
    if (input.disclosureEnabled !== undefined) data.disclosureEnabled = input.disclosureEnabled !== false;
    // Approve by day, auto by night (30 Sep 2026).
    if (input.autoAfterHours !== undefined) data.autoAfterHours = input.autoAfterHours === true;
    if (input.afterHoursSummaryTo !== undefined) data.afterHoursSummaryTo = cleanSummaryRecipients(input.afterHoursSummaryTo);
    // Auto-help e-mail signature (30 Sep 2026).
    if (input.signatureEnabled !== undefined) data.signatureEnabled = input.signatureEnabled === true;
    if (input.signatureHtml !== undefined) {
      let html;
      try {
        html = sanitizeSignatureHtml(String(input.signatureHtml ?? ''));
      } catch (err) {
        throw new ValidationError(err.message);
      }
      data.signatureHtml = html || null;
      data.signatureText = input.signatureText !== undefined
        ? (String(input.signatureText ?? '').trim().slice(0, 20000) || null)
        : (htmlToPlain(html) || null);
    }
    if (input.signatureSpacing !== undefined) {
      if (!SIGNATURE_SPACINGS.includes(input.signatureSpacing)) throw new ValidationError(`Spacing must be one of: ${SIGNATURE_SPACINGS.join(', ')}`);
      data.signatureSpacing = input.signatureSpacing;
    }
    if (input.signatureWith !== undefined) {
      if (!SIGNATURE_WITH.includes(input.signatureWith)) throw new ValidationError(`signatureWith must be one of: ${SIGNATURE_WITH.join(', ')}`);
      data.signatureWith = input.signatureWith;
    }
    if (input.disclosureText !== undefined) {
      const text = String(input.disclosureText ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      data.disclosureText = text || null;
    }
    data.updatedBy = actor?.email || actor?.name || null;
    const ws = Number(workspaceId);
    // Audit nice-to-have 2: when Auto-help was switched ON (off -> on only).
    // The catch-up sweep never re-queues a settle from before this moment.
    if (data.enabled === true) {
      const before = await Promise.resolve()
        .then(() => prisma.autoHelpSettings.findUnique({ where: { workspaceId: ws } }))
        .catch(() => null);
      if (before?.enabled !== true) data.enabledAt = new Date();
    }
    this._enabledCache.delete(ws);
    await prisma.autoHelpSettings.upsert({
      where: { workspaceId: ws },
      create: { workspaceId: ws, ...data },
      update: data,
    });
    this._enabledCache.delete(ws);
    return this.getSettings(ws);
  }

  /**
   * { enabled, enabledAt } for hot paths that only need the switch (the
   * pipeline's evidence block and intake settle, the catch-up sweep), cached
   * ENABLED_CACHE_MS per workspace so a workspace without Auto-help costs no
   * query per pipeline run. Fails soft to "off".
   */
  async enabledState(workspaceId, { now = Date.now() } = {}) {
    const ws = Number(workspaceId);
    const hit = this._enabledCache.get(ws);
    if (hit && now - hit.at < ENABLED_CACHE_MS) return hit.value;
    const row = await Promise.resolve()
      .then(() => prisma.autoHelpSettings.findUnique({ where: { workspaceId: ws } }))
      .catch(() => null);
    const value = { enabled: row?.enabled === true, enabledAt: row?.enabledAt || null };
    this._enabledCache.set(ws, { at: now, value });
    return value;
  }
}

const autoHelpPlaybookService = new AutoHelpPlaybookService();
export default autoHelpPlaybookService;
export { AutoHelpPlaybookService };
