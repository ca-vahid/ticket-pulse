import { jest } from '@jest/globals';

// 30 Nov 2026: only skill/fit hand-backs count against a person, hand-backs
// weigh less overall, and a fairness boost for someone with nothing today.

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    groupBy: jest.fn(),
  },
  technician: { findMany: jest.fn() },
  technicianLeave: { findMany: jest.fn() },
  ticketAssignmentEpisode: { findMany: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
  ticketHandBack: { findMany: jest.fn() },
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { getFreshServiceConfigForWorkspace: jest.fn() } }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn() }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({
  default: { isConfigured: jest.fn(() => false), getUserProfile: jest.fn() },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const { executeTool } = await import('../src/services/assignmentTools.js');
const {
  HAND_BACK_RISK_WEIGHTS, FAIRNESS_RULE, assessCandidateRisk, classifyHandBack, classifyReasonNote, isFairnessWindowOpen,
} = await import('../src/services/assignmentHandBackRisk.js');

const NOON_PT = new Date('2026-05-22T19:00:00.000Z'); // 12:00 Pacific
const MORNING_PT = new Date('2026-05-22T16:30:00.000Z'); // 09:30 Pacific
const TODAY = new Date('2026-05-22T17:45:00.000Z'); // 10:45 Pacific, today
const YESTERDAY = new Date('2026-05-21T20:00:00.000Z');

const techs = [
  { id: 1, name: 'Tech A', email: 'a@example.com', location: 'Vancouver', timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '17:00' },
  { id: 2, name: 'Tech B', email: 'b@example.com', location: 'Vancouver', timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '17:00' },
];

function episode(ticketId, endedAt, subcategoryId = 11) {
  return {
    ticketId,
    technicianId: 1,
    endedAt,
    endActorName: 'Tech A',
    technician: { id: 1, name: 'Tech A' },
    ticket: { id: ticketId, freshserviceTicketId: null, subject: 'Laptop dock', internalCategoryId: 10, internalSubcategoryId: subcategoryId, ticketCategory: null, category: null },
  };
}

/**
 * @param {object} o
 * @param {Array} o.rejections   rejected episodes for Tech A
 * @param {Array} o.handBacks    stored ticket_hand_backs rows
 * @param {Array} o.leaves
 * @param {object} o.today       { [techId]: tickets given today }
 * @param {Array} o.notes        ticket thread entries
 */
function setup({ rejections = [], handBacks = [], leaves = [], today = { 1: 1, 2: 1 }, notes = [] } = {}) {
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.ticket.findFirst.mockResolvedValue({
    id: 900, freshserviceTicketId: null, internalCategoryId: 10, internalSubcategoryId: 11, ticketCategory: null, category: null, subject: 'Monitor flicker',
  });
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.groupBy.mockResolvedValue([{ assignedTechId: 1, _count: 3 }, { assignedTechId: 2, _count: 3 }]);
  prismaMock.technician.findMany.mockResolvedValue(techs);
  prismaMock.technicianLeave.findMany.mockResolvedValue(leaves);
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue(notes);
  prismaMock.ticketHandBack.findMany.mockResolvedValue(handBacks);
  prismaMock.ticketAssignmentEpisode.findMany.mockImplementation(async ({ where }) => {
    if (where?.endMethod === 'rejected') return rejections;
    if (where?.startedAt) {
      const rows = [];
      let n = 500;
      for (const [techId, count] of Object.entries(today)) {
        for (let i = 0; i < count; i += 1) rows.push({ technicianId: Number(techId), ticketId: n++, startedAt: new Date(MORNING_PT.getTime() - 60_000) });
      }
      return rows;
    }
    return [];
  });
}

async function techA() {
  const result = await executeTool('get_assignment_risk_signals', {
    ticket_id: 900, categoryId: 10, subcategoryId: 11, candidate_tech_ids: [1, 2],
  }, { workspaceId: 1, ticketId: 900 });
  return { a: result.candidates.find((c) => c.techId === 1), result };
}

const stored = (ticketId, reasonCode, reasonNote = null, createdAt = YESTERDAY) => ({ ticketId, technicianId: 1, reasonCode, reasonNote, createdAt });

describe('hand-back risk rules (get_assignment_risk_signals)', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOON_PT);
    jest.clearAllMocks();
  });
  afterEach(() => jest.useRealTimers());

  test('a location hand-back on a day they are in the office counts for nothing', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'location', "I'm at home today")] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0);
    expect(a.sameSubcategoryRejectedCount).toBe(1); // raw count kept for compatibility
    expect(a.handBackSignals).toMatchObject({ location: 1, locationCounted: 0, countedInSubcategory: 0, remoteToday: false });
    expect(a.recentHandBackReasons[0]).toMatchObject({ code: 'location', kind: 'location', counted: false });
    expect(a.rankingAdvice).toMatch(/not evidence of poor fit/);
  });

  test('a location hand-back counts lightly on a day they work from home', async () => {
    setup({
      rejections: [episode(950, YESTERDAY)],
      handBacks: [stored(950, 'location', 'USB issue is easier in person')],
      leaves: [{ technicianId: 1, category: 'WFH', isFullDay: true, status: 'APPROVED', leaveTypeName: 'Work from home' }],
    });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(HAND_BACK_RISK_WEIGHTS.lightSameSubcategory);
    expect(a.riskPenalty).toBe(0.1);
    expect(a.handBackSignals).toMatchObject({ locationCounted: 1, remoteToday: true });
  });

  test('a competency hand-back in the subcategory costs 0.2 (was 0.3)', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'competency')] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.2);
    expect(a.riskLevel).toBe('medium');
    expect(a.availabilitySuppression.active).toBe(false);
    expect(a.rankingAdvice).toMatch(/may reflect fit/);
  });

  test('a competency hand-back in another subcategory is not counted here', async () => {
    setup({ rejections: [episode(950, YESTERDAY, 99)], handBacks: [stored(950, 'competency')] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0);
  });

  test('capacity yesterday counts for nothing; no suppression', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'capacity', 'Too busy with the office move')] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0);
    expect(a.availabilitySuppression.active).toBe(false);
  });

  test('capacity today costs 0.5 and suppresses for the rest of today', async () => {
    setup({ rejections: [episode(950, TODAY)], handBacks: [stored(950, 'capacity', null, TODAY)] });
    const { a, result } = await techA();
    expect(a.riskPenalty).toBe(0.5);
    expect(a.riskLevel).toBe('high');
    expect(a.availabilitySuppression).toMatchObject({ active: true, reason: 'recent_busy_or_unavailable_rejection' });
    expect(a.rankingAdvice).toMatch(/Do not rank first today/);
    expect(result.summary.suppressedCount).toBe(1);
  });

  test('a busy word in an earlier day\'s ticket note no longer suppresses', async () => {
    setup({
      rejections: [episode(950, YESTERDAY)],
      notes: [{ ticketId: 950, title: 'Note', bodyText: 'Busy with a meeting all afternoon', content: null, actorName: 'Tech A', occurredAt: YESTERDAY }],
    });
    const { a } = await techA();
    expect(a.availabilitySuppression.active).toBe(false);
    expect(a.riskPenalty).toBe(0);
  });

  test('"Other: share the load" from an earlier day counts for nothing', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'other', 'share the load')] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0);
    expect(a.recentHandBackReasons[0]).toMatchObject({ kind: 'redistribution', counted: false });
  });

  test('a hand-back with no stated reason counts lightly (0.1)', async () => {
    setup({ rejections: [episode(950, YESTERDAY)] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.1);
    expect(a.handBackSignals).toMatchObject({ unknown: 1, countedInSubcategory: 1 });
  });

  test('same-day hand-backs: one 0.15, two 0.35', async () => {
    setup({ rejections: [episode(951, TODAY, 99)], handBacks: [stored(951, 'other', 'share the load', TODAY)] });
    expect((await techA()).a.riskPenalty).toBe(0.15);
    setup({
      rejections: [episode(951, TODAY, 99), episode(952, TODAY, 99)],
      handBacks: [stored(951, 'other', 'share the load', TODAY), stored(952, 'location', 'needs a desk visit', TODAY)],
    });
    expect((await techA()).a.riskPenalty).toBe(0.35);
  });

  test('the same-ticket rejection still costs 0.95', async () => {
    setup({ rejections: [episode(900, YESTERDAY)], handBacks: [stored(900, 'location', 'in person job')] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.95);
    expect(a.sameTicketRejected).toBe(true);
    expect(a.availabilitySuppression.reason).toBe('same_ticket_rejected');
  });

  test('workload is unchanged: 15+ open still costs 0.25', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'other', 'he already has a laptop ticket')] });
    prismaMock.ticket.groupBy.mockResolvedValue([{ assignedTechId: 1, _count: 16 }]);
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.25);
  });
});

