import { describe, expect, test } from 'vitest';
import { applyLinkFlag, effectiveLinkFlag, LINK_FLAG_KEYS, sourceTemplatesForSend } from './workflowLinkFlags';

/**
 * QA 12-17 Q-A — the Send step's link switches show what the engine will send
 * (either copy on) and one switch owns the link (the template copy is cleared).
 */
function flow({ template = {}, send = {}, extraSend = null } = {}) {
  const nodes = [
    { id: 'trigger', type: 'trigger', data: {} },
    { id: 'template', type: 'template_render', data: { ...template } },
    { id: 'send', type: 'send_email', data: { ...send } },
  ];
  const edges = [
    { id: 'e1', source: 'trigger', target: 'template' },
    { id: 'e2', source: 'template', target: 'send' },
  ];
  if (extraSend) {
    nodes.push({ id: 'send-2', type: 'send_email', data: { ...extraSend } });
    edges.push({ id: 'e3', source: 'template', target: 'send-2' });
  }
  return { version: 1, nodes, edges, metadata: {} };
}
const data = (definition, id) => definition.nodes.find((node) => node.id === id).data;

describe('effectiveLinkFlag (what the switch shows)', () => {
  test('on when only the hidden Template copy is on', () => {
    expect(effectiveLinkFlag(flow({ template: { appendPublicStatusLink: true } }), 'send', 'appendPublicStatusLink')).toBe(true);
  });
  test('on when only the Send step is on', () => {
    expect(effectiveLinkFlag(flow({ send: { appendFeedbackLink: true } }), 'send', 'appendFeedbackLink')).toBe(true);
  });
  test('off when both are off', () => {
    for (const key of LINK_FLAG_KEYS) expect(effectiveLinkFlag(flow(), 'send', key)).toBe(false);
  });
  test('a Send step pinned to an AI step ignores the template copy', () => {
    const definition = flow({ template: { appendPublicStatusLink: true }, send: { contentFrom: 'ai' } });
    definition.nodes.push({ id: 'ai', type: 'llm_generate', data: {} });
    expect(sourceTemplatesForSend(definition, 'send')).toEqual([]);
    expect(effectiveLinkFlag(definition, 'send', 'appendPublicStatusLink')).toBe(false);
  });
});

describe('applyLinkFlag (what flipping the switch writes)', () => {
  test('switching off clears both copies', () => {
    const definition = flow({ template: { appendPublicStatusLink: true }, send: { appendPublicStatusLink: true } });
    applyLinkFlag(definition, 'send', 'appendPublicStatusLink', false);
    expect(data(definition, 'send').appendPublicStatusLink).toBe(false);
    expect(data(definition, 'template').appendPublicStatusLink).toBe(false);
    expect(effectiveLinkFlag(definition, 'send', 'appendPublicStatusLink')).toBe(false);
  });
  test('switching off a link that was on only on the Template step really turns it off', () => {
    const definition = flow({ template: { appendRaiseUrgencyLink: true } });
    applyLinkFlag(definition, 'send', 'appendRaiseUrgencyLink', false);
    expect(effectiveLinkFlag(definition, 'send', 'appendRaiseUrgencyLink')).toBe(false);
  });
  test('switching on sets the Send step (one copy, never two)', () => {
    const definition = flow();
    applyLinkFlag(definition, 'send', 'appendFeedbackLink', true);
    expect(data(definition, 'send').appendFeedbackLink).toBe(true);
    expect(data(definition, 'template').appendFeedbackLink).not.toBe(true);
    expect(effectiveLinkFlag(definition, 'send', 'appendFeedbackLink')).toBe(true);
  });
  test('another Send step fed by the same template keeps its link', () => {
    const definition = flow({ template: { appendPublicStatusLink: true }, extraSend: {} });
    applyLinkFlag(definition, 'send', 'appendPublicStatusLink', false);
    expect(effectiveLinkFlag(definition, 'send', 'appendPublicStatusLink')).toBe(false);
    expect(effectiveLinkFlag(definition, 'send-2', 'appendPublicStatusLink')).toBe(true);
  });
  test('other switches are untouched', () => {
    const definition = flow({ template: { appendFeedbackLink: true }, send: { appendPublicStatusLink: true } });
    applyLinkFlag(definition, 'send', 'appendPublicStatusLink', false);
    expect(data(definition, 'template').appendFeedbackLink).toBe(true);
  });
});
