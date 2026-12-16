/**
 * Escaping for workflow Liquid templates rendered into HTML (review of #813, Dec 2026).
 *
 * Plain-text values are now stored decoded ("<", '"' as characters), so a
 * template that prints {{ ticket.descriptionText }} into an e-mail's HTML body
 * must escape it, or text like "<img src=x onerror=…>" would become markup.
 *
 * Rules for an HTML render (the e-mail HTML body, an add-note body, a child-ticket
 * description):
 *  1. Every printed value is HTML-escaped by default (& < > " ').
 *  2. Already-safe output prints as it is: an HTML_VARIABLE (built by the engine
 *     with its own escaping inside), output whose last filter is `escape`,
 *     `escape_once` or `text_to_html` (escape + line breaks), `escape | newline_to_br`,
 *     and a {% capture %} block (its outputs were escaped when it was built).
 *  3. `| raw` as the last filter opts out of escaping ONLY when every variable in
 *     the output (the value AND every filter argument) is one the engine provides
 *     and none is on the outsider deny-list. It is ignored (the output is escaped)
 *     on OUTSIDER_VARIABLES (text someone outside BGC can write) and on names the
 *     template made itself ({% assign %}, loop variables), which may hold outsider
 *     text. A quoted literal ({{ "<b>x</b>" | raw }}) is the admin's own and stays raw.
 *  4. {% echo %} follows the same escaping.
 * Plain-text renders (subjects, e-mail text part, Teams, notes' titles, approval
 * notes, LLM prompts) are never HTML-escaped. Webhook JSON bodies JSON-escape
 * their outputs instead (see jsonEscapeTemplate).
 *
 * The save / publish check (validateWorkflowDefinition, and the editor's client
 * check: frontend/src/utils/workflowTemplateEscaping.js, keep the two in sync)
 * refuses `| raw` on an output that prints an OUTSIDER_VARIABLE (as the value or
 * as a filter argument) with RAW_OUTSIDER_MESSAGE. At run time it is only escaped.
 */

// ---- The HTML allow-list: the ONLY variables printed as HTML without `| raw`.
// Each is built as HTML by Ticket Pulse with its own escaping inside.
export const HTML_VARIABLES = Object.freeze([
  // ticketChangeRenderer.renderChangesTableHtml: a Field / Before / After table, every cell escaped.
  'event.extra.changesTableHtml',
  // The HTML an LLM step returned; sanitizeEmailHtml runs on the whole body afterwards.
  'state.llm.email.html',
]);
// Also allowed: the same LLM output addressed by node (state.outputs.<node>.email.html,
// state.outputs.<node>.llm.email.html, state.llmRuns.<node>.email.html).
const HTML_VARIABLE_PATTERNS = Object.freeze([
  /^state\.(?:outputs|llmRuns)\.[A-Za-z0-9_-]+(?:\.llm)?\.email\.html$/,
]);

// ---- The outsider deny-list: `| raw` is ignored (still escaped) and refused at save.
// Text a requester, an e-mail sender or another outside system can write.
// Trade-off: ticket.description (the original HTML) is on it, so the original
// formatting can't be printed raw; print ticket.descriptionText | text_to_html.
export const OUTSIDER_VARIABLES = Object.freeze([
  'ticket.subject',
  'ticket.mailSubject',
  'ticket.description',
  'ticket.descriptionText',
  'ticket.toEmails',
  'ticket.ccEmails',
  'ticket.replyCcEmails',
  'ticket.fwdEmails',
  'ticket.tags',
  'ticket.agentNotes',
  'event.extra.changesText',
  'event.extra.changesList',
  'event.extra.changedFields',
  'event.extra.fromLabel',
  'event.extra.toLabel',
  'event.extra.from',
  'event.extra.to',
  'event.extra.fromEmail',
  'event.extra.actorName',
  'event.extra.sentBy',
  'event.extra.onBehalfOf',
  'state.llm.email.subject',
  'state.llm.email.text',
]);
// Whole families: every requester field, every custom field (they come from
// request forms and e-mail), the conversation names, recipients, the next-step
// guard's reading of the conversation, the LLM e-mail's extra fields, and any
// inbound e-mail / reply / note / thread object.
export const OUTSIDER_PREFIXES = Object.freeze([
  'requester.',
  'ticket.customFields.',
  'ticket.requester.',
  'conversation.',
  'state.recipients.',
  'state.llm.email.extra.',
  'event.extra.nextStep.',
  'event.extra.onBehalfOf.',
  'email.',
  'inbound.',
  'mail.',
  'reply.',
  'note.',
  'thread.',
  'entry.',
  'message.',
]);
// Any event.extra key that names mail or message text.
const OUTSIDER_EXTRA_KEY = /^event\.extra\.(?:subject|body|bodyText|bodyHtml|text|snippet|preview|note|noteText|reply|replyText|message|content|cc|ccEmails|toEmails|fromName|nextStep)(?:\.|$)/;

