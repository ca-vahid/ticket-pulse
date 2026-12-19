import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-18 #4 — family parent tickets stay with the Comings & Goings owner.
 *  - the guard: an open onboarding / offboarding family's parent, owner from
 *    hr_lifecycle_settings.parent_assignee_tech_id;
 *  - automatic paths: the assignment pipeline skips it (runs and queued runs);
 *  - a person's move away from the owner is refused until confirmed, and the
 *    confirmed move rides the activity row;
 *  - the data-fix script's dry run lists the open parents not with the owner.
 */
const OWNER = 501;
const db = {
  families: [
    { id: 1, workspaceId: 1, kind: 'onboarding', personName: 'Alex Doe', parentTicketId: 100, status: 'open' },
    { id: 2, workspaceId: 1, kind: 'offboarding', personName: 'Robin Roe', parentTicketId: 101, status: 'open' },
    { id: 3, workspaceId: 1, kind: 'onboarding', personName: 'Closed Family', parentTicketId: 102, status: 'closed' },
    { id: 4, workspaceId: 1, kind: 'leave', personName: 'On Leave', parentTicketId: 103, status: 'open' },
    { id: 5, workspaceId: 1, kind: 'onboarding', personName: 'Done Already', parentTicketId: 104, status: 'open' },
    { id: 6, workspaceId: 1, kind: 'onboarding', personName: 'Ticket Closed', parentTicketId: 105, status: 'open' },
  ],
  tickets: [
    { id: 100, workspaceId: 1, origin: 'freshservice', nativeNumber: 90001, freshserviceTicketId: 9001n, status: 'Open', assignedTechId: 7, assignedTech: { id: 7, name: 'Pat Example' } },
    { id: 101, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 90002, freshserviceTicketId: null, status: 'Pending', assignedTechId: null, assignedTech: null },
    { id: 104, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 90004, freshserviceTicketId: null, status: 'Open', assignedTechId: OWNER, assignedTech: { id: OWNER, name: 'Rowan Tate' } },
    { id: 105, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 90005, freshserviceTicketId: null, status: 'Closed', assignedTechId: 7, assignedTech: { id: 7, name: 'Pat Example' } },
  ],
  owner: OWNER,
};
const matches = (f, where) => (where.parentTicketId === undefined || (typeof where.parentTicketId === 'object'
  ? (where.parentTicketId.in ? where.parentTicketId.in.includes(f.parentTicketId) : f.parentTicketId !== null)
  : f.parentTicketId === where.parentTicketId))
  && (!where.status || f.status === where.status)
  && (!where.kind?.in || where.kind.in.includes(f.kind))
  && (!where.workspaceId || f.workspaceId === where.workspaceId);

const prismaMock = {
  hrLifecycleFamily: {
    findFirst: jest.fn(async ({ where }) => db.families.filter((f) => matches(f, where)).sort((a, b) => b.id - a.id)[0] || null),
    findMany: jest.fn(async ({ where }) => db.families.filter((f) => matches(f, where))),
  },
  hrLifecycleSettings: { findUnique: jest.fn(async () => ({ parentAssigneeTechId: db.owner })) },
  technician: {
    findUnique: jest.fn(async ({ where }) => (where.id === OWNER ? { name: 'Rowan Tate' } : null)),
    findFirst: jest.fn(async ({ where }) => (where.id === OWNER ? { id: OWNER, name: 'Rowan Tate', isActive: true } : null)),
  },
  ticket: {
    findFirst: jest.fn(async ({ where }) => db.tickets.find((t) => t.id === where.id) || null),
    findMany: jest.fn(async ({ where }) => db.tickets.filter((t) => where.id.in.includes(t.id))),
    findUnique: jest.fn(),
  },
  ticketPark: { findFirst: jest.fn(async () => null) },
  assignmentPipelineRun: { findFirst: jest.fn(async () => null) },
};
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const repoMock = { getOpenPipelineRun: jest.fn(), getConfig: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: repoMock }));

const guard = await import('../src/services/familyParentGuard.js');
const { default: pipeline } = await import('../src/services/assignmentPipelineService.js');
const { planFamilyOwnerFix, applyFamilyOwnerFix, applyRefusal, NOTE } = await import('../scripts/fix-family-parent-owners.mjs');
const { asyncHandler, errorHandler } = await import('../src/middleware/errorHandler.js');
// The assign routes' check, as they call it.
const familyParentCheck = (req, ticketId, toTechId) => guard.checkManualMove({
  ticketId, workspaceId: req.workspaceId, toTechId, confirm: req.body?.confirmFamilyParent === true, actorEmail: req.ticketActor?.email || null,
});

