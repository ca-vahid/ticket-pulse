/**
 * Requester action-link switches (QA 12-17 Q-A) — mirror of
 * backend/src/services/workflowLinkFlags.js (the graph helpers are the same
 * code); keep the two in step.
 *
 * The link flags can sit on the Send email step AND on the Template step that
 * renders its mail; the engine adds a link when either has it on. The switches
 * live on the Send step:
 *  - ON when the Send step has it, or the link reaches the requester on every
 *    path into the send (worked out per path the way the engine builds the mail);
 *  - MIXED ("On for some paths") when it reaches them on some paths only;
 *  - switching OFF clears every copy (an explicit admin action); a sibling
 *    send that would get exactly the same mail keeps its link;
 *  - switching ON sets the Send step only.
 */

export const LINK_FLAG_KEYS = Object.freeze([
  'appendPublicStatusLink',
  'appendRaiseUrgencyLink',
  'appendAfterHoursSupportLink',
  'appendFeedbackLink',
]);

const READER_TYPES = new Set(['send_email', 'propose_reply']);
const EMAIL_WRITER_TYPES = new Set(['template_render', 'llm_generate', 'send_email']);
const PASS_THROUGH_TYPES = new Set([
  'condition', 'branch', 'recipient_resolver', 'delay', 'update_ticket', 'add_note', 'park_ticket',
  'call_webhook', 'send_teams_message', 'create_child_ticket', 'create_ticket_from_reply', 'request_approval', 'propose_reply',
]);

