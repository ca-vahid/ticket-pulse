/**
 * Requester action-link switches on mail workflows (QA 12-17 Q-A).
 *
 * The four link flags can sit on BOTH the "Send email" step and the
 * "Template" step, and the engine adds a link when EITHER copy is on
 * (template_render applies the links when it renders, the send step applies
 * them again at finalize; a link is never added twice). The editor shows the
 * switches only on the Send step, so a Template-step copy that was on stayed
 * on with no way to see or clear it.
 *
 * One place now: the Send step owns the switches. normalizeSendLinkFlags folds
 * a template's "on" into the send step(s) that send its output (so saving never
 * silently drops a link the editor shows as on) and then clears the template
 * copy — the shape every built-in workflow already has (template flags off,
 * send flags on). Clearing rather than copying matters: a send step pinned to
 * a template (contentFrom) gets the template's html without the "link already
 * added" markers (engine addressedEmailContent), so a link on at both would be
 * added twice. The frontend mirror lives in
 * frontend/src/components/settings/workflowLinkFlags.js — keep them in step.
 */

export const LINK_FLAG_KEYS = Object.freeze([
  'appendPublicStatusLink',
  'appendRaiseUrgencyLink',
  'appendAfterHoursSupportLink',
  'appendFeedbackLink',
]);

export const LINK_FLAG_LABELS = Object.freeze({
  appendPublicStatusLink: 'Check status',
  appendRaiseUrgencyLink: 'Raise urgency',
  appendAfterHoursSupportLink: 'After-hours support',
  appendFeedbackLink: 'Feedback',
});

function incomingMap(definition) {
  const incoming = new Map();
  for (const node of definition?.nodes || []) incoming.set(node.id, []);
  for (const edge of definition?.edges || []) {
    if (incoming.has(edge?.target)) incoming.get(edge.target).push(edge.source);
  }
  return incoming;
}

function upstreamIds(nodeId, incoming) {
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
 * The template_render steps whose output a send step can send: the pinned
 * content source when it is a template, none when it is pinned to an AI step,
 * otherwise every template step upstream of it.
 */
export function sourceTemplatesForSend(definition, sendNodeId, incoming = incomingMap(definition)) {
  const nodes = definition?.nodes || [];
  const send = nodes.find((node) => node?.id === sendNodeId);
  if (!send) return [];
  const pinned = String(send.data?.contentFrom || '').trim();
  if (pinned) {
    const source = nodes.find((node) => node?.id === pinned);
    return source?.type === 'template_render' ? [source] : [];
  }
  const ids = upstreamIds(sendNodeId, incoming);
  return nodes.filter((node) => node?.type === 'template_render' && ids.has(node.id));
}

/** Map template id -> the send nodes that send its output. */
function sendsByTemplate(definition) {
  const incoming = incomingMap(definition);
  const map = new Map();
  for (const node of definition?.nodes || []) {
    if (node?.type !== 'send_email') continue;
    for (const template of sourceTemplatesForSend(definition, node.id, incoming)) {
      if (!map.has(template.id)) map.set(template.id, []);
      map.get(template.id).push(node);
    }
  }
  return map;
}

/**
 * Link flags that are on only on a template step (hidden from the editor).
 * Returns [{ templateNodeId, sendNodeIds, keys }] — read-only, for the scan.
 */
export function hiddenLinkFlags(definition) {
  const out = [];
  const nodesById = new Map((definition?.nodes || []).map((node) => [node.id, node]));
  for (const [templateId, sends] of sendsByTemplate(definition)) {
    const template = nodesById.get(templateId);
    const keys = LINK_FLAG_KEYS.filter((key) => (
      template?.data?.[key] === true && sends.some((send) => send.data?.[key] !== true)
    ));
    if (keys.length > 0) out.push({ templateNodeId: templateId, sendNodeIds: sends.map((send) => send.id), keys });
  }
  return out;
}

/**
 * Returns { definition, changed }. Never mutates the input. For each template
 * step that feeds at least one send step: a template flag that is on turns
 * the flag on for those send steps (the engine already sent that link), then
 * the template copy is switched off. Templates with no send step downstream
 * (e.g. a staged proposed reply) are left alone. A definition whose template
 * copies are already off — every built-in one — comes back unchanged (same
 * object), so the engine sees exactly what it saw before.
 */
export function normalizeSendLinkFlags(definition) {
  if (!definition || !Array.isArray(definition.nodes)) return { definition, changed: false };
  const byTemplate = sendsByTemplate(definition);
  if (byTemplate.size === 0) return { definition, changed: false };

  const patches = new Map();
  const patch = (node, key, value) => {
    if ((node.data?.[key] === true) === value) return;
    const current = patches.get(node.id) || {};
    current[key] = value;
    patches.set(node.id, current);
  };

  const nodesById = new Map(definition.nodes.map((node) => [node.id, node]));
  for (const [templateId, sends] of byTemplate) {
    const template = nodesById.get(templateId);
    for (const key of LINK_FLAG_KEYS) {
      if (template.data?.[key] !== true) continue;
      for (const send of sends) patch(send, key, true);
      patch(template, key, false);
    }
  }
  if (patches.size === 0) return { definition, changed: false };
  return {
    changed: true,
    definition: {
      ...definition,
      nodes: definition.nodes.map((node) => (
        patches.has(node.id) ? { ...node, data: { ...(node.data || {}), ...patches.get(node.id) } } : node
      )),
    },
  };
}
