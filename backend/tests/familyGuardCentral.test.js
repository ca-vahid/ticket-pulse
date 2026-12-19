import { jest } from '@jest/globals';

/**
 * QA 12-18 #4, review round 1 — the family guard sits in assignTicket and
 * updateFsTicket for every writer:
 *  - Ticket Pulse itself (a workflow assign step, the AI, an automation macro) → skipped, said so;
 *  - an API key, a person without the confirm (macros, hand-over, Teams, review) → a plain 409;
 *  - the Comings & Goings engine and the urgent undo → an explicit bypass;
 *  - bulk-by-query → the parents are left with their owner and counted.
 * Plus the server-side trust on hand-back codes (QA 12-18 #5).
 */
const OWNER = 501;
const prismaMock = {
  ticket: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), update: jest.fn() },
  ticketTagLink: { findMany: jest.fn().mockResolvedValue([]) },
  technician: { findFirst: jest.fn(), findUnique: jest.fn() },
  hrLifecycleFamily: { findFirst: jest.fn(), findMany: jest.fn() },
  hrLifecycleSettings: { findUnique: jest.fn() },
  appSettings: { findUnique: jest.fn() },
  technicianCompetency: { findFirst: jest.fn() },
  ticketAssignmentEpisode: { updateMany: jest.fn() },
};
const activityMock = { create: jest.fn().mockResolvedValue({}) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ sseManager: { broadcast: jest.fn() } }));

const { default: ticketService } = await import('../src/services/ticketService.js');
const { applyWorkflowAssignment, FAMILY_PARENT_LEFT } = await import('../src/services/notificationWorkflowActionNodes.js');
const guard = await import('../src/services/familyParentGuard.js');
const { HR_LIFECYCLE_ACTOR } = await import('../src/services/hrLifecycleService.js');
const { default: handBackSettings, applyPolicyToHandBack } = await import('../src/services/handBackReasonSettingsService.js');

const PARENT = { id: 101, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 90101, status: 'Open', assignedTechId: OWNER, assignedTech: { id: OWNER, name: 'Rowan Tate' } };
const PLAIN = { id: 102, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 90102, status: 'Open', assignedTechId: 7, assignedTech: { id: 7, name: 'Pat Example' } };

beforeEach(() => {
  jest.clearAllMocks();
  guard._resetFamilyMemo();
  handBackSettings._reset();
  prismaMock.ticket.findFirst.mockImplementation(async ({ where }) => [PARENT, PLAIN].find((t) => t.id === where.id) || null);
  prismaMock.technician.findFirst.mockResolvedValue({ id: 8, name: 'Kai Morgan', freshserviceId: null, origin: 'ticketpulse' });
  prismaMock.technician.findUnique.mockResolvedValue({ name: 'Rowan Tate' });
  prismaMock.hrLifecycleFamily.findFirst.mockImplementation(async ({ where }) => (where.parentTicketId === PARENT.id
    ? { id: 3, kind: 'onboarding', personName: 'Avery Quinn', workspaceId: 1 } : null));
  prismaMock.hrLifecycleFamily.findMany.mockImplementation(async ({ where }) => (where.parentTicketId.in.includes(PARENT.id)
    ? [{ id: 3, kind: 'onboarding', personName: 'Avery Quinn', parentTicketId: PARENT.id }] : []));
  prismaMock.hrLifecycleSettings.findUnique.mockResolvedValue({ parentAssigneeTechId: OWNER });
  prismaMock.appSettings.findUnique.mockResolvedValue(null);
  prismaMock.technicianCompetency.findFirst.mockResolvedValue({ id: 1 });
});

describe('Ticket Pulse itself is skipped', () => {
  test('a workflow assign step leaves the parent with its owner and says so', async () => {
    const out = await applyWorkflowAssignment(PARENT, 8);
    expect(out).toEqual({ via: 'ticketpulse', skipped: true, reason: FAMILY_PARENT_LEFT });
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(prismaMock.ticketAssignmentEpisode.updateMany).not.toHaveBeenCalled();
  });

  test('the AI, a rule, an automation macro: skipped, nothing written', async () => {
    for (const actor of [{ name: 'AI', role: 'ai' }, { name: 'Ticket Pulse (urgent response)', role: 'automation', actorKind: 'system' }, { name: 'Workflow: Route VIPs', role: 'workflow' }]) {
      const res = await ticketService.assignTicket(PARENT.id, 1, 8, actor);
      expect(res).toMatchObject({ changed: false, skipped: 'family_parent' });
    }
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });
});

