/**
 * Requester action-link switches on mail workflows (QA 12-17 Q-A).
 *
 * The four link flags can sit on BOTH the "Send email" step and the
 * "Template" step. The engine adds a link when the template that renders the
 * mail has it on (notificationWorkflowEngine template_render) or the send step
 * has it on (finalizeWorkflowSendEmail); a link already added is skipped. The
 * editor shows the switches only on the Send step, so a Template-step copy
 * that was on stayed on with no way to see or clear it.
 *
 * Rule one (review round 1): saving must never change what a requester gets.
 * So a template's "on" is folded into a send step — and the template copy
 * cleared — only where that is provably the same mail:
 *   - every reader of the template's output is an ungated send_email, and
 *   - for each of them the send pins the template (contentFrom), or the
 *     template is the send's only nearest template AND lies on every path
 *     from the trigger to the send (it dominates the send).
 * A template that a propose_reply reads, or a confidence-gated / always-human
 * send (which stages the un-finalized mail), keeps its copy; only a duplicate
 * on a send PINNED to it is removed (a pinned send gets the template's html
 * without the "link already added" markers, so it would add the link twice).
 * Anything else is left as it is; the editor shows such a switch as "on for
 * some paths".
 *
 * "Nearest" template: walking back from a send, the first template met on
 * each path. An earlier template's html is replaced by a later one (and its
 * "link added" marker carried along), so only the nearest one counts.
 *
 * The frontend mirror is frontend/src/components/settings/workflowLinkFlags.js
 * (the graph helpers are the same code) — keep them in step.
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

const READER_TYPES = new Set(['send_email', 'propose_reply']);

/** Graph helpers over one definition (built once per call). */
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

  /** Template ids met first on each backward path from `nodeId`. */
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

  /** True when every path from the trigger to `targetId` passes `viaId`. */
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

  /** The templates whose output this send / propose_reply sends: pinned, else nearest. */
  const sourceTemplates = (nodeId) => {
    const node = byId.get(nodeId);
    if (!node) return [];
    const pinned = pinnedOf(node);
    if (pinned) return byId.get(pinned)?.type === 'template_render' ? [byId.get(pinned)] : [];
    return [...nearestTemplateIds(nodeId)].map((id) => byId.get(id));
  };

  /** send_email / propose_reply nodes that read this template's output. */
  const readersOf = (templateId) => nodes.filter((node) => READER_TYPES.has(node.type)
    && sourceTemplates(node.id).some((t) => t.id === templateId));

  const isGatedSend = (node) => node?.type === 'send_email' && (
    Boolean(String(node.data?.minLlmConfidence || '').trim())
    || (Array.isArray(node.data?.alwaysHumanRecipients) && node.data.alwaysHumanRecipients.some((v) => String(v || '').trim()))
  );

  /** Moving the template's flag onto this send gives the requester the same mail. */
  const foldIsSame = (templateId, send) => {
    if (pinnedOf(send) === templateId) return true;
    if (pinnedOf(send)) return false;
    const nearest = nearestTemplateIds(send.id);
    return nearest.size === 1 && nearest.has(templateId) && dominates(templateId, send.id);
  };

  /** Every reader is an ungated send for which the fold gives the same mail. */
  const canClearTemplate = (templateId) => {
    const readers = readersOf(templateId);
    const sends = readers.filter((r) => r.type === 'send_email');
    return sends.length > 0 && readers.every((r) => r.type === 'send_email' && !isGatedSend(r) && foldIsSame(templateId, r));
  };

  return { nodes, byId, incoming, pinnedOf, nearestTemplateIds, dominates, sourceTemplates, readersOf, isGatedSend, foldIsSame, canClearTemplate };
}

/** Back-compat: the templates a send step sends (pinned, else nearest). */
export function sourceTemplatesForSend(definition, sendNodeId) {
  return linkGraph(definition).sourceTemplates(sendNodeId);
}

/**
 * Link flags on only on a template step while a send step reading it has
 * them off — read-only, for the scan. Per hit: which sends read it, which of
 * them have more than one parent, which propose_reply / gated sends read it,
 * and whether a save would fold it ('fold') or leave it ('keep').
 */
export function hiddenLinkFlags(definition) {
  const g = linkGraph(definition);
  const out = [];
  for (const template of g.nodes.filter((node) => node.type === 'template_render')) {
    const readers = g.readersOf(template.id);
    const sends = readers.filter((r) => r.type === 'send_email');
    if (sends.length === 0) continue;
    const keys = LINK_FLAG_KEYS.filter((key) => template.data?.[key] === true && sends.some((send) => send.data?.[key] !== true));
    if (keys.length === 0) continue;
    out.push({
      templateNodeId: template.id,
      templateLabel: String(template.data?.label || '').trim() || template.id,
      sendNodeIds: sends.map((send) => send.id),
      keys,
      multiParentSendIds: sends.filter((send) => (g.incoming.get(send.id) || []).length > 1).map((send) => send.id),
      stagedReaderIds: readers.filter((r) => r.type === 'propose_reply' || g.isGatedSend(r)).map((r) => r.id),
      onSave: g.canClearTemplate(template.id) ? 'fold' : 'keep',
    });
  }
  return out;
}

/**
 * Returns { definition, changed }. Never mutates the input. For each template
 * with a flag on:
 *   - canClearTemplate → the flag goes onto every send that reads it and the
 *     template copy is switched off (the same mail, one switch);
 *   - otherwise the template copy stays; a send PINNED to it that also has
 *     the flag on loses that duplicate (the link already rides in the
 *     template's html).
 * Templates with no send reading them are left alone. A definition whose
 * template copies are off — every built-in one — comes back as the same object.
 */
export function normalizeSendLinkFlags(definition) {
  if (!definition || !Array.isArray(definition.nodes)) return { definition, changed: false };
  const g = linkGraph(definition);
  const patches = new Map();
  const patch = (node, key, value) => {
    if ((node.data?.[key] === true) === value) return;
    const current = patches.get(node.id) || {};
    current[key] = value;
    patches.set(node.id, current);
  };

  for (const template of g.nodes.filter((node) => node.type === 'template_render')) {
    const onKeys = LINK_FLAG_KEYS.filter((key) => template.data?.[key] === true);
    if (onKeys.length === 0) continue;
    const sends = g.readersOf(template.id).filter((r) => r.type === 'send_email');
    if (sends.length === 0) continue;
    const clear = g.canClearTemplate(template.id);
    for (const key of onKeys) {
      if (clear) {
        for (const send of sends) patch(send, key, true);
        patch(template, key, false);
      } else {
        for (const send of sends) if (g.pinnedOf(send) === template.id && send.data?.[key] === true) patch(send, key, false);
      }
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
