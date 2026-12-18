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
 *   - every reader of the template's output is an ungated send_email that
 *     does not merge into an Auto-help answer, and
 *   - for each of them the send pins the template (contentFrom), or the
 *     template is the send's only nearest template, lies on every path from
 *     the trigger to the send (it dominates the send), every step between
 *     them is a known pass-through, and no other e-mail-writing step can run
 *     in between (review round 2: an AI step promotes its own html but keeps
 *     the marker; a parallel branch's template overwrites the shared slot).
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
/** Steps that write the shared e-mail slot (state.email) in the engine. */
const EMAIL_WRITER_TYPES = new Set(['template_render', 'llm_generate', 'send_email']);
/**
 * Steps the engine runs without touching the shared e-mail (or its "link
 * added" markers): an explicit allow-list from notificationWorkflowEngine. Any
 * other step between a template and a send (llm_generate, another
 * template_render, a send, run_workflow, a type added later) means "keep".
 */
const PASS_THROUGH_TYPES = new Set([
  'condition', 'branch', 'recipient_resolver', 'delay', 'update_ticket', 'add_note', 'park_ticket',
  'call_webhook', 'send_teams_message', 'create_child_ticket', 'create_ticket_from_reply', 'request_approval', 'propose_reply',
]);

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

  /**
   * Moving the template's flag onto this send gives the requester the same mail
   * (review round 2). A pinned send reads the template's own output. Otherwise:
   * the template is the send's only nearest template and lies on every path to
   * it; every step between them is a known pass-through (nothing that writes the
   * shared e-mail — an AI step, another template, another send, a merge); and no
   * other e-mail-writing step can run in between (it runs before the template on
   * every path, or only after the send). Sends that read the same template are
   * folded together, so they do not count as "other".
   */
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

  /**
   * Every reader is an ungated, non-merging send for which the fold gives the
   * same mail — and (per link) clearing the template's "link added" mark wakes
   * no other step: no later template or send with that link on can be reached
   * from the template without passing one of the folded sends (those set the
   * mark again themselves).
   */
  const canClearTemplate = (templateId, key = null) => {
    const readers = readersOf(templateId);
    const sends = readers.filter((r) => r.type === 'send_email');
    if (!(sends.length > 0 && readers.every((r) => r.type === 'send_email'
      && !isGatedSend(r) && !isAutoHelpMergeSend(r) && foldIsSame(templateId, r)))) return false;
    if (!key) return true;
    if (markWakesLater(templateId, key, new Set(sends.map((s) => s.id)))) return false;
    // A pinned send that gains the link also gains the mark for what follows it.
    return !sends.some((s) => pinnedOf(s) === templateId && s.data?.[key] !== true && markWakesLater(s.id, key));
  };

  /**
   * True when a later template or (unpinned) send with this link on can be
   * reached from `startId` without passing a step in `stopAt`: removing the
   * "link added" mark at `startId` would let that step add the link.
   */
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
      onSave: keys.every((key) => g.canClearTemplate(template.id, key)) ? 'fold' : 'keep',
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
    for (const key of onKeys) {
      if (g.canClearTemplate(template.id, key)) {
        for (const send of sends) patch(send, key, true);
        patch(template, key, false);
      } else {
        // The duplicate goes only where dropping the send's "link added" mark wakes nothing later.
        for (const send of sends) {
          if (g.pinnedOf(send) === template.id && send.data?.[key] === true && !g.markWakesLater(send.id, key)) patch(send, key, false);
        }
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
