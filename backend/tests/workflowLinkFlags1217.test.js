import { jest } from '@jest/globals';

/**
 * QA 12-17 Q-A — Mail Workflows link switches in one place.
 *
 * The four requester link flags live on the Send step and on the Template
 * step; the engine adds a link when the template that renders the mail or the
 * send step has it on. The editor shows the switches only on the Send step.
 *
 * Review round 1: a save must never change what a requester receives. A
 * template's "on" is folded into the send (and the template copy cleared)
 * only where that is provably the same mail: every reader of the template is
 * an ungated send that pins it, or for which it is the only nearest template
 * and lies on every path. A template read by a propose_reply or a gated send
 * keeps its copy; only a duplicate on a send pinned to it is removed.
 */
let db;
const prismaProxy = new Proxy({}, { get: (_t, prop) => db[prop] });
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaProxy }));

const { saveDraft, createWorkflowVariant, changeWorkflowTrigger } = await import('../src/services/notificationWorkflowRepository.js');
const { buildDefaultWorkflowDefinition, NOTIFICATION_EVENT_TYPES } = await import('../src/services/notificationWorkflowDefinition.js');
const {
  LINK_FLAG_KEYS,
  hiddenLinkFlags,
  normalizeSendLinkFlags,
  sourceTemplatesForSend,
} = await import('../src/services/workflowLinkFlags.js');

const nodeOf = (definition, id) => definition.nodes.find((node) => node.id === id);
const flagsOf = (definition, id) => Object.fromEntries(LINK_FLAG_KEYS.map((k) => [k, nodeOf(definition, id).data?.[k] === true]));

function createdDefinition() {
  return buildDefaultWorkflowDefinition('ticket.created');
}

/** A small graph: nodes as [id, type, data], edges as 'a>b'. */
function graph(nodes, edges) {
  return {
    version: 1,
    nodes: nodes.map(([id, type, data = {}]) => ({ id, type, data })),
    edges: edges.map((e, i) => { const [source, target] = e.split('>'); return { id: `e${i}`, source, target }; }),
    metadata: {},
  };
}