beforeEach(() => {
  jest.clearAllMocks();
  guard._resetFamilyMemo();
  db.owner = OWNER;
});

describe('the guard', () => {
  test('an open onboarding / offboarding parent with an owner set; not a closed family, a leave family, or a child', async () => {
    expect(await guard.familyParentInfo(100, 1)).toEqual({ familyId: 1, kind: 'onboarding', personName: 'Alex Doe', workspaceId: 1, ownerTechId: OWNER, ownerName: 'Rowan Tate' });
    expect(await guard.familyParentInfo(102, 1)).toBeNull();
    expect(await guard.familyParentInfo(103, 1)).toBeNull();
    expect(await guard.familyParentInfo(999, 1)).toBeNull();
    db.owner = null;
    expect(await guard.familyParentInfo(100, 1)).toBeNull(); // no owner set: nothing to keep it with
  });

  test('an automatic move to the owner is fine; to anyone else (or nobody) is blocked', async () => {
    expect(await guard.blocksAutomaticMove(100, 1, OWNER)).toBeNull();
    expect(await guard.blocksAutomaticMove(100, 1, 8)).toMatchObject({ familyId: 1 });
    expect(await guard.blocksAutomaticMove(100, 1, null)).toMatchObject({ familyId: 1 });
  });

  test('a failed read never blocks anything', async () => {
    prismaMock.hrLifecycleFamily.findFirst.mockRejectedValueOnce(new Error('relation does not exist'));
    expect(await guard.familyParentInfo(100, 1)).toBeNull();
  });

  test('the question, in plain words', () => {
    expect(guard.familyConfirmText({ kind: 'onboarding', personName: 'Alex Doe', ownerName: 'Rowan Tate' }))
      .toBe('This is the Onboarding family ticket for Alex Doe. Family tickets stay with Rowan Tate. Assign anyway?');
  });

  test('a page of rows: one family read, one settings read', async () => {
    const map = await guard.familyParentsByTicket([100, 101, 500], 1);
    expect([...map.keys()].sort()).toEqual([100, 101]);
    expect(map.get(101)).toMatchObject({ kind: 'offboarding', ownerTechId: OWNER, ownerName: 'Rowan Tate' });
    expect(prismaMock.hrLifecycleFamily.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.hrLifecycleSettings.findUnique).toHaveBeenCalledTimes(1);
  });
});

describe('the assignment pipeline skips family parents', () => {
  test('automatic triggers stop before any work; a person can still run it by hand', async () => {
    for (const trigger of ['poll', 'webhook', 'app_native', 'rebound', 'requester_reopen']) {
      const events = [];
      const out = await pipeline.runPipeline(100, 1, trigger, (e) => events.push(e.type), null, trigger === 'rebound' ? { reboundFrom: { previousTechId: 7 } } : {});
      expect(out).toEqual({ skipped: true, reason: 'family_parent' });
      expect(events).toEqual(['complete']);
    }
    expect(repoMock.getConfig).not.toHaveBeenCalled();
    repoMock.getOpenPipelineRun.mockResolvedValue(null);
    repoMock.getConfig.mockResolvedValue({ isEnabled: false });
    expect(await pipeline.runPipeline(100, 1, 'manual')).toEqual({ skipped: true, reason: 'assignment_not_enabled' });
    // An ordinary ticket runs as before.
    expect(await pipeline.runPipeline(500, 1, 'poll')).toEqual({ skipped: true, reason: 'assignment_not_enabled' });
  });

  test('a queued run on a family parent is dropped when its turn comes', async () => {
    pipeline._customTerminalNames = async () => [];
    pipeline._ticketOrigin = async () => 'ticketpulse';
    const run = { id: 9, ticketId: 101, createdAt: new Date(), triggerSource: 'poll', ticket: { id: 101, workspaceId: 1, origin: 'ticketpulse', status: 'Open', assignedTechId: null } };
    expect(await pipeline.validateQueuedRun(run)).toEqual({ valid: false, reason: 'Family parent ticket: it stays with the Comings & Goings owner' });
  });
});