describe('fairness boost', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOON_PT);
    jest.clearAllMocks();
  });
  afterEach(() => jest.useRealTimers());

  test('after 11:00, on shift, nothing today: penalty − 0.15 and a flag the model reads', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'competency')], today: { 1: 0, 2: 2 } });
    const { a, result } = await techA();
    expect(a.riskPenalty).toBe(0.05);
    expect(a.fairness).toEqual({ noTicketsToday: true, note: 'No tickets yet today — prefer when similarly qualified', penaltyReduction: 0.15 });
    expect(a.rankingAdvice).toMatch(/No tickets yet today/);
    expect(result.summary).toMatchObject({ noTicketsTodayCount: 1, fairnessWindowOpen: true });
    expect(result.candidates.find((c) => c.techId === 2).fairness).toBeNull();
  });

  test('floors at 0', async () => {
    setup({ today: { 1: 0, 2: 2 } });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0);
    expect(a.fairness).toMatchObject({ noTicketsToday: true, penaltyReduction: 0 });
  });

  test('not when suppressed (busy today)', async () => {
    setup({ rejections: [episode(950, TODAY)], handBacks: [stored(950, 'capacity', null, TODAY)], today: { 1: 0, 2: 2 } });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.5);
    expect(a.fairness).toBeNull();
  });

  test('not with a restrictive routing note; an additive note still gets it', async () => {
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'competency')], today: { 1: 0, 2: 2 } });
    prismaMock.technician.findMany.mockResolvedValue([
      { ...techs[0], routingGuidance: 'Manager — only recommend when nobody else qualified is available.' },
      techs[1],
    ]);
    const restricted = (await techA()).a;
    expect(restricted.riskPenalty).toBe(0.2);
    expect(restricted.fairness).toBeNull();
    expect(restricted.rankingAdvice).not.toMatch(/prefer/i);

    prismaMock.technician.findMany.mockResolvedValue([
      { ...techs[0], routingGuidance: 'For child tickets related to phones, always assign to Example A or Example B.' },
      techs[1],
    ]);
    const additive = (await techA()).a;
    expect(additive.riskPenalty).toBe(0.05);
    expect(additive.fairness).toMatchObject({ noTicketsToday: true });
  });

  test('not for a heavy queue (15+ open), and the advice does not say prefer', async () => {
    setup({ today: { 1: 0, 2: 2 } });
    prismaMock.ticket.groupBy.mockResolvedValue([{ assignedTechId: 1, _count: 15 }]);
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.25);
    expect(a.fairness).toBeNull();
    expect(a.rankingAdvice).not.toMatch(/prefer/i);
  });

  test('not when off today', async () => {
    setup({ today: { 1: 0, 2: 2 }, leaves: [{ technicianId: 1, category: 'OFF', isFullDay: true, status: 'APPROVED', leaveTypeName: 'Vacation' }] });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.9);
    expect(a.fairness).toBeNull();
  });

  test('not when off shift', async () => {
    jest.setSystemTime(new Date('2026-05-23T02:00:00.000Z')); // 19:00 Pacific
    setup({ today: { 1: 0, 2: 2 } });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.15);
    expect(a.fairness).toBeNull();
  });

  test('not before 11:00 while the team has had fewer than the threshold', async () => {
    jest.setSystemTime(MORNING_PT);
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'competency')], today: { 1: 0, 2: 2 } });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.2);
    expect(a.fairness).toBeNull();
  });

  test('before 11:00 once the team has been given the threshold', async () => {
    jest.setSystemTime(MORNING_PT);
    setup({ rejections: [episode(950, YESTERDAY)], handBacks: [stored(950, 'competency')], today: { 1: 0, 2: FAIRNESS_RULE.teamTicketsToday } });
    const { a } = await techA();
    expect(a.riskPenalty).toBe(0.05);
    expect(a.fairness).toMatchObject({ noTicketsToday: true });
  });

  test('find_matching_agents carries the fairness flag into assignmentRisk', async () => {
    setup({ today: { 1: 0, 2: 2 } });
    prismaMock.technicianCompetency = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.assignmentConfig = { findUnique: jest.fn().mockResolvedValue(null) };
    prismaMock.competencyCategory = { findMany: jest.fn().mockResolvedValue([]) };
    prismaMock.ticket.findUnique = jest.fn().mockResolvedValue({ origin: 'freshservice' });
    const out = await executeTool('find_matching_agents', {}, { workspaceId: 1, ticketId: 900 });
    const a = out.matches.find((m) => m.techId === 1);
    expect(a.assignmentRisk.fairness).toMatchObject({ noTicketsToday: true });
  });
});