describe('anyone else is refused with a plain 409', () => {
  test('API v1 (an API key): 409 with a clear sentence, nothing written', async () => {
    const err = await ticketService.assignTicket(PARENT.id, 1, 8, { email: 'apikey:tpk_ab12', name: 'Integration', role: 'api' }).catch((e) => e);
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('family_parent_locked');
    expect(err.message).toBe('This is a family ticket: open it to reassign. The Onboarding family ticket for Avery Quinn stays with Rowan Tate.');
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('a person without the confirm (a macro, a hand-over, Teams "Take"): the same 409; clearing it too', async () => {
    const person = { email: 'coordinator@example.com', name: 'Casey Lee', role: 'admin', technicianId: 9 };
    await expect(ticketService.assignTicket(PARENT.id, 1, 8, person)).rejects.toMatchObject({ statusCode: 409, code: 'family_parent_locked' });
    await expect(ticketService.assignTicket(PARENT.id, 1, null, person, { handOver: { teamLabel: 'Example Team' } })).rejects.toMatchObject({ code: 'family_parent_locked' });
  });

  test('an ordinary ticket, or a move to the owner, is never asked', async () => {
    expect(await guard.familyMoveVerdict({ ticketId: PLAIN.id, workspaceId: 1, toTechId: 8, actor: { role: 'api' } })).toBeNull();
    expect(await guard.familyMoveVerdict({ ticketId: PARENT.id, workspaceId: 1, toTechId: OWNER, actor: { role: 'api' } })).toBeNull();
  });
});

describe('explicit bypass', () => {
  test('the Comings & Goings engine and a confirmed override pass the guard', async () => {
    // Past the guard, the write goes on (and stops at the next unmocked read here): what matters is that no 409 came.
    const bypassed = await ticketService.assignTicket(PARENT.id, 1, 8, HR_LIFECYCLE_ACTOR, { familyOwnerBypass: true }).catch((e) => e);
    expect(bypassed?.code).not.toBe('family_parent_locked');
    expect(bypassed?.skipped).not.toBe('family_parent');
    const confirmed = await ticketService.assignTicket(PARENT.id, 1, 8, { email: 'coordinator@example.com', name: 'Casey Lee', role: 'admin' }, { familyParentOverride: { familyId: 3 } }).catch((e) => e);
    expect(confirmed?.code).not.toBe('family_parent_locked');
  });
});

describe('bulk by query', () => {
  test('a bulk assign skips the family parent and reports it', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([PARENT, PLAIN]);
    const assign = jest.spyOn(ticketService, 'assignTicket').mockResolvedValue({});
    const result = await ticketService.bulkByQuery(1, { query: {}, action: { type: 'assign', value: 8 }, expectedTotal: 2 }, { email: 'coordinator@example.com' });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign.mock.calls[0][0]).toBe(PLAIN.id);
    expect(result).toMatchObject({ applied: 1, familyKept: 1, familyKeptMessage: '1 family ticket left with its owner' });
    assign.mockRestore();
  });

  test('a bulk assign TO the owner goes through for the parent too', async () => {
    prismaMock.ticket.findMany.mockResolvedValue([PARENT, PLAIN]);
    const assign = jest.spyOn(ticketService, 'assignTicket').mockResolvedValue({});
    const result = await ticketService.bulkByQuery(1, { query: {}, action: { type: 'assign', value: OWNER }, expectedTotal: 2 }, { email: 'coordinator@example.com' });
    expect(assign).toHaveBeenCalledTimes(2);
    expect(result.familyKept).toBe(0);
    assign.mockRestore();
  });
});

describe('hand-back codes the server trusts (QA 12-18 #5)', () => {
  test('not_asked stands only in "Don\'t ask"; anywhere else it is a Skip', () => {
    expect(applyPolicyToHandBack({ code: 'not_asked', note: null }, { mode: 'ask', showAdvancedTeam: true })).toEqual({ code: 'skipped', note: null });
    expect(applyPolicyToHandBack({ code: 'not_asked', note: null }, { mode: 'off', showAdvancedTeam: true })).toEqual({ code: 'not_asked', note: null });
  });

  test('Escalate is refused where it is switched off', async () => {
    expect(() => applyPolicyToHandBack({ code: 'escalate', note: null }, { mode: 'ask', showAdvancedTeam: false })).toThrow(/switched off/);
    prismaMock.appSettings.findUnique.mockResolvedValue({ key: 'handback_reason_ws1', value: JSON.stringify({ mode: 'ask', skipTechIds: [], showAdvancedTeam: false }) });
    await expect(handBackSettings.enforce(1, { code: 'escalate', note: null })).rejects.toThrow(/switched off/);
    // ...and through the real write path, before anything changes.
    await expect(ticketService.assignTicket(PLAIN.id, 1, null, { email: 'pat@example.com', name: 'Pat Example', role: 'agent', technicianId: 7 }, { handBack: { code: 'escalate' } }))
      .rejects.toThrow(/switched off/);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  test('a client sending not_asked in an asking workspace gets it recorded as skipped', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ key: 'handback_reason_ws1', value: JSON.stringify({ mode: 'ask', skipTechIds: [], showAdvancedTeam: true }) });
    expect(await handBackSettings.enforce(1, { code: 'not_asked', note: null })).toEqual({ code: 'skipped', note: null });
  });
});