/** Graph helpers over one definition (same code as the backend). */
export function linkGraph(definition) {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Map(nodes.map((node) => [node.id, []]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of Array.isArray(definition?.edges) ? definition.edges : []) {
    if (!byId.has(edge?.source) || !byId.has(edge?.target)) continue;
    incoming.get(edge.target).push(edge.source);
    outgoing.get(edge.source).push(edge.target);
  }
  const roots = nodes.filter((node) => node.type === 'trigger' || incoming.get(node.id).length === 0).map((node) => node.id);

  const nearestTemplateIds = (nodeId) => {
    const found = new Set();
    const seen = new Set();
    const stack = [...(incoming.get(nodeId) || [])];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      if (byId.get(id)?.type === 'template_render') { found.add(id); continue; }
      for (const source of incoming.get(id) || []) stack.push(source);
    }
    return found;
  };

  const dominates = (viaId, targetId) => {
    const seen = new Set([viaId]);
    const stack = roots.filter((id) => id !== viaId);
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === targetId) return false;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of outgoing.get(id) || []) stack.push(next);
    }
    return true;
  };

  const pinnedOf = (node) => String(node?.data?.contentFrom || '').trim() || null;

  const sourceTemplates = (nodeId) => {
    const node = byId.get(nodeId);
    if (!node) return [];
    const pinned = pinnedOf(node);
    if (pinned) return byId.get(pinned)?.type === 'template_render' ? [byId.get(pinned)] : [];
    return [...nearestTemplateIds(nodeId)].map((id) => byId.get(id));
  };

  const readersOf = (templateId) => nodes.filter((node) => READER_TYPES.has(node.type)
    && sourceTemplates(node.id).some((t) => t.id === templateId));

  const isGatedSend = (node) => node?.type === 'send_email' && (
    Boolean(String(node.data?.minLlmConfidence || '').trim())
    || (Array.isArray(node.data?.alwaysHumanRecipients) && node.data.alwaysHumanRecipients.some((v) => String(v || '').trim()))
  );

  const isAutoHelpMergeSend = (node) => node?.type === 'send_email'
    && node.data?.autoHelpMerge && typeof node.data.autoHelpMerge === 'object' && node.data.autoHelpMerge.enabled === true;

  const reachableFrom = (startId) => {
    const seen = new Set();
    const stack = [...(outgoing.get(startId) || [])];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of outgoing.get(id) || []) stack.push(next);
    }
    return seen;
  };
  const reachingTo = (endId) => {
    const seen = new Set();
    const stack = [...(incoming.get(endId) || [])];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const prev of incoming.get(id) || []) stack.push(prev);
    }
    return seen;
  };

  const foldIsSame = (templateId, send) => {
    if (pinnedOf(send) === templateId) return true;
    if (pinnedOf(send)) return false;
    const nearest = nearestTemplateIds(send.id);
    if (!(nearest.size === 1 && nearest.has(templateId) && dominates(templateId, send.id))) return false;
    const after = reachableFrom(templateId);
    const before = reachingTo(send.id);
    for (const id of after) {
      if (id === send.id || !before.has(id)) continue;
      if (!PASS_THROUGH_TYPES.has(byId.get(id)?.type)) return false;
    }
    const foldedTogether = new Set(readersOf(templateId).map((r) => r.id));
    for (const node of nodes) {
      if (!EMAIL_WRITER_TYPES.has(node.type) || node.id === templateId || node.id === send.id || foldedTogether.has(node.id)) continue;
      if (!dominates(node.id, templateId) && !dominates(send.id, node.id)) return false;
    }
    return true;
  };

  const canClearTemplate = (templateId, key = null) => {
    const readers = readersOf(templateId);
    const sends = readers.filter((r) => r.type === 'send_email');
    if (!(sends.length > 0 && readers.every((r) => r.type === 'send_email'
      && !isGatedSend(r) && !isAutoHelpMergeSend(r) && foldIsSame(templateId, r)))) return false;
    if (!key) return true;
    if (markWakesLater(templateId, key, new Set(sends.map((s) => s.id)))) return false;
    return !sends.some((s) => pinnedOf(s) === templateId && s.data?.[key] !== true && markWakesLater(s.id, key));
  };

  const markWakesLater = (startId, key, stopAt = new Set()) => {
    const seen = new Set();
    const stack = [...(outgoing.get(startId) || [])];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id) || stopAt.has(id)) continue;
      seen.add(id);
      const node = byId.get(id);
      const marksShared = node?.type === 'template_render' || (node?.type === 'send_email' && !pinnedOf(node));
      if (marksShared && node.data?.[key] === true) return true;
      for (const next of outgoing.get(id) || []) stack.push(next);
    }
    return false;
  };

  return { nodes, byId, incoming, outgoing, roots, pinnedOf, nearestTemplateIds, dominates, sourceTemplates, readersOf, isGatedSend, isAutoHelpMergeSend, foldIsSame, canClearTemplate, markWakesLater };
}

export function sourceTemplatesForSend(definition, sendNodeId) {
  return linkGraph(definition).sourceTemplates(sendNodeId);
}

const templateLabel = (node) => String(node?.data?.label || '').trim() || node?.id || 'Template';

/**
 * What one switch shows: { state: 'on' | 'mixed' | 'off', templates: [labels], suppressed? }.
 * Worked out per path into the send, the way the engine builds the mail
 * (review round 2): 'on' when the link reaches the requester on every path
 * (e.g. every branch's template has it), 'mixed' on some, 'off' on none.
 * `suppressed`: the send's own switch is on, but on some path an earlier step
 * already marked the link as added, so the engine does not add it again.
 */
export function linkFlagState(definition, sendNodeId, key) {
  const g = linkGraph(definition);
  const send = g.byId.get(sendNodeId);
  if (!send) return { state: 'off', templates: [] };
  const onSources = g.sourceTemplates(sendNodeId).filter((t) => t?.data?.[key] === true);
  const outcomes = sendOutcomes(g, send, key);
  const sends = outcomes.filter(Boolean).length;
  const templates = onSources.map(templateLabel);
  if (send.data?.[key] === true) {
    // The switch is on here; say so even where an earlier step's "already added"
    // mark keeps the engine from adding it again (a known engine limit).
    return { state: 'on', templates, ...(sends < outcomes.length ? { suppressed: true } : {}) };
  }
  if (outcomes.length === 0 || sends === 0) return { state: 'off', templates: [] };
  return { state: sends === outcomes.length ? 'on' : 'mixed', templates };
}