describe('normalizeSendLinkFlags — folds only where the mail is the same', () => {
  test('a consistent default definition comes back unchanged (same object)', () => {
    for (const triggerType of NOTIFICATION_EVENT_TYPES) {
      let definition;
      try { definition = buildDefaultWorkflowDefinition(triggerType); } catch { continue; }
      const result = normalizeSendLinkFlags(definition);
      expect(result.changed).toBe(false);
      expect(result.definition).toBe(definition);
    }
  });

  test('linear trigger → template → send: a hidden "on" moves onto the send, the template copy is cleared', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendFeedbackLink = false;
    nodeOf(definition, 'template').data.appendFeedbackLink = true;
    const { definition: next, changed } = normalizeSendLinkFlags(definition);
    expect(changed).toBe(true);
    expect(nodeOf(next, 'send').data.appendFeedbackLink).toBe(true);
    expect(nodeOf(next, 'template').data.appendFeedbackLink).toBe(false);
    // the input is not mutated
    expect(nodeOf(definition, 'template').data.appendFeedbackLink).toBe(true);
  });

  test('linear, on at both: the template copy is cleared (one switch)', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendPublicStatusLink = true;
    nodeOf(definition, 'template').data.appendPublicStatusLink = true;
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(nodeOf(next, 'send').data.appendPublicStatusLink).toBe(true);
    for (const key of LINK_FLAG_KEYS) expect(nodeOf(next, 'template').data[key]).toBe(false);
  });

  test('branch merge: A (on) / B (off) → one shared send — left as it is (B mails must not gain the link)', () => {
    const definition = graph(
      [['t', 'trigger'], ['b', 'branch'], ['A', 'template_render', { appendAfterHoursSupportLink: true }], ['B', 'template_render'], ['s', 'send_email']],
      ['t>b', 'b>A', 'b>B', 'A>s', 'B>s'],
    );
    const result = normalizeSendLinkFlags(definition);
    expect(result.changed).toBe(false);
    expect(result.definition).toBe(definition);
  });

  test('a branch that reaches the send without passing the template — left as it is', () => {
    const definition = graph(
      [['t', 'trigger'], ['b', 'branch'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email']],
      ['t>b', 'b>T', 'T>s', 'b>s'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('a send pinned to the template (contentFrom) folds even after a merge', () => {
    const definition = graph(
      [['t', 'trigger'], ['b', 'branch'], ['A', 'template_render', { appendPublicStatusLink: true }], ['B', 'template_render'], ['s', 'send_email', { contentFrom: 'A' }]],
      ['t>b', 'b>A', 'b>B', 'A>s', 'B>s'],
    );
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(flagsOf(next, 's').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 'A').appendPublicStatusLink).toBe(false);
  });

  test('a template that a propose_reply reads (pinned) keeps its copy; the plain send is untouched', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email'], ['p', 'propose_reply', { contentFrom: 'T' }]],
      ['t>T', 'T>s', 'T>p'],
    );
    const result = normalizeSendLinkFlags(definition);
    expect(result.changed).toBe(false);
  });

  test('a template that an automatic propose_reply reads keeps its copy', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email'], ['p', 'propose_reply']],
      ['t>T', 'T>s', 's>p'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('a template read by a staged reply AND a send pinned to it: the copy stays, the pinned duplicate goes', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendFeedbackLink: true }], ['s', 'send_email', { contentFrom: 'T', appendFeedbackLink: true }], ['p', 'propose_reply', { contentFrom: 'T' }]],
      ['t>T', 'T>s', 'T>p'],
    );
    const { definition: next, changed } = normalizeSendLinkFlags(definition);
    expect(changed).toBe(true);
    expect(flagsOf(next, 'T').appendFeedbackLink).toBe(true);
    expect(flagsOf(next, 's').appendFeedbackLink).toBe(false);
  });

  test.each([
    ['a confidence bar', { minLlmConfidence: 'high' }],
    ['an always-human list', { alwaysHumanRecipients: ['@example.com'] }],
  ])('a gated send (%s) stages the un-finalized mail: the template copy stays', (_label, gate) => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendRaiseUrgencyLink: true }], ['s', 'send_email', gate]],
      ['t>T', 'T>s'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('a template with only a propose_reply after it is left alone', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['p', 'propose_reply']],
      ['t>T', 'T>p'],
    );
    const result = normalizeSendLinkFlags(definition);
    expect(result.changed).toBe(false);
    expect(result.definition).toBe(definition);
  });

  test('a send pinned to an AI step does not pull a template it does not send', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendFeedbackLink: true }], ['ai', 'llm_generate'], ['s', 'send_email', { contentFrom: 'ai' }]],
      ['t>T', 'T>ai', 'ai>s'],
    );
    expect(sourceTemplatesForSend(definition, 's')).toEqual([]);
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('sequential templates A (on) → B → send: only the nearest template (B) counts, A is left alone', () => {
    const definition = graph(
      [['t', 'trigger'], ['A', 'template_render', { appendPublicStatusLink: true }], ['B', 'template_render'], ['s', 'send_email']],
      ['t>A', 'A>B', 'B>s'],
    );
    expect(sourceTemplatesForSend(definition, 's').map((n) => n.id)).toEqual(['B']);
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  // Review round 2: only pass-through steps between the template and the send.
  test('template → AI step (promotes, keeps the mark) → send: left as it is (the send would gain the link)', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['L', 'llm_generate', { outputMode: 'draft_email' }], ['s', 'send_email']],
      ['t>T', 'T>L', 'L>s'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
    expect(hiddenLinkFlags(definition)[0].onSave).toBe('keep');
  });

  test('fan-out from the trigger (T1 → s1, T2 → s2): left as it is (s1 can read T2\'s mail with T1\'s mark)', () => {
    const definition = graph(
      [['t', 'trigger'], ['T1', 'template_render', { appendPublicStatusLink: true }], ['T2', 'template_render'], ['s1', 'send_email'], ['s2', 'send_email']],
      ['t>T1', 't>T2', 'T1>s1', 'T2>s2'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('a send that merges into an Auto-help answer: left as it is', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email', { autoHelpMerge: { enabled: true } }]],
      ['t>T', 'T>s'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('pass-through steps between (condition, recipients, delay, note) still fold', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['c', 'condition'], ['r', 'recipient_resolver'], ['d', 'delay'], ['n', 'add_note'], ['s', 'send_email']],
      ['t>T', 'T>c', 'c>r', 'r>d', 'd>n', 'n>s'],
    );
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(flagsOf(next, 's').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 'T').appendPublicStatusLink).toBe(false);
  });

  test('an unknown step type between them means keep', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['x', 'run_workflow'], ['s', 'send_email']],
      ['t>T', 'T>x', 'x>s'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('clearing the template\'s mark would wake a later step with the link on: left as it is', () => {
    // T (on) → T2 → s pinned to T; T2 → s2 (on). Today T's mark keeps s2 from adding the link.
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['T2', 'template_render'],
        ['s', 'send_email', { contentFrom: 'T' }], ['s2', 'send_email', { appendPublicStatusLink: true }]],
      ['t>T', 'T>T2', 'T2>s', 'T2>s2'],
    );
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });

  test('a pinned duplicate stays when dropping its mark would wake a later step', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendFeedbackLink: true }], ['s', 'send_email', { contentFrom: 'T', appendFeedbackLink: true }],
        ['p', 'propose_reply', { contentFrom: 'T' }], ['T3', 'template_render', { appendFeedbackLink: true }], ['s3', 'send_email']],
      ['t>T', 'T>s', 'T>p', 's>T3', 'T3>s3'],
    );
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(flagsOf(next, 's').appendFeedbackLink).toBe(true);
  });

  test('condition → two sends after one template: both get the link (they read the same mail)', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['c', 'condition'], ['s1', 'send_email'], ['s2', 'send_email']],
      ['t>T', 'T>c', 'c>s1', 'c>s2'],
    );
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(flagsOf(next, 's1').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 's2').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 'T').appendPublicStatusLink).toBe(false);
  });

  test('two plain sends after one dominating template both get the link', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s1', 'send_email'], ['s2', 'send_email']],
      ['t>T', 'T>s1', 'T>s2'],
    );
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(flagsOf(next, 's1').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 's2').appendPublicStatusLink).toBe(true);
    expect(flagsOf(next, 'T').appendPublicStatusLink).toBe(false);
  });
});

