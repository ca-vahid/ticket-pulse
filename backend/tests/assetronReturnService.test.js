import { jest } from '@jest/globals';
import { createFakeAssetron } from './helpers/fakeAssetron.js';

/** Laptops coming back (22 Dec 2026), run against a stand-in that follows Assetron's guide. */
let db;
let notes;
let assetron;
let directory;

const match = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (k === 'OR') return v.some((w) => match(row, w));
  const x = row[k] ?? null;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.in) return v.in.includes(x);
    if ('lte' in v) return x !== null && new Date(x) <= v.lte;
    if ('gte' in v) return x !== null && new Date(x) >= v.gte;
    if ('equals' in v) return String(x).toLowerCase() === String(v.equals).toLowerCase();
    return true;
  }
  return v === undefined || x === v;
});
const table = (name) => ({
  findUnique: jest.fn(async ({ where }) => { const r = db[name].find((x) => match(x, where)); return r ? { ...r } : null; }),
  findFirst: jest.fn(async ({ where }) => { const r = db[name].find((x) => match(x, where)); return r ? { ...r } : null; }),
  findMany: jest.fn(async ({ where }) => db[name].filter((x) => match(x, where)).map((x) => ({ ...x }))),
  create: jest.fn(async ({ data }) => { const r = { id: db[name].length + 1, attempts: 0, updatedAt: new Date(), ...data }; db[name].push(r); return { ...r }; }),
  update: jest.fn(async ({ where, data }) => { const r = db[name].find((x) => match(x, where)); if (!r) throw new Error('P2025'); Object.assign(r, data); return { ...r }; }),
  updateMany: jest.fn(async ({ where, data }) => { const rs = db[name].filter((x) => match(x, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; }),
  upsert: jest.fn(async ({ where, create, update }) => { const r = db[name].find((x) => match(x, where)); if (r) { Object.assign(r, update); return { ...r }; } return prismaMock[name].create({ data: create }); }),
  deleteMany: jest.fn(async ({ where }) => { const keep = db[name].filter((x) => !match(x, where)); const count = db[name].length - keep.length; db[name] = keep; return { count }; }),
});
const prismaMock = {
  assetronReturn: table('assetronReturn'), assetronReservation: table('assetronReservation'), ticketApproval: table('ticketApproval'), ticket: table('ticket'), technician: table('technician'),
  hrLifecycleFamilyMember: { findFirst: jest.fn(async ({ where }) => db.members.find((m) => m.ticketId === where.ticketId) || null) },
  ticketThreadEntry: { create: jest.fn(async ({ data }) => { notes.push({ ticketId: data.ticketId, text: data.bodyText }); return data; }) },
};
const createTicket = jest.fn(async (ws, input) => {
  const t = { id: 900 + db.ticket.length, workspaceId: ws, origin: 'ticketpulse', nativeNumber: 9000 + db.ticket.length, status: 'Open', ...input };
  db.ticket.push(t);
  return t;
});
const setParent = jest.fn(async () => ({}));

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { createTicket } }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: { setParent } }));
jest.unstable_mockModule('../src/services/hrLifecycleService.js', () => ({ dueInstant: (iso) => `${iso}T17:00:00-07:00` }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { getSendGridConfig: jest.fn(async () => ({ fromEmail: 'pulse@example.com' })) } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({
  default: {
    getUserProfile: jest.fn(async (email) => { const p = assetron.people.find((x) => x.email === email); return p ? { id: p.id } : null; }),
    searchUsers: jest.fn(async () => { if (directory === 'down') throw new Error('no answer'); return directory; }),
  },
}));

process.env.ASSETRON_API_BASE_URL = 'https://assetron.example.com/api/v1';
process.env.ASSETRON_API_KEY = 'test-key';
const { default: client } = await import('../src/integrations/assetronClient.js');
const { default: svc } = await import('../src/services/assetronReturnService.js');

const AGENT = { email: 'kim@example.com', name: 'Kim Lee' };
const ZOE = { id: 'oid-zoe', email: 'ztremblay@bgcengineering.ca', name: 'Zoe Tremblay' };
const MAX = { id: 'oid-max', email: 'mroy@bgcengineering.ca', name: 'Max Roy' };
const user = (p, extra = {}) => ({ displayName: p.name, mail: p.email, accountEnabled: true, ...extra });
const L1 = { id: 'aaaa0001', owner: ZOE.email, make: 'Dell', model: 'Latitude 7450', serialNumber: 'SN1', assetTag: 'BGC1', location: 'Toronto HQ' };
const L2 = { id: 'aaaa0002', owner: ZOE.email, make: 'Dell', model: 'Precision 5680', serialNumber: 'SN2' };
const M1 = { id: 'bbbb0001', owner: MAX.email, make: 'Lenovo', model: 'P1', serialNumber: 'SN9' };
const row = (i = 0) => db.assetronReturn[i];
const noteText = (id) => notes.filter((n) => n.ticketId === id).map((n) => n.text).join('\n');
const posts = () => assetron.calls.filter((c) => c.method === 'POST' && c.path === '/returns');
const approve = (status = 'approved', extra = {}) => { db.ticketApproval = [{ requestGroupId: 'g1', status, approverEmail: 'boss@example.com', ...extra }]; };

beforeEach(() => {
  jest.clearAllMocks();
  notes = [];
  directory = [user(ZOE)];
  assetron = createFakeAssetron({ people: [ZOE, MAX], laptops: [{ ...L1 }, { ...L2 }, { ...M1 }] });
  client._setFetch(assetron.fetch);
  db = {
    assetronReturn: [], assetronReservation: [], ticketApproval: [], technician: [{ id: 7, workspaceId: 1, isActive: true, email: AGENT.email }],
    ticket: [
      { id: 10, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1700, status: 'Open', assignedTechId: 5, internalCategoryId: 3 },
      { id: 20, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1800, status: 'Open' },
    ],
    members: [{ ticketId: 20, family: { personName: 'Zoe Tremblay' } }],
  };
});

const planUpgrade = async (ids = [L1.id]) => {
  const assets = await svc.checkTicked(ids, { email: ZOE.email, name: ZOE.name });
  await svc.plan({ ticket: db.ticket[0], requestGroupId: 'g1', person: ZOE, assets, actor: AGENT });
};
const offboard = () => svc.startOffboarding({ ticketId: 20, workspaceId: 1, personName: 'Zoe Tremblay' });

describe('upgrade', () => {
  test('the choice waits for the approval, then a child ticket is made and the return started', async () => {
    await planUpgrade();
    approve('pending', { expiresAt: new Date(Date.now() + 86400e3) });
    await svc.reconcile({ requestGroupId: 'g1' });
    expect(createTicket).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(0);

    approve();
    await svc.reconcile({ requestGroupId: 'g1' });
    const input = createTicket.mock.calls[0][1];
    expect(input).toMatchObject({ subject: 'Return old laptop - Zoe Tremblay', assignedTechId: 5, internalCategoryId: 3, notifyRequester: false, requesterEmail: ZOE.email });
    expect(Math.round((new Date(input.dueBy) - Date.now()) / 86400e3)).toBeGreaterThanOrEqual(13);
    const made = db.ticket[2];
    expect(setParent).toHaveBeenCalledWith(made.id, 1, { parentTicketId: 10 }, expect.anything());
    // The return ticket, not the upgrade ticket, and only the ticked laptop.
    expect(posts()[0].body).toMatchObject({ reason: 'UPGRADE', assetIds: [L1.id], requestedFor: { entraObjectId: ZOE.id }, ticket: { ref: `TP-${made.nativeNumber}` }, requestedBy: { email: AGENT.email } });
    expect(row()).toMatchObject({ state: 'open', ticketId: made.id, returnId: 'ret-1' });
    await svc.reconcile({ requestGroupId: 'g1' });
    expect(createTicket).toHaveBeenCalledTimes(1);
  });

  test.each([['rejected'], ['cancelled']])('%s: the choice is forgotten; an approval after all brings it back', async (status) => {
    await planUpgrade();
    approve(status);
    await svc.reconcile({ requestGroupId: 'g1' });
    expect(row().state).toBe('dropped');
    expect(createTicket).not.toHaveBeenCalled();
    approve();
    await svc.reconcile({ requestGroupId: 'g1' });
    expect(row().state).toBe('open');
  });

  test('an expired request keeps the choice for when it is renewed', async () => {
    await planUpgrade();
    approve('pending', { expiresAt: new Date(Date.now() - 1000) });
    await svc.reconcile();
    expect(row().state).toBe('planned');
  });

  test('every laptop cancelled, then one ticked again: only that one is sent (their case F8)', async () => {
    await planUpgrade([L1.id, L2.id]); approve(); await svc.reconcile();
    const id = row().ticketId;
    await svc.decide(id, 1, [L1, L2].map((l) => ({ assetId: l.id, outcome: 'CANCEL' })), AGENT);
    const view = await svc.start(id, 1, { assetIds: [L1.id] }, AGENT);
    expect(posts().at(-1).body.assetIds).toEqual([L1.id]);
    expect(view.items.map((i) => i.asset.id)).toEqual([L1.id]);
    expect(row().returnId).toBe('ret-2');
  });

  test('no owner on the upgrade ticket: the agent who asked for the approval', async () => {
    db.ticket[0].assignedTechId = null;
    await planUpgrade(); approve();
    await svc.reconcile();
    expect(createTicket.mock.calls[0][1].assignedTechId).toBe(7);
  });

  test('a ticked laptop that left the person is named, the rest go on', async () => {
    await planUpgrade([L1.id, L2.id]);
    assetron.laptops[1].owner = MAX.email;
    approve();
    await svc.reconcile();
    expect(row().items).toHaveLength(1);
    expect(noteText(row().ticketId)).toMatch(/Not taken.*Precision 5680/);
  });

  test('Assetron down: one ticket only, retried until it lands', async () => {
    await planUpgrade(); approve();
    assetron.down = true;
    await svc.reconcile();
    expect(row()).toMatchObject({ state: 'starting', attempts: 1 });
    assetron.down = false;
    await svc.reconcile({ now: new Date(Date.now() + 5 * 60000) });
    expect(row().state).toBe('open');
    expect(createTicket).toHaveBeenCalledTimes(1);
  }, 15000);

  test('ticking checks what the person has now', async () => {
    await expect(svc.checkTicked([M1.id], ZOE)).rejects.toThrow(/no longer with Zoe Tremblay/);
    await expect(svc.checkTicked([L1.id], null)).rejects.toThrow(/Choose who/);
    assetron.stage = 'off';
    await expect(svc.checkTicked([L1.id], ZOE)).resolves.toEqual([]);
  });
});

describe('offboarding', () => {
  test('exactly one person: started for all their laptops, none chosen by us', async () => {
    await offboard();
    expect(posts()[0].body).toMatchObject({ reason: 'OFFBOARDING', ticket: { ref: 'TP-1800' }, requestedBy: { email: 'pulse@example.com', displayName: 'Ticket Pulse' } });
    expect(posts()[0].body).not.toHaveProperty('assetIds');
    expect(row().items.map((i) => i.asset.id)).toEqual([L1.id, L2.id]);
  });

  test('a disabled account still counts', async () => {
    directory = [user(ZOE, { accountEnabled: false })];
    await offboard();
    expect(row().state).toBe('open');
  });

  test('several or none: nothing starts until the agent chooses', async () => {
    directory = [user(ZOE), user({ name: 'Zoe Tremblay', email: 'zoe.tremblay@cambioearth.com' })];
    await offboard();
    expect(row().state).toBe('needs_person');
    expect(row().candidates).toHaveLength(2);
    expect(posts()).toHaveLength(0);
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open', statusCode: 409 });
    const view = await svc.start(20, 1, { email: ZOE.email, name: ZOE.name }, AGENT);
    expect(view).toMatchObject({ state: 'open', person: { email: ZOE.email } });
  });

  test('an address outside the two company domains, or another name, is not a match', async () => {
    directory = [user({ name: 'Zoe Tremblay', email: 'zoe@example.com' }), user({ name: 'Zoe Martin', email: 'zmartin@bgcengineering.ca' })];
    await offboard();
    expect(row()).toMatchObject({ state: 'needs_person', candidates: [] });
  });

  test('a laptop already waiting on another ticket is shown, not collected twice', async () => {
    await planUpgrade(); approve(); await svc.reconcile();
    await offboard();
    expect(row(1).items.map((i) => i.asset.id)).toEqual([L2.id]);
    expect(row(1).others).toEqual([{ label: expect.stringContaining('Latitude 7450'), ticketRef: expect.stringMatching(/^TP-/) }]);
  });

  test('no laptops: completed at once, and the ticket can close', async () => {
    assetron.laptops = [];
    await offboard();
    expect(row()).toMatchObject({ state: 'completed', items: [] });
    expect(noteText(20)).toMatch(/lists no laptop/);
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
  });

  test('a missing laptop added in Assetron joins on "send again"', async () => {
    assetron.laptops = [];
    await offboard();
    assetron.laptops = [{ ...L1 }];
    const view = await svc.start(20, 1, {}, AGENT);
    expect(view).toMatchObject({ state: 'open', items: [{ status: 'PENDING' }] });
  });

  test('they are staying: every laptop is cancelled and the ticket can close', async () => {
    await offboard();
    await svc.cancelForTicket(20, 'Zoe Tremblay is staying');
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
  });
});

describe('Assetron has not opened returns', () => {
  test('switched off: nothing shown, nothing blocked, nobody asked', async () => {
    assetron.stage = 'off';
    directory = [];
    await offboard();
    expect(row().state).toBe('unavailable');
    expect(notes).toEqual([]);
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    await expect(svc.forTicket(20, 1)).resolves.toBeNull();
    await expect(svc.currentLaptops(ZOE.email)).resolves.toEqual({ available: false, laptops: [] });
  });

  test('pilot: real people carry on as today', async () => {
    assetron.stage = 'pilot'; assetron.testPeople = [MAX.email];
    await offboard();
    expect(row().state).toBe('unavailable');
    await expect(svc.forTicket(20, 1)).resolves.toBeNull();
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    expect((await svc.currentLaptops(MAX.email)).available).toBe(true);
  });

  test('our role not granted yet counts as not opened', async () => {
    assetron.nextError = { status: 403, message: 'Returns.Write is missing', path: '/returns' };
    await offboard();
    expect(row().state).toBe('unavailable');
  });

  test('opened later: an older ticket offers the start and waits for the agent', async () => {
    const view = await svc.forTicket(20, 1);
    expect(view).toMatchObject({ state: 'not_started', person: { email: ZOE.email } });
    expect(view.items).toHaveLength(2);
    expect(posts()).toHaveLength(0);
    expect(await svc.start(20, 1, { email: ZOE.email, name: ZOE.name }, AGENT)).toMatchObject({ state: 'open' });
    expect(posts()[0].body.requestedBy).toEqual({ email: AGENT.email, displayName: AGENT.name });
  });

  test('an ordinary ticket shows nothing and cannot start one', async () => {
    await expect(svc.forTicket(10, 1)).resolves.toBeNull();
    await expect(svc.start(10, 1, { email: ZOE.email }, AGENT)).rejects.toThrow(/not a laptop return/);
    await expect(svc.assertReturnDone(10)).resolves.toBeUndefined();
  });
});

describe('finishing', () => {
  beforeEach(offboard);

  test('the ticket stays open until every laptop has an answer', async () => {
    await expect(svc.assertReturnDone(20)).rejects.toThrow(/the 2 laptops.*Latitude 7450.*Precision 5680/);
    await svc.decide(20, 1, [{ assetId: L1.id, outcome: 'SPARE', location: 'Toronto HQ' }], AGENT);
    await expect(svc.assertReturnDone(20)).rejects.toThrow(/the laptop.*Precision 5680/);
    const view = await svc.decide(20, 1, [{ assetId: L2.id, outcome: 'RETIRE', location: 'Toronto HQ', note: 'Stolen' }], AGENT);
    expect(view.state).toBe('completed');
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    expect(assetron.returns[0].items[1]).toMatchObject({ status: 'RETIRED', note: 'Stolen', decidedVia: 'TICKETPULSE', decidedBy: { email: AGENT.email } });
  });

  test('location and note are asked for before Assetron is called', async () => {
    const before = assetron.calls.length;
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'SPARE' }], AGENT)).rejects.toThrow(/Choose where/);
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'RETIRE', location: 'Toronto HQ' }], AGENT)).rejects.toThrow(/Say why/);
    expect(assetron.calls.length).toBe(before);
  });

  test('all or nothing: an unknown location records neither', async () => {
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'CANCEL' }, { assetId: L2.id, outcome: 'SPARE', location: 'Mars' }], AGENT)).rejects.toThrow(/Not an Assetron location/);
    expect(row().items.every((i) => i.status === 'PENDING')).toBe(true);
  });

  test('finished in Assetron meanwhile: the conflict is said and the new state kept', async () => {
    assetron.finish(assetron.returns[0], L1.id, 'RETIRE', { decidedBy: { displayName: 'Ada Admin' } });
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'SPARE', location: 'Toronto HQ' }], AGENT)).rejects.toMatchObject({ code: 'laptop_return_changed', statusCode: 409 });
    expect(row().items[0].status).toBe('RETIRED');
    expect(noteText(20)).toMatch(/Recorded in Assetron itself.*retired by Ada Admin/);
  });

  test('RETURN_CHANGED is tried once more', async () => {
    assetron.nextError = { status: 409, reason: 'RETURN_CHANGED', message: 'Changed', path: '/decisions' };
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'CANCEL' }], AGENT)).resolves.toMatchObject({ state: 'open' });
  });

  test('the half-hourly check notices what an Assetron admin finished', async () => {
    assetron.returns[0].items.forEach((i) => assetron.finish(assetron.returns[0], i.assetId, 'SPARE', { location: 'Toronto HQ' }));
    await svc.reconcile({ now: new Date(Date.now() + 31 * 60000) });
    expect(row().state).toBe('completed');
    expect(noteText(20)).toMatch(/this ticket can close/);
  });

  test('Assetron silent: the last known laptops still hold the ticket, and nothing is recorded', async () => {
    assetron.down = true;
    await expect(svc.decide(20, 1, [{ assetId: L1.id, outcome: 'CANCEL' }], AGENT)).rejects.toThrow(/nothing was recorded/);
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open' });
  }, 15000);

  test('the ticket was deleted: the laptops are freed in Assetron', async () => {
    db.ticket.find((t) => t.id === 20).status = 'Deleted';
    await svc.reconcile({ now: new Date(Date.now() + 31 * 60000) });
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
  });

  test('wrong person: the first one keeps theirs, then the right one is started', async () => {
    const view = await svc.start(20, 1, { email: MAX.email, name: MAX.name }, AGENT);
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
    expect(view).toMatchObject({ state: 'open', person: { email: MAX.email } });
    expect(view.items.map((i) => i.asset.id)).toEqual([M1.id]);
    expect(row().returnId).toBe('ret-2');
  });

  test('wrong person found after every laptop was cancelled: the ticket still moves (their case D4)', async () => {
    await svc.decide(20, 1, [L1, L2].map((l) => ({ assetId: l.id, outcome: 'CANCEL' })), AGENT);
    expect(row().state).toBe('completed');
    const view = await svc.start(20, 1, { email: MAX.email, name: MAX.name }, AGENT);
    expect(view).toMatchObject({ state: 'open', person: { email: MAX.email } });
    expect(row().returnId).toBe('ret-2');
  });

  test('wrong person, but one laptop is already recorded: refused', async () => {
    await svc.decide(20, 1, [{ assetId: L1.id, outcome: 'SPARE', location: 'Toronto HQ' }], AGENT);
    await expect(svc.start(20, 1, { email: MAX.email }, AGENT)).rejects.toThrow(/already recorded/);
  });

  test('a person Assetron cannot take costs nothing', async () => {
    await expect(svc.start(20, 1, { email: 'nobody@bgcengineering.ca' }, AGENT)).rejects.toThrow(/cannot start a return/);
    expect(assetron.returns[0].items.every((i) => i.status === 'PENDING')).toBe(true);
    expect(row()).toMatchObject({ state: 'open', personEmail: ZOE.email });
  });

  test('finishing without Assetron is refused while Assetron waits for laptops', async () => {
    await expect(svc.skip(20, 1, AGENT)).rejects.toThrow();
  });
});