const PATH_CAP = 400;

/** Every trigger → node path (node ids, the node last). Capped; [] when none. */
function pathsTo(g, targetId) {
  const out = [];
  const walk = (id, path) => {
    if (out.length >= PATH_CAP || path.includes(id)) return;
    const next = [id, ...path];
    const parents = g.incoming.get(id) || [];
    if (parents.length === 0 || g.byId.get(id)?.type === 'trigger') { out.push(next); return; }
    for (const p of parents) walk(p, next);
  };
  walk(targetId, []);
  return out;
}

/**
 * The shared e-mail along one path, the way the engine builds it: a template
 * or a promoting AI step replaces the html but keeps the "link added" mark; a
 * template or send adds the link only when it is on and not yet marked.
 * Returns { link, marker } after the last node.
 */
function simulatePath(g, path, key, depth = 0) {
  let link = false;
  let marker = false;
  for (const id of path) {
    const node = g.byId.get(id);
    const on = node?.data?.[key] === true;
    if (node?.type === 'template_render') {
      link = false;
      if (on && !marker) { link = true; marker = true; }
    } else if (node?.type === 'llm_generate') {
      if (node.data?.promoteToEmail !== false) link = false;
    } else if (node?.type === 'send_email') {
      const pinned = g.pinnedOf(node);
      if (pinned && depth < 4) {
        // A pinned send mails its source's own output (no marks carried).
        link = pinnedSourceLink(g, pinned, key, depth + 1) || on;
        marker = on;
      } else if (on && !marker) { link = true; marker = true; }
    }
  }
  return { link, marker };
}

function pinnedSourceLink(g, sourceId, key, depth) {
  const paths = pathsTo(g, sourceId);
  return paths.length > 0 && paths.every((p) => simulatePath(g, p, key, depth).link);
}

/** One boolean per path into the send: does the requester get the link there? */
function sendOutcomes(g, send, key) {
  const pinned = g.pinnedOf(send);
  const on = send.data?.[key] === true;
  if (pinned) {
    if (g.byId.get(pinned)?.type !== 'template_render') return [on];
    return pathsTo(g, pinned).map((p) => simulatePath(g, p, key).link || on);
  }
  return pathsTo(g, send.id).map((p) => simulatePath(g, p, key).link);
}

/** On (fully or for some paths) — what the engine may add for this send. */
export function effectiveLinkFlag(definition, sendNodeId, key) {
  return linkFlagState(definition, sendNodeId, key).state !== 'off';
}

/**
 * Mutates a (cloned) definition.
 *   value true  → the Send step only.
 *   value false → the Send step and every source template copy off. Another
 *                 send reading a cleared template keeps its link when moving
 *                 it there gives exactly the same mail.
 */
export function applyLinkFlag(definition, sendNodeId, key, value) {
  const g = linkGraph(definition);
  const set = (node, v) => { node.data = { ...(node.data || {}), [key]: v }; };
  const send = g.byId.get(sendNodeId);
  if (!send) return definition;
  if (value === true) {
    set(send, true);
    return definition;
  }
  const cleared = g.sourceTemplates(sendNodeId).filter((t) => t?.data?.[key] === true);
  for (const template of cleared) {
    for (const other of g.readersOf(template.id)) {
      if (other.id === sendNodeId || other.type !== 'send_email' || other.data?.[key] === true) continue;
      if (!g.isGatedSend(other) && !g.isAutoHelpMergeSend(other) && g.foldIsSame(template.id, other)) set(other, true);
    }
  }
  for (const template of cleared) set(template, false);
  set(send, false);
  return definition;
}