describe('a person moving a family parent confirms first', () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { req.workspaceId = 1; req.ticketActor = { email: 'coordinator@example.com' }; next(); });
    a.post('/t/:id', asyncHandler(async (req, res) => {
      const override = await familyParentCheck(req, Number(req.params.id), req.body.technicianId ?? null);
      res.json({ override });
    }));
    a.use(errorHandler);
    return a;
  };

  test('away from the owner without the flag → 409 with the question and its code', async () => {
    const res = await request(app()).post('/t/100').send({ technicianId: 8 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'family_parent_owner', message: 'This is the Onboarding family ticket for Alex Doe. Family tickets stay with Rowan Tate. Assign anyway?' });
  });

  test('confirmed → the override for the activity row', async () => {
    const res = await request(app()).post('/t/100').send({ technicianId: 8, confirmFamilyParent: true });
    expect(res.status).toBe(200);
    expect(res.body.override).toMatchObject({ familyId: 1, ownerTechId: OWNER, ownerName: 'Rowan Tate', confirmedBy: 'coordinator@example.com' });
  });

  test('to the owner, or no change, or an ordinary ticket: never asks', async () => {
    expect((await request(app()).post('/t/100').send({ technicianId: OWNER })).body.override).toBeNull();
    expect((await request(app()).post('/t/100').send({ technicianId: 7 })).body.override).toBeNull(); // already theirs
    expect((await request(app()).post('/t/500').send({ technicianId: 8 })).body.override).toBeNull();
  });
});

describe('the data-fix script', () => {
  const statusService = { resolveBaseStatus: async (_ws, s) => s };

  test('dry run: open family parents not with the owner, nothing else', async () => {
    const plan = await planFamilyOwnerFix({ prisma: prismaMock, statusService });
    expect(plan.owner).toEqual({ id: OWNER, name: 'Rowan Tate' });
    expect(plan.moves.map((m) => [m.ref, m.kind, m.fromName])).toEqual([
      ['#9001', 'onboarding', 'Pat Example'],
      ['TP-90002', 'offboarding', null],
    ]);
  });

  test('no owner set → nothing to do', async () => {
    db.owner = null;
    const plan = await planFamilyOwnerFix({ prisma: prismaMock, statusService });
    expect(plan.moves).toEqual([]);
    expect(plan.reason).toMatch(/No Comings & Goings owner/);
  });

  test('apply: through the app\'s own assignment service, with the note', async () => {
    const plan = await planFamilyOwnerFix({ prisma: prismaMock, statusService });
    const ticketService = {
      assignTicket: jest.fn(async () => ({})),
      updateFsTicket: jest.fn(async () => ({})),
      addPrivateNote: jest.fn(async () => ({})),
    };
    const out = await applyFamilyOwnerFix({ ticketService, plan, log: () => {} });
    expect(out).toEqual({ moved: ['#9001', 'TP-90002'], failed: [] });
    expect(ticketService.updateFsTicket).toHaveBeenCalledWith(100, 1, { assignedTechId: OWNER }, expect.objectContaining({ role: 'automation' }), expect.anything());
    expect(ticketService.assignTicket).toHaveBeenCalledWith(101, 1, OWNER, expect.objectContaining({ role: 'automation' }), expect.anything());
    expect(ticketService.addPrivateNote).toHaveBeenCalledWith(100, 1, { bodyHtml: `<p>${NOTE}</p>` }, expect.anything());
    expect(NOTE).toBe('Family tickets stay with the Comings & Goings owner.');
  });
});

describe('the data-fix script refuses --apply without the live https address', () => {
  test('PUBLIC_APP_URL unset, http, or this computer → refused; the live https address → allowed', () => {
    expect(applyRefusal({})).toMatch(/PUBLIC_APP_URL is not set/);
    expect(applyRefusal({ PUBLIC_APP_URL: 'http://tickets.example.com' })).toMatch(/https/);
    expect(applyRefusal({ PUBLIC_APP_URL: 'https://localhost:5173' })).toMatch(/this computer/);
    expect(applyRefusal({ PUBLIC_APP_URL: 'not a url' })).toMatch(/not a URL/);
    expect(applyRefusal({ PUBLIC_APP_URL: 'https://tickets.example.com' })).toBeNull();
  });
});