/**
 * The workflow editor's copy of the outsider deny-list (review of #813, Dec 2026).
 * Keep in sync with backend/src/utils/workflowTemplateEscaping.js, which holds
 * the rules and the HTML allow-list: in an HTML body every printed value is
 * escaped, and `| raw` is ignored on text someone outside BGC can write, whether
 * it is the printed value or a filter argument ({{ "" | append: ticket.subject | raw }}).
 * The editor refuses to save a template that asks for it, with the same words.
 */
const HTML_VARIABLES = ['event.extra.changesTableHtml', 'state.llm.email.html'];
const HTML_VARIABLE_PATTERNS = [/^state\.(?:outputs|llmRuns)\.[A-Za-z0-9_-]+(?:\.llm)?\.email\.html$/];

export const OUTSIDER_VARIABLES = [
  'ticket.subject', 'ticket.mailSubject', 'ticket.description', 'ticket.descriptionText',
  'ticket.toEmails', 'ticket.ccEmails', 'ticket.replyCcEmails', 'ticket.fwdEmails', 'ticket.tags', 'ticket.agentNotes',
  'event.extra.changesText', 'event.extra.changesList', 'event.extra.changedFields', 'event.extra.fromLabel', 'event.extra.toLabel',
  'event.extra.from', 'event.extra.to', 'event.extra.fromEmail', 'event.extra.actorName', 'event.extra.sentBy', 'event.extra.onBehalfOf',
  'state.llm.email.subject', 'state.llm.email.text',
];
export const OUTSIDER_PREFIXES = [
  'requester.', 'ticket.customFields.', 'ticket.requester.', 'conversation.', 'state.recipients.',
  'state.llm.email.extra.', 'event.extra.nextStep.', 'event.extra.onBehalfOf.',
  'email.', 'inbound.', 'mail.', 'reply.', 'note.', 'thread.', 'entry.', 'message.',
];
const OUTSIDER_EXTRA_KEY = /^event\.extra\.(?:subject|body|bodyText|bodyHtml|text|snippet|preview|note|noteText|reply|replyText|message|content|cc|ccEmails|toEmails|fromName|nextStep)(?:\.|$)/;

export const rawOutsiderMessage = (path) => `{{ ${path} | raw }} can't be used: this text can come from outside BGC, so it is always shown as text.`;

export function variablePath(expression) {
  const expr = String(expression || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+|\[\s*(?:"[^"]*"|'[^']*'|\d+)\s*\])*$/.test(expr)) return null;
  if (['true', 'false', 'nil', 'null', 'empty', 'blank'].includes(expr)) return null;
  return expr.replace(/\[\s*(?:"([^"]*)"|'([^']*)'|(\d+))\s*\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`);
}

function isHtmlVariable(path) {
  return Boolean(path) && (HTML_VARIABLES.includes(path) || HTML_VARIABLE_PATTERNS.some((re) => re.test(path)));
}

export function isOutsiderVariable(path) {
  if (!path || isHtmlVariable(path)) return false;
  return OUTSIDER_VARIABLES.some((v) => path === v || path.startsWith(`${v}.`))
    || OUTSIDER_PREFIXES.some((p) => path.startsWith(p))
    || OUTSIDER_EXTRA_KEY.test(path);
}

function splitOutsideQuotes(text, sep) {
  const parts = [];
  let current = '';
  let quote = null;
  for (const ch of String(text)) {
    if (quote) { if (ch === quote) quote = null; current += ch; } else if (ch === '"' || ch === "'") { quote = ch; current += ch; } else if (ch === sep) { parts.push(current); current = ''; } else current += ch;
  }
  parts.push(current);
  return parts;
}

function filterArgs(segment) {
  const s = String(segment || '');
  const colon = s.indexOf(':');
  if (colon < 0) return [];
  return splitOutsideQuotes(s.slice(colon + 1), ',')
    .map((arg) => arg.trim().replace(/^[A-Za-z_][A-Za-z0-9_-]*\s*:\s*(?=\S)/, ''))
    .filter(Boolean);
}

/** Outsider variables a template prints with `| raw` (value or filter argument), outside {% raw %} / {% comment %}. */
export function rawOutsiderUses(template) {
  const src = String(template ?? '').replace(/\{%-?\s*(raw|comment)\s*-?%\}[\s\S]*?\{%-?\s*end\1\s*-?%\}/g, '');
  const found = [];
  for (const m of src.matchAll(/\{\{-?([\s\S]*?)-?\}\}/g)) {
    const parts = splitOutsideQuotes(m[1], '|');
    const filters = parts.slice(1);
    const last = String(filters[filters.length - 1] || '').split(':')[0].trim();
    if (!filters.length || last !== 'raw') continue;
    for (const expr of [parts[0], ...filters.slice(0, -1).flatMap(filterArgs)]) {
      const path = variablePath(expr);
      if (isOutsiderVariable(path) && !found.includes(path)) found.push(path);
    }
  }
  return found;
}

/** One message per outsider variable used with `| raw` anywhere in the workflow's nodes. */
export function rawOutsiderErrors(definition) {
  const errors = [];
  const seen = new Set();
  const visit = (value) => {
    if (typeof value === 'string') {
      if (!value.includes('raw')) return;
      for (const path of rawOutsiderUses(value)) {
        if (!seen.has(path)) { seen.add(path); errors.push(rawOutsiderMessage(path)); }
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  for (const node of definition?.nodes || []) visit(node?.data);
  return errors;
}