describe('pure rules', () => {
  test('notes read as the kind they are', () => {
    expect(classifyReasonNote("I'm at home today")).toBe('location');
    expect(classifyReasonNote('USB issue is easier in person')).toBe('location');
    expect(classifyReasonNote('share the load')).toBe('redistribution');
    expect(classifyReasonNote('he already has a laptop ticket')).toBe('redistribution');
    expect(classifyReasonNote('not sure how to answer')).toBe('fit');
    expect(classifyReasonNote('swamped with the office move')).toBe('capacity');
    expect(classifyReasonNote('see ticket')).toBeNull();
  });

  test('codes win over notes; skipped and missing are unknown unless the note-guess says busy', () => {
    expect(classifyHandBack({ code: 'competency' })).toBe('fit');
    expect(classifyHandBack({ code: 'access' })).toBe('fit');
    expect(classifyHandBack({ code: 'escalate' })).toBe('fit');
    expect(classifyHandBack({ code: 'location', note: 'not sure how' })).toBe('location');
    expect(classifyHandBack({ code: 'other', note: 'see ticket' })).toBe('unknown');
    expect(classifyHandBack({ code: 'skipped' })).toBe('unknown');
    expect(classifyHandBack({})).toBe('unknown');
    expect(classifyHandBack({ noteGuess: 'busy until tomorrow' })).toBe('capacity');
  });

  test('the fairness window opens at 11:00 local or at the team threshold', () => {
    expect(isFairnessWindowOpen({ timezone: 'America/Vancouver', now: new Date('2026-05-22T17:59:00Z') })).toBe(false); // 10:59
    expect(isFairnessWindowOpen({ timezone: 'America/Vancouver', now: new Date('2026-05-22T18:00:00Z') })).toBe(true); // 11:00
    expect(isFairnessWindowOpen({ timezone: 'America/Vancouver', now: new Date('2026-05-22T16:00:00Z'), teamAssignedToday: 8 })).toBe(true);
  });

  test('the fairness boost never overrides leave or the same-ticket rejection', () => {
    expect(assessCandidateRisk({ sameTicketRejected: true, fairnessWindowOpen: true }).riskPenalty).toBe(0.95);
    expect(assessCandidateRisk({ offToday: true, fairnessWindowOpen: true }).fairness).toBeNull();
  });

  // Review 30 Nov: no boost for a heavy queue, a restrictive routing note, or
  // someone who handed a ticket back today.
  test('no boost at 15+ open', () => {
    const heavy = assessCandidateRisk({ openTickets: 16, fairnessWindowOpen: true });
    expect(heavy.riskPenalty).toBe(0.25);
    expect(heavy.fairness).toBeNull();
    expect(assessCandidateRisk({ openTickets: 14, fairnessWindowOpen: true }).fairness).toMatchObject({ noTicketsToday: true });
  });

  test('no boost with a restrictive routing note', () => {
    expect(assessCandidateRisk({ restricted: true, fairnessWindowOpen: true }).fairness).toBeNull();
  });

  test('no boost after a hand-back today', () => {
    const r = assessCandidateRisk({ fairnessWindowOpen: true, handBacks: [{ kind: 'redistribution', sameDay: true, sameSubcategory: false }] });
    expect(r.riskPenalty).toBe(0.15);
    expect(r.fairness).toBeNull();
  });

  test('a skill or access gap reads as fit even with location words', () => {
    expect(classifyReasonNote('no remote access to the server')).toBe('fit');
    expect(classifyReasonNote('physical server, not my area')).toBe('fit');
    expect(classifyReasonNote('needs hands-on networking skills I lack')).toBe('fit');
    expect(classifyReasonNote('I don’t know how to do this')).toBe('fit');
    expect(classifyReasonNote('need someone with admin rights')).toBe('fit');
    expect(classifyReasonNote("I'm at home today")).toBe('location');
    expect(classifyReasonNote('I’m at home today')).toBe('location');
  });
});
