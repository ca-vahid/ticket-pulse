import { jest } from '@jest/globals';
import jsonLogic from 'json-logic-js';

/**
 * Hand over to another team (DS hand-over, Nov 2026): the workflow side.
 *  - `ticket.handed_over` is a registered trigger with a seeded, switched-off
 *    "Handed over to another team" requester notice that honours the team
 *    row's "tell the requester" switch.
 *  - The "resolved or closed" workflows never run for a handed-over ticket
 *    (no resolved mail, no feedback link) — at the event, so production's own
 *    workflows are covered without editing them.
 *  - `ticket.handedOverTo` is a condition field and on the template context.
 *  - A partner team's reply on a handed-over or closed ticket never fires
 *    "Requester replied" (the FreshService-sync road too).
 */

const prismaMock = {
  ticket: { findUnique: jest.fn() },
  teamForward: { findMany: jest.fn() },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
      { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const {
  NOTIFICATION_EVENT_TYPES, DEFAULT_WORKFLOW_SPECS, WORKFLOW_TEMPLATES, buildDefaultWorkflowDefinition, defaultWorkflowMetadataForSpec,
  validateWorkflowDefinition, HAND_OVER_NOTIFY_GUARD_ROW,
} = await import('../src/services/notificationWorkflowDefinition.js');
const { CONDITION_FIELDS, compileConditionGroup, registerWorkflowConditionOps } = await import('../src/services/notificationConditionModel.js');
const { handedOverSkip } = await import('../src/services/notificationWorkflowEngine.js');
const { buildEventContext, emitTicketEvent } = await import('../src/services/ticketLifecycleNotificationService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');

registerWorkflowConditionOps(jsonLogic);

beforeEach(() => {
  jest.clearAllMocks();
  teamForwardService.resetPartnerCache();
});

describe('the trigger and its seeded workflow', () => {
  test('registered, seeded switched off, offered in the gallery', () => {
    expect(NOTIFICATION_EVENT_TYPES).toContain('ticket.handed_over');
    const spec = DEFAULT_WORKFLOW_SPECS.find((s) => s.triggerType === 'ticket.handed_over');
    expect(spec).toEqual({ key: 'ticket_handed_over', triggerType: 'ticket.handed_over', scheduleMode: 'standard' });
    expect(defaultWorkflowMetadataForSpec(spec).name).toBe('Handed over to another team');
    expect(WORKFLOW_TEMPLATES.some((t) => t.triggerType === 'ticket.handed_over')).toBe(true);
  });

  test('tells the requester, with the team from the event — never a fixed address', () => {
    const def = buildDefaultWorkflowDefinition('ticket.handed_over');
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.handed_over' }).success).toBe(true);
    const resolver = def.nodes.find((n) => n.type === 'recipient_resolver');
    expect(resolver.data.to).toEqual(['requester']);
    expect(resolver.data.customEmails).toEqual([]);
    const template = def.nodes.find((n) => n.type === 'template_render').data;
    expect(template.subject).toBe('Your request {{ ticket.displayRef }} is now with {{ event.teamLabel }}');
    expect(template.text).toContain('{{ event.teamLabel }} will reply to you directly with their own reference number. You don\'t need to do anything.');
    expect(JSON.stringify(def)).not.toMatch(/@/);
    const send = def.nodes.find((n) => n.type === 'send_email').data;
    expect(send).toMatchObject({ includeFooter: true, appendFeedbackLink: false });
  });

  test('its Conditions step continues only when the team row says to tell the requester', () => {
    const def = buildDefaultWorkflowDefinition('ticket.handed_over');
    const step = def.nodes.find((n) => n.id === 'skip-noise');
    expect(step.data.conditionGroup.conditions).toEqual([{ ...HAND_OVER_NOTIFY_GUARD_ROW }]);
    const rule = compileConditionGroup(step.data.conditionGroup);
    expect(jsonLogic.apply(rule, { event: { extra: { notifyRequester: true } } })).toBe(true);
    expect(jsonLogic.apply(rule, { event: { extra: { notifyRequester: false } } })).toBe(false);
  });

  test('ticket.handedOverTo is a condition field: empty when not handed over', () => {
    expect(CONDITION_FIELDS['ticket.handedOverTo']).toMatchObject({ type: 'string', path: 'ticket.handedOverTo' });
    // "Resolved by (kind)" can name a hand-over close.
    expect(CONDITION_FIELDS['ticket.resolvedByKind'].options).toContain('handover');
    const rule = compileConditionGroup({ logic: 'all', conditions: [{ field: 'ticket.handedOverTo', operator: 'is_empty' }] });
    expect(jsonLogic.apply(rule, { ticket: { handedOverTo: '' } })).toBe(true);
    expect(jsonLogic.apply(rule, { ticket: { handedOverTo: 'Example Solutions Team' } })).toBe(false);
  });

  test('the template context carries handedOverTo', () => {
    const ctx = (handedOverTo) => buildEventContext({
      event: { type: 'ticket.resolved_closed' }, ticket: { id: 1, workspaceId: 1, status: 'Closed', handedOverTo }, previousAgent: null, source: 'x',
    });
    expect(ctx('Example Solutions Team').ticket.handedOverTo).toBe('Example Solutions Team');
    expect(ctx(null).ticket.handedOverTo).toBe('');
  });
});

describe('"resolved or closed" workflows skip a handed-over ticket', () => {
  const context = (type, handedOverTo) => ({ event: { type }, workspace: { id: 1 }, ticket: { id: 501, handedOverTo } });

  test('skipped for resolved_closed with handedOverTo; not for other events or tickets', () => {
    expect(handedOverSkip(context('ticket.resolved_closed', 'Example Solutions Team'))).toMatch(/Handed over to Example Solutions Team/);
    expect(handedOverSkip(context('ticket.resolved_closed', ''))).toBeNull();
    expect(handedOverSkip(context('ticket.status_changed', 'Example Solutions Team'))).toBeNull();
    expect(handedOverSkip(context('ticket.handed_over', 'Example Solutions Team'))).toBeNull();
    // A person running one workflow on purpose still can.
    expect(handedOverSkip(context('ticket.resolved_closed', 'Example Solutions Team'), { onlyWorkflowId: 9 })).toBeNull();
  });
});

describe('a partner team\'s reply never fires "Requester replied" on a ticket handed over to a team', () => {
  const ticket = (over = {}) => ({
    id: 880, workspaceId: 1, status: 'Closed', origin: 'freshservice', freshserviceTicketId: 246810n, handedOverTo: 'Example Solutions Team',
    workspace: { id: 1, name: 'IT' }, requester: { id: 5, name: 'Rita Requester', email: 'rita@example.com' }, tagLinks: [], ...over,
  });

  test('from the FreshService sync: skipped, reason partner_team', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(ticket());
    prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: 'helpdesk@solutions.example' }]);
    const res = await emitTicketEvent('ticket.reply_received', 880, {
      source: 'freshservice_sync', dedupeStamp: 'x1', extra: { fromEmail: 'Helpdesk@Solutions.example' },
    });
    expect(res).toMatchObject({ status: 'skipped', skippedReason: 'partner_team' });
  });

  test('a closed ticket never handed over: not silenced (the partner is a requester like anyone)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(ticket({ handedOverTo: null }));
    prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: 'helpdesk@solutions.example' }]);
    const res = await emitTicketEvent('ticket.reply_received', 880, {
      source: 'freshservice_sync', dedupeStamp: 'x2', extra: { fromEmail: 'helpdesk@solutions.example' },
    });
    expect(res?.skippedReason).not.toBe('partner_team');
    expect(prismaMock.teamForward.findMany).not.toHaveBeenCalled();
  });

  // DS hand-over relay (Dec 2026): a member writing from their own address.
  test('a team member\'s own address on a ticket handed over to their team: skipped too', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(ticket());
    prismaMock.teamForward.findMany.mockResolvedValue([{
      id: 3, label: 'Example Solutions Team', email: 'helpdesk@solutions.example', memberEmails: ['rafael.example@personal.example'],
    }]);
    const res = await emitTicketEvent('ticket.reply_received', 880, {
      source: 'freshservice_sync', dedupeStamp: 'x3', extra: { fromEmail: 'Rafael Example <Rafael.Example@personal.example>' },
    });
    expect(res).toMatchObject({ status: 'skipped', skippedReason: 'partner_team' });
  });

  test('…but not when that member is the ticket\'s own requester', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(ticket({ requester: { id: 6, name: 'Rafael Example', email: 'rafael.example@personal.example' } }));
    prismaMock.teamForward.findMany.mockResolvedValue([{
      id: 3, label: 'Example Solutions Team', email: 'helpdesk@solutions.example', memberEmails: ['rafael.example@personal.example'],
    }]);
    const res = await emitTicketEvent('ticket.reply_received', 880, {
      source: 'freshservice_sync', dedupeStamp: 'x4', extra: { fromEmail: 'rafael.example@personal.example' },
    });
    expect(res?.skippedReason).not.toBe('partner_team');
  });
});