describe('Assetron in trouble (review of 22 Dec 2026)', () => {
  const later = (min) => svc.reconcile({ now: new Date(Date.now() + min * 60000) });

  test('down before it ever answered for this person: nothing shown, nothing blocked, started later', async () => {
    assetron.down = true;
    await offboard();
    expect(row()).toMatchObject({ state: 'starting' });
    expect(row().confirmed).toBeFalsy();
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    await expect(svc.forTicket(20, 1)).resolves.toBeNull();
    assetron.down = false;
    await later(5);
    expect(row()).toMatchObject({ state: 'open', confirmed: true });
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open' });
  }, 15000);

  test.each([
    ['finished without Assetron', () => svc.skip(20, 1, AGENT)],
    ['the person is staying', () => svc.cancelForTicket(20, 'Zoe Tremblay is staying')],
  ])('the answer to the send was lost, then %s: no laptop stays locked', async (_n, giveUp) => {
    assetron.loseAnswers = 2; // the client tries twice
    await offboard();
    expect(assetron.returns).toHaveLength(1);
    expect(row().returnId).toBeFalsy();
    await giveUp();
    expect(assetron.returns).toHaveLength(1);
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
    expect(row().state).toBe('completed');
  }, 15000);

  test('given up while Assetron is down: the ticket is free at once, the sweep cancels later', async () => {
    await offboard();
    assetron.down = true;
    await svc.cancelForTicket(20, 'Zoe Tremblay is staying');
    expect(row().state).toBe('cancelling');
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    await expect(svc.start(20, 1, {}, AGENT)).rejects.toThrow(/still being cancelled/);
    assetron.down = false;
    await later(5);
    expect(row().state).toBe('completed');
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
  }, 15000);

  test('finished by an agent while the send was on its way: what landed is cancelled again', async () => {
    const real = client.createReturn;
    client.createReturn = async (body) => { const data = await real(body); Object.assign(row(), { state: 'skipped' }); return data; };
    try { await offboard(); } finally { client.createReturn = real; }
    expect(row()).toMatchObject({ state: 'cancelling', returnId: 'ret-1' });
    await svc.reconcile();
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
  });

  test('cancelled completely before the first send lands: the second return it opens is cancelled too', async () => {
    const real = client.createReturn;
    client.createReturn = async (body) => {
      client.createReturn = real;
      await svc.cancelForTicket(20, 'Zoe Tremblay is staying'); // sends, cancels and finishes meanwhile
      return real(body);
    };
    try { await offboard(); } finally { client.createReturn = real; }
    await svc.reconcile();
    expect(assetron.returns).toHaveLength(2);
    expect(assetron.returns.flatMap((r) => r.items).every((i) => i.status === 'CANCELLED')).toBe(true);
    expect(row().state).toBe('completed');
  });

  test('"check for a missing laptop" on a finished return, answer lost: tried again, not forgotten', async () => {
    assetron.laptops = [];
    await offboard();
    assetron.laptops = [{ ...L1 }];
    assetron.loseAnswers = 2;
    await expect(svc.start(20, 1, {}, AGENT)).rejects.toThrow(/keeps trying/);
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open' });
    await later(5);
    expect(row()).toMatchObject({ state: 'open', items: [{ status: 'PENDING' }] });
  }, 15000);

  test('the same, refused by Assetron: finished as before', async () => {
    assetron.laptops = [];
    await offboard();
    assetron.nextError = { status: 403, message: 'No', path: '/returns' };
    await expect(svc.start(20, 1, {}, AGENT)).rejects.toThrow(/Assetron/);
    expect(row()).toMatchObject({ state: 'completed', returnId: 'ret-1' });
  });

  test("the first person's answer lands after the ticket moved to someone else", async () => {
    const real = client.createReturn;
    client.createReturn = async (body) => {
      const data = await real(body);
      client.createReturn = real;
      Object.assign(row(), { personEmail: MAX.email, personName: MAX.name });
      return data;
    };
    try { await offboard(); } finally { client.createReturn = real; }
    expect(row()).toMatchObject({ state: 'starting', personEmail: MAX.email });
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
  });

  test('HR cancels while an agent presses the button: the cancel wins', async () => {
    await offboard();
    const real = client.userAssets;
    client.userAssets = async (ref) => { client.userAssets = real; await svc.cancelForTicket(20, 'Zoe Tremblay is staying'); return real(ref); };
    try { await expect(svc.start(20, 1, {}, AGENT)).rejects.toMatchObject({ code: 'laptop_return_changed' }); } finally { client.userAssets = real; }
    expect(assetron.returns).toHaveLength(1);
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
  });

  test('a closed ticket whose laptops are still locked gets one note', async () => {
    await offboard();
    db.ticket.find((x) => x.id === 20).status = 'Closed';
    await later(31);
    row().lastCheckedAt = null;
    await svc.reconcile();
    expect(notes.filter((n) => /this ticket is closed, but Assetron still waits/.test(n.text))).toHaveLength(1);
  });

  test('moving to another person after a lost answer cancels the first return', async () => {
    assetron.loseAnswers = 2;
    await offboard();
    await svc.start(20, 1, { email: MAX.email, name: MAX.name }, AGENT);
    expect(assetron.returns[0].items.every((i) => i.status === 'CANCELLED')).toBe(true);
    expect(row()).toMatchObject({ state: 'open', personEmail: MAX.email });
  }, 15000);

  test('making the ticket failed halfway: the next try uses the ticket that is already there', async () => {
    await planUpgrade(); approve();
    const real = createTicket.getMockImplementation();
    createTicket.mockImplementationOnce(async (...a) => { await real(...a); throw new Error('the audit row failed'); });
    await svc.reconcile();
    expect(row().ticketId).toBeFalsy();
    await later(5);
    expect(db.ticket.filter((x) => x.externalRef === 'assetron-return-1')).toHaveLength(1);
    expect(row()).toMatchObject({ state: 'open', ticketId: 902 });
  });

  test('the claim counts from now, not from when a slow sweep began', async () => {
    await planUpgrade(); approve();
    let lease;
    createTicket.mockImplementationOnce(async () => { lease = row().nextAttemptAt; throw new Error('stop here'); });
    await svc.reconcile({ requestGroupId: 'g1', now: new Date(Date.now() - 4 * 60000) });
    expect(lease.getTime()).toBeGreaterThan(Date.now() + 2 * 60000);
  });

  test.each([
    ['our role taken away', { status: 403, message: 'No' }],
    ['a refusal', { status: 404, reason: 'USER_NOT_FOUND', message: 'Unknown' }],
  ])('"check for a missing laptop" meets %s: the open return stays open', async (_n, error) => {
    await offboard();
    assetron.nextError = { ...error, path: '/returns' };
    await expect(svc.start(20, 1, {}, AGENT)).rejects.toThrow(/Assetron/);
    expect(row()).toMatchObject({ state: 'open', returnId: 'ret-1' });
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open' });
  });

  test('returns switched off again: an open return stops blocking until Assetron answers', async () => {
    await offboard();
    row().lastCheckedAt = null;
    assetron.stage = 'off';
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
    assetron.stage = 'on';
    await later(31);
    await expect(svc.assertReturnDone(20)).rejects.toMatchObject({ code: 'laptop_return_open' });
  });
});

