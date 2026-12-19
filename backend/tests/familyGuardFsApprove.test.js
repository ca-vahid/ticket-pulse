import { jest } from '@jest/globals';

/**
 * QA 12-18 #4, review round 3 — a FreshService-born family parent, workspace
 * connected: the approve's write-back goes straight to FreshService (not
 * through assignTicket), so the family check sits in execute() too.
 *  - not answered (an automatic or unconfirmed approve) → skipped, FreshService untouched;
 *  - answered (the decide route passes familyConfirmed) → the assign reaches FreshService.
 */
const prismaMock = {
  assignmentPipelineRun: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn().mockResolvedValue(null), update: jest.fn().mockResolvedValue({}) },
  hrLifecycleFamily: { findFirst: jest.fn() },
  hrLifecycleSettings: { findUnique: jest.fn() },
  technician: { findUnique: jest.fn() },
  workspace: { findUnique: jest.fn() },
};
const fsClient = { assignTicket: jest.fn().mockResolvedValue({}), addPrivateNote: jest.fn().mockResolvedValue({}) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: { getFreshServiceConfigForWorkspace: jest.fn(async () => ({ domain: 'example.freshservice.com', apiKey: 'test' })), getServiceAccountNames: jest.fn() },
}));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn(() => fsClient) }));
const realFsMode = await import('../src/services/fsModeService.js');
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ ...realFsMode, fsGate: jest.fn(async () => true) }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: service } = await import('../src/services/freshServiceActionService.js');
const { _resetFamilyMemo } = await import('../src/services/familyParentGuard.js');

const RUN = {
  id: 61, ticketId: 101, workspaceId: 1, decision: 'approved', assignedTechId: 8,
  ticket: { id: 101, freshserviceTicketId: 90101n, origin: 'freshservice', workspaceId: 1, status: 'Open', assignedTechId: 501 },
};

let spies = [];
beforeEach(() => {
  jest.clearAllMocks();
  _resetFamilyMemo();
  prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue(RUN);
  prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue({ id: 3, kind: 'onboarding', personName: 'Avery Quinn', workspaceId: 1 });
  prismaMock.hrLifecycleSettings.findUnique.mockResolvedValue({ parentAssigneeTechId: 501 });
  spies = [
    jest.spyOn(service, 'buildAction').mockResolvedValue({ actions: [{ type: 'assign', ticketId: 90101, agentId: 7008, techId: 8 }], preview: 'Assign to Kai Morgan' }),
    jest.spyOn(service, '_mirrorLocalAssignment').mockResolvedValue(),
  ];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

describe('FreshService write-back of an approve on a family parent', () => {
  test('without the family answer: skipped, FreshService untouched', async () => {
    const out = await service.execute(61, 1, false, { force: true });
    expect(out).toEqual({ success: false, skipped: true, error: 'Family parent ticket: it stays with the Comings & Goings owner' });
    expect(fsClient.assignTicket).not.toHaveBeenCalled();
    expect(prismaMock.assignmentPipelineRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ syncStatus: 'skipped' }) }));
  });

  test('answered (familyConfirmed from the decide route): the assign reaches FreshService', async () => {
    await service.execute(61, 1, false, { force: true, familyConfirmed: true }).catch(() => null);
    expect(fsClient.assignTicket).toHaveBeenCalledWith(90101, 7008);
  });

  test('an ordinary ticket is never held', async () => {
    prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue(null);
    await service.execute(61, 1, false, { force: true }).catch(() => null);
    expect(fsClient.assignTicket).toHaveBeenCalledWith(90101, 7008);
  });
});
