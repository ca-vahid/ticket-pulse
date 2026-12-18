/**
 * Requester action-link switches (QA 12-17 Q-A) — mirror of
 * backend/src/services/workflowLinkFlags.js (the graph helpers are the same
 * code); keep the two in step.
 *
 * The link flags can sit on the Send email step AND on the Template step that
 * renders its mail; the engine adds a link when either has it on. The switches
 * live on the Send step:
 *  - ON when the Send step has it, or a template it sends has it on every path
 *    (the send pins it, or it lies on every path to the send);
 *  - MIXED ("On for some paths") when only a template on some paths has it;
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

  const foldIsSame = (templateId, send) => {
    if (pinnedOf(send) === templateId) return true;
    if (pinnedOf(send)) return false;
    const nearest = nearestTemplateIds(send.id);
    return nearest.size === 1 && nearest.has(templateId) && dominates(templateId, send.id);
  };

  const canClearTemplate = (templateId) => {
    const readers = readersOf(templateId);
    const sends = readers.filter((r) => r.type === 'send_email');
    return sends.length > 0 && readers.every((r) => r.type === 'send_email' && !isGatedSend(r) && foldIsSame(templateId, r));
  };

  return { nodes, byId, incoming, pinnedOf, nearestTemplateIds, dominates, sourceTemplates, readersOf, isGatedSend, foldIsSame, canClearTemplate };
}

export function sourceTemplatesForSend(definition, sendNodeId) {
  return linkGraph(definition).sourceTemplates(sendNodeId);
}

const templateLabel = (node) => String(node?.data?.label || '').trim() || node?.id || 'Template';

/**
 * What one switch shows: { state: 'on' | 'mixed' | 'off', templates: [labels] }.
 * 'mixed' = only a template on some paths into this send has the link.
 */
export function linkFlagState(definition, sendNodeId, key) {
  const g = linkGraph(definition);
  const send = g.byId.get(sendNodeId);
  if (send?.data?.[key] === true) return { state: 'on', templates: [] };
  const onSources = g.sourceTemplates(sendNodeId).filter((t) => t?.data?.[key] === true);
  if (onSources.length === 0) return { state: 'off', templates: [] };
  const everyPath = Boolean(g.pinnedOf(send)) || onSources.some((t) => g.dominates(t.id, sendNodeId));
  return { state: everyPath ? 'on' : 'mixed', templates: onSources.map(templateLabel) };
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
      if (!g.isGatedSend(other) && g.foldIsSame(template.id, other)) set(other, true);
    }
  }
  for (const template of cleared) set(template, false);
  set(send, false);
  return definition;
}