describe('hiddenLinkFlags (scan)', () => {
  test('a linear hit: no multi-parent sends, no staged readers, a save folds it', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendPublicStatusLink = false;
    nodeOf(definition, 'template').data.appendPublicStatusLink = true;
    expect(hiddenLinkFlags(definition)).toEqual([expect.objectContaining({
      templateNodeId: 'template', sendNodeIds: ['send'], keys: ['appendPublicStatusLink'],
      multiParentSendIds: [], stagedReaderIds: [], onSave: 'fold',
    })]);
  });

  test('a merge hit names the multi-parent send and says a save keeps it', () => {
    const definition = graph(
      [['t', 'trigger'], ['b', 'branch'], ['A', 'template_render', { label: 'After hours', appendAfterHoursSupportLink: true }], ['B', 'template_render'], ['s', 'send_email']],
      ['t>b', 'b>A', 'b>B', 'A>s', 'B>s'],
    );
    expect(hiddenLinkFlags(definition)).toEqual([expect.objectContaining({
      templateNodeId: 'A', templateLabel: 'After hours', multiParentSendIds: ['s'], onSave: 'keep',
    })]);
  });

  test('a staged reader is named', () => {
    const definition = graph(
      [['t', 'trigger'], ['T', 'template_render', { appendPublicStatusLink: true }], ['s', 'send_email'], ['p', 'propose_reply', { contentFrom: 'T' }]],
      ['t>T', 'T>s', 'T>p'],
    );
    expect(hiddenLinkFlags(definition)[0]).toMatchObject({ stagedReaderIds: ['p'], onSave: 'keep' });
  });

  test('nothing hidden in a default definition', () => {
    expect(hiddenLinkFlags(createdDefinition())).toEqual([]);
  });
});

