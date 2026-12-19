import { jest } from '@jest/globals';

/**
 * QA 12-18 #4, review round 2 — Assignment Review respects family parents:
 *  - a correction (Reassign from the run) asks first: 409 family_parent_owner
 *    before any correction row, FreshService call or local write; confirmed, it goes on;
 *  - the give-back after a return from another team reports a family parent
 *    as kept with its owner, never as "assigned".
 */
const OWNER = 501;
const prismaMock = {
  technician: { findFirst: jest.fn(), findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findUnique: jest.fn() },
  hrLifecycleFamily: { findFirst: jest.fn() },
  hrLifecycleSettings: { findUnique: jest.fn() },
  assignmentCorrection: { create: jest.fn(), update: jest.fn().mockResolvedValue({}) },
  ticketAssignmentEpisode: { findFirst: jest.fn().mockResolvedValue(null) },
  workspace: { findUnique: jest.fn() },
  $transaction: jest.fn(),
};
const repoMock = { getPipelineRun: jest.fn(), appendFeedback: jest.fn() };
const fsClient = { getTicket: jest.fn(), assignTicket: jest.fn(), addPrivateNote: jest.fn(), getGroup: jest.fn(), updateTicketGroup: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: repoMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: { getFreshServiceConfigForWorkspace: jest.fn(async () => ({ domain: 'example.freshservice.com', apiKey: 'test' })) },
}));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ fsGate: jest.fn(async () => true) }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn(() => fsClient) }));

const { default: corrections } = await import('../src/services/assignmentCorrectionService.js');
const { _resetFamilyMemo } = await import('../src/services/familyParentGuard.js');
const { giveBackResult } = await import('../src/services/handBackService.js');

const RUN = {
  id: 77, workspaceId: 1, ticketId: 101, status: 'completed', decision: 'auto_assigned', assignedTechId: OWNER, syncStatus: 'synced',
  recommendation: { recommendations: [] },
  ticket: { id: 101, status: 'Open', assignedTechId: OWNER, freshserviceTicketId: 90101, subject: 'Onboarding: Avery Quinn' },
};
const INPUT = { assignedTechId: 8, selectionSource: 'manual', reason: 'Kai covers the new office this month.' };

beforeEach(() => {
  jest.clearAllMocks();
  _resetFamilyMemo();
  repoMock.getPipelineRun.mockResolvedValue(RUN);
  repoMock.appendFeedback.mockResolvedValue(true);
  prismaMock.technician.findFirst.mockResolvedValue({ id: 8, name: 'Kai Morgan', email: 'kai@example.com', freshserviceId: 7008n });
  prismaMock.technician.findUnique.mockResolvedValue({ id: OWNER, name: 'Rowan Tate', email: 'rowan@example.com' });
  prismaMock.ticket.findFirst.mockResolvedValue({ assignedTechId: OWNER });
  prismaMock.ticket.findUnique.mockResolvedValue({ mirrorState: 'mirrored' });
  prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue({ id: 3, kind: 'onboarding', personName: 'Avery Quinn', workspaceId: 1 });
  prismaMock.hrLifecycleSettings.findUnique.mockResolvedValue({ parentAssigneeTechId: OWNER });
  prismaMock.assignmentCorrection.create.mockImplementation(async ({ data }) => ({ id: 900, ...data }));
  prismaMock.assignmentCorrection.update.mockResolvedValue({});
  prismaMock.ticketAssignmentEpisode.findFirst.mockResolvedValue(null);
});

describe('Assignment Review correction on a family parent', () => {
  test('asks first: 409 family_parent_owner, nothing recorded, nothing sent', async () => {
    const out = await corrections.reassignRun(77, 1, INPUT, 'reviewer@example.com');
    expect(out).toEqual({
      success: false, status: 409, code: 'family_parent_owner',
      message: 'This is the Onboarding family ticket for Avery Quinn. Family tickets stay with Rowan Tate. Assign anyway?',
    });
    expect(prismaMock.assignmentCorrection.create).not.toHaveBeenCalled();
    expect(fsClient.getTicket).not.toHaveBeenCalled();
    expect(fsClient.assignTicket).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  test('confirmed: the correction is recorded with the override and goes on to FreshService', async () => {
    fsClient.getTicket.mockResolvedValue({ status: 2, group_id: null });
    prismaMock.$transaction.mockImplementation(async (fn) => fn({
      ticket: { update: jest.fn() },
      assignmentCorrection: { update: jest.fn(async () => ({ id: 900 })) },
    }));
    prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
    prismaMock.ticket.findFirst.mockResolvedValue({ assignedTechId: OWNER });
    const out = await corrections.reassignRun(77, 1, { ...INPUT, confirmFamilyParent: true }, 'reviewer@example.com');
    expect(prismaMock.assignmentCorrection.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ freshservicePayload: expect.objectContaining({ familyParentOverride: expect.objectContaining({ familyId: 3, ownerTechId: OWNER, confirmedBy: 'reviewer@example.com' }) }) }),
    }));
    expect(fsClient.assignTicket).toHaveBeenCalledWith(90101, 7008);
    expect(out).toMatchObject({ success: true });
  });

  test('to the owner, or an ordinary ticket: no question', async () => {
    prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue(null);
    fsClient.getTicket.mockResolvedValue({ status: 2, group_id: null });
    prismaMock.$transaction.mockImplementation(async (fn) => fn({
      ticket: { update: jest.fn() },
      assignmentCorrection: { update: jest.fn(async () => ({ id: 900 })) },
    }));
    prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
    const out = await corrections.reassignRun(77, 1, INPUT, 'reviewer@example.com');
    expect(out).toMatchObject({ success: true });
  });
});

describe('give-back after a return from another team', () => {
  test('a family parent is reported as kept with its owner, never as assigned', () => {
    expect(giveBackResult({ skipped: 'family_parent', changed: false }, 8)).toBe('family_kept');
    expect(giveBackResult({ assignedTechId: 8 }, 8)).toBe('assigned');
  });
});
