import { describe, expect, test } from 'vitest';
import { applyLinkFlag, effectiveLinkFlag, LINK_FLAG_KEYS, linkFlagState, sourceTemplatesForSend } from './workflowLinkFlags';

/**
 * QA 12-17 Q-A — the Send step's link switches show what the engine will send
 * (on / on for some paths / off); OFF clears every copy, ON sets the send only.
 */
function graph(nodes, edges) {
  return {
    version: 1,
    nodes: nodes.map(([id, type, data = {}]) => ({ id, type, data: { ...data } })),
    edges: edges.map((e, i) => { const [source, target] = e.split('>'); return { id: `e${i}`, source, target }; }),
    metadata: {},
  };
}
const linear = ({ template = {}, send = {} } = {}) => graph(
  [['trigger', 'trigger'], ['template', 'template_render', template], ['send', 'send_email', send]],
  ['trigger>template', 'template>send'],
);
const merge = () => graph(
  [['t', 'trigger'], ['b', 'branch'], ['A', 'template_render', { label: 'After-hours reply', appendAfterHoursSupportLink: true }], ['B', 'template_render'], ['s', 'send_email']],
  ['t>b', 'b>A', 'b>B', 'A>s', 'B>s'],
);
const data = (definition, id) => definition.nodes.find((node) => node.id === id).data;

describe('linkFlagState (what the switch shows)', () => {
  test('on when only the hidden Template copy is on (linear)', () => {
    expect(linkFlagState(linear({ template: { appendPublicStatusLink: true } }), 'send', 'appendPublicStatusLink')).toEqual({ state: 'on', templates: ['template'] });
  });
  test('on when only the Send step is on', () => {
    expect(effectiveLinkFlag(linear({ send: { appendFeedbackLink: true } }), 'send', 'appendFeedbackLink')).toBe(true);
  });
  test('off when both are off', () => {
    for (const key of LINK_FLAG_KEYS) expect(linkFlagState(linear(), 'send', key).state).toBe('off');
  });
  test('branch merge, A on / B off: "on for some paths", naming A', () => {
    expect(linkFlagState(merge(), 's', 'appendAfterHoursSupportLink')).toEqual({ state: 'mixed', templates: ['After-hours reply'] });
  });
  test('sequential A (on) → B (off) → send: off — B renders the mail that is sent', () => {
    const definition = graph(
      [['t', 'trigger'], ['A', 'template_render', { appendPublicStatusLink: true }], ['B', 'template_render'], ['s', 'send_email']],
      ['t>A', 'A>B', 'B>s'],
    );
    expect(linkFlagState(definition, 's', 'appendPublicStatusLink').state).toBe('off');
  });
  // Review round 2: worked out per path, the way the engine builds the mail.
  test('every branch\'s template has the link → "On", not "On for some paths"', () => {
    const definition = graph(
      [['t', 'trigger'], ['c', 'condition'], ['A', 'template_render', { appendPublicStatusLink: true }], ['B', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email']],
      ['t>c', 'c>A', 'c>B', 'A>s', 'B>s'],
    );
    expect(linkFlagState(definition, 's', 'appendPublicStatusLink').state).toBe('on');
  });
  test('an earlier send with the link on carries it to a later send', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render'], ['s0', 'send_email', { appendPublicStatusLink: true }], ['s1', 'send_email']],
      ['t>T', 'T>s0', 's0>s1'],
    );
    expect(linkFlagState(definition, 's1', 'appendPublicStatusLink').state).toBe('on');
  });
  test('template (on) → AI step → send: off (the AI step replaces the mail)', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['L', 'llm_generate'], ['s', 'send_email']],
      ['t>T', 'T>L', 'L>s'],
    );
    expect(linkFlagState(definition, 's', 'appendPublicStatusLink').state).toBe('off');
  });
  test('the send\'s own switch on, but an earlier mark stops it: on, flagged as suppressed', () => {
    const definition = graph(
      [['t', 'trigger'], ['T1', 'template_render'], ['s1', 'send_email', { appendPublicStatusLink: true }], ['T2', 'template_render'], ['s2', 'send_email', { appendPublicStatusLink: true }]],
      ['t>T1', 'T1>s1', 's1>T2', 'T2>s2'],
    );
    expect(linkFlagState(definition, 's2', 'appendPublicStatusLink')).toMatchObject({ state: 'on', suppressed: true });
    expect(linkFlagState(definition, 's1', 'appendPublicStatusLink').suppressed).toBeUndefined();
  });
  test('a Send step pinned to an AI step ignores the template copy', () => {
    const definition = linear({ template: { appendPublicStatusLink: true }, send: { contentFrom: 'ai' } });
    definition.nodes.push({ id: 'ai', type: 'llm_generate', data: {} });
    expect(sourceTemplatesForSend(definition, 'send')).toEqual([]);
    expect(effectiveLinkFlag(definition, 'send', 'appendPublicStatusLink')).toBe(false);
  });
});

describe('applyLinkFlag (what flipping the switch writes)', () => {
  test('switching off clears both copies', () => {
    const definition = linear({ template: { appendPublicStatusLink: true }, send: { appendPublicStatusLink: true } });
    applyLinkFlag(definition, 'send', 'appendPublicStatusLink', false);
    expect(data(definition, 'send').appendPublicStatusLink).toBe(false);
    expect(data(definition, 'template').appendPublicStatusLink).toBe(false);
    expect(effectiveLinkFlag(definition, 'send', 'appendPublicStatusLink')).toBe(false);
  });
  test('switching off a mixed switch clears every copy (explicit admin action)', () => {
    const definition = merge();
    applyLinkFlag(definition, 's', 'appendAfterHoursSupportLink', false);
    expect(data(definition, 'A').appendAfterHoursSupportLink).toBe(false);
    expect(linkFlagState(definition, 's', 'appendAfterHoursSupportLink').state).toBe('off');
  });
  test('switching a mixed switch on sets the send only (on for every path)', () => {
    const definition = merge();
    applyLinkFlag(definition, 's', 'appendAfterHoursSupportLink', true);
    expect(data(definition, 's').appendAfterHoursSupportLink).toBe(true);
    expect(data(definition, 'A').appendAfterHoursSupportLink).toBe(true);
    expect(data(definition, 'B').appendAfterHoursSupportLink).toBeUndefined();
    expect(linkFlagState(definition, 's', 'appendAfterHoursSupportLink').state).toBe('on');
  });
  test('switching on sets the Send step only (one copy, never two)', () => {
    const definition = linear();
    applyLinkFlag(definition, 'send', 'appendFeedbackLink', true);
    expect(data(definition, 'send').appendFeedbackLink).toBe(true);
    expect(data(definition, 'template').appendFeedbackLink).not.toBe(true);
  });
  test('another Send step that gets exactly the same mail keeps its link', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s1', 'send_email'], ['s2', 'send_email']],
      ['t>T', 'T>s1', 'T>s2'],
    );
    applyLinkFlag(definition, 's1', 'appendPublicStatusLink', false);
    expect(effectiveLinkFlag(definition, 's1', 'appendPublicStatusLink')).toBe(false);
    expect(effectiveLinkFlag(definition, 's2', 'appendPublicStatusLink')).toBe(true);
  });
  test('other switches are untouched', () => {
    const definition = linear({ template: { appendFeedbackLink: true }, send: { appendPublicStatusLink: true } });
    applyLinkFlag(definition, 'send', 'appendPublicStatusLink', false);
    expect(data(definition, 'template').appendFeedbackLink).toBe(true);
  });
});