describe('scan-hidden-link-flags script', () => {
  test('lists per workspace the workflow, the hidden link and what a save would do; reads definitions only', async () => {
    const { scanHiddenLinkFlags } = await import('../scripts/scan-hidden-link-flags.mjs');
    const hidden = createdDefinition();
    nodeOf(hidden, 'send').data.appendPublicStatusLink = false;
    nodeOf(hidden, 'template').data.appendPublicStatusLink = true;
    const findMany = jest.fn(async () => [
      { id: 11, workspaceId: 2, name: 'Ticket received', isEnabled: true, archivedAt: null, draftDefinition: hidden, publishedDefinition: hidden },
      { id: 12, workspaceId: 2, name: 'Resolved', isEnabled: true, archivedAt: null, draftDefinition: createdDefinition(), publishedDefinition: null },
    ]);
    const prisma = {
      workspace: { findMany: jest.fn(async () => [{ id: 2, name: 'Example Ops' }]) },
      notificationWorkflow: { findMany },
    };
    const lines = [];
    const found = await scanHiddenLinkFlags({ prisma, log: (line) => lines.push(line) });
    expect(found).toEqual([expect.objectContaining({ workspaceId: 2, workflowId: 11, name: 'Ticket received', publishedLinks: 'Check status', draftLinks: 'Check status' })]);
    const text = lines.join('\n');
    expect(text).toContain('#11 Ticket received [live] — hidden-on published: Check status');
    expect(text).toContain('every send has one parent · no staged readers · a save moves it onto the send step (same mail)');
    expect(Object.keys(findMany.mock.calls[0][0].select)).not.toContain('tickets');
  });
});

describe('repository writes normalise the same way', () => {
  const hiddenDraft = () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendRaiseUrgencyLink = false;
    nodeOf(definition, 'template').data.appendRaiseUrgencyLink = true;
    return definition;
  };
  const baseRow = { id: 7, workspaceId: 1, name: 'Ticket received', triggerType: 'ticket.created', archivedAt: null, isDefaultVariant: false, isEnabled: false, publishedVersion: 0 };

  test('saveDraft stores the folded draft and never writes publishedDefinition', async () => {
    const update = jest.fn(async ({ data }) => ({ id: 7, ...data }));
    db = { notificationWorkflow: { findFirst: jest.fn(async () => baseRow), update } };
    await saveDraft(1, 7, { definition: hiddenDraft() }, { email: 'alex.rivera@example.com' });
    const stored = update.mock.calls[0][0].data.draftDefinition;
    expect(nodeOf(stored, 'send').data.appendRaiseUrgencyLink).toBe(true);
    expect(nodeOf(stored, 'template').data.appendRaiseUrgencyLink).toBe(false);
    expect(update.mock.calls[0][0].data).not.toHaveProperty('publishedDefinition');
  });

  test('createWorkflowVariant normalises the copied draft', async () => {
    const create = jest.fn(async ({ data }) => ({ id: 8, ...data }));
    db = {
      notificationWorkflow: {
        findFirst: jest.fn(async ({ where }) => (where.key ? null : { ...baseRow, draftDefinition: hiddenDraft() })),
        create,
      },
    };
    await createWorkflowVariant(1, { sourceWorkflowId: 7 }, { email: 'alex.rivera@example.com' });
    const stored = create.mock.calls[0][0].data.draftDefinition;
    expect(nodeOf(stored, 'send').data.appendRaiseUrgencyLink).toBe(true);
    expect(nodeOf(stored, 'template').data.appendRaiseUrgencyLink).toBe(false);
  });

  test('changeWorkflowTrigger normalises the retargeted draft', async () => {
    const update = jest.fn(async ({ data }) => ({ id: 7, ...data }));
    db = { notificationWorkflow: { findFirst: jest.fn(async () => ({ ...baseRow, draftDefinition: hiddenDraft() })), update } };
    await changeWorkflowTrigger(1, 7, 'ticket.assigned', { email: 'alex.rivera@example.com' });
    const stored = update.mock.calls[0][0].data.draftDefinition;
    expect(nodeOf(stored, 'send').data.appendRaiseUrgencyLink).toBe(true);
    expect(nodeOf(stored, 'template').data.appendRaiseUrgencyLink).toBe(false);
  });
});