// Roots the engine puts on the scope. A raw on any other name (a template's own
// assign / loop variable) is ignored, since it can hold outsider text.
const CONTEXT_ROOTS = new Set([
  'ticket', 'event', 'requester', 'conversation', 'assignedAgent', 'previousAgent', 'workspace',
  'availability', 'afterHoursSupport', 'state', 'notificationPolicy',
  'publicStatusUrl', 'raiseUrgencyUrl', 'feedbackUrl', 'afterHoursEscalationUrl', 'selfEscalationUrl',
]);

// Filters whose output is already safe HTML: printed as it is.
const SAFE_FINAL_FILTERS = new Set(['escape', 'escape_once', 'text_to_html']);

export const RAW_OUTSIDER_MESSAGE = (path) => `{{ ${path} | raw }} can't be used: this text can come from outside BGC, so it is always shown as text.`;

/** `ticket["subject"]` / `ticket['subject']` / `list[0]` → dotted path, or null when not a plain variable. */
export function variablePath(expression) {
  const expr = String(expression || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+|\[\s*(?:"[^"]*"|'[^']*'|\d+)\s*\])*$/.test(expr)) return null;
  if (['true', 'false', 'nil', 'null', 'empty', 'blank'].includes(expr)) return null;
  return expr.replace(/\[\s*(?:"([^"]*)"|'([^']*)'|(\d+))\s*\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`);
}

export function isHtmlVariable(path) {
  if (!path) return false;
  return HTML_VARIABLES.includes(path) || HTML_VARIABLE_PATTERNS.some((re) => re.test(path));
}

export function isOutsiderVariable(path) {
  if (!path) return false;
  if (isHtmlVariable(path)) return false;
  return OUTSIDER_VARIABLES.some((v) => path === v || path.startsWith(`${v}.`))
    || OUTSIDER_PREFIXES.some((p) => path.startsWith(p))
    || OUTSIDER_EXTRA_KEY.test(path);
}

function isContextVariable(path) {
  return Boolean(path) && CONTEXT_ROOTS.has(path.split('.')[0]);
}

/** Split on `sep` where it is outside quotes. */
function splitOutsideQuotes(text, sep) {
  const parts = [];
  let current = '';
  let quote = null;
  for (const ch of String(text)) {
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === sep) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

const filterName = (segment) => String(segment || '').split(':')[0].trim();

/** The argument expressions of one filter segment ("append: a, key: b" → ["a", "b"]). */
function filterArgs(segment) {
  const s = String(segment || '');
  const colon = s.indexOf(':');
  if (colon < 0) return [];
  return splitOutsideQuotes(s.slice(colon + 1), ',')
    .map((arg) => arg.trim().replace(/^[A-Za-z_][A-Za-z0-9_-]*\s*:\s*(?=\S)/, ''))
    .filter(Boolean);
}

/** One expression's kind: 'literal' (quoted, number, range, keyword), 'outsider', 'context' or 'local'. */
function kindOf(expression) {
  const expr = String(expression || '').trim();
  if (!expr) return 'literal';
  if (/^(?:"[^"]*"|'[^']*'|-?\d+(?:\.\d+)?|true|false|nil|null|empty|blank)$/.test(expr)) return 'literal';
  const path = variablePath(expr);
  if (!path) return 'local';
  if (isOutsiderVariable(path)) return 'outsider';
  return isContextVariable(path) ? 'context' : 'local';
}

/** The parts of one {{ … }} output. */
function parseOutput(inner) {
  const parts = splitOutsideQuotes(inner, '|');
  const base = parts[0].trim();
  const filters = parts.slice(1).map((f) => f.trim());
  const hasRaw = filters.length > 0 && filterName(filters[filters.length - 1]) === 'raw';
  const real = hasRaw ? filters.slice(0, -1) : filters;
  const expressions = [base, ...real.flatMap(filterArgs)];
  return { parts, base, path: variablePath(base), filters, real, hasRaw, expressions };
}

/** Each {{ … }} output of a template, outside {% raw %} / {% comment %} blocks. */
function eachOutput(template, fn) {
  const src = String(template ?? '');
  const out = [];
  const blockRe = /\{%-?\s*(raw|comment)\s*-?%\}[\s\S]*?\{%-?\s*end\1\s*-?%\}/g;
  let last = 0;
  let m;
  const outputs = (chunk) => chunk.replace(/\{\{(-?)([\s\S]*?)(-?)\}\}/g, (whole, open, inner, close) => fn({ whole, open, inner, close }));
  while ((m = blockRe.exec(src)) !== null) {
    out.push(outputs(src.slice(last, m.index)), m[0]);
    last = m.index + m[0].length;
  }
  out.push(outputs(src.slice(last)));
  return out.join('');
}

/** What one output does in an HTML render: 'html' (print as is), 'escape', or 'raw' (opt-out kept). */
function decide(parsed) {
  const { path, real, hasRaw, expressions } = parsed;
  const kinds = expressions.map(kindOf);
  const argKinds = kinds.slice(1);
  const lastReal = real.length ? filterName(real[real.length - 1]) : null;
  const beforeLast = real.length > 1 ? filterName(real[real.length - 2]) : null;
  if (lastReal && SAFE_FINAL_FILTERS.has(lastReal)) return 'html';
  if (lastReal === 'newline_to_br' && (beforeLast === 'escape' || beforeLast === 'escape_once')) return 'html';
  const argsSafe = argKinds.every((k) => k === 'literal' || k === 'context');
  if (path && isHtmlVariable(path) && argsSafe) return 'html';
  if (!hasRaw) return 'escape';
  const baseOk = kinds[0] === 'literal' || kinds[0] === 'context';
  return baseOk && argsSafe ? 'raw' : 'escape';
}

/** 'html', 'raw' or 'escape' for one output's inside ("ticket.subject | escape"); used by {% echo %}. */
export function htmlOutputMode(inner) {
  return decide(parseOutput(inner));
}

/**
 * Rewrite a template for an HTML render whose engine escapes every output by
 * default: safe output gets `| raw` appended, and a `| raw` that may not apply
 * (outsider text, the template's own variables) is dropped.
 */
export function prepareHtmlTemplate(template) {
  return eachOutput(template, ({ whole, open, inner, close }) => {
    const parsed = parseOutput(inner);
    const action = decide(parsed);
    if (action === 'html' && !parsed.hasRaw) return `{{${open}${inner.replace(/\s*$/, '')} | raw ${close}}}`;
    if (action === 'escape' && parsed.hasRaw) return `{{${open}${parsed.parts.slice(0, -1).join('|').replace(/\s*$/, '')} ${close}}}`;
    return whole;
  });
}

/** The outsider variables a template prints with `| raw` (value or filter argument), for the save check. */
export function rawOutsiderUses(template) {
  const found = [];
  eachOutput(template, ({ whole, inner }) => {
    const parsed = parseOutput(inner);
    if (!parsed.hasRaw) return whole;
    for (const expr of parsed.expressions) {
      const path = variablePath(expr);
      if (isOutsiderVariable(path) && !found.includes(path)) found.push(path);
    }
    return whole;
  });
  return found;
}

/** Every string in a node's data (templates live in several fields). */
export function rawOutsiderErrors(definition) {
  const errors = [];
  const seen = new Set();
  const visit = (value) => {
    if (typeof value === 'string') {
      if (value.includes('raw')) {
        for (const path of rawOutsiderUses(value)) {
          if (!seen.has(path)) { seen.add(path); errors.push(RAW_OUTSIDER_MESSAGE(path)); }
        }
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  for (const node of definition?.nodes || []) visit(node?.data);
  return errors;
}

/**
 * A webhook body whose content type is JSON: every {{ … }} output is JSON-escaped
 * (the `json_string` filter: the value's JSON string form without the outer
 * quotes, so it fits inside "…"), unless it already ends with `| json`, which
 * prints a whole JSON value.
 */
export function jsonEscapeTemplate(template) {
  return eachOutput(template, ({ whole, open, inner, close }) => {
    const { parts, real, hasRaw } = parseOutput(inner);
    // The last real filter, before a trailing `| raw` (`x | json | raw` is already JSON).
    const lastReal = real.length ? filterName(real[real.length - 1]) : null;
    const body = (hasRaw ? parts.slice(0, -1).join('|') : inner).replace(/\s*$/, '');
    if (lastReal === 'json' || lastReal === 'json_string') return hasRaw ? `{{${open}${body} ${close}}}` : whole;
    // `| raw` keeps the value as written (a timestamp stays ISO), still JSON-escaped.
    return `{{${open}${body} | json_string${hasRaw ? ': "raw"' : ''} ${close}}}`;
  });
}

export function escapeHtmlValue(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** The `text_to_html` filter: text escaped once, line breaks kept as <br>. Safe on outsider text. */
export function textToHtmlFilter(value) {
  if (value === null || value === undefined) return '';
  return escapeHtmlValue(String(value)).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
}

/** Captured template output: already escaped where it was printed, so it is not escaped again. */
export class SafeHtml {
  constructor(html) { this.html = String(html ?? ''); }

  toString() { return this.html; }
}
