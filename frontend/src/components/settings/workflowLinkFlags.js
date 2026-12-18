/**
 * Requester action-link switches (QA 12-17 Q-A) — mirror of
 * backend/src/services/workflowLinkFlags.js; keep the two in step.
 *
 * The four link flags can sit on the Send email step AND on the Template step,
 * and the engine adds a link when EITHER is on. The switches live on the Send
 * step only, so:
 *  - a switch shows ON when the Send step or a template it sends has it on;
 *  - flipping a switch sets the Send step and clears the template copy, so the
 *    one switch really turns the link off (saveDraft does the same on save).
 */

export const LINK_FLAG_KEYS = Object.freeze([
  'appendPublicStatusLink',
  'appendRaiseUrgencyLink',
  'appendAfterHoursSupportLink',
  'appendFeedbackLink',
]);

function upstreamIds(definition, nodeId) {
  const incoming = new Map();
  for (const edge of definition?.edges || []) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge.source);
  }
  const seen = new Set();
  const stack = [...(incoming.get(nodeId) || [])];
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const source of incoming.get(current) || []) stack.push(source);
  }
  return seen;
}

/**
 * Template steps whose output this Send step sends: the pinned content source
 * when it is a template, none when it is pinned to an AI step, otherwise every
 * template step upstream.
 */
export function sourceTemplatesForSend(definition, sendNodeId) {
  const nodes = definition?.nodes || [];
  const send = nodes.find((node) => node.id === sendNodeId);
  if (!send) return [];
  const pinned = String(send.data?.contentFrom || '').trim();
  if (pinned) {
    const source = nodes.find((node) => node.id === pinned);
    return source?.type === 'template_render' ? [source] : [];
  }
  const ids = upstreamIds(definition, sendNodeId);
  return nodes.filter((node) => node.type === 'template_render' && ids.has(node.id));
}

/** What the engine will do: on when the Send step or a source template has it on. */
export function effectiveLinkFlag(definition, sendNodeId, key) {
  const send = (definition?.nodes || []).find((node) => node.id === sendNodeId);
  if (send?.data?.[key] === true) return true;
  return sourceTemplatesForSend(definition, sendNodeId).some((node) => node.data?.[key] === true);
}

/**
 * Mutates a (cloned) definition: Send step := value, and its source template
 * copies off. Another Send step that sends the same template keeps the link
 * it was getting from that copy (it is moved onto that Send step).
 */
export function applyLinkFlag(definition, sendNodeId, key, value) {
  const nodes = definition?.nodes || [];
  const cleared = new Set(sourceTemplatesForSend(definition, sendNodeId)
    .filter((node) => node.data?.[key] === true)
    .map((node) => node.id));
  for (const other of nodes) {
    if (other.type !== 'send_email' || other.id === sendNodeId || other.data?.[key] === true) continue;
    if (sourceTemplatesForSend(definition, other.id).some((node) => cleared.has(node.id))) {
      other.data = { ...(other.data || {}), [key]: true };
    }
  }
  for (const node of nodes) {
    if (node.id === sendNodeId) node.data = { ...(node.data || {}), [key]: value === true };
    else if (cleared.has(node.id)) node.data = { ...(node.data || {}), [key]: false };
  }
  return definition;
}
