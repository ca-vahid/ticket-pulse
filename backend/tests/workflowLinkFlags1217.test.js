import { jest } from '@jest/globals';

/**
 * QA 12-17 Q-A — Mail Workflows link switches in one place.
 *
 * The four requester link flags live on the Send step and on the Template
 * step; the engine adds a link when either is on. The editor shows them only
 * on the Send step, so saveDraft now folds a hidden Template "on" into the
 * Send step (a save never drops a link the editor shows as on) and clears the
 * Template copy. Definitions whose Template copies are off — every built-in
 * one — are left untouched, so the engine sees exactly what it saw before.
 */
let db;
const prismaProxy = new Proxy({}, { get: (_t, prop) => db[prop] });
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaProxy }));

const { saveDraft } = await import('../src/services/notificationWorkflowRepository.js');
const { buildDefaultWorkflowDefinition, NOTIFICATION_EVENT_TYPES } = await import('../src/services/notificationWorkflowDefinition.js');
const {
  LINK_FLAG_KEYS,
  hiddenLinkFlags,
  normalizeSendLinkFlags,
  sourceTemplatesForSend,
} = await import('../src/services/workflowLinkFlags.js');

const nodeOf = (definition, id) => definition.nodes.find((node) => node.id === id);

function createdDefinition() {
  return buildDefaultWorkflowDefinition('ticket.created');
}

describe('normalizeSendLinkFlags', () => {
  test('a consistent default definition comes back unchanged (same object)', () => {
    for (const triggerType of NOTIFICATION_EVENT_TYPES) {
      let definition;
      try { definition = buildDefaultWorkflowDefinition(triggerType); } catch { continue; }
      const result = normalizeSendLinkFlags(definition);
      expect(result.changed).toBe(false);
      expect(result.definition).toBe(definition);
    }
  });

  test('a hidden template "on" is folded into the Send step, then the template copy is cleared', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendFeedbackLink = false;
    nodeOf(definition, 'template').data.appendFeedbackLink = true;
    const { definition: next, changed } = normalizeSendLinkFlags(definition);
    expect(changed).toBe(true);
    expect(nodeOf(next, 'send').data.appendFeedbackLink).toBe(true);
    expect(nodeOf(next, 'template').data.appendFeedbackLink).toBe(false);
    // the input is not mutated
    expect(nodeOf(definition, 'send').data.appendFeedbackLink).toBe(false);
    expect(nodeOf(definition, 'template').data.appendFeedbackLink).toBe(true);
  });

  test('on at both: the Send step keeps it, the template copy is cleared (no double link on a pinned source)', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendPublicStatusLink = true;
    nodeOf(definition, 'template').data.appendPublicStatusLink = true;
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(nodeOf(next, 'send').data.appendPublicStatusLink).toBe(true);
    for (const key of LINK_FLAG_KEYS) expect(nodeOf(next, 'template').data[key]).toBe(false);
  });

  test('switched off at both: stays off', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendPublicStatusLink = false;
    nodeOf(definition, 'template').data.appendPublicStatusLink = false;
    const { definition: next } = normalizeSendLinkFlags(definition);
    expect(nodeOf(next, 'send').data.appendPublicStatusLink).toBe(false);
    expect(nodeOf(next, 'template').data.appendPublicStatusLink).toBe(false);
  });

  test('a template with no Send step after it (e.g. a staged reply) is left alone', () => {
    const definition = {
      version: 1,
      nodes: [
        { id: 'trigger', type: 'trigger', data: {} },
        { id: 'tpl', type: 'template_render', data: { appendPublicStatusLink: true } },
        { id: 'stage', type: 'stage_proposed_reply', data: {} },
      ],
      edges: [{ id: 'a', source: 'trigger', target: 'tpl' }, { id: 'b', source: 'tpl', target: 'stage' }],
    };
    const result = normalizeSendLinkFlags(definition);
    expect(result.changed).toBe(false);
    expect(result.definition).toBe(definition);
  });

  test('a Send step pinned to an AI step does not pull a template it does not send', () => {
    const definition = {
      version: 1,
      nodes: [
        { id: 'trigger', type: 'trigger', data: {} },
        { id: 'tpl', type: 'template_render', data: { appendFeedbackLink: true } },
        { id: 'ai', type: 'llm_generate', data: {} },
        { id: 'send', type: 'send_email', data: { contentFrom: 'ai', appendFeedbackLink: false } },
      ],
      edges: [
        { id: 'a', source: 'trigger', target: 'tpl' },
        { id: 'b', source: 'tpl', target: 'ai' },
        { id: 'c', source: 'ai', target: 'send' },
      ],
    };
    expect(sourceTemplatesForSend(definition, 'send')).toEqual([]);
    expect(normalizeSendLinkFlags(definition).changed).toBe(false);
  });
});

describe('hiddenLinkFlags (scan)', () => {
  test('names the template-only flags', () => {
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendPublicStatusLink = false;
    nodeOf(definition, 'template').data.appendPublicStatusLink = true;
    expect(hiddenLinkFlags(definition)).toEqual([
      { templateNodeId: 'template', sendNodeIds: ['send'], keys: ['appendPublicStatusLink'] },
    ]);
  });

  test('nothing hidden in a default definition', () => {
    expect(hiddenLinkFlags(createdDefinition())).toEqual([]);
  });
});

describe('scan-hidden-link-flags script', () => {
  test('lists per workspace the workflow id, name and which link is hidden-on; reads definitions only', async () => {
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
    expect(lines.join('\n')).toContain('#11 Ticket received [live] — hidden-on published: Check status');
    expect(Object.keys(findMany.mock.calls[0][0].select)).not.toContain('tickets');
  });
});

describe('saveDraft normalises the template copy', () => {
  test('the stored draft keeps every link the editor showed as on, owned by the Send step', async () => {
    const update = jest.fn(async ({ data }) => ({ id: 7, ...data }));
    db = {
      notificationWorkflow: {
        findFirst: jest.fn(async () => ({ id: 7, workspaceId: 1, name: 'Ticket received', triggerType: 'ticket.created', archivedAt: null })),
        update,
      },
    };
    const definition = createdDefinition();
    nodeOf(definition, 'send').data.appendRaiseUrgencyLink = false;
    nodeOf(definition, 'template').data.appendRaiseUrgencyLink = true;
    nodeOf(definition, 'send').data.appendFeedbackLink = false;
    nodeOf(definition, 'template').data.appendFeedbackLink = false;

    await saveDraft(1, 7, { definition }, { email: 'alex.rivera@example.com' });
    const stored = update.mock.calls[0][0].data.draftDefinition;
    for (const key of LINK_FLAG_KEYS) expect(nodeOf(stored, 'template').data[key]).toBe(false);
    expect(nodeOf(stored, 'send').data.appendRaiseUrgencyLink).toBe(true);
    expect(nodeOf(stored, 'send').data.appendFeedbackLink).toBe(false);
    expect(nodeOf(stored, 'send').data.appendPublicStatusLink).toBe(true);
    expect(hiddenLinkFlags(stored)).toEqual([]);
    // publishedDefinition is never written by saveDraft
    expect(update.mock.calls[0][0].data).not.toHaveProperty('publishedDefinition');
  });
});