describe('who it is', () => {
  test('pilot: several real people with the name change nothing', async () => {
    assetron.stage = 'pilot'; assetron.testPeople = [MAX.email];
    directory = [user(ZOE), user({ name: 'Zoe Tremblay', email: 'zoe.tremblay@cambioearth.com' })];
    await offboard();
    expect(row().state).toBe('unavailable');
    expect(notes).toEqual([]);
    await expect(svc.forTicket(20, 1)).resolves.toBeNull();
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
  });

  test('nobody found: the agent is asked, the ticket is not held', async () => {
    directory = [];
    await offboard();
    await expect(svc.forTicket(20, 1)).resolves.toMatchObject({ state: 'needs_person', askedName: 'Zoe Tremblay' });
    await expect(svc.assertReturnDone(20)).resolves.toBeUndefined();
  });

  test('a middle name only the directory has is a question, not a match', async () => {
    directory = [user({ ...ZOE, name: 'Zoe Anne Tremblay' })];
    await offboard();
    expect(posts()).toHaveLength(0);
    expect(row()).toMatchObject({ state: 'needs_person', confirmed: true, candidates: [{ email: ZOE.email, exact: false }] });
    expect(noteText(20)).toMatch(/is Zoe Tremblay the same person as Zoe Anne Tremblay/);
  });

  test('the upgrade ticket waits for its return ticket even without the parent link', async () => {
    setParent.mockRejectedValueOnce(new Error('no link'));
    await planUpgrade(); approve(); await svc.reconcile();
    await expect(svc.assertReturnDone(10)).rejects.toThrow(/TP-9002 is still open/);
    await expect(svc.assertReturnDone(10, { own: true })).resolves.toBeUndefined();
    db.ticket.find((x) => x.id === row().ticketId).status = 'Closed';
    await expect(svc.assertReturnDone(10)).resolves.toBeUndefined();
  });
});
