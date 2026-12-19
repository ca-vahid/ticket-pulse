import { jest } from '@jest/globals';

/**
 * Onboarding / Offboarding service (plans/HR_LIFECYCLE_PLAN.md): family
 * creation (standard 5, after-the-fact 3, onboarding 2), date changes,
 * cancellations, observe mode, NH linking, password stripping and the
 * settings audit — against an in-memory store, with the ticket services
 * mocked (no FreshService, no mail).
 */

// ---------------------------------------------------------------- in-memory store
const db = {};
let seq = 1000;
const reset = () => {
  for (const k of ['settings', 'changes', 'families', 'members', 'events', 'tickets', 'leaves', 'categories', 'activities', 'parks']) db[k] = [];
  db.technicians = [
    { id: 1, name: 'Vahid Haeri', email: 'vahid@x.ca', photoUrl: null, workspaceId: 1, isActive: true },
    { id: 2, name: 'Muhammad Shahidullah', email: 'ms@x.ca', photoUrl: null, workspaceId: 1, isActive: true },
    { id: 3, name: 'Gaby Tonnova', email: 'gt@x.ca', photoUrl: null, workspaceId: 1, isActive: true },
    { id: 4, name: 'Adrian Lo', email: 'al@x.ca', photoUrl: null, workspaceId: 1, isActive: true },
  ];
  db.groups = [{ id: 50, name: 'Service Desk', origin: 'freshservice', freshserviceId: 9001n, workspaceId: 1, isActive: true }];
  seq = 1000;
};
const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (k === 'OR' || k === 'requester') return true;
  if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
    if ('contains' in v && !String(row[k] || '').includes(v.contains)) return false;
    if ('in' in v) return v.in.includes(row[k]);
    if ('not' in v) return row[k] !== v.not;
    if ('startsWith' in v) return String(row[k] || '').startsWith(v.startsWith);
    if ('gte' in v) return new Date(row[k]) >= new Date(v.gte);
    return true;
  }
  return row[k] === v;
});
const table = (name, { pk = 'id' } = {}) => ({
  findUnique: jest.fn(async ({ where }) => {
    if (where.familyId_ticketId) return db[name].find((r) => r.familyId === where.familyId_ticketId.familyId && r.ticketId === where.familyId_ticketId.ticketId) || null;
    return db[name].find((r) => matches(r, where)) || null;
  }),
  findFirst: jest.fn(async ({ where = {}, orderBy } = {}) => {
    const rows = db[name].filter((r) => matches(r, where));
    if (orderBy?.id === 'desc') rows.reverse();
    return rows[0] || null;
  }),
  findMany: jest.fn(async ({ where = {} } = {}) => db[name].filter((r) => matches(r, where))),
  create: jest.fn(async ({ data }) => {
    const row = { [pk]: data[pk] ?? seq++, createdAt: new Date(), ...data };
    db[name].push(row);
    return row;
  }),
  createMany: jest.fn(async ({ data }) => { for (const d of data) db[name].push({ id: seq++, createdAt: new Date(), ...d }); return { count: data.length }; }),
  update: jest.fn(async ({ where, data }) => {
    const row = db[name].find((r) => matches(r, where));
    Object.assign(row, data);
    return row;
  }),
  updateMany: jest.fn(async ({ where, data }) => {
    const rows = db[name].filter((r) => matches(r, where));
    for (const r of rows) Object.assign(r, data);
    return { count: rows.length };
  }),
  upsert: jest.fn(async ({ where, create, update }) => {
    const key = where.familyId_ticketId
      ? (r) => r.familyId === where.familyId_ticketId.familyId && r.ticketId === where.familyId_ticketId.ticketId
      : (r) => matches(r, where);
    const row = db[name].find(key);
    if (row) { Object.assign(row, update); return row; }
    const fresh = { id: seq++, createdAt: new Date(), ...create };
    db[name].push(fresh);
    return fresh;
  }),
});

const leaveDayMatches = (l, w) => {
  if (!w || !l.leaveDate) return true;
  const at = new Date(l.leaveDate).getTime();
  if (w instanceof Date) return at === w.getTime();
  if (Array.isArray(w.in)) return w.in.some((d) => new Date(d).getTime() === at);
  return true;
};

const prismaMock = {
  hrLifecycleSettings: table('settings', { pk: 'workspaceId' }),
  hrLifecycleSettingsChange: table('changes'),
  hrLifecycleFamily: table('families'),
  hrLifecycleFamilyMember: table('members'),
  hrLifecycleEvent: table('events'),
  ticketActivity: table('activities'),
  ticketPark: table('parks'),
  ticket: {
    findFirst: jest.fn(async ({ where }) => {
      const t = db.tickets.find((r) => r.id === where.id && r.workspaceId === where.workspaceId);
      return t ? { ...t, assignedTech: db.technicians.find((x) => x.id === t.assignedTechId) || null } : null;
    }),
    findMany: jest.fn(async ({ where }) => db.tickets.filter((r) => matches(r, where)).map((t) => ({ ...t, assignedTech: db.technicians.find((x) => x.id === t.assignedTechId) || null }))),
    update: jest.fn(async ({ where, data }) => { const t = db.tickets.find((r) => r.id === where.id); if (t) Object.assign(t, data); return t; }),
  },
  competencyCategory: { findMany: jest.fn(async ({ where = {} } = {}) => (db.categories || []).filter((c) => !where.id?.in || where.id.in.includes(c.id))) },
  technician: { findMany: jest.fn(async () => db.technicians) },
  requester: { findMany: jest.fn(async () => db.requesters || []) },
  // A leave with no leaveDate matches any day (older tests: "off today"); a dated one only its day.
  technicianLeave: { findMany: jest.fn(async ({ where }) => db.leaves.filter((l) => where.technicianId.in.includes(l.technicianId) && leaveDayMatches(l, where.leaveDate))) },
  group: {
    findMany: jest.fn(async () => db.groups),
    findFirst: jest.fn(async ({ where }) => db.groups.find((g) => g.id === where.id) || null),
  },
  workspace: { findUnique: jest.fn(async () => ({ defaultTimezone: 'America/Vancouver' })) },
  $transaction: jest.fn(async (ops) => Promise.all(ops)),
  // The two details statements of hrLifecycleService (_mergeDetails / _claimDetail), as Postgres runs them.
  $executeRawUnsafe: jest.fn(async (sql, id, key, value, threshold) => {
    const f = db.families.find((r) => r.id === id);
    if (!f) return 0;
    if (sql.includes('|| $2')) { f.details = { ...(f.details || {}), ...JSON.parse(key) }; return 1; }
    const cur = f.details?.[key];
    const text = cur === undefined || cur === null ? null : (typeof cur === 'string' ? cur : JSON.stringify(cur));
    let ok;
    if (sql.includes('IS DISTINCT FROM')) ok = text !== value;
    else if (sql.includes('< $4')) ok = text === null || text < threshold;
    else ok = text === null;
    if (!ok) return 0;
    f.details = { ...(f.details || {}), [key]: value };
    return 1;
  }),
};

// ---------------------------------------------------------------- ticket services
let native = 5000;
const ticketById = (id) => db.tickets.find((t) => t.id === id);
const ticketSvc = {
  createTicket: jest.fn(async (ws, input) => {
    const t = {
      id: seq++, workspaceId: ws, origin: 'ticketpulse', nativeNumber: native++, freshserviceTicketId: null, subject: input.subject,
      description: input.description, descriptionText: null, status: 'Open', priority: input.priority, dueBy: input.dueBy ? new Date(input.dueBy) : null,
      createdAt: new Date(), assignedTechId: input.assignedTechId || null, requesterId: input.requesterId || null, parkedUntil: null, requester: { email: 'humanresources@bgcengineering.ca' },
    };
    db.tickets.push(t);
    return { ...t, displayRef: `TP-${t.nativeNumber}` };
  }),
  assignTicket: jest.fn(async (id, ws, techId) => { ticketById(id).assignedTechId = techId; }),
  _startAiTriage: jest.fn(async () => ({ queued: true })),
  updateFsTicket: jest.fn(async (id, ws, input) => {
    const t = ticketById(id);
    if (input.internalCategoryId !== undefined) Object.assign(t, { internalCategoryId: input.internalCategoryId, internalSubcategoryId: input.internalSubcategoryId ?? null });
    if (input.assignedTechId !== undefined) t.assignedTechId = input.assignedTechId;
    if (input.dueBy !== undefined) t.dueBy = new Date(input.dueBy);
    if (input.status !== undefined) t.status = input.status;
  }),
  updateTicketFields: jest.fn(async (id, ws, input) => { Object.assign(ticketById(id), input, input.dueBy ? { dueBy: new Date(input.dueBy) } : {}); }),
  changeStatus: jest.fn(async (id, ws, status) => { ticketById(id).status = status; }),
  addPrivateNote: jest.fn(async () => ({})),
};
const linkSvc = { setParent: jest.fn(async () => ({})), link: jest.fn(async () => ({})) };
const parkSvc = {
  hrSuggestion: jest.fn(async () => ({ usable: true, until: '2026-10-19T15:00:00.000Z', wakeDate: '2026-10-19', reason: 'Leave starts Oct 21 (from the HR notice)' })),
  park: jest.fn(async (id, _ws, input) => { ticketById(id).parkedUntil = new Date(input.until); return {}; }),
  unpark: jest.fn(async (id) => { ticketById(id).parkedUntil = null; for (const p of db.parks) if (p.ticketId === id) p.endedAt = new Date(); return { unparked: true }; }),
  activePark: jest.fn(async (id) => db.parks.find((p) => p.ticketId === id && p.endedAt === null) || null),
  // The real lead-time rule on a Monday–Friday calendar.
  hrWakeFor: jest.fn(async (_ws, kind, iso) => {
    const wakeDate = hrWakeDate(kind, iso);
    const until = new Date(`${wakeDate}T15:00:00.000Z`);
    const started = until.getTime() <= Date.now() + 3600e3;
    const usable = !started && until.getTime() <= Date.now() + 184 * 86400e3;
    return { wakeDate, until: until.toISOString(), started, usable, holdUntil: started ? null : (usable ? until.toISOString() : new Date(Date.now() + 180 * 86400e3).toISOString()) };
  }),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketSvc }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: linkSvc }));
jest.unstable_mockModule('../src/services/ticketParkService.js', () => ({ default: parkSvc }));
const teamsMock = { sendWorkflowMessage: jest.fn(async () => ({ sent: 1 })) };
const mailMock = { sendTransactionalEmail: jest.fn(async () => ({ sent: true })) };
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: teamsMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => mailMock);
jest.unstable_mockModule('../src/services/statusService.js', () => ({
  default: { baseStatusOf: jest.fn(async (_ws, s) => ({ Open: 'Open', Pending: 'Pending', Resolved: 'Resolved', Closed: 'Closed' }[s] ?? null)) },
}));

const { default: hr, HrLifecycleService, dueInstant, addDays, familyDueDate, localInstant, planLeaveNotice, isLeaveChange, ownerOnDateMove } = await import('../src/services/hrLifecycleService.js');
const { default: awaySvc } = await import('../src/services/assigneeAwayService.js');
const { default: cal } = await import('../src/services/businessCalendarService.js');
const { hrWakeDate } = await import('../src/utils/hrNoticeDates.js');

// ---------------------------------------------------------------- fixtures
const HR = 'humanresources@bgcengineering.ca';
const BAMBOO = 'notifications@app.bamboohr.com';
const PROFILE = 'Bamboo Profile : https://bgcengineering.bamboohr.com/employees/employee.php?id=1234&page=2096';
const day = (offset) => new Date(Date.now() + offset * 86400e3).toISOString().slice(0, 10);

function fsNotice({ subject, text, sender = HR, origin = 'freshservice', createdAt = new Date() }) {
  const t = {
    id: seq++, workspaceId: 1, origin, nativeNumber: null, freshserviceTicketId: BigInt(240000 + seq), subject, description: null, descriptionText: text,
    status: 'Open', priority: 2, dueBy: null, createdAt, assignedTechId: null, requesterId: 77, parkedUntil: null, requester: { email: sender },
  };
  db.tickets.push(t);
  return t;
}

const departure = (name, last, extra = '') => fsNotice({
  subject: `Departure Notification: ${name} from the Calgary office will be departing`,
  text: `Hello, Name: ${name} Office: Calgary Departure Date: ${last} ${extra} ${PROFILE}`,
});

async function setMode(mode, extra = {}) {
  await hr.updateSettings(1, { mode, ...extra }, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
}

beforeEach(async () => {
  reset();
  jest.clearAllMocks();
  delete process.env.HR_LIFECYCLE_WORKSPACE_IDS;
});

// ---------------------------------------------------------------- settings

describe('settings', () => {
  test('defaults: off, seeded from today\'s routing, five / three / two children', async () => {
    const s = await hr.getSettings(1);
    expect(s.mode).toBe('off');
    expect(s.persisted).toBe(false);
    expect(s.parentAssigneeTechId).toBe(1); // Vahid
    expect(s.templates.offboarding_standard.map((i) => i.title)).toEqual(['Laptop', 'Phone', 'iPad', 'Disable Account', 'Decommissioning Account']);
    expect(s.templates.offboarding_standard.find((i) => i.key === 'decommission_account')).toMatchObject({ dueOffsetDays: 7, assigneeTechId: 2 });
    expect(s.templates.offboarding_standard.find((i) => i.key === 'laptop').assigneeTechId).toBeNull(); // blank → AI routing
    expect(s.templates.offboarding_after_fact.map((i) => i.key)).toEqual(['laptop', 'phone', 'ipad']);
    expect(s.templates.onboarding.map((i) => [i.key, i.title, i.dueOffsetDays])).toEqual([['laptop', 'User Creation', -7], ['workstation', 'Laptop and Workstation Setup', 0]]);
  });

  test('every change is audited: who, when, field, before → after', async () => {
    await setMode('observe');
    const list = hr.getSettings(1).then((s) => s.templates.offboarding_standard);
    const items = (await list).map((i) => (i.key === 'laptop' ? { ...i, dueOffsetDays: 1, assigneeTechId: 4 } : i));
    const { changes } = await hr.updateSettings(1, { templates: { offboarding_standard: items } }, { email: 'kim@x.ca', name: 'Kim Lee' });
    expect(changes).toEqual(expect.arrayContaining([
      { field: 'templates.offboarding_standard[laptop].dueOffsetDays', before: 0, after: 1 },
      { field: 'templates.offboarding_standard[laptop].assigneeTechId', before: null, after: 4 },
    ]));
    const audit = await hr.listSettingsChanges(1);
    expect(audit.find((r) => r.field === 'mode')).toMatchObject({ before: 'off', after: 'observe', changedBy: 'vahid@x.ca', changedByName: 'Vahid Haeri' });
    expect(audit.find((r) => r.field === 'templates.offboarding_standard[laptop].assigneeTechId')).toMatchObject({ changedBy: 'kim@x.ca', before: null, after: 4 });
  });

  test('removing a child and saving nothing new are both handled; bad input is refused', async () => {
    await setMode('live');
    const s = await hr.getSettings(1);
    const { changes } = await hr.updateSettings(1, { templates: { offboarding_after_fact: s.templates.offboarding_after_fact.filter((i) => i.key !== 'ipad') } }, { email: 'a@x.ca' });
    expect(changes).toEqual([{ field: 'templates.offboarding_after_fact[ipad]', before: expect.objectContaining({ title: 'iPad' }), after: null }]);
    expect((await hr.updateSettings(1, { mode: 'live' }, { email: 'a@x.ca' })).changes).toEqual([]);
    await expect(hr.updateSettings(1, { mode: 'on' })).rejects.toThrow(/Mode must be one of/);
    await expect(hr.updateSettings(1, { parentAssigneeTechId: 999 })).rejects.toThrow(/active technician/);
    await expect(hr.updateSettings(1, { templates: { onboarding: [{ title: 'Laptop' }, { title: 'Laptop' }] } })).rejects.toThrow(/listed twice/);
    await expect(hr.updateSettings(1, { templates: { onboarding: [{ title: 'Laptop', dueOffsetDays: 400 }] } })).rejects.toThrow(/between -30 and 90/);
  });
});

// ---------------------------------------------------------------- off / observe

describe('modes', () => {
  test('off (the default): nothing happens, not even an event', async () => {
    const t = departure('Jamie Gill', day(10));
    expect(await hr.onTicketCreated(t.id, 1)).toBeNull();
    expect(db.events).toHaveLength(0);
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
  });

  test('a workspace outside HR_LIFECYCLE_WORKSPACE_IDS never reads anything', async () => {
    await setMode('live');
    process.env.HR_LIFECYCLE_WORKSPACE_IDS = '3';
    const t = departure('Jamie Gill', day(10));
    expect(await hr.onTicketCreated(t.id, 1)).toBeNull();
    expect(db.events).toHaveLength(0);
  });

  test('observe: one event with the would-be family, no ticket touched, no family row', async () => {
    await setMode('observe');
    const t = departure('Jamie Gill', day(10));
    const ev = await hr.onTicketCreated(t.id, 1);
    expect(ev).toMatchObject({ mode: 'observe', outcome: 'recorded', decision: 'create_family', noticeType: 'departure', person: 'Jamie Gill' });
    // QA 12-08 #1: a planned exit has ONE account task.
    expect(ev.details.plan.children.map((c) => c.title)).toEqual(['Laptop', 'Phone', 'iPad', 'Account: disable and decommission']);
    expect(ev.details.plan.accountPlan).toBe('combined');
    expect(ev.summary).toMatch(/^Would: Jamie Gill: offboarding family with 4 children/);
    expect(db.families).toHaveLength(0);
    expect(db.members).toHaveLength(0);
    for (const fn of Object.values(ticketSvc)) expect(fn).not.toHaveBeenCalled();
    expect(linkSvc.setParent).not.toHaveBeenCalled();
    // The same ticket is not recorded twice.
    expect(await hr.onTicketCreated(t.id, 1)).toBeNull();
    expect(db.events).toHaveLength(1);
  });

  // 2 Oct 2026: Shadow has no real families, so follow-ups used to read
  // "no open family". They now find the family Shadow recorded.
  test('shadow: NH tickets, date changes and cancellations act on the family Shadow recorded', async () => {
    await setMode('observe');
    const hire = fsNotice({ subject: 'New Hire: Isabela Sousa', sender: BAMBOO, text: `Start Date: ${day(10)} Employee #: 2371 Position: Engineer Location: Montreal` });
    await hr.onTicketCreated(hire.id, 1);
    const nh = fsNotice({ subject: `NH Laptop - Montreal - CA - isousa - ${day(10)}`, sender: 'isousa@bgcengineering.ca', text: `Start Date: ${day(10)} Username: isousa Full Name: Isabela Sousa ID: 2371 Password: Secret1!` });
    const link = await hr.onTicketCreated(nh.id, 1);
    expect(link).toMatchObject({ decision: 'link_nh', outcome: 'recorded' });
    expect(link.summary).toMatch(/would be linked to the onboarding family.*Shadow recorded/);
    expect(link.summary).not.toMatch(/Secret1/);

    const dep = departure('Jamie Gill', day(10));
    await hr.onTicketCreated(dep.id, 1);
    const change = fsNotice({ subject: "Departure Notification: Jamie Gill's departure date has changed", text: `The departure date has changed from ${day(10)} to ${day(20)} ${PROFILE}` });
    const moved = await hr.onTicketCreated(change.id, 1);
    expect(moved).toMatchObject({ decision: 'move_dates', outcome: 'recorded' });
    expect(moved.summary).toMatch(/would move 5 open tickets/);
    const cancel = fsNotice({ subject: 'Departure Notification: Jamie Gill will no longer be departing', text: `Jamie Gill will no longer be departing ${PROFILE}` });
    const closed = await hr.onTicketCreated(cancel.id, 1);
    expect(closed).toMatchObject({ decision: 'cancel_family', outcome: 'recorded' });
    expect(closed.summary).toMatch(/would close the parent and 4 children/);
    expect(db.families).toHaveLength(0);
    for (const fn of Object.values(ticketSvc)) expect(fn).not.toHaveBeenCalled();
  });

  test('shadow families are listed under People with the children Live would create, linked NH and a cancellation', async () => {
    await setMode('observe');
    const hire = fsNotice({ subject: 'New Hire: Isabela Sousa', sender: BAMBOO, text: `Start Date: ${day(10)} Employee #: 2371 Position: Engineer Location: Montreal` });
    await hr.onTicketCreated(hire.id, 1);
    const nh = fsNotice({ subject: `NH Laptop - Montreal - CA - isousa - ${day(10)}`, sender: 'isousa@x.ca', text: `Start Date: ${day(10)} Username: isousa Full Name: Isabela Sousa ID: 2371` });
    await hr.onTicketCreated(nh.id, 1);
    const dep = departure('Jamie Gill', day(10));
    await hr.onTicketCreated(dep.id, 1);
    await hr.onTicketCreated(fsNotice({ subject: 'Departure Notification: Jamie Gill will no longer be departing', text: `Jamie Gill will no longer be departing ${PROFILE}` }).id, 1);

    const open = await hr.listFamilies(1, { status: 'open' });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ shadow: true, kind: 'onboarding', personName: 'Isabela Sousa', status: 'open', linked: 1, progress: { done: 0, total: 2 } });
    expect(open[0].plannedChildren.map((c) => c.title)).toEqual(['User Creation', 'Laptop and Workstation Setup']);
    expect(open[0].parent).toMatchObject({ id: hire.id });
    const all = await hr.listFamilies(1, {});
    expect(all.find((f) => f.personName === 'Jamie Gill')).toMatchObject({ shadow: true, status: 'cancelled', progress: { total: 4 } });
    expect(await hr.listFamilies(1, { status: 'closed' })).toEqual([]);
    expect(db.families).toHaveLength(0);
  });

  test('shadow: a follow-up for someone Shadow never saw still says "no open family"', async () => {
    await setMode('observe');
    const nh = fsNotice({ subject: `NH Workstation - Perth - AU - nobody - ${day(5)}`, sender: 'nobody@x.ca', text: `Start Date: ${day(5)} Username: nobody Full Name: No Body ID: 9999` });
    expect(await hr.onTicketCreated(nh.id, 1)).toMatchObject({ decision: 'no_family' });
  });

  test('old tickets (history backfill) are ignored', async () => {
    await setMode('live');
    const t = departure('Old Person', '2024-01-10');
    t.createdAt = new Date('2024-01-02T10:00:00Z');
    expect(await hr.onTicketCreated(t.id, 1)).toBeNull();
    expect(db.events).toHaveLength(0);
  });

  test('the hook never throws', async () => {
    await setMode('live');
    prismaMock.ticket.findFirst.mockRejectedValueOnce(new Error('db down'));
    await expect(hr.onTicketCreated(123, 1)).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------- family creation

describe('live: family creation', () => {
  test('standard departure: parent assigned + due, 4 TP-born children linked (one account task), due + assignee per child', async () => {
    await setMode('live');
    const last = day(10);
    const parent = departure('Jamie Gill', last);
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ev).toMatchObject({ mode: 'live', outcome: 'done', decision: 'create_family' });

    // Parent (FS-born): assigned to the parent assignee and due on the last day, via the FS write-back path.
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { assignedTechId: 1 }, expect.objectContaining({ name: 'Ticket Pulse (Onboarding)' }), { familyOwnerBypass: true });
    // QA 11-05 #6: the parent is due a week after the last day.
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { dueBy: dueInstant(cal.addBusinessDays(last, 3, null)) }, expect.anything());

    expect(ticketSvc.createTicket).toHaveBeenCalledTimes(4);
    const inputs = ticketSvc.createTicket.mock.calls.map((c) => c[1]);
    expect(inputs.map((i) => i.subject)).toEqual([
      ...['Laptop', 'Phone', 'iPad'].map((k) => `Child Ticket - ${k} - ${parent.subject}`),
      `Child Ticket - Account: disable and decommission — Jamie Gill - ${parent.subject}`,
    ]);
    const account = inputs[3];
    // QA 12-08 #1: Disable Account's owner and sleep, due on the decommission date (its last step), both steps listed in order.
    expect(account).toMatchObject({ assignedTechId: 2, dueBy: dueInstant(addDays(last, 7)), runAiTriage: false, notifyRequester: false, requesterId: 77 });
    expect(account.description).toMatch(/<ol><li>Disable the account — on the last day, .*<\/li><li>Then decommission it \(Phase II\): retrieve licenses.* — 7 days after the last day, .*<\/li><\/ol>/);
    expect(account.description).toContain(`, ${new Date(`${addDays(last, 7)}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}.`);
    expect(inputs[0]).toMatchObject({ dueBy: dueInstant(last), runAiTriage: true });
    expect(inputs[0].assignedTechId).toBeUndefined();
    expect(linkSvc.setParent).toHaveBeenCalledTimes(4);
    expect(linkSvc.setParent.mock.calls.every((c) => c[2].parentTicketId === parent.id)).toBe(true);

    expect(db.families).toHaveLength(1);
    expect(db.families[0]).toMatchObject({ kind: 'offboarding', parentTicketId: parent.id, employeeId: '1234', personKey: 'jamie gill', afterTheFact: false, template: 'offboarding_standard', status: 'open' });
    expect(db.families[0].details.accountPlan).toBe('combined');
    expect(db.members.filter((m) => m.role === 'child')).toHaveLength(4);
    expect(db.members.find((m) => m.templateKey === 'account')).toMatchObject({ title: 'Account: disable and decommission', dueOffsetDays: 7 });
    expect(db.families[0].details.accountOffsets).toEqual({ disable: 0, decommission: 7 });
    // A summary note on the parent lists the children.
    const parentNote = ticketSvc.addPrivateNote.mock.calls.find((c) => c[0] === parent.id)[2].bodyHtml;
    expect(parentNote).toMatch(/Offboarding organised by Ticket Pulse/);
    expect(parentNote).toMatch(/TP-5000/);
  });

  test('after the fact by date: the notice arrives after the last day → 3 device children, due 5 business days after the notice (QA 11-05 #6), + Phase II', async () => {
    await setMode('live');
    const parent = departure('Kai Lo', day(-3));
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ev.decision).toBe('create_family_after_the_fact');
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].subject.split(' - ')[1])).toEqual(['Laptop', 'Phone', 'iPad', 'Phase II (decommission) — Kai Lo — after-the-fact exit, confirm timing with HR']);
    expect(db.families[0]).toMatchObject({ afterTheFact: true, template: 'offboarding_after_fact' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date());
    // No calendar in this store: Monday to Friday.
    let due = today;
    for (let n = 0; n < 5;) {
      due = addDays(due, 1);
      const dow = new Date(`${due}T12:00:00Z`).getUTCDay();
      if (dow !== 0 && dow !== 6) n += 1;
    }
    // Phase II has no fixed date (QA 12-08 #1).
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].dueBy)).toEqual([dueInstant(due), dueInstant(due), dueInstant(due), undefined]);
    // The parent: a week after the notice.
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { dueBy: dueInstant(cal.addBusinessDays(today, 3, null)) }, expect.anything());
  });

  test('after the fact by "effective immediately", even with a future date', async () => {
    await setMode('live');
    const parent = departure('Ren Wu', day(5), 'This is effective immediately.');
    expect((await hr.onTicketCreated(parent.id, 1)).decision).toBe('create_family_after_the_fact');
    expect(ticketSvc.createTicket).toHaveBeenCalledTimes(4); // 3 devices + Phase II
  });

  test('onboarding: the BambooHR notice is the parent of User Creation (a week before the start, with the notice fields) + Laptop and Workstation Setup', async () => {
    await setMode('live');
    const start = day(20);
    const [y, m, d] = start.split('-');
    const parent = fsNotice({
      subject: 'New Hire: Teddi Hern',
      sender: BAMBOO,
      text: `New Team Member Start Date: ${start} Employee #: 2374 Position: Geologist Employee Status: FTR Location: Calgary Reports To: Maria Cruz View Employee Record`,
    });
    expect(y && m && d).toBeTruthy();
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ev.decision).toBe('create_family');
    expect(ticketSvc.createTicket.mock.calls.map((c) => [c[1].subject, c[1].dueBy])).toEqual([
      ['Child Ticket - User Creation - New Hire: Teddi Hern', dueInstant(addDays(start, -7))],
      ['Child Ticket - Laptop and Workstation Setup - New Hire: Teddi Hern', dueInstant(start)],
    ]);
    const uc = ticketSvc.createTicket.mock.calls[0][1].description;
    expect(uc).toMatch(/^<p>Please create the user account for the following new hire\.<\/p>/);
    for (const line of ['<strong>Name:</strong> Teddi Hern', '<strong>Employee #:</strong> 2374', '<strong>Position:</strong> Geologist', '<strong>Employee status:</strong> FTR', '<strong>Office:</strong> Calgary', '<strong>Reports to:</strong> Maria Cruz']) expect(uc).toContain(line);
    expect(ticketSvc.createTicket.mock.calls[1][1].description).toMatch(/^<p>Please set up the laptop and the workstation/);
    expect(db.families[0]).toMatchObject({ kind: 'onboarding', employeeId: '2374', template: 'onboarding' });
  });

  test('children made before the rename take the new title, subject, intro, fields and due date; owner and edited bodies are kept', async () => {
    const old = [
      { key: 'laptop', title: 'Laptop', dueOffsetDays: 0, assigneeTechIds: [], groupId: null },
      { key: 'workstation', title: 'Workstation', dueOffsetDays: 0, assigneeTechIds: [], groupId: null },
    ];
    const s0 = await hr.getSettings(1);
    await setMode('live', { templates: { ...s0.templates, onboarding: old } });
    const start = day(12);
    const parent = fsNotice({ subject: 'New Hire: Gabe Comet', sender: BAMBOO, text: `New Team Member Start Date: ${start} Employee #: 2400 Position: Engineer Employee Status: FTR Department: Engineering Location: Calgary Reports To: Kim Lee View Employee Record` });
    await hr.onTicketCreated(parent.id, 1);
    const fam = db.families.find((f) => f.parentTicketId === parent.id);
    const kids = db.members.filter((m) => m.familyId === fam.id && m.role === 'child').map((m) => ticketById(m.ticketId));
    expect(kids.map((t) => t.subject)).toEqual(['Child Ticket - Laptop - New Hire: Gabe Comet', 'Child Ticket - Workstation - New Hire: Gabe Comet']);
    kids[0].assignedTechId = 4;
    kids[1].description = '<p>Desk 4B, see Kim.</p>'; // an agent rewrote it
    await setMode('live', { templates: { ...s0.templates, onboarding: [{ ...old[0], title: 'User Creation', dueOffsetDays: -7 }, { ...old[1], title: 'Laptop and Workstation Setup' }] } });
    jest.clearAllMocks();

    const dry = await hr.retitleOnboardingChildren(1);
    expect(dry.map((r) => [r.from, r.to, r.changed])).toEqual([
      ['Laptop', 'User Creation', ['subject', 'description', 'title', `due ${addDays(start, -7)}`]],
      ['Workstation', 'Laptop and Workstation Setup', ['subject', 'title']],
    ]);
    expect(ticketSvc.updateTicketFields).not.toHaveBeenCalled();
    expect(kids[0].subject).toMatch(/Laptop/);

    await hr.retitleOnboardingChildren(1, { dryRun: false });
    expect(kids.map((t) => t.subject)).toEqual(['Child Ticket - User Creation - New Hire: Gabe Comet', 'Child Ticket - Laptop and Workstation Setup - New Hire: Gabe Comet']);
    expect(kids[0].description).toContain('<strong>Department:</strong> Engineering');
    expect(kids[0].description).toMatch(/^<p>Please create the user account/);
    expect(kids[1].description).toBe('<p>Desk 4B, see Kim.</p>');
    expect(kids[0].assignedTechId).toBe(4);
    expect(kids[0].dueBy.toISOString()).toBe(dueInstant(addDays(start, -7)));
    expect(db.members.filter((m) => m.familyId === fam.id && m.role === 'child').map((m) => [m.title, m.dueOffsetDays])).toEqual([['User Creation', -7], ['Laptop and Workstation Setup', 0]]);
    expect(ticketSvc.addPrivateNote.mock.calls.map((c) => c[2].bodyHtml)).toEqual([
      expect.stringMatching(/renamed from Laptop to User Creation, due 7 days before the start date/),
      expect.stringMatching(/renamed from Workstation to Laptop and Workstation Setup\. /),
    ]);
    expect(await hr.retitleOnboardingChildren(1)).toEqual([]); // nothing left to do
  });

  test('a re-sent departure for the same person links to the open family, no new children', async () => {
    await setMode('live');
    const first = departure('Jamie Gill', day(10));
    await hr.onTicketCreated(first.id, 1);
    ticketSvc.createTicket.mockClear();
    const again = fsNotice({ subject: `Copy of ${first.subject}`, text: first.descriptionText });
    const ev = await hr.onTicketCreated(again.id, 1);
    expect(ev.decision).toBe('duplicate_linked');
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect(linkSvc.link).toHaveBeenCalledWith(first.id, 1, { relatedTicketId: again.id, kind: 'related_to' }, expect.anything());
  });

  test('QA 10-27 #6: HR re-sends a new hire with a corrected start date and status: the family follows it, the owners are told', async () => {
    await setMode('live');
    const nh = (start, status) => `New Team Member Start Date: ${start} Employee #: 2200 Position: Junior Intern Employee Status: ${status} Department: Engineering Location: Vancouver Reports To: Kim Lee View Employee Record`;
    const first = fsNotice({ subject: 'New Hire: Sam Rivers', sender: BAMBOO, text: nh(day(12), 'PTR - Part-time Regular') });
    await hr.onTicketCreated(first.id, 1);
    const fam = db.families.find((f) => f.parentTicketId === first.id);
    const kids = db.members.filter((m) => m.familyId === fam.id && m.role === 'child').map((m) => ticketById(m.ticketId));
    for (const k of kids) k.assignedTechId = 4;
    jest.clearAllMocks();

    const to = day(30);
    const again = fsNotice({ subject: 'New Hire: Sam Rivers', sender: BAMBOO, text: nh(to, 'FTR - Full-time Regular') });
    const ev = await hr.onTicketCreated(again.id, 1);
    expect(ev).toMatchObject({ decision: 'hr_correction', outcome: 'done' });
    expect(ev.summary).toMatch(/corrected onboarding notice .*Start date .* → .*Employee status PTR - Part-time Regular → FTR - Full-time Regular/i);
    expect(fam.effectiveDate.toISOString().slice(0, 10)).toBe(to);
    const userCreation = kids.find((t) => t.subject.includes('User Creation'));
    expect(userCreation.dueBy.toISOString()).toBe(dueInstant(addDays(to, -7)));
    expect(userCreation.description).toContain('FTR - Full-time Regular');
    expect(again.status).toBe('Closed');
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    const teams = teamsMock.sendWorkflowMessage.mock.calls[0][0];
    expect(teams.emails).toEqual(expect.arrayContaining(['al@x.ca']));
    expect(teams.body).toMatch(/Start date/);
    expect(mailMock.sendTransactionalEmail).toHaveBeenCalled();
  });

  // Review round 1 (QA 12-16 #2): a re-sent notice with another AD name is a correction.
  test('a re-sent new hire with a different AD name is a correction, and the account task shows the new name', async () => {
    await setMode('live');
    const nh = (ad) => `New Team Member Start Date: ${day(12)} Employee #: 2210 Position: Analyst Employee Status: FTR Department: Engineering Location: Calgary Reports To: Kim Lee AD Name: ${ad} View Employee Record`;
    const first = fsNotice({ subject: 'New Hire: Dana Quill', sender: BAMBOO, text: nh('DQuil') });
    await hr.onTicketCreated(first.id, 1);
    const fam = db.families.find((f) => f.parentTicketId === first.id);
    const kids = db.members.filter((m) => m.familyId === fam.id && m.role === 'child').map((m) => ticketById(m.ticketId));
    jest.clearAllMocks();
    const again = fsNotice({ subject: 'New Hire: Dana Quill', sender: BAMBOO, text: nh('DQuill') });
    const ev = await hr.onTicketCreated(again.id, 1);
    expect(ev).toMatchObject({ decision: 'hr_correction', outcome: 'done' });
    expect(ev.summary).toMatch(/AD name DQuil → DQuill/);
    expect(kids.find((t) => t.subject.includes('User Creation')).description).toContain('<strong>AD name:</strong> DQuill');
  });

  // Review round 2: a first AD name counts; placeholders do not.
  test.each([
    ['a first real AD name is a correction', 'N/A', 'DQuill', 'hr_correction'],
    ['no AD field, then a real one: a correction', null, 'DQuill', 'hr_correction'],
    ['placeholder to placeholder is not', 'N/A', 'TBD', 'duplicate_linked'],
    ['a real AD name going back to a placeholder is not', 'DQuill', '-', 'duplicate_linked'],
  ])('%s', async (_title, before, after, decision) => {
    await setMode('live');
    const nh = (ad) => `New Team Member Start Date: ${day(12)} Employee #: 2211 Position: Analyst Employee Status: FTR Department: Engineering Location: Calgary Reports To: Kim Lee${ad ? ` AD Name: ${ad}` : ''} View Employee Record`;
    const first = fsNotice({ subject: 'New Hire: Remy Vale', sender: BAMBOO, text: nh(before) });
    await hr.onTicketCreated(first.id, 1);
    jest.clearAllMocks();
    const again = fsNotice({ subject: 'New Hire: Remy Vale', sender: BAMBOO, text: nh(after) });
    const ev = await hr.onTicketCreated(again.id, 1);
    expect(ev.decision).toBe(decision);
    if (decision === 'hr_correction') expect(ev.summary).toMatch(/AD name not given → DQuill/);
  });

  test('the very same new-hire notice again is linked and closed, nobody is alerted', async () => {
    await setMode('live');
    const text = `New Team Member Start Date: ${day(12)} Employee #: 2201 Position: Engineer Employee Status: FTR Department: Engineering Location: Calgary Reports To: Kim Lee View Employee Record`;
    const first = fsNotice({ subject: 'New Hire: Ana Wu', sender: BAMBOO, text });
    await hr.onTicketCreated(first.id, 1);
    jest.clearAllMocks();
    const again = fsNotice({ subject: 'New Hire: Ana Wu', sender: BAMBOO, text });
    const ev = await hr.onTicketCreated(again.id, 1);
    expect(ev.decision).toBe('duplicate_linked');
    expect(again.status).toBe('Closed');
    expect(teamsMock.sendWorkflowMessage).not.toHaveBeenCalled();
  });

  test('child descriptions never carry a password from the notice', async () => {
    await setMode('live');
    const parent = departure('Jamie Gill', day(10), 'Temporary password: Spring2026!');
    await hr.onTicketCreated(parent.id, 1);
    for (const call of ticketSvc.createTicket.mock.calls) {
      expect(call[1].description).not.toMatch(/Spring2026|password/i);
      expect(call[1].description).toMatch(/Jamie Gill/);
    }
  });
});

// ---------------------------------------------------------------- changes

async function liveFamily(name = 'Jamie Gill', last = day(10)) {
  await setMode('live');
  const parent = departure(name, last);
  await hr.onTicketCreated(parent.id, 1);
  jest.clearAllMocks();
  return { parent, last, children: db.members.filter((m) => m.role === 'child').map((m) => ticketById(m.ticketId)) };
}

describe('live: date changes and cancellations', () => {
  test('departure date change moves the parent and every OPEN child, with a note on each', async () => {
    const { parent, children } = await liveFamily();
    children[2].status = 'Closed'; // iPad already returned
    const to = day(15);
    const notice = fsNotice({ subject: 'Departure Notification: Jamie Gill departure date has changed', text: `The departure date has changed from ${day(10)} to ${to} for Jamie Gill in the Calgary office. ${PROFILE}` });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'move_dates', outcome: 'done' });
    // Parent (FS-born) through the FS path, children (TP-born) through updateTicketFields.
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { dueBy: dueInstant(cal.addBusinessDays(to, 3, null)) }, expect.anything());
    // (The account task's description is written again too: its step list follows the date.)
    const moved = ticketSvc.updateTicketFields.mock.calls.filter((c) => c[2].dueBy !== undefined).map((c) => [c[0], c[2].dueBy]);
    expect(moved).toHaveLength(3);
    const account = children.find((t) => t.subject.includes('Account: disable and decommission'));
    expect(moved).toContainEqual([account.id, dueInstant(addDays(to, 7))]);
    expect(moved.find((c) => c[0] === children[2].id)).toBeUndefined();
    // Notes: parent + 3 open children + the change notice itself.
    const noted = new Set(ticketSvc.addPrivateNote.mock.calls.map((c) => c[0]));
    expect(noted).toEqual(new Set([parent.id, notice.id, ...children.filter((t) => t.status !== 'Closed').map((t) => t.id)]));
    expect(dbDate(db.families[0].effectiveDate)).toBe(to);
    expect(linkSvc.link).toHaveBeenCalledWith(parent.id, 1, { relatedTicketId: notice.id, kind: 'related_to' }, expect.anything());
  });

  test('a change notice with no open family is recorded and noted, nothing else', async () => {
    await setMode('live');
    const notice = fsNotice({ subject: 'Departure Notification: Nobody Here departure date has changed', text: 'The departure date has changed from 2026-10-01 to 2026-10-08 for Nobody Here in the Calgary office.' });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'no_family', outcome: 'skipped' });
    expect(ticketSvc.updateTicketFields).not.toHaveBeenCalled();
    expect(ticketSvc.addPrivateNote).toHaveBeenCalledWith(notice.id, 1, expect.objectContaining({ bodyHtml: expect.stringMatching(/no open offboarding family/) }), expect.anything());
  });

  test('cancellation closes every open child, then the parent, with a note quoting the notice; closed stay closed', async () => {
    const { parent, children } = await liveFamily();
    children[0].status = 'Closed';
    const notice = fsNotice({ subject: 'Departure Notification: Jamie Gill will no longer be departing', text: 'Jamie Gill will no longer be departing. Please make any necessary changes as required.' });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'cancel_family', outcome: 'done' });
    const closedNative = ticketSvc.changeStatus.mock.calls.map((c) => c[0]);
    expect(closedNative).toHaveLength(3);
    expect(closedNative).not.toContain(children[0].id);
    // The parent closes last (FS-born → FS path).
    const fsClose = ticketSvc.updateFsTicket.mock.calls.find((c) => c[2].status === 'Closed');
    expect(fsClose[0]).toBe(parent.id);
    expect(ticketSvc.updateFsTicket.mock.invocationCallOrder[ticketSvc.updateFsTicket.mock.calls.indexOf(fsClose)])
      .toBeGreaterThan(Math.max(...ticketSvc.changeStatus.mock.invocationCallOrder));
    const note = ticketSvc.addPrivateNote.mock.calls.find((c) => c[0] === children[1].id)[2].bodyHtml;
    expect(note).toMatch(/cancelled/);
    expect(note).toMatch(/will no longer be departing/);
    expect(db.families[0].status).toBe('cancelled');
  });

  test('switch to after the fact closes the account task and puts Phase II (no due date, waits for HR) in its place (QA 12-08 #1)', async () => {
    const { parent } = await liveFamily();
    const out = await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(out.closed.map((c) => c.title)).toEqual(['Account: disable and decommission']);
    expect(out.created).toEqual([expect.objectContaining({ title: 'Phase II (decommission)', ref: expect.stringMatching(/^TP-/) })]);
    expect(db.families[0]).toMatchObject({ afterTheFact: true, template: 'offboarding_after_fact' });
    expect(db.families[0].details.accountPlan).toBe('phase2');
    const input = ticketSvc.createTicket.mock.calls[0][1];
    expect(input).toMatchObject({ subject: `Child Ticket - Phase II (decommission) — Jamie Gill — after-the-fact exit, confirm timing with HR - ${parent.subject}`, assignedTechId: 2 });
    expect(input.dueBy).toBeUndefined();
    expect(db.members.find((m) => m.ticketId === out.created[0].ticketId)).toMatchObject({ role: 'child', templateKey: 'decommission_account' });
    expect(ticketSvc.addPrivateNote).toHaveBeenCalledWith(parent.id, 1, expect.objectContaining({ bodyHtml: expect.stringMatching(/Switched to after the fact.*Phase II \(decommission\), no due date/s) }), expect.anything());
    expect(db.events.at(-1)).toMatchObject({ mode: 'manual', decision: 'switch_after_the_fact', actor: 'vahid@x.ca' });
    await expect(hr.switchToAfterTheFact(db.families[0].id, 1, {})).rejects.toThrow(/already after the fact/);
  });

  test('the family says what a switch to after the fact would close, and nothing once those are closed (QA 10-09 #1)', async () => {
    const { children } = await liveFamily();
    const id = db.families[0].id;
    const before = await hr.getFamily(id, 1);
    expect(before.afterTheFactCloses.map((c) => c.title)).toEqual(['Account: disable and decommission']);
    expect(before.afterTheFactCloses[0]).toMatchObject({ ticketId: expect.any(Number), ref: expect.stringMatching(/^TP-[0-9]+$/) });
    // Each member card carries its origin, so the page can assign through the right route.
    expect(before.members.every((m) => m.ticket.origin === 'ticketpulse')).toBe(true);
    expect(before.parent.origin).toBe('freshservice');
    // The extras are closed (by hand, say): the switch has nothing left to do.
    for (const c of children) if (before.afterTheFactCloses.some((x) => x.ticketId === c.id)) c.status = 'Closed';
    expect((await hr.getFamily(id, 1)).afterTheFactCloses).toEqual([]);
    // Every child closed: still nothing.
    for (const c of children) c.status = 'Closed';
    expect((await hr.getFamily(id, 1)).afterTheFactCloses).toEqual([]);
  });

  test('a family already after the fact offers no switch', async () => {
    await liveFamily();
    const id = db.families[0].id;
    await hr.switchToAfterTheFact(id, 1, { email: 'vahid@x.ca' });
    expect((await hr.getFamily(id, 1)).afterTheFactCloses).toEqual([]);
  });
});

// ---------------------------------------------------------------- NH automation

describe('live: NH automation tickets', () => {
  test('an NH Laptop ticket for a person with an open onboarding family is linked, never a new child, and its password is never quoted', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'New Hire: Jane Doe', sender: BAMBOO, text: `Start Date: ${day(14)} Employee #: 2249 Position: Engineer Employee Status: FTR Location: Brisbane Reports To: Kim Lee` });
    await hr.onTicketCreated(parent.id, 1);
    jest.clearAllMocks();
    const nh = fsNotice({ subject: `NH Laptop - Brisbane - AU - jdoe - ${day(14)}`, sender: 'jdoe@bgcengineering.ca', text: `Start Date: ${day(14)} Username: jdoe Full Name: Jane D. ID: 2249 Email: jdoe@x.ca Password: Hunter2!x Location: Brisbane - AU` });
    const ev = await hr.onTicketCreated(nh.id, 1);
    expect(ev).toMatchObject({ decision: 'link_nh', outcome: 'done' });
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect(linkSvc.link).toHaveBeenCalledWith(parent.id, 1, { relatedTicketId: nh.id, kind: 'related_to' }, expect.anything());
    expect(db.members.find((m) => m.ticketId === nh.id)).toMatchObject({ role: 'linked', templateKey: 'nh_laptop' });
    const all = JSON.stringify([ticketSvc.addPrivateNote.mock.calls, db.events]);
    expect(all).not.toMatch(/Hunter2/);
  });

  test('stop-gap: an NH ticket that repeats a family child is closed as a duplicate, with a note on both', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'New Hire: Jane Doe', sender: BAMBOO, text: `Start Date: ${day(14)} Employee #: 2249 Position: Engineer Employee Status: FTR Location: Brisbane Reports To: Kim Lee` });
    await hr.onTicketCreated(parent.id, 1);
    const laptop = db.members.find((m) => m.role === 'child' && m.templateKey === 'laptop');
    const workstation = db.members.find((m) => m.role === 'child' && m.templateKey === 'workstation');
    jest.clearAllMocks();
    const nh = fsNotice({ subject: `NH Workstation - Brisbane - AU - jdoe - ${day(14)}`, sender: 'jdoe@bgcengineering.ca', text: `Start Date: ${day(14)} Username: jdoe Full Name: Jane D. ID: 2249 Email: jdoe@x.ca Password: Hunter2!x Location: Brisbane - AU` });
    const ev = await hr.onTicketCreated(nh.id, 1);
    expect(ev).toMatchObject({ decision: 'link_nh', outcome: 'done' });
    expect(ev.summary).toMatch(/NH Workstation ticket closed as a duplicate of TP-/);
    // the script ticket is closed, the family child is untouched
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(nh.id, 1, { status: 'Closed' }, expect.objectContaining({ name: 'Ticket Pulse (Onboarding)' }));
    expect(ticketSvc.changeStatus).not.toHaveBeenCalled();
    const noted = ticketSvc.addPrivateNote.mock.calls.map((c) => c[0]);
    expect(noted).toEqual([nh.id, workstation.ticketId]);
    expect(noted).not.toContain(laptop.ticketId);
    const nhNote = ticketSvc.addPrivateNote.mock.calls[0][2].bodyHtml;
    expect(nhNote).toMatch(/same work as TP-/);
    expect(nhNote).toMatch(/Closed as a duplicate/);
    // notes land before the close, so the reason is on the ticket when it shuts
    expect(Math.max(...ticketSvc.addPrivateNote.mock.invocationCallOrder)).toBeLessThan(ticketSvc.updateFsTicket.mock.invocationCallOrder.at(-1));
    expect(JSON.stringify([ticketSvc.addPrivateNote.mock.calls, db.events])).not.toMatch(/Hunter2/);
  });

  test('stop-gap: an NH ticket that is already closed, or that somebody already holds, is linked and left alone', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'New Hire: Jane Doe', sender: BAMBOO, text: `Start Date: ${day(14)} Employee #: 2249 Position: Engineer Employee Status: FTR Location: Brisbane Reports To: Kim Lee` });
    await hr.onTicketCreated(parent.id, 1);
    jest.clearAllMocks();
    const nh = fsNotice({ subject: `NH Laptop - Brisbane - AU - jdoe - ${day(14)}`, sender: 'jdoe@bgcengineering.ca', text: `Start Date: ${day(14)} Username: jdoe Full Name: Jane D. ID: 2249 Email: jdoe@x.ca Location: Brisbane - AU` });
    nh.status = 'Closed';
    const ev = await hr.onTicketCreated(nh.id, 1);
    expect(ev).toMatchObject({ decision: 'link_nh', outcome: 'done' });
    expect(ticketSvc.updateFsTicket.mock.calls.filter((c) => c[2].status === 'Closed')).toHaveLength(0);
    expect(db.members.find((m) => m.ticketId === nh.id)).toMatchObject({ role: 'linked', templateKey: 'nh_laptop' });
    const held = fsNotice({ subject: `NH Workstation - Brisbane - AU - jdoe - ${day(14)}`, sender: 'jdoe@bgcengineering.ca', text: `Start Date: ${day(14)} Username: jdoe Full Name: Jane D. ID: 2249 Email: jdoe@x.ca Location: Brisbane - AU` });
    held.assignedTechId = 2;
    await hr.onTicketCreated(held.id, 1);
    expect(ticketSvc.updateFsTicket.mock.calls.filter((c) => c[2].status === 'Closed')).toHaveLength(0);
    expect(held.status).not.toBe('Closed');
  });
});

// ---------------------------------------------------------------- leave

describe('live: the notice is the ticket (leave / transfer)', () => {
  test('a leave notice is assigned per settings, due on the leave start and parked', async () => {
    await setMode('live', { leave: { assigneeTechId: 4, park: true } });
    const start = day(20);
    const t = fsNotice({ subject: 'On Leave Notification: Vic Camp', text: `New Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date 583 Vancouver Parental Leave ${start} 2027-10-12 Removed Leave Records` });
    const ev = await hr.onTicketCreated(t.id, 1);
    expect(ev).toMatchObject({ decision: 'notice_is_ticket', outcome: 'done' });
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(t.id, 1, { assignedTechId: 4 }, expect.anything(), { familyOwnerBypass: true });
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(t.id, 1, { dueBy: dueInstant(start) }, expect.anything());
    expect(parkSvc.park).toHaveBeenCalledWith(t.id, 1, expect.objectContaining({ kind: 'until_date' }), expect.anything(), { source: 'suggested_hr' });
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect(db.families).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- QA 11-09 #1: leave changes

describe('QA 11-09 #1: an HR change to a leave under way extends the leave IT holds', () => {
  const PERSON = 'Rowan Example';
  const tableBody = ({ start, back, oldStart = null, oldBack = null, emp = 4417 }) => [
    'New Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date',
    `${emp} Vancouver Maternity / Parental Leave ${start}${back ? ` ${back}` : ''}`,
    'Removed Leave Records Employee Number Location Leave Type Expected Leave Date Expected Return Date',
    oldStart ? `${emp} Vancouver Maternity / Parental Leave ${oldStart} ${oldBack}` : '',
  ].join(' ');
  // The earlier FreshService-born notice, parked by the HR park until the old return.
  const heldLeave = ({ back, person = PERSON, ageDays = 300 }) => {
    const t = fsNotice({
      subject: `On Leave Notification: ${person} will be going On Leave`,
      text: `Leave Type: Parental Leave Expected Leave Date: ${day(-ageDays + 30)} Expected Return Date: ${back}`,
      createdAt: new Date(Date.now() - ageDays * 86400e3),
    });
    t.status = 'Pending';
    t.parkedUntil = new Date(`${back}T15:00:00.000Z`);
    db.parks.push({ id: seq++, ticketId: t.id, workspaceId: 1, kind: 'until_date', until: t.parkedUntil, source: 'suggested_hr', reason: 'On leave until (from the HR notice)', endedAt: null });
    return t;
  };
  const notes = (id) => ticketSvc.addPrivateNote.mock.calls.filter(([tid]) => tid === id).map(([, , b]) => b.bodyHtml).join('\n');

  test('the 9 Nov case: start ten months past, return moved later → the held ticket is re-parked to the new return, the notice merged and closed', async () => {
    await setMode('live', { leave: { assigneeTechId: 4, park: true } });
    const start = day(-300);
    const oldBack = day(7);
    const newBack = day(21);
    const held = heldLeave({ back: oldBack });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start, back: newBack, oldStart: start, oldBack }) });

    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'leave_extended', outcome: 'done' });
    expect(ev.details.leave).toMatchObject({ matchedTicketId: held.id, fromReturn: oldBack, toReturn: newBack });
    expect(ev.details.plan.matched.ticketId).toBe(held.id);
    // Re-parked: 08:00 workspace time on the new return, same source, the reason names the change notice.
    expect(parkSvc.park).toHaveBeenCalledTimes(1);
    expect(parkSvc.park).toHaveBeenCalledWith(held.id, 1, {
      kind: 'until_date', until: localInstant(newBack, '08:00:00', 'America/Vancouver'), reason: expect.stringMatching(/^On leave until \w{3} \d{1,2} \(HR change notice #\d+\)$/),
    }, expect.anything(), { source: 'suggested_hr' });
    // The notice: no due date in the past, never parked, closed as merged.
    expect(ticketSvc.updateFsTicket).not.toHaveBeenCalledWith(notice.id, 1, expect.objectContaining({ dueBy: expect.anything() }), expect.anything());
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(notice.id, 1, { status: 'Closed' }, expect.anything());
    expect(notice.status).toBe('Closed');
    expect(held.status).toBe('Pending');
    expect(notes(held.id)).toMatch(/changed Rowan Example's return date from .+ to .+Parked until/);
    expect(notes(notice.id)).toMatch(/Merged into #\d+/);
    expect(linkSvc.link).toHaveBeenCalledWith(held.id, 1, { relatedTicketId: notice.id, kind: 'related_to' }, expect.anything());
    expect(ev.summary).not.toMatch(/lead time/);
  });

  test('no leave ticket held for the person → the notice is the ticket, due and parked on the return', async () => {
    await setMode('live', { leave: { assigneeTechId: 4, park: true } });
    const newBack = day(21);
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-300), back: newBack, oldStart: day(-300), oldBack: day(7) }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'notice_is_ticket', outcome: 'done' });
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(notice.id, 1, { dueBy: dueInstant(newBack) }, expect.anything());
    expect(parkSvc.hrSuggestion).not.toHaveBeenCalled();
    expect(parkSvc.park).toHaveBeenCalledWith(notice.id, 1, {
      kind: 'until_date', until: localInstant(newBack, '08:00:00', 'America/Vancouver'), reason: expect.stringMatching(/^On leave until .+ \(from the HR notice\)$/),
    }, expect.anything(), { source: 'suggested_hr' });
    expect(notice.status).toBe('Open');
    expect(ev.summary).toMatch(/due on the return/);
  });

  test('the return moved EARLIER (still ahead) → the held ticket is re-parked to the earlier date', async () => {
    await setMode('live', { leave: { park: true } });
    const oldBack = day(40);
    const newBack = day(14);
    const held = heldLeave({ back: oldBack });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-200), back: newBack, oldStart: day(-200), oldBack }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'leave_shortened', outcome: 'done' });
    expect(parkSvc.park).toHaveBeenCalledWith(held.id, 1, expect.objectContaining({ until: localInstant(newBack, '08:00:00', 'America/Vancouver') }), expect.anything(), { source: 'suggested_hr' });
    expect(notice.status).toBe('Closed');
  });

  test('a leave start already past and no return date → not parked, no due date, a warning, and the summary claims no park', async () => {
    await setMode('live', { leave: { assigneeTechId: 4, park: true } });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-30), back: null }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'notice_is_ticket', outcome: 'done' });
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(ticketSvc.updateFsTicket).not.toHaveBeenCalledWith(notice.id, 1, expect.objectContaining({ dueBy: expect.anything() }), expect.anything());
    expect(ev.details.warnings.join(' ')).toMatch(/already past.+no due date, not parked/);
    expect(ev.summary).not.toMatch(/parked until/);
    expect(notes(notice.id)).not.toMatch(/parked until/);
  });

  test('an ordinary leave that has not begun is unchanged: due on the start, parked by its lead time (even when HR changed its dates)', async () => {
    await setMode('live', { leave: { park: true } });
    const start = day(20);
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start, back: day(200), oldStart: day(10), oldBack: day(190) }) });
    heldLeave({ back: day(190), ageDays: 20 });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'notice_is_ticket', outcome: 'done' });
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(notice.id, 1, { dueBy: dueInstant(start) }, expect.anything());
    expect(parkSvc.hrSuggestion).toHaveBeenCalledWith(notice.id, 1);
    expect(parkSvc.park).toHaveBeenCalledWith(notice.id, 1, expect.objectContaining({ until: '2026-10-19T15:00:00.000Z' }), expect.anything(), { source: 'suggested_hr' });
    expect(ev.summary).toMatch(/parked until its lead time/);
  });

  test('a lead-time park that is not usable is not claimed in the summary', async () => {
    await setMode('live', { leave: { park: true } });
    parkSvc.hrSuggestion.mockResolvedValueOnce({ usable: false, until: '2027-09-01T15:00:00.000Z', wakeDate: '2027-09-01', reason: 'x' });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(300), back: day(400) }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(ev.summary).toMatch(/not parked: its lead time/);
    expect(ev.summary).not.toMatch(/parked until its lead time/);
  });

  test('several open leave tickets for the person → nothing moved, a warning, the notice stays open', async () => {
    await setMode('live', { leave: { park: true } });
    heldLeave({ back: day(7) });
    heldLeave({ back: day(9), ageDays: 200 });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-300), back: day(21), oldStart: day(-300), oldBack: day(7) }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'leave_change_ambiguous', outcome: 'skipped' });
    expect(ev.details.warnings.join(' ')).toMatch(/2 open leave tickets/);
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(notice.status).toBe('Open');
  });

  test('a leave ticket of somebody else, or one already closed, is never matched', async () => {
    await setMode('live', { leave: { park: true } });
    heldLeave({ back: day(7), person: 'Rowan Exampleton' });
    const closed = heldLeave({ back: day(7) });
    closed.status = 'Closed';
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-300), back: day(21), oldStart: day(-300), oldBack: day(7) }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev.decision).toBe('notice_is_ticket');
    expect(parkSvc.park).toHaveBeenCalledWith(notice.id, 1, expect.anything(), expect.anything(), { source: 'suggested_hr' });
  });

  test('Shadow records what Live would do and touches nothing', async () => {
    await setMode('observe');
    const held = heldLeave({ back: day(7) });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-300), back: day(21), oldStart: day(-300), oldBack: day(7) }) });
    const ev = await hr.onTicketCreated(notice.id, 1);
    expect(ev).toMatchObject({ decision: 'leave_extended', outcome: 'recorded' });
    expect(ev.details.plan.matched.ticketId).toBe(held.id);
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(ticketSvc.updateFsTicket).not.toHaveBeenCalled();
  });

  test('the dry-run script replays a recorded notice through the new planner and writes nothing', async () => {
    await setMode('live', { leave: { park: true } });
    const held = heldLeave({ back: day(7) });
    const notice = fsNotice({ subject: `On Leave Notification: ${PERSON}`, text: tableBody({ start: day(-300), back: day(21), oldStart: day(-300), oldBack: day(7) }) });
    db.events.push({ id: seq++, workspaceId: 1, ticketId: notice.id, mode: 'live', noticeType: 'leave', decision: 'notice_is_ticket', outcome: 'done', summary: 'Rowan Example: leave — the notice is the ticket, due Mon, Jan 12, 2026, parked until its lead time', person: PERSON, details: {}, createdAt: new Date() });
    jest.clearAllMocks();
    const { replayLeaveNotices } = await import('../scripts/hr-leave-change-dryrun.mjs');
    const rows = await replayLeaveNotices(prismaMock, hr, { workspaceId: 1, days: 90 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ticketId: notice.id, old: { decision: 'notice_is_ticket' }, next: { decision: 'leave_extended', matched: { ticketId: held.id }, toReturn: day(21) } });
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(ticketSvc.updateFsTicket).not.toHaveBeenCalled();
    expect(ticketSvc.addPrivateNote).not.toHaveBeenCalled();
    expect(prismaMock.hrLifecycleEvent.create).not.toHaveBeenCalled();
  });

  describe('the planner (pure)', () => {
    const c = (over = {}) => ({ type: 'leave', person: PERSON, noticeDate: '2026-11-09', leaveStart: '2026-01-12', returnDate: '2026-11-30', leaveChange: true, removedLeaveStart: '2026-01-12', removedReturnDate: '2026-11-16', ...over });
    const held = { ticketId: 7, ref: '#240100', origin: 'freshservice', parked: true, parkDate: '2026-11-16', parkSource: 'suggested_hr', dueDate: null, returnDate: '2026-11-16' };
    const now = new Date('2026-11-09T18:00:00Z');

    test('the 9 Nov fixture: leave_extended from Nov 16 to Nov 30, re-parked at 08:00', () => {
      const p = planLeaveNotice({ c: c(), side: { park: true }, noticeTicketId: 9, noticeRef: '#240200', candidates: [held], today: '2026-11-09', now, timeZone: 'America/Vancouver' });
      expect(p).toMatchObject({ decision: 'leave_extended', fromReturn: '2026-11-16', toReturn: '2026-11-30', matched: { ticketId: 7 }, notice: { close: true } });
      expect(p.repark).toMatchObject({ until: localInstant('2026-11-30', '08:00:00', 'America/Vancouver'), reason: 'On leave until Nov 30 (HR change notice #240200)', source: 'suggested_hr', capped: false });
    });

    test('a return moved into the past wakes the held ticket instead of parking it', () => {
      const p = planLeaveNotice({ c: c({ returnDate: '2026-11-05' }), side: { park: true }, candidates: [held], today: '2026-11-09', now });
      expect(p).toMatchObject({ decision: 'leave_shortened', repark: null, wake: true });
    });

    test('the same return again is a repeat: merged, nothing moved', () => {
      const p = planLeaveNotice({ c: c({ returnDate: '2026-11-16' }), side: { park: true }, candidates: [held], today: '2026-11-09', now });
      expect(p.decision).toBe('leave_repeat');
    });

    test('a due date that was the old return follows it; a person\'s own due date stays', () => {
      expect(planLeaveNotice({ c: c(), candidates: [{ ...held, dueDate: '2026-11-16' }], today: '2026-11-09', now }).moveDue).toBe('2026-11-30');
      expect(planLeaveNotice({ c: c(), candidates: [{ ...held, dueDate: '2026-12-01' }], today: '2026-11-09', now }).moveDue).toBeNull();
    });

    test('a return more than six months out holds as long as a park can', () => {
      const p = planLeaveNotice({ c: c({ returnDate: '2027-09-30' }), candidates: [], today: '2026-11-09', now, side: { park: true } });
      expect(p.notice.returnPark).toMatchObject({ capped: true });
      expect(new Date(p.notice.returnPark.until).getTime()).toBeLessThan(now.getTime() + 184 * 86400e3);
    });

    test('what counts as a change to a leave under way', () => {
      expect(isLeaveChange(c())).toBe(true);
      expect(isLeaveChange(c({ leaveChange: undefined }))).toBe(true); // start past + return
      expect(isLeaveChange(c({ leaveStart: '2026-12-01' }))).toBe(false); // not begun: the start rule
      expect(isLeaveChange(c({ leaveChange: undefined, returnDate: null }))).toBe(false);
      expect(isLeaveChange({ type: 'leave_change', changed: 'return', date: '2026-12-01' })).toBe(true);
      expect(isLeaveChange({ type: 'leave_change', changed: 'leave', date: '2026-12-01' })).toBe(false);
    });
  });
});

// ---------------------------------------------------------------- reads

test('families list shows progress n/m and the parent card', async () => {
  const { children } = await liveFamily();
  children[0].status = 'Closed';
  const [f] = await hr.listFamilies(1);
  expect(f).toMatchObject({ personName: 'Jamie Gill', kind: 'offboarding', status: 'open', progress: { done: 1, total: 4 } });
  expect(f.parent.ref).toMatch(/^#\d+$/);
  const detail = await hr.getFamily(f.id, 1);
  expect(detail.members).toHaveLength(4);
  expect(detail.members[0]).toMatchObject({ role: 'child', key: 'laptop', closed: true });
});

function dbDate(d) {
  return d instanceof Date ? d.toISOString().slice(0, 10) : d;
}

// ---------------------------------------------------------------- several people per child

const departureOf = (name, last, empId) => fsNotice({
  subject: `Departure Notification: ${name} from the Calgary office will be departing`,
  text: `Hello, Name: ${name} Office: Calgary Departure Date: ${last} Bamboo Profile : https://bgcengineering.bamboohr.com/employees/employee.php?id=${empId}&page=2096`,
});

describe('several people on one child', () => {
  const sharePhone = async () => {
    const list = (await hr.getSettings(1)).templates.offboarding_standard;
    return hr.updateSettings(1, {
      mode: 'live',
      templates: { offboarding_standard: list.map((i) => (i.key === 'phone' ? { ...i, assigneeTechId: 3, assigneeTechIds: [3, 4] } : i)) },
    }, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
  };
  const phoneOwner = (parent) => ticketSvc.createTicket.mock.calls.map((c) => c[1]).find((i) => i.subject === `Child Ticket - Phone - ${parent.subject}`).assignedTechId;

  test('the list is saved, audited as one change, and bounded', async () => {
    const { settings, changes } = await sharePhone();
    expect(settings.templates.offboarding_standard.find((i) => i.key === 'phone')).toMatchObject({ assigneeTechId: 3, assigneeTechIds: [3, 4] });
    expect(changes).toEqual(expect.arrayContaining([{ field: 'templates.offboarding_standard[phone].assigneeTechIds', before: [3], after: [3, 4] }]));
    expect(changes.some((c) => c.field.endsWith('[phone].assigneeTechId'))).toBe(false);
    const list = settings.templates.offboarding_standard;
    await expect(hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'phone' ? { ...i, assigneeTechIds: [3, 999] } : i)) } })).rejects.toThrow(/active technician/);
    await expect(hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'phone' ? { ...i, assigneeTechIds: [3, 4, 1, 2, 3, 4, 1, 2] } : i)) } })).resolves.toBeTruthy(); // repeats collapse
  });

  test('a page that only knows the single field still changes the person', async () => {
    const list = (await hr.getSettings(1)).templates.offboarding_standard; // phone: [3]
    const { settings } = await hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'phone' ? { ...i, assigneeTechId: 4 } : i)) } });
    expect(settings.templates.offboarding_standard.find((i) => i.key === 'phone')).toMatchObject({ assigneeTechId: 4, assigneeTechIds: [4] });
  });

  test('they take turns, one ticket each time', async () => {
    await sharePhone();
    const owners = [];
    for (const [i, name] of ['Ann One', 'Bob Two', 'Cy Three'].entries()) {
      const parent = departureOf(name, day(10), 3000 + i);
      await hr.onTicketCreated(parent.id, 1);
      owners.push(phoneOwner(parent));
    }
    expect(owners).toEqual([3, 4, 3]);
    expect(ticketSvc.createTicket.mock.calls.filter((c) => /Child Ticket - Phone/.test(c[1].subject))).toHaveLength(3);
  });

  test('someone off today is skipped; if everyone is off the turn stands', async () => {
    await sharePhone();
    db.leaves.push({ technicianId: 3, isFullDay: true });
    const a = departureOf('Ann One', day(10), 3001);
    await hr.onTicketCreated(a.id, 1);
    expect(phoneOwner(a)).toBe(4);
    db.leaves.push({ technicianId: 4, isFullDay: true });
    const b = departureOf('Bob Two', day(10), 3002);
    await hr.onTicketCreated(b.id, 1);
    expect(phoneOwner(b)).toBe(3);
  });
});

// ---------------------------------------------------------------- organise now

describe('organise now: existing tickets are taken in, only the missing ones created', () => {
  const fsChild = (parent, title, status = 'Open', sep = ' - ') => {
    const t = fsNotice({ subject: `Child Ticket - ${title}${sep}${parent.subject}`, text: 'Please take the necessary steps' });
    t.status = status;
    return t;
  };

  test('a departure FreshService already organised: its children join, the gaps are filled, the parent goes to the Comings & Goings owner', async () => {
    await setMode('live');
    const parent = departure('Matt Lin', day(8));
    parent.assignedTechId = 4;
    const laptop = fsChild(parent, 'Laptop');
    const phone = fsChild(parent, 'Phone', 'Pending', '- '); // FreshService's own spacing
    const disable = fsChild(parent, 'Disable Account', 'Closed');
    fsChild(departureOf('Somebody Else', day(8), 4321), 'Laptop');
    jest.clearAllMocks();

    const r = await hr.organise(parent.id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(r).toMatchObject({ outcome: 'done', warnings: [] });
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].subject)).toEqual([
      `Child Ticket - iPad - ${parent.subject}`, `Child Ticket - Decommissioning Account - ${parent.subject}`,
    ]);
    const fam = db.families.find((f) => f.parentTicketId === parent.id);
    const members = db.members.filter((m) => m.familyId === fam.id);
    expect(members.map((m) => [m.templateKey, m.role]).sort()).toEqual([
      ['decommission_account', 'child'], ['disable_account', 'child'], ['ipad', 'child'], ['laptop', 'child'], ['phone', 'child'],
    ]);
    expect(members.filter((m) => [laptop.id, phone.id, disable.id].includes(m.ticketId))).toHaveLength(3);
    // QA 12-18 #4: the notice already had an owner (4), and still goes to the
    // Comings & Goings owner (1). Its due date was blank: set.
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { assignedTechId: 1 }, expect.anything(), { familyOwnerBypass: true });
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { dueBy: dueInstant(cal.addBusinessDays(day(8), 3, null)) }, expect.anything());
    const note = ticketSvc.addPrivateNote.mock.calls.find((c) => c[0] === parent.id)[2].bodyHtml;
    expect(note).toMatch(/Laptop \(already existed\)/);
    expect(note).toMatch(/Disable Account \(already existed, closed\)/);
    const ev = db.events.at(-1);
    expect(ev).toMatchObject({ mode: 'live', decision: 'create_family', outcome: 'done', actor: 'vahid@x.ca' });
    expect(ev.details.adopted).toHaveLength(3);
    expect(ev.summary).toMatch(/3 existing tickets taken in/);

    await expect(hr.organise(parent.id, 1)).rejects.toThrow(/already has a family/);
    // A later date change moves the taken-in children too.
    jest.clearAllMocks();
    const change = fsNotice({ subject: 'Departure Notification: Matt Lin departure date has changed', text: `The departure date has changed from ${day(8)} to ${day(12)} for Matt Lin in the Calgary office. ${PROFILE}` });
    const moved = await hr.onTicketCreated(change.id, 1);
    expect(moved.decision).toBe('move_dates');
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(laptop.id, 1, { dueBy: dueInstant(day(12)) }, expect.anything());
    expect(ticketSvc.updateFsTicket.mock.calls.some((c) => c[0] === disable.id)).toBe(false); // closed stays closed
  });

  test('a new hire whose NH Laptop ticket exists: it is the Laptop and Workstation Setup child, only User Creation is created, no password travels', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'New Hire: Jane Doe', sender: BAMBOO, text: `Start Date: ${day(14)} Employee #: 2249 Position: Engineer Employee Status: FTR Location: Brisbane Reports To: Kim Lee` });
    const nh = fsNotice({ subject: `NH Laptop - Brisbane - AU - jdoe - ${day(14)}`, sender: 'jdoe@bgcengineering.ca', text: `Start Date: ${day(14)} Username: jdoe Full Name: Jane D. ID: 2249 Email: jdoe@x.ca Password: Hunter2!` });
    fsNotice({ subject: `NH Laptop - Brisbane - AU - other - ${day(14)}`, sender: 'o@bgcengineering.ca', text: 'Full Name: Other Person ID: 7777 Email: o@x.ca' });
    jest.clearAllMocks();
    const r = await hr.organise(parent.id, 1, { email: 'vahid@x.ca' });
    expect(r.outcome).toBe('done');
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].subject)).toEqual(['Child Ticket - User Creation - New Hire: Jane Doe']);
    expect(db.members.find((m) => m.ticketId === nh.id)).toMatchObject({ role: 'child', templateKey: 'workstation', title: 'Laptop and Workstation Setup' });
    expect(linkSvc.link).toHaveBeenCalledWith(parent.id, 1, { relatedTicketId: nh.id, kind: 'related_to' }, expect.anything());
    expect(ticketSvc.addPrivateNote.mock.calls.some((c) => c[0] === nh.id)).toBe(false);
    expect(JSON.stringify([ticketSvc.addPrivateNote.mock.calls, ticketSvc.createTicket.mock.calls, db.events])).not.toMatch(/Hunter2/);
  });

  test('refused in Shadow, and for anything that is not a departure or new-hire notice', async () => {
    await setMode('observe');
    const parent = departure('Matt Lin', day(8));
    await expect(hr.organise(parent.id, 1)).rejects.toThrow(/Live first/);
    await setMode('live');
    const leave = fsNotice({ subject: 'On Leave Notification: Pat Kim', text: `Expected Leave Date: ${day(5)} Expected Return Date: ${day(40)}` });
    await expect(hr.organise(leave.id, 1)).rejects.toThrow(/Only a departure or new-hire notice/);
    await expect(hr.organise(999999, 1)).rejects.toThrow(/not found/i);
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
  });

  test('candidates: open notices with no family, with what would be taken in and created; People stops listing Shadow once Live', async () => {
    await setMode('observe');
    const shadowed = departure('Matt Lin', day(8));
    await hr.onTicketCreated(shadowed.id, 1);
    expect((await hr.listFamilies(1)).some((f) => f.shadow)).toBe(true);
    await setMode('live');
    expect(await hr.listFamilies(1)).toEqual([]);

    fsChild(shadowed, 'Laptop');
    const hire = fsNotice({ subject: 'New Hire: Jane Doe', sender: BAMBOO, text: `Start Date: ${day(14)} Employee #: 2249 Position: Engineer Employee Status: FTR Location: Brisbane Reports To: Kim Lee` });
    const closed = departureOf('Gone Already', day(-30), 3101);
    closed.status = 'Closed';
    const organised = departureOf('Has Family', day(9), 3102);
    await hr.onTicketCreated(organised.id, 1);
    jest.clearAllMocks();

    const list = await hr.candidates(1);
    expect(list.map((c) => c.personName).sort()).toEqual(['Jane Doe', 'Matt Lin']);
    const matt = list.find((c) => c.personName === 'Matt Lin');
    expect(matt).toMatchObject({ ticketId: shadowed.id, kind: 'offboarding', effectiveDate: day(8) });
    expect(matt.existing.map((x) => x.title)).toEqual(['Laptop']);
    expect(matt.toCreate.map((x) => x.title)).toEqual(['Phone', 'iPad', 'Account: disable and decommission']);
    expect(list.find((c) => c.ticketId === hire.id).toCreate.map((x) => x.title)).toEqual(['User Creation', 'Laptop and Workstation Setup']);
    // Reads only.
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect(ticketSvc.addPrivateNote).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- new hires by office

describe('new hires by office', () => {
  const hire = (name, office, empId, start = day(20)) => fsNotice({
    subject: `New Hire: ${name}`,
    sender: BAMBOO,
    text: `New Team Member Start Date: ${start} Employee #: ${empId} Position: Geologist Employee Status: FTR Location: ${office} Reports To: Maria Cruz View Employee Record`,
  });
  const ROUTING = {
    offices: [
      { label: 'Vancouver and vicinity', match: ['Vancouver', 'Kamloops'], assigneeTechIds: [3, 4] },
      { label: 'Calgary', match: 'Calgary, Edmonton', assigneeTechIds: [2] },
    ],
    fallbackTechIds: [1],
  };
  const owners = (parent) => ticketSvc.createTicket.mock.calls.map((c) => c[1]).filter((i) => i.subject.endsWith(parent.subject)).map((i) => [i.assignedTechId, i.runAiTriage]);

  test('seeded from the team by name; saved lists are validated and audited', async () => {
    const seeded = (await hr.getSettings(1)).officeRouting;
    expect(seeded.offices.map((o) => o.key)).toEqual(['vancouver', 'toronto', 'calgary', 'ottawa', 'halifax']);
    expect(seeded.offices.find((o) => o.key === 'calgary').match).toEqual(['Calgary', 'Edmonton']);
    expect(seeded.offices.find((o) => o.key === 'toronto').match).toEqual(['Toronto', 'Kingston']);
    expect(seeded.offices[0]).toMatchObject({ label: 'Vancouver and vicinity', assigneeTechIds: [4] }); // only Adrian Lo exists in this team
    expect(seeded.fallbackTechIds).toEqual([4]);

    const { settings, changes } = await hr.updateSettings(1, { officeRouting: ROUTING }, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(settings.officeRouting.offices.map((o) => [o.key, o.match, o.assigneeTechIds])).toEqual([
      ['vancouver_and_vicinity', ['Vancouver', 'Kamloops'], [3, 4]], ['calgary', ['Calgary', 'Edmonton'], [2]],
    ]);
    expect(changes.map((c) => c.field)).toEqual(expect.arrayContaining(['officeRouting[vancouver]', 'officeRouting[calgary].label', 'officeRouting[calgary].assigneeTechIds', 'officeRouting.fallbackTechIds']));
    // The lists survive a save of something else.
    await hr.updateSettings(1, { mode: 'observe' });
    expect((await hr.getSettings(1)).officeRouting.fallbackTechIds).toEqual([1]);

    await expect(hr.updateSettings(1, { officeRouting: { offices: [{ label: 'X', match: [], assigneeTechIds: [] }] } })).rejects.toThrow(/at least one office name/);
    await expect(hr.updateSettings(1, { officeRouting: { offices: [{ label: 'X', match: ['x'], assigneeTechIds: [999] }] } })).rejects.toThrow(/active technician/);
    await expect(hr.updateSettings(1, { officeRouting: { offices: 'nope' } })).rejects.toThrow(/must be a list/);
  });

  test('both children of a hire go to ONE person of the office, in turn; other offices are fair grab; no AI run', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: ROUTING });
    const a = hire('Ann One', 'Vancouver', 3001);
    const b = hire('Bob Two', 'Vancouver - Software', 3002);
    const c = hire('Cy Three', 'Kamloops', 3003);
    const d = hire('Di Four', 'Edmonton', 3004);
    const e = hire('Ed Five', 'Brisbane', 3005);
    for (const t of [a, b, c, d, e]) await hr.onTicketCreated(t.id, 1);
    expect(owners(a)).toEqual([[3, false], [3, false]]);
    expect(owners(b)).toEqual([[4, false], [4, false]]);
    expect(owners(c)).toEqual([[3, false], [3, false]]);
    expect(owners(d)).toEqual([[2, false], [2, false]]);
    expect(owners(e)).toEqual([[1, false], [1, false]]);
  });

  // 13 Nov 2026: Andrew Fong was the whole Toronto list when he left. Lydia
  // Fang's two children were refused and the family stayed empty.
  test('someone who has left is skipped: the office falls through to anyone else, and says so', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: ROUTING });
    db.technicians.find((t) => t.id === 2).isActive = false; // the whole Calgary list
    db.technicians.find((t) => t.id === 3).isActive = false; // one of two in Vancouver
    const d = hire('Di Four', 'Edmonton', 3004);
    const a = hire('Ann One', 'Vancouver', 3001);
    await hr.onTicketCreated(d.id, 1);
    await hr.onTicketCreated(a.id, 1);
    expect(owners(d)).toEqual([[1, false], [1, false]]);
    expect(owners(a)).toEqual([[4, false], [4, false]]);
    const ev = db.events.find((e) => e.ticketId === d.id);
    expect(ev.details.plan.children[0].byOffice).toMatch(/nobody on its list is active/);
    expect(ev.details.warnings).toEqual([]);
  });

  test('an owner the ticket service refuses never costs the child: it is created with no owner', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: ROUTING });
    const real = ticketSvc.createTicket.getMockImplementation();
    ticketSvc.createTicket.mockImplementation(async (ws, input) => {
      if (input.assignedTechId === 2) throw new Error('Technician not found in this workspace');
      return real(ws, input);
    });
    try {
      const d = hire('Di Four', 'Calgary', 3004);
      await hr.onTicketCreated(d.id, 1);
      const fam = db.families.at(-1);
      const kids = db.members.filter((m) => m.familyId === fam.id && m.role === 'child').map((m) => ticketById(m.ticketId));
      expect(kids).toHaveLength(2);
      expect(kids.map((k) => k.assignedTechId)).toEqual([null, null]);
      expect(kids.every((k) => k.internalCategoryId !== null)).toBe(true);
      const ev = db.events.find((e) => e.ticketId === d.id);
      expect(ev.details.warnings.filter((w) => /owner was refused/.test(w))).toHaveLength(2);
      expect(ev.details.warnings.some((w) => /not created/.test(w))).toBe(false);
    } finally {
      ticketSvc.createTicket.mockImplementation(real);
    }
  });

  test('a family left with no tickets counts as not organised, and Organise starts it over', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: ROUTING });
    const d = hire('Di Four', 'Calgary', 3004);
    db.families.push({ id: 900, workspaceId: 1, kind: 'onboarding', status: 'open', parentTicketId: d.id, personKey: 'di four', employeeId: '3004', _count: { members: 0 } });
    prismaMock.hrLifecycleFamily.delete = jest.fn(async ({ where }) => { db.families = db.families.filter((f) => f.id !== where.id); });
    prismaMock.hrLifecycleFamilyMember.count = jest.fn(async ({ where }) => db.members.filter((m) => m.familyId === where.familyId).length);
    expect((await hr.candidates(1)).map((c) => c.ticketId)).toContain(d.id);
    const r = await hr.organise(d.id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(prismaMock.hrLifecycleFamily.delete).toHaveBeenCalledWith({ where: { id: 900 } });
    expect(r.familyId).not.toBe(900);
    expect(db.members.filter((m) => m.familyId === r.familyId && m.role === 'child')).toHaveLength(2);
  });

  test('a child with its own default assignee keeps it; an office with nobody listed falls back to AI routing', async () => {
    const list = (await hr.getSettings(1)).templates.onboarding;
    await hr.updateSettings(1, {
      mode: 'live',
      officeRouting: { offices: [{ label: 'Vancouver', match: ['Vancouver'], assigneeTechIds: [3] }, { label: 'Toronto', match: ['Toronto'], assigneeTechIds: [] }], fallbackTechIds: [] },
      templates: { onboarding: list.map((i) => (i.key === 'workstation' ? { ...i, assigneeTechId: 2, assigneeTechIds: [2] } : i)) },
    });
    const a = hire('Ann One', 'Vancouver', 3001);
    const t = hire('Tor Onto', 'Toronto', 3002);
    await hr.onTicketCreated(a.id, 1);
    await hr.onTicketCreated(t.id, 1);
    expect(owners(a)).toEqual([[3, false], [2, false]]);
    expect(owners(t)).toEqual([[undefined, true], [2, false]]);
  });

  test('reassign by office: children held outside the list move to one list person; a list member who already holds one is kept', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: { offices: [], fallbackTechIds: [] } });
    const a = hire('Ann One', 'Vancouver', 3001);
    await hr.onTicketCreated(a.id, 1); // no lists yet: AI routing
    const fam = db.families.at(-1);
    const kids = db.members.filter((m) => m.familyId === fam.id).map((m) => ticketById(m.ticketId));
    kids[0].assignedTechId = 2; // somebody outside the office
    kids[1].assignedTechId = 4; // already an office person
    await hr.updateSettings(1, { officeRouting: ROUTING });
    jest.clearAllMocks();

    const r = await hr.rerouteFamily(fam.id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(r).toMatchObject({ assignee: { id: 4, name: 'Adrian Lo' }, office: 'Vancouver and vicinity', warnings: [] });
    expect(r.moved.map((m) => m.ticketId)).toEqual([kids[0].id]);
    expect(kids.map((k) => k.assignedTechId)).toEqual([4, 4]);
    expect(ticketSvc.assignTicket).toHaveBeenCalledTimes(1);
    expect(ticketSvc.addPrivateNote.mock.calls[0][2].bodyHtml).toMatch(/assigned to Adrian Lo by office \(Vancouver and vicinity\), by Vahid Haeri/);
    expect(db.events.at(-1)).toMatchObject({ mode: 'manual', decision: 'reroute_office', outcome: 'done', actor: 'vahid@x.ca' });

    // Nothing left to move; a departure is refused.
    expect((await hr.rerouteFamily(fam.id, 1)).moved).toEqual([]);
    const dep = departureOf('Matt Lin', day(8), 4444);
    await hr.onTicketCreated(dep.id, 1);
    await expect(hr.rerouteFamily(db.families.at(-1).id, 1)).rejects.toThrow(/Only a new hire/);
  });
});

describe('new hires by office: the edges', () => {
  const hire = (name, office, empId) => fsNotice({
    subject: `New Hire: ${name}`,
    sender: BAMBOO,
    text: `New Team Member Start Date: ${day(20)} Employee #: ${empId} Position: Geologist Employee Status: FTR Location: ${office} Reports To: Maria Cruz View Employee Record`,
  });
  const owners = (parent) => ticketSvc.createTicket.mock.calls.map((c) => c[1]).filter((i) => i.subject.endsWith(parent.subject)).map((i) => i.assignedTechId);

  test('the office team first; when every one of them is off today, anyone else', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: { offices: [{ label: 'Calgary and Edmonton', match: ['Calgary', 'Edmonton'], assigneeTechIds: [2] }], fallbackTechIds: [2, 3, 4] } });
    const a = hire('Ann One', 'Edmonton', 3001);
    await hr.onTicketCreated(a.id, 1);
    expect(owners(a)).toEqual([2, 2]);
    db.leaves.push({ technicianId: 2, isFullDay: true });
    const b = hire('Bob Two', 'Edmonton', 3002);
    await hr.onTicketCreated(b.id, 1);
    expect(owners(b)).toEqual([3, 3]); // not 2 (off), the next of the others
  });

  test('reassign by office hands a hire to whoever holds the fewest open new-hire tickets', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: { offices: [], fallbackTechIds: [] } });
    const fams = [];
    for (const [i, name] of ['Ann One', 'Bob Two', 'Cy Three', 'Di Four'].entries()) {
      const t = hire(name, 'Vancouver', 3001 + i);
      await hr.onTicketCreated(t.id, 1);
      const fam = db.families.at(-1);
      fams.push(fam);
      for (const m of db.members.filter((x) => x.familyId === fam.id)) ticketById(m.ticketId).assignedTechId = 1; // all with somebody outside
    }
    await hr.updateSettings(1, { officeRouting: { offices: [{ label: 'Vancouver', match: ['Vancouver'], assigneeTechIds: [3, 4] }], fallbackTechIds: [] } });
    const got = [];
    for (const f of fams) got.push((await hr.rerouteFamily(f.id, 1)).assignee.id);
    expect(got).toEqual([3, 4, 3, 4]);
  });

  test('the People list says who holds the children and carries the e-mail of the person for their photo', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: { offices: [{ label: 'Vancouver', match: ['Vancouver'], assigneeTechIds: [4] }], fallbackTechIds: [] } });
    db.requesters = [{ name: 'ann one', email: 'aone@bgcengineering.ca' }, { name: 'Ann One', email: 'ann@gmail.com' }];
    const a = hire('Ann One', 'Vancouver', 3001);
    await hr.onTicketCreated(a.id, 1);
    const [row] = await hr.listFamilies(1, { status: 'open' });
    expect(row).toMatchObject({ personName: 'Ann One', personEmail: 'aone@bgcengineering.ca', assignees: [{ id: 4, name: 'Adrian Lo' }] });
    expect(JSON.stringify(row)).not.toMatch(/photoUrl":"/);
    db.requesters = [];
  });
});

// ---------------------------------------------------------------- asleep with no owner, assigned on waking

describe('asleep with no owner until the lead time; the owner is chosen on waking', () => {
  const hire = (name, empId, start, office = 'Vancouver') => fsNotice({
    subject: `New Hire: ${name}`,
    sender: BAMBOO,
    text: `New Team Member Start Date: ${start} Employee #: ${empId} Position: Geologist Employee Status: FTR Location: ${office} Reports To: Maria Cruz View Employee Record`,
  });
  const wakeAt = (kind, iso) => new Date(`${hrWakeDate(kind, iso)}T15:00:00.000Z`).getTime();
  const famOf = (parent) => db.families.find((f) => f.parentTicketId === parent.id);
  const kidsOf = (parent) => db.members.filter((m) => m.familyId === famOf(parent).id && m.role === 'child').map((m) => ticketById(m.ticketId));
  const ROUTING = { offices: [{ label: 'Vancouver', match: ['Vancouver'], assigneeTechIds: [3, 4] }], fallbackTechIds: [1] };
  const live = () => hr.updateSettings(1, { mode: 'live', officeRouting: ROUTING }, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
  // What ticketParkService does when a park ends: marker off, then the family step.
  const wake = async (t, reason = 'woke') => { t.parkedUntil = null; t.status = 'Open'; return hr.onTicketAwake(t.id, 1, { reason }); };

  test('a new hire two months out: children are created with NO owner and no AI run, parked until 21 days before the start', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const inputs = ticketSvc.createTicket.mock.calls.map((c) => c[1]);
    expect(inputs.map((i) => [i.assignedTechId, i.runAiTriage])).toEqual([[undefined, false], [undefined, false]]);
    const kids = kidsOf(a);
    for (const t of [...kids, a]) expect(new Date(t.parkedUntil).getTime()).toBe(wakeAt('new_hire', day(60)));
    expect(kids.every((t) => t.assignedTechId === null)).toBe(true);
    expect(parkSvc.park).toHaveBeenCalledWith(kids[0].id, 1, expect.objectContaining({ kind: 'until_date', reason: expect.stringMatching(/^Starts .+ — onboarding/) }), expect.objectContaining({ name: 'Ticket Pulse (HR notice)' }), { source: 'suggested_hr' });
    const note = ticketSvc.addPrivateNote.mock.calls.find((c) => c[0] === a.id)[2].bodyHtml;
    expect(note).toMatch(/asleep until .+ \(assigned then\)/);
  });

  test('work inside the lead time (start in two weeks, last day in ten days, after the fact) is assigned at once, as before', async () => {
    await live();
    const soon = hire('Bob Two', 3002, day(14));
    await hr.onTicketCreated(soon.id, 1);
    const leaving = departureOf('Cy Three', day(10), 3003);
    await hr.onTicketCreated(leaving.id, 1);
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(kidsOf(soon).map((t) => t.assignedTechId)).toEqual([3, 3]);
    expect(kidsOf(leaving).find((t) => /Phone/.test(t.subject)).assignedTechId).toBe(3); // Gaby
  });

  test('on waking: both children of a hire go to ONE office person chosen that day, the due date is back on the start, a note says why', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const kids = kidsOf(a);
    db.leaves.push({ technicianId: 3, isFullDay: true }); // Gaby is off on the day it wakes
    db.families.at(-1).effectiveDate = new Date(`${day(15)}T00:00:00Z`); // …three weeks before the start
    kids[0].dueBy = new Date(Date.now() + 200 * 86400e3); // the wake pushed the due date by the time parked
    jest.clearAllMocks();
    expect(await wake(kids[0])).toMatchObject({ action: 'assigned', techId: 4 });
    expect(await wake(kids[1])).toMatchObject({ action: 'assigned', techId: 4 }); // same person as the sibling
    expect(ticketSvc.updateTicketFields).toHaveBeenCalledWith(kids[0].id, 1, { dueBy: dueInstant(addDays(day(15), -7)) }, expect.anything()); // User Creation: a week before
    expect(ticketSvc.addPrivateNote.mock.calls[0][2].bodyHtml).toMatch(/the work is due to start — assigned to Adrian Lo \(office: Vancouver\)/);
    expect(db.events.filter((e) => e.decision === 'assign_due')).toHaveLength(2);
    expect(ticketSvc._startAiTriage).not.toHaveBeenCalled();
  });

  test('on waking: a child with its own people takes turns; one with no rule goes to AI routing', async () => {
    await hr.updateSettings(1, { mode: 'live', officeRouting: { offices: [], fallbackTechIds: [] } });
    const list = (await hr.getSettings(1)).templates.offboarding_standard;
    await hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'phone' ? { ...i, assigneeTechIds: [3, 4] } : i)) } });
    const owners = [];
    for (const [i, name] of ['Ann One', 'Bob Two'].entries()) {
      const d = departureOf(name, day(50), 3001 + i);
      await hr.onTicketCreated(d.id, 1);
      const phone = kidsOf(d).find((t) => /Phone/.test(t.subject));
      db.families.at(-1).effectiveDate = new Date(`${day(10)}T00:00:00Z`);
      await wake(phone);
      owners.push(phone.assignedTechId);
      if (i === 0) {
        const laptop = kidsOf(d).find((t) => /Laptop/.test(t.subject));
        expect(await wake(laptop)).toMatchObject({ action: 'ai' });
        expect(ticketSvc._startAiTriage).toHaveBeenCalledWith(laptop.id, 1);
      }
    }
    expect(owners).toEqual([3, 4]);
  });

  test('HR moves the start later: due dates and parks move, an awake assigned child goes back to sleep with no owner, nobody is told', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const kids = kidsOf(a);
    kids[1].parkedUntil = null; // somebody woke the Workstation ticket and took it
    kids[1].assignedTechId = 4;
    jest.clearAllMocks();
    const change = fsNotice({ subject: 'New Hire Notification: Ann One start date has changed', text: `The start date has changed from ${day(60)} to ${day(120)} for Ann One in the Calgary office.` });
    const ev = await hr.onTicketCreated(change.id, 1);
    expect(ev).toMatchObject({ decision: 'move_dates', outcome: 'done' });
    for (const t of [...kids, a]) expect(new Date(t.parkedUntil).getTime()).toBe(wakeAt('new_hire', day(120)));
    expect(kids.map((t) => t.assignedTechId)).toEqual([null, null]);
    expect(a.assignedTechId).toBe(1); // the notice keeps its owner
    expect(ticketSvc.addPrivateNote.mock.calls.find((c) => c[0] === kids[0].id)[2].bodyHtml).toMatch(/Due date now .+\. Parked until .+; it is assigned when it wakes\./);
  });

  test('HR moves the start to next week: parked tickets are woken (the park service then calls the family step, which assigns them)', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const kids = kidsOf(a);
    jest.clearAllMocks();
    const change = fsNotice({ subject: 'New Hire Notification: Ann One start date has changed', text: `The start date has changed from ${day(60)} to ${day(6)} for Ann One in the Vancouver office.` });
    await hr.onTicketCreated(change.id, 1);
    expect(parkSvc.unpark).toHaveBeenCalledWith(kids[0].id, 1, expect.objectContaining({ reopen: true }), expect.anything());
    expect(parkSvc.park).not.toHaveBeenCalled();
    expect(await hr.onTicketAwake(kids[0].id, 1, { reason: 'unparked' })).toMatchObject({ action: 'assigned', techId: 3 });
  });

  test('a start further away than a park can hold: held as long as allowed, and parked again when that park ends', async () => {
    await live();
    const a = hire('Ann One', 3001, day(300));
    await hr.onTicketCreated(a.id, 1);
    const [kid] = kidsOf(a);
    const held = new Date(kid.parkedUntil).getTime();
    expect(held).toBeGreaterThan(Date.now() + 170 * 86400e3);
    expect(held).toBeLessThan(Date.now() + 184 * 86400e3);
    jest.clearAllMocks();
    expect(await wake(kid)).toMatchObject({ action: 'parked_again' });
    expect(kid.assignedTechId).toBeNull();
    expect(kid.parkedUntil).not.toBeNull();
  });

  test('somebody unparks a child by hand long before the date: it gets an owner (it is awake), it is not parked again', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const [kid] = kidsOf(a);
    jest.clearAllMocks();
    expect(await wake(kid, 'unparked')).toMatchObject({ action: 'assigned' });
    expect(parkSvc.park).not.toHaveBeenCalled();
  });

  test('safety net: an awake child with no owner is settled by the sweep pass, once; a parked one and a fresh one are left', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const kids = kidsOf(a);
    kids[0].parkedUntil = null; // woke, but the family step never ran
    kids[0].createdAt = new Date(Date.now() - 10 * 60e3);
    jest.clearAllMocks();
    expect(await hr.assignDue()).toBe(1);
    expect(kids[0].assignedTechId).toBe(3);
    expect(kids[1].assignedTechId).toBeNull(); // still asleep
    expect(await hr.assignDue()).toBe(0);
  });

  test('"Park until needed" on a family made before this rule: awake children are parked, owners are released, parked ones follow the new lead time', async () => {
    await live();
    const a = hire('Ann One', 3001, day(60));
    await hr.onTicketCreated(a.id, 1);
    const kids = kidsOf(a);
    kids[0].parkedUntil = null; kids[0].assignedTechId = 4;                  // awake and assigned (today's state)
    kids[1].parkedUntil = new Date(Date.now() + 46 * 86400e3); kids[1].assignedTechId = 4; // parked by the old rule, assigned
    jest.clearAllMocks();
    const r = await hr.parkFamily(famOf(a).id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(r.parked.map((x) => x.ticketId).sort()).toEqual(kids.map((k) => k.id).sort());
    for (const t of kids) {
      expect(new Date(t.parkedUntil).getTime()).toBe(wakeAt('new_hire', day(60)));
      expect(t.assignedTechId).toBeNull();
    }
    expect(db.events.at(-1)).toMatchObject({ mode: 'manual', decision: 'park_family', actor: 'vahid@x.ca' });
    // Inside the lead time nothing is touched.
    const soon = hire('Bob Two', 3002, day(14));
    await hr.onTicketCreated(soon.id, 1);
    expect((await hr.parkFamily(famOf(soon).id, 1)).parked).toEqual([]);
    expect(kidsOf(soon).map((t) => t.assignedTechId)).toEqual([3, 3]);
  });
});


// ---------------------------------------------------------------- QA 11-05 #5: categories

const TAXONOMY = [
  { id: 132, name: 'Onboarding & Offboarding', parentId: null },
  { id: 2, name: 'Offboarding', parentId: 132 },
  { id: 10, name: 'Onboarding', parentId: 132 },
  { id: 133, name: 'New Hire Workstation', parentId: 132 },
  { id: 134, name: 'Account Decommissioning', parentId: 132 },
  { id: 135, name: 'Hardware Return / Collection', parentId: 132 },
  { id: 144, name: 'Service Desk & Routing', parentId: null },
  { id: 148, name: 'Non-actionable Notifications', parentId: 144 },
  { id: 160, name: 'Hardware', parentId: null },
];
const pairOf = (t) => [t.internalCategoryId ?? null, t.internalSubcategoryId ?? null];

describe('QA 11-05 #5: every family ticket gets its category', () => {
  beforeEach(() => { db.categories = TAXONOMY.map((c) => ({ ...c })); });

  test('defaults come from the taxonomy by name: devices → Hardware Return, accounts → Account Decommissioning, new hire → New Hire Workstation; notices by kind', async () => {
    const s = await hr.getSettings(1);
    const cat = (name, key) => { const i = s.templates[name].find((x) => x.key === key); return [i.categoryId, i.subcategoryId]; };
    expect(cat('offboarding_standard', 'laptop')).toEqual([132, 135]);
    expect(cat('offboarding_standard', 'phone')).toEqual([132, 135]);
    expect(cat('offboarding_after_fact', 'ipad')).toEqual([132, 135]);
    expect(cat('offboarding_standard', 'disable_account')).toEqual([132, 134]);
    expect(cat('offboarding_standard', 'decommission_account')).toEqual([132, 134]);
    expect(cat('onboarding', 'laptop')).toEqual([132, 133]); // User Creation: the team's habit (product decision)
    expect(cat('onboarding', 'workstation')).toEqual([132, 133]);
    expect(s.noticeCategories).toEqual({
      departure: { categoryId: 132, subcategoryId: 2 },
      new_hire: { categoryId: 132, subcategoryId: 10 },
      transfer: { categoryId: 132, subcategoryId: 10 },
      leave: { categoryId: 144, subcategoryId: 148 },
    });
    // A workspace without those names gets no category, never a wrong one.
    db.categories = [{ id: 7, name: 'Other', parentId: null }];
    expect((await hr.getSettings(1)).templates.offboarding_standard[0]).toMatchObject({ categoryId: null, subcategoryId: null });
  });

  test('saved and audited; a subcategory from another category, or a subcategory as the category, is refused', async () => {
    await setMode('live');
    const s = await hr.getSettings(1);
    const items = s.templates.onboarding.map((i) => (i.key === 'laptop' ? { ...i, categoryId: 132, subcategoryId: 10 } : i));
    const { changes } = await hr.updateSettings(1, { templates: { onboarding: items }, noticeCategories: { transfer: { categoryId: null } } }, { email: 'kim@x.ca' });
    expect(changes).toEqual(expect.arrayContaining([
      { field: 'templates.onboarding[laptop].category', before: { categoryId: 132, subcategoryId: 133 }, after: { categoryId: 132, subcategoryId: 10 } },
      { field: 'noticeCategories.transfer', before: { categoryId: 132, subcategoryId: 10 }, after: { categoryId: null, subcategoryId: null } },
    ]));
    expect((await hr.getSettings(1)).templates.onboarding[0]).toMatchObject({ categoryId: 132, subcategoryId: 10 });
    await expect(hr.updateSettings(1, { noticeCategories: { leave: { categoryId: 144, subcategoryId: 135 } } })).rejects.toThrow(/must sit under Service Desk/);
    await expect(hr.updateSettings(1, { noticeCategories: { leave: { categoryId: 148 } } })).rejects.toThrow(/category of this workspace/);
    // An older tab that sends items without categories keeps what is saved.
    const bare = (await hr.getSettings(1)).templates.onboarding.map((i) => {
      const rest = { ...i };
      delete rest.categoryId;
      delete rest.subcategoryId;
      return rest;
    });
    await hr.updateSettings(1, { templates: { onboarding: bare } });
    expect((await hr.getSettings(1)).templates.onboarding[0]).toMatchObject({ categoryId: 132, subcategoryId: 10 });
  });

  test('a new child is created with its template category and marked so the AI run keeps it', async () => {
    await setMode('live');
    const parent = departure('Alex Rivera', day(10));
    await hr.onTicketCreated(parent.id, 1);
    const inputs = Object.fromEntries(ticketSvc.createTicket.mock.calls.map((c) => [c[1].subject.split(' - ')[1], c[1]]));
    expect(inputs.Laptop).toMatchObject({ internalCategoryId: 132, internalSubcategoryId: 135, runAiTriage: true });
    expect(inputs['Account: disable and decommission — Alex Rivera']).toMatchObject({ internalCategoryId: 132, internalSubcategoryId: 134 });
    const kids = db.members.filter((m) => m.role === 'child').map((m) => ticketById(m.ticketId));
    expect(kids.every((k) => k.internalCategoryFit === 'template')).toBe(true);
    // The notice (the parent) is a departure: Offboarding, through the FS write-back (it is FS-born).
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { internalCategoryId: 132, internalSubcategoryId: 2 }, expect.anything(), expect.objectContaining({ notifyLifecycle: false }));
    expect(pairOf(parent)).toEqual([132, 2]);
    expect(parent.internalCategoryFit).toBe('template');
  });

  test('a retired category never costs the child: created without it, with a warning', async () => {
    await setMode('live');
    ticketSvc.createTicket.mockImplementationOnce(async () => { throw new Error('Category is not active'); });
    const parent = departure('Sam Ortiz', day(10));
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ticketSvc.createTicket).toHaveBeenCalledTimes(5); // 4 children + one retry
    expect(ticketSvc.createTicket.mock.calls[1][1].internalCategoryId).toBeUndefined();
    expect(ev.details.warnings.join(' ')).toMatch(/category was refused/);
  });

  test.each([
    ['new hire', { subject: 'New Hire: Jordan Lee', sender: BAMBOO, text: `Start Date: ${day(40)} Employee #: 4001 Position: Analyst Location: Calgary` }, [132, 10]],
    ['leave', { subject: 'On Leave Notification: Casey Moore', text: `Expected Leave Date ${day(20)} Expected Return Date 2027-10-12` }, [144, 148]],
    ['transfer', { subject: 'Transfer Notification: Riley Chen will be transferring from Calgary office to Vancouver office', text: `Transfer date ${day(15)}` }, [132, 10]],
  ])('a %s notice gets its kind\'s category', async (_kind, notice, pair) => {
    await setMode('live');
    const t = fsNotice(notice);
    await hr.onTicketCreated(t.id, 1);
    expect(pairOf(t)).toEqual(pair);
  });

  test('a category somebody already set is never overwritten (notice and adopted ticket alike)', async () => {
    await setMode('live');
    const t = fsNotice({ subject: 'On Leave Notification: Casey Moore', text: `Expected Leave Date ${day(20)}` });
    t.internalCategoryId = 160; t.internalSubcategoryId = null;
    await hr.onTicketCreated(t.id, 1);
    expect(pairOf(t)).toEqual([160, null]);
    expect(ticketSvc.updateFsTicket.mock.calls.some((c) => c[0] === t.id && c[2].internalCategoryId !== undefined)).toBe(false);
    expect(ticketSvc.updateTicketFields.mock.calls.some((c) => c[0] === t.id && c[2].internalCategoryId !== undefined)).toBe(false);
  });

  test('organise now: a taken-in ticket with no category gets its template\'s; one with a category keeps it', async () => {
    await setMode('live');
    const parent = departure('Morgan Diaz', day(8));
    const mk = (title) => fsNotice({ subject: `Child Ticket - ${title} - ${parent.subject}`, text: 'Please take the necessary steps' });
    const laptop = mk('Laptop');
    const phone = mk('Phone');
    phone.internalCategoryId = 160;
    jest.clearAllMocks();
    await hr.organise(parent.id, 1, { email: 'admin@example.com', name: 'Admin' });
    expect(pairOf(laptop)).toEqual([132, 135]);
    expect(pairOf(phone)).toEqual([160, null]);
  });
});

// ---------------------------------------------------------------- QA 11-05 #6: offboarding due dates

describe('QA 11-05 #6: offboarding due dates give the family time', () => {
  // Monday to Friday, with Wednesday 11 Nov 2026 a holiday.
  const calendar = { timezone: 'America/Vancouver', byDay: new Map([1, 2, 3, 4, 5].map((d) => [d, {}])), isHolidayDate: (d) => d === '2026-11-11' };

  test('business-day walk: a Friday notice + 5 skips the weekend and the holiday', () => {
    expect(cal.addBusinessDays('2026-11-06', 5, calendar)).toBe('2026-11-16'); // Mon 9, Tue 10, (Wed 11 off), Thu 12, Fri 13, Mon 16
    expect(cal.addBusinessDays('2026-11-06', 1, calendar)).toBe('2026-11-09');
    expect(cal.addBusinessDays('2026-11-07', 0, calendar)).toBe('2026-11-09'); // Saturday → Monday
    expect(cal.nextBusinessDate('2026-11-10', calendar)).toBe('2026-11-12');
    // No calendar: Monday to Friday.
    expect(cal.addBusinessDays('2026-11-06', 5, null)).toBe('2026-11-13');
  });

  test('after the fact: children 5 business days after the notice, the parent 3 business days after it (QA 11-05b #1)', () => {
    const base = { kind: 'offboarding', afterTheFact: true, date: '2026-11-04', noticeDate: '2026-11-06', calendar, floor: '2026-11-06' };
    expect(familyDueDate({ ...base, role: 'child', offsetDays: 5 })).toBe('2026-11-16');
    expect(familyDueDate({ ...base, role: 'parent' })).toBe('2026-11-12'); // Fri 6 → Mon 9, Tue 10, (Wed 11 off), Thu 12
    expect(familyDueDate({ ...base, role: 'parent', parentDueOffsetDays: 10 })).toBe('2026-11-23');
  });

  test('standard: the parent is due 3 business days after the last day, the children stay on the last day + their offset', () => {
    const base = { kind: 'offboarding', afterTheFact: false, date: '2026-11-20', noticeDate: '2026-11-02', calendar, floor: '2026-11-02' };
    expect(familyDueDate({ ...base, role: 'parent' })).toBe('2026-11-25'); // Fri 20 → Mon 23, Tue 24, Wed 25
    expect(familyDueDate({ ...base, role: 'child', offsetDays: 0 })).toBe('2026-11-20');
    expect(familyDueDate({ ...base, role: 'child', offsetDays: 7 })).toBe('2026-11-27');
  });

  test('nothing is created already overdue: a due date on or before today moves to the next business day', () => {
    expect(familyDueDate({ kind: 'offboarding', afterTheFact: true, role: 'child', offsetDays: 0, date: '2026-11-04', noticeDate: '2026-11-05', calendar, floor: '2026-11-05' })).toBe('2026-11-06');
    expect(familyDueDate({ kind: 'offboarding', afterTheFact: false, role: 'child', offsetDays: 0, date: '2026-11-10', noticeDate: '2026-11-10', calendar, floor: '2026-11-10' })).toBe('2026-11-12');
  });

  test('onboarding is unchanged: start date + offset, the parent on the start date, no floor', () => {
    const base = { kind: 'onboarding', date: '2026-12-01', noticeDate: '2026-11-05', calendar, floor: '2026-11-05' };
    expect(familyDueDate({ ...base, role: 'child', offsetDays: -7 })).toBe('2026-11-24');
    expect(familyDueDate({ ...base, role: 'parent' })).toBe('2026-12-01');
  });

  test('live: a settings row saved before 11-05 reads its after-the-fact 0 as 5 business days; the family remembers its notice date', async () => {
    db.settings.push({
      workspaceId: 1, mode: 'live', parentAssigneeTechId: null, leave: null, officeChange: null,
      templates: { offboarding_after_fact: [{ key: 'laptop', title: 'Laptop', dueOffsetDays: 0 }] },
    });
    const s = await hr.getSettings(1);
    expect(s.templates.offboarding_after_fact[0].dueOffsetDays).toBe(5);
    expect(s.parentDueOffsetDays).toBe(3);
    const parent = departure('Quinn Park', day(-1));
    await hr.onTicketCreated(parent.id, 1);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date());
    expect(ticketSvc.createTicket.mock.calls[0][1].dueBy).toBe(dueInstant(cal.addBusinessDays(today, 5, null)));
    expect(db.families[0].details.noticeDate).toBe(today);
    expect(db.members[0].dueOffsetDays).toBe(5);
    // Saving the settings again stores the new rules: 5 stays 5, the parent offset is kept.
    await hr.updateSettings(1, { parentDueOffsetDays: 9 });
    expect(db.settings[0].templates.__parent).toEqual({ dueBusinessDays: 9 });
    expect((await hr.getSettings(1)).templates.offboarding_after_fact[0].dueOffsetDays).toBe(5);
    await expect(hr.updateSettings(1, { parentDueOffsetDays: 90 })).rejects.toThrow(/business days from 0 to 30/);
  });

  test('an after-the-fact child that wakes unowned keeps its business-day due date (never back to the notice day)', async () => {
    await setMode('live');
    const parent = departure('Drew Hale', day(-2));
    await hr.onTicketCreated(parent.id, 1);
    const member = db.members.find((m) => m.role === 'child' && m.templateKey === 'laptop');
    const t = ticketById(member.ticketId);
    const due = t.dueBy.toISOString();
    t.assignedTechId = null;
    t.dueBy = new Date(Date.now() - 86400e3); // somehow moved
    t.createdAt = new Date(Date.now() - 10 * 60e3);
    jest.clearAllMocks();
    await hr.onTicketAwake(t.id, 1, { reason: 'unparked' });
    expect(ticketSvc.updateTicketFields).toHaveBeenCalledWith(t.id, 1, { dueBy: due }, expect.anything());
  });
});

// ---------------------------------------------------------------- QA 11-05 #5: the 6-month backfill (dry run)

describe('QA 11-05 #5: backfill dry run', () => {
  test('counts the uncategorized family tickets, notices and old FreshService children only', async () => {
    db.categories = TAXONOMY.map((c) => ({ ...c }));
    const { planHrCategoryBackfill, childFromSubject } = await import('../scripts/backfill-hr-categories.mjs');
    expect(childFromSubject('Child Ticket - Decommissioning Account - Departure Notification: X')).toMatchObject({ kind: 'offboarding', key: 'decommission_account' });
    expect(childFromSubject('Child Ticket - Laptop - New Hire: X')).toMatchObject({ kind: 'onboarding', key: 'laptop' });
    expect(childFromSubject('Child Ticket - Laptop and Workstation Setup - New Hire: X')).toMatchObject({ kind: 'onboarding', key: 'workstation' });
    expect(childFromSubject('Laptop request')).toBeNull();

    const now = new Date();
    const t = (id, over) => ({ id, workspaceId: 1, origin: 'ticketpulse', nativeNumber: id, freshserviceTicketId: null, status: 'Open', createdAt: now, internalCategoryId: null, descriptionText: '', requester: { email: 'someone@example.com' }, ...over });
    const tickets = [
      t(1, { subject: 'Departure Notification: Alex Rivera from the Calgary office will be departing', requester: { email: HR } }), // family parent
      t(2, { subject: 'Child Ticket - Phone - Departure Notification: Alex Rivera …' }), // family child
      t(3, { subject: 'Child Ticket - Laptop - Departure Notification: Alex Rivera …', internalCategoryId: 160 }), // already categorized
      t(4, { subject: 'On Leave Notification: Casey Moore', requester: { email: HR } }), // notice outside a family
      t(5, { subject: 'Child Ticket - iPad - Departure Notification: Old Person', origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 900005n }), // old FS child
      t(6, { subject: 'Printer jammed' }), // nothing to do with it
    ];
    const fakeDb = {
      hrLifecycleFamily: { findMany: async () => [{ id: 1, kind: 'offboarding', template: 'offboarding_standard', parentTicketId: 1 }] },
      hrLifecycleFamilyMember: { findMany: async () => [{ familyId: 1, ticketId: 2, role: 'child', templateKey: 'phone' }, { familyId: 1, ticketId: 3, role: 'child', templateKey: 'laptop' }] },
      ticket: { findMany: async ({ where }) => tickets.filter((x) => (where.internalCategoryId === null ? !x.internalCategoryId : true)) },
    };
    const { rows } = await planHrCategoryBackfill(fakeDb, hr, { workspaceId: 1, now });
    expect(rows.map((r) => [r.ticketId, r.to.categoryId, r.to.subcategoryId])).toEqual([[1, 132, 2], [2, 132, 135], [4, 144, 148], [5, 132, 135]]);
    // Reads only.
    for (const fn of Object.values(ticketSvc)) expect(fn).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- QA 11-05b #1: main offboarding ticket due

describe('QA 11-05b #1: the main offboarding ticket is due 3 business days after the last day', () => {
  // Monday to Friday, with Wednesday 11 Nov 2026 a holiday.
  const calendar = { timezone: 'America/Vancouver', byDay: new Map([1, 2, 3, 4, 5].map((d) => [d, {}])), isHolidayDate: (d) => d === '2026-11-11' };

  test('standard: last day Tue 10 Nov → Mon 16 Nov (the Wed 11 holiday and the weekend are skipped); Fri 20 → Wed 25', () => {
    const base = { kind: 'offboarding', afterTheFact: false, role: 'parent', noticeDate: '2026-11-02', calendar, floor: '2026-11-02' };
    expect(familyDueDate({ ...base, date: '2026-11-10' })).toBe('2026-11-16'); // Thu 12, Fri 13, Mon 16
    expect(familyDueDate({ ...base, date: '2026-11-20' })).toBe('2026-11-25'); // Mon 23, Tue 24, Wed 25
    // Without a calendar: Monday to Friday (Wed 11 counts).
    expect(familyDueDate({ ...base, date: '2026-11-10', calendar: null })).toBe('2026-11-13');
  });

  test('after the fact: 3 business days after the notice (family 37 shape: last day Wed 4 Nov, notice Thu 5 Nov → Tue 10 Nov)', () => {
    const due = familyDueDate({ kind: 'offboarding', afterTheFact: true, role: 'parent', date: '2026-11-04', noticeDate: '2026-11-05', calendar, floor: '2026-11-05' });
    expect(due).toBe('2026-11-10'); // Fri 6, Mon 9, Tue 10
    // At 5 PM Pacific: 2026-11-11T00:00Z on tzdata 2026e (BC on UTC-7); not pinned here, Node's tzdata varies.
    expect(dueInstant(due)).toMatch(/^2026-11-11T0[01]:00:00\.000Z$/);
  });

  test('never created already overdue: 0 business days on a notice that arrives today moves to the next business day', () => {
    expect(familyDueDate({ kind: 'offboarding', afterTheFact: true, role: 'parent', parentDueOffsetDays: 0, date: '2026-11-04', noticeDate: '2026-11-06', calendar, floor: '2026-11-06' })).toBe('2026-11-09');
  });

  test('a 4.3.48 row (calendar-day __parent.dueOffsetDays: 7) reads the new default of 3; a save stores business days', async () => {
    db.settings.push({
      workspaceId: 1, mode: 'live', parentAssigneeTechId: null, leave: null, officeChange: null,
      templates: { __parent: { dueOffsetDays: 7 }, offboarding_after_fact: [{ key: 'laptop', title: 'Laptop', dueOffsetDays: 5 }] },
    });
    expect((await hr.getSettings(1)).parentDueOffsetDays).toBe(3);
    // The 4.3.48 row already had the 11-05 rules: its after-the-fact 5 stays 5 (not the legacy 0 → 5 read).
    expect((await hr.getSettings(1)).templates.offboarding_after_fact[0].dueOffsetDays).toBe(5);
    await hr.updateSettings(1, { parentDueOffsetDays: 4 }, { email: 'kim@x.ca' });
    expect(db.settings[0].templates.__parent).toEqual({ dueBusinessDays: 4 });
    expect((await hr.getSettings(1)).parentDueOffsetDays).toBe(4);
    await expect(hr.updateSettings(1, { parentDueOffsetDays: 31 })).rejects.toThrow(/whole number of business days from 0 to 30 after the last day/);
  });

  test('live: a standard departure\'s parent gets last day + 3 business days; the children are unchanged', async () => {
    await setMode('live');
    const last = day(20);
    const parent = departure('Robin Vale', last);
    await hr.onTicketCreated(parent.id, 1);
    expect(ticketSvc.updateFsTicket).toHaveBeenCalledWith(parent.id, 1, { dueBy: dueInstant(cal.addBusinessDays(last, 3, null)) }, expect.anything());
    const laptop = ticketSvc.createTicket.mock.calls.find((c) => /Child Ticket - Laptop/.test(c[1].subject));
    expect(laptop[1].dueBy).toBe(dueInstant(last));
  });
});

// ---------------------------------------------------------------- QA 11-05b #2: the master ticket's category

describe('QA 11-05b #2: a family\'s master ticket gets its family\'s category', () => {
  beforeEach(() => { db.categories = TAXONOMY.map((c) => ({ ...c })); });
  const newHireNotice = (name, start) => fsNotice({ subject: `New Hire: ${name}`, sender: BAMBOO, text: `Start Date: ${start} Employee #: 4${String(seq).slice(-3)} Position: Analyst Location: Calgary` });
  const fsCategoryWrites = (id) => ticketSvc.updateFsTicket.mock.calls.filter((c) => c[0] === id && c[2].internalCategoryId !== undefined);

  test('organise now: an adopted departure notice with no category gets Onboarding & Offboarding > Offboarding', async () => {
    await setMode('live');
    const parent = departure('Morgan Diaz', day(8));
    await hr.organise(parent.id, 1, { email: 'admin@example.com', name: 'Admin' });
    expect(pairOf(parent)).toEqual([132, 2]);
    expect(parent.internalCategoryFit).toBe('template');
  });

  test('organise now: a new-hire notice the AI filed elsewhere (New Hire Workstation) is re-filed under > Onboarding; children keep theirs', async () => {
    await setMode('live');
    const parent = newHireNotice('Jordan Lee', day(40));
    Object.assign(parent, { internalCategoryId: 132, internalSubcategoryId: 133, internalCategoryFit: 'exact' });
    await hr.organise(parent.id, 1, { email: 'admin@example.com', name: 'Admin' });
    expect(pairOf(parent)).toEqual([132, 10]);
    expect(fsCategoryWrites(parent.id)).toHaveLength(1);
    const kids = ticketSvc.createTicket.mock.calls.map((c) => [c[1].internalCategoryId, c[1].internalSubcategoryId]);
    expect(kids.length).toBeGreaterThan(0);
    expect(kids.every(([a, b]) => a === 132 && b === 133)).toBe(true); // User Creation and the setup stay New Hire Workstation
  });

  test('a departure notice the AI read as a leave notice (Non-actionable) is filed under Offboarding when its family is made', async () => {
    await setMode('live');
    const parent = departure('Avery Stone', day(12));
    Object.assign(parent, { internalCategoryId: 144, internalSubcategoryId: 148, internalCategoryFit: 'strong' });
    await hr.onTicketCreated(parent.id, 1);
    expect(pairOf(parent)).toEqual([132, 2]);
  });

  test('a category a PERSON set on the master is never replaced', async () => {
    await setMode('live');
    const parent = departure('Casey Moore', day(12));
    Object.assign(parent, { internalCategoryId: 160, internalSubcategoryId: null });
    db.activities.push({ id: 1, ticketId: parent.id, activityType: 'fs_write_back', performedBy: 'Alex Rivera', details: { actorKind: 'human', changes: { internalCategoryId: { from: null, to: 160 } } } });
    await hr.organise(parent.id, 1, { email: 'admin@example.com', name: 'Admin' });
    expect(pairOf(parent)).toEqual([160, null]);
    expect(fsCategoryWrites(parent.id)).toHaveLength(0);
  });

  test('Ticket Pulse\'s own history rows (stamped human by role) and the AI do not count as a person', async () => {
    const id = 777;
    db.activities.push({ id: 2, ticketId: id, activityType: 'fields_updated', performedBy: 'Ticket Pulse (Onboarding)', details: { actorKind: 'human', changes: { internalCategoryId: { from: null, to: 132 } } } });
    db.activities.push({ id: 3, ticketId: id, activityType: 'fields_updated', performedBy: 'AI pipeline', details: { actorKind: 'ai', changes: { internalCategoryId: { from: 132, to: 144 } } } });
    db.activities.push({ id: 4, ticketId: id, activityType: 'fields_updated', performedBy: 'Sam Ortiz', details: { actorKind: 'human', changes: { priority: { from: 1, to: 2 } } } });
    expect(await hr._categorySetByPerson(id)).toBe(false);
    db.activities.push({ id: 5, ticketId: id, activityType: 'fields_updated', performedBy: 'Sam Ortiz', details: { changes: { internalSubcategoryId: { from: 2, to: 10 } } } });
    expect(await hr._categorySetByPerson(id)).toBe(true);
    // An FS-born ticket's write-back records `category` (names): a person's counts too.
    db.activities.push({ id: 6, ticketId: 778, activityType: 'fs_write_back', performedBy: 'Kim Lee', details: { actorKind: 'human', changes: { category: { from: null, to: 'Hardware' } } } });
    expect(await hr._categorySetByPerson(778)).toBe(true);
  });

  test('the master follows the family kind, not the notice type: onboarding → the new-hire row, offboarding → the departure row', async () => {
    const s = await hr.getSettings(1);
    expect(hr._familyCategory(s, 'onboarding')).toEqual({ categoryId: 132, subcategoryId: 10 });
    expect(hr._familyCategory(s, 'offboarding')).toEqual({ categoryId: 132, subcategoryId: 2 });
  });

  test('a master already in its family category is only marked (no write); other notices keep "never overwrite"', async () => {
    await setMode('live');
    const parent = departure('Riley Chen', day(12));
    Object.assign(parent, { internalCategoryId: 132, internalSubcategoryId: 2, internalCategoryFit: 'exact' });
    await hr.onTicketCreated(parent.id, 1);
    expect(fsCategoryWrites(parent.id)).toHaveLength(0);
    expect(parent.internalCategoryFit).toBe('template');
    // A leave notice is not a family master: an existing category stays, AI or not.
    const leave = fsNotice({ subject: 'On Leave Notification: Kai Moss', text: `Expected Leave Date ${day(20)}` });
    Object.assign(leave, { internalCategoryId: 160, internalCategoryFit: 'exact' });
    await hr.onTicketCreated(leave.id, 1);
    expect(pairOf(leave)).toEqual([160, null]);
  });

  test('backfill dry run: an AI-filed master is re-filed, a person-filed one is skipped, uncategorized ones by family', async () => {
    const { planHrCategoryBackfill } = await import('../scripts/backfill-hr-categories.mjs');
    const now = new Date();
    const t = (id, over) => ({ id, workspaceId: 1, origin: 'freshservice', nativeNumber: null, freshserviceTicketId: BigInt(id), status: 'Open', createdAt: now, internalCategoryId: null, internalSubcategoryId: null, descriptionText: '', requester: { email: HR }, ...over });
    const tickets = [
      t(11, { subject: 'New Hire: Jordan Lee', internalCategoryId: 132, internalSubcategoryId: 133 }), // AI → re-file to > Onboarding
      t(12, { subject: 'Departure Notification: Alex Rivera from the Calgary office will be departing', internalCategoryId: 160 }), // a person chose it
      t(13, { subject: 'Departure Notification: Sam Ortiz from the Calgary office will be departing' }), // none → > Offboarding
      t(14, { subject: 'Departure Notification: Kim Lee from the Calgary office will be departing', internalCategoryId: 132, internalSubcategoryId: 2 }), // already right
    ];
    db.activities.push({ id: 9, ticketId: 12, activityType: 'fields_updated', performedBy: 'Alex Rivera', details: { actorKind: 'human', changes: { internalCategoryId: { from: null, to: 160 } } } });
    const fakeDb = {
      hrLifecycleFamily: { findMany: async () => [
        { id: 1, kind: 'onboarding', template: 'onboarding', parentTicketId: 11 },
        { id: 2, kind: 'offboarding', template: 'offboarding_standard', parentTicketId: 12 },
        { id: 3, kind: 'offboarding', template: 'offboarding_standard', parentTicketId: 13 },
        { id: 4, kind: 'offboarding', template: 'offboarding_standard', parentTicketId: 14 },
      ] },
      hrLifecycleFamilyMember: { findMany: async () => [] },
      ticket: { findMany: async ({ where }) => tickets.filter((x) => (where.internalCategoryId === null ? !x.internalCategoryId : Boolean(x.internalCategoryId))) },
    };
    const { rows, skipped } = await planHrCategoryBackfill(fakeDb, hr, { workspaceId: 1, now });
    expect(rows.map((r) => [r.ticketId, r.to.categoryId, r.to.subcategoryId, r.replace === true])).toEqual([[13, 132, 2, false], [11, 132, 10, true]]);
    expect(rows.find((r) => r.ticketId === 11).from).toEqual({ categoryId: 132, subcategoryId: 133 });
    expect(skipped).toEqual([{ ticketId: 12, why: 'family parent: a person chose its category' }]);
    for (const fn of Object.values(ticketSvc)) expect(fn).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });
});

describe('QA 11-05b #1: fix-up script (dry run) for after-the-fact families', () => {
  test('the parent moves to 3 business days after the notice from either old rule; a person\'s date is left', async () => {
    const { planAfterFactFixup } = await import('../scripts/fixup-afterfact-due.mjs');
    const created = new Date('2026-11-05T19:39:04Z'); // Thu 5 Nov, 12:39 PM Pacific
    const fam = (id, parentTicketId) => ({ id, workspaceId: 1, kind: 'offboarding', afterTheFact: true, status: 'open', effectiveDate: new Date('2026-11-04T00:00:00Z'), createdAt: created, details: {}, parentTicketId });
    const tk = (id, dueDate) => ({ id, origin: 'ticketpulse', nativeNumber: id, freshserviceTicketId: null, status: 'Open', dueBy: new Date(dueInstant(dueDate)), createdAt: created });
    const families = [fam(37, 100), fam(38, 200), fam(39, 300)];
    const members = [{ id: 1, familyId: 37, ticketId: 101, role: 'child', templateKey: 'laptop', dueOffsetDays: 0 }];
    const tickets = [
      tk(100, '2026-11-05'), tk(101, '2026-11-05'), // before 4.3.48: everything on the notice day
      tk(200, addDays('2026-11-05', 7)), // 4.3.48: the parent a week after the notice
      tk(300, '2026-11-05'), // a person moved it (history below)
    ];
    const activities = [{ ticketId: 300, activityType: 'due_changed', performedBy: 'Alex Rivera' }];
    const fakeDb = {
      hrLifecycleFamily: { findMany: async () => families },
      hrLifecycleFamilyMember: { findMany: async ({ where }) => members.filter((m) => m.familyId === where.familyId) },
      ticket: { findMany: async ({ where }) => tickets.filter((t) => where.id.in.includes(t.id)) },
      ticketActivity: { findMany: async ({ where }) => activities.filter((a) => where.ticketId.in.includes(a.ticketId)) },
    };
    const { rows } = await planAfterFactFixup(fakeDb, hr, { workspaceId: 1 });
    const by = Object.fromEntries(rows.map((r) => [r.ticketId, r]));
    expect(by[100]).toMatchObject({ role: 'parent', action: 'move', to: dueInstant('2026-11-10') }); // Fri 6, Mon 9, Tue 10
    expect(by[101]).toMatchObject({ role: 'child', action: 'move', to: dueInstant(cal.addBusinessDays('2026-11-05', 5, null)) });
    expect(by[200]).toMatchObject({ role: 'parent', action: 'move', to: dueInstant('2026-11-10') });
    expect(by[300]).toMatchObject({ action: 'skip', why: 'a person changed the due date' });
    for (const fn of Object.values(ticketSvc)) expect(fn).not.toHaveBeenCalled();
  });
});
// ---------------------------------------------------------------- QA 12-08

const fmt = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const notesOn = (id) => ticketSvc.addPrivateNote.mock.calls.filter((c) => c[0] === id).map((c) => c[2].bodyHtml).join('\n');
const contractEnd = (name, from, to) => fsNotice({
  subject: `Departure Notification: ${name} Contract End Date has changed to ${to}`,
  text: `The contract end date has changed from ${from} to ${to} for ${name}. ${PROFILE}`,
});
const offOn = (technicianId, iso) => db.leaves.push({ technicianId, leaveDate: new Date(`${iso}T00:00:00Z`), isFullDay: true, status: 'APPROVED', category: 'OFF' });

describe('QA 12-08 #1: the account work of a departure', () => {
  test('planned (notice before the last day): ONE account task, no separate Disable / Decommissioning tickets, the parent says so', async () => {
    await setMode('live');
    const last = day(10);
    const parent = departure('Jamie Gill', last);
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ev.decision).toBe('create_family');
    const subjects = ticketSvc.createTicket.mock.calls.map((c) => c[1].subject);
    expect(subjects.filter((s) => /Disable Account|Decommissioning Account/.test(s))).toEqual([]);
    expect(subjects.filter((s) => /Account: disable and decommission/.test(s))).toHaveLength(1);
    const note = notesOn(parent.id);
    expect(note).toMatch(/Account:<\/strong> Planned exit \(HR wrote before the last day\): one account task covers disabling the account and then decommissioning it \(Phase II\); it is due on the decommission date\./);
    expect(note).toMatch(new RegExp(`Account: disable and decommission, due ${fmt(addDays(last, 7))}`));
  });

  test('unplanned (notice on/after the last day): ONLY Phase II, its subject says so, no fixed date, notes on it and on the parent', async () => {
    await setMode('live');
    const make = ticketSvc.createTicket.getMockImplementation();
    // A workspace SLA would stamp a due date: Phase II clears it.
    ticketSvc.createTicket.mockImplementation(async (ws, input) => make(ws, /Phase II/.test(input.subject) ? { ...input, dueBy: '2027-01-15T01:00:00.000Z' } : input));
    try {
      // The last day is today in the workspace zone (Vancouver), so the notice is on the day: after the fact.
      const parent = departure('Kai Lo', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date()));
      const ev = await hr.onTicketCreated(parent.id, 1);
      expect(ev.decision).toBe('create_family_after_the_fact');
      const inputs = ticketSvc.createTicket.mock.calls.map((c) => c[1]);
      expect(inputs.filter((i) => /Disable|Decommissioning Account|disable and decommission/.test(i.subject))).toEqual([]);
      const p2 = inputs.find((i) => /Phase II/.test(i.subject));
      expect(p2.subject).toBe(`Child Ticket - Phase II (decommission) — Kai Lo — after-the-fact exit, confirm timing with HR - ${parent.subject}`);
      expect(p2).toMatchObject({ assignedTechId: 2, runAiTriage: false, notifyRequester: false });
      expect(p2.description).toMatch(/^<p>Phase II: please decommission the account of the following user/);
      expect(p2.description).toContain('the account was already disabled outside Ticket Pulse');
      const t = db.tickets.find((x) => x.subject === p2.subject);
      expect(t.dueBy).toBeNull();
      expect(ticketSvc.updateTicketFields).toHaveBeenCalledWith(t.id, 1, { dueBy: null }, expect.anything(), { emitEvent: false });
      expect(t.parkedUntil).toBeNull();
      expect(notesOn(t.id)).toMatch(/Offboarding — Phase II:<\/strong> After-the-fact exit: the account was already disabled outside Ticket Pulse\. Do Phase II only when HR confirms the timing/);
      const parentNote = notesOn(parent.id);
      expect(parentNote).toMatch(/Phase II \(decommission\), no due date — waits for HR to confirm the timing/);
      expect(parentNote).toMatch(/Account:<\/strong> After-the-fact exit: the account was already disabled outside Ticket Pulse/);
      expect(db.families[0]).toMatchObject({ afterTheFact: true, template: 'offboarding_after_fact' });
      expect(db.families[0].details.accountPlan).toBe('phase2');
      expect(db.members.find((m) => m.ticketId === t.id)).toMatchObject({ templateKey: 'decommission_account', title: 'Phase II (decommission)' });
    } finally {
      ticketSvc.createTicket.mockImplementation(make);
    }
  });

  test('a notice with no last day is treated as planned (as before) and the parent note says so', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'Departure Notification: Pat Doe from the Calgary office will be departing', text: `Hello, Name: Pat Doe Office: Calgary ${PROFILE}` });
    const ev = await hr.onTicketCreated(parent.id, 1);
    expect(ev.decision).toBe('create_family');
    const inputs = ticketSvc.createTicket.mock.calls.map((c) => c[1]);
    const account = inputs.find((i) => /Account: disable and decommission/.test(i.subject));
    expect(account.dueBy).toBeUndefined();
    expect(account.description).toContain('(the notice gives no last day)');
    expect(inputs.some((i) => /Phase II/.test(i.subject))).toBe(false);
    expect(notesOn(parent.id)).toMatch(/The notice gives no last day, so it is handled as a planned exit/);
  });

  test('Phase II keeps no date when the date later moves; the other tickets move as before', async () => {
    await setMode('live');
    const parent = departure('Kai Lo', day(-3));
    await hr.onTicketCreated(parent.id, 1);
    const kids = db.members.filter((m) => m.role === 'child').map((m) => ({ m, t: ticketById(m.ticketId) }));
    const p2 = kids.find((k) => k.m.templateKey === 'decommission_account').t;
    jest.clearAllMocks();
    const change = fsNotice({ subject: 'Departure Notification: Kai Lo departure date has changed', text: `The departure date has changed from ${day(-3)} to ${day(-1)} for Kai Lo in the Calgary office. ${PROFILE}` });
    const ev = await hr.onTicketCreated(change.id, 1);
    expect(ev.decision).toBe('move_dates');
    expect(ev.details.plan.moves.find((m) => m.ticketId === p2.id)).toMatchObject({ dueDate: null, holdForHr: true });
    expect(ticketSvc.updateTicketFields.mock.calls.some((c) => c[0] === p2.id)).toBe(false);
    expect(p2.dueBy).toBeNull();
    expect(notesOn(p2.id)).toMatch(/Phase II still has no due date: it waits for HR to confirm the timing\./);
  });

  test('an in-flight family made before (Disable + Decommissioning apart) is left as it is: both move by their own offsets', async () => {
    await setMode('live');
    const last = day(10);
    const parent = departure('Lee Park', last);
    parent.assignedTechId = 1;
    db.families.push({
      id: 900, workspaceId: 1, kind: 'offboarding', parentTicketId: parent.id, personName: 'Lee Park', personKey: 'lee park', employeeId: '1234', office: 'Calgary',
      effectiveDate: new Date(`${last}T00:00:00Z`), afterTheFact: false, status: 'open', template: 'offboarding_standard', sourceTicketIds: [parent.id], details: {}, createdAt: new Date(),
    });
    const child = (key, title, off) => {
      const t = { id: seq++, workspaceId: 1, origin: 'ticketpulse', nativeNumber: native++, freshserviceTicketId: null, subject: `Child Ticket - ${title} - ${parent.subject}`, status: 'Open', dueBy: null, assignedTechId: 2, parkedUntil: null, createdAt: new Date() };
      db.tickets.push(t);
      db.members.push({ id: seq++, familyId: 900, workspaceId: 1, ticketId: t.id, role: 'child', templateKey: key, title, dueOffsetDays: off });
      return t;
    };
    const disable = child('disable_account', 'Disable Account', 0);
    const decom = child('decommission_account', 'Decommissioning Account', 7);
    const to = day(12);
    const ev = await hr.onTicketCreated(fsNotice({ subject: 'Departure Notification: Lee Park departure date has changed', text: `The departure date has changed from ${last} to ${to} for Lee Park in the Calgary office. ${PROFILE}` }).id, 1);
    expect(ev).toMatchObject({ decision: 'move_dates', familyId: 900 });
    expect(disable.dueBy.toISOString()).toBe(dueInstant(to));
    expect(decom.dueBy.toISOString()).toBe(dueInstant(addDays(to, 7)));
    expect([disable.status, decom.status]).toEqual(['Open', 'Open']);
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect([disable.assignedTechId, decom.assignedTechId]).toEqual([2, 2]);
  });

  test('organise now: separate account tickets FreshService already made keep the old split (nothing is swallowed)', async () => {
    await setMode('live');
    const parent = departure('Matt Lin', day(8));
    const t = fsNotice({ subject: `Child Ticket - Decommissioning Account - ${parent.subject}`, text: 'Please proceed' });
    jest.clearAllMocks();
    await hr.organise(parent.id, 1, { email: 'vahid@x.ca' });
    const subjects = ticketSvc.createTicket.mock.calls.map((c) => c[1].subject.split(' - ')[1]);
    expect(subjects).toEqual(['Laptop', 'Phone', 'iPad', 'Disable Account']);
    expect(db.members.find((m) => m.ticketId === t.id)).toMatchObject({ templateKey: 'decommission_account' });
  });
});

describe('QA 12-08 #2: owners when the contract end date moves', () => {
  test('the rule (pure): none / keep / away on the date or the due date / more than 14 days out', () => {
    const base = { assigneeId: 2, changeDate: '2026-12-08', newDate: '2026-12-15', dueDate: '2026-12-15' };
    expect(ownerOnDateMove({ ...base, assigneeId: null })).toEqual({ action: 'none' });
    expect(ownerOnDateMove(base)).toEqual({ action: 'keep' });
    expect(ownerOnDateMove({ ...base, offDates: new Set(['2026-12-15']) })).toEqual({ action: 'reassign', why: 'away', awayOn: '2026-12-15' });
    expect(ownerOnDateMove({ ...base, dueDate: '2026-12-18', offDates: ['2026-12-18'] })).toEqual({ action: 'reassign', why: 'away', awayOn: '2026-12-18' });
    expect(ownerOnDateMove({ ...base, newDate: '2026-12-22' })).toEqual({ action: 'keep' }); // exactly 14 days
    expect(ownerOnDateMove({ ...base, newDate: '2026-12-23' })).toEqual({ action: 'reassign', why: 'far', days: 15 });
  });

  test('away on dates: approved full-day OFF only, on the asked days', async () => {
    db.leaves.push(
      { technicianId: 2, leaveDate: new Date('2026-12-15T00:00:00Z'), isFullDay: true, status: 'APPROVED', category: 'OFF' },
      { technicianId: 3, leaveDate: new Date('2026-12-15T00:00:00Z'), isFullDay: false, status: 'APPROVED', category: 'OFF' },
      { technicianId: 4, leaveDate: new Date('2026-12-15T00:00:00Z'), isFullDay: true, status: 'APPROVED', category: 'WFH' },
    );
    const off = await awaySvc.offOnDates(1, [2, 3, 4], ['2026-12-15', '2026-12-16']);
    expect([...off.keys()]).toEqual([2]);
    expect([...off.get(2)]).toEqual(['2026-12-15']);
    expect((await awaySvc.offOnDates(1, [2], ['2026-12-16'])).size).toBe(0);
  });

  test('within two weeks and the owner is in: every owner is kept, with a note; unassigned tickets as before', async () => {
    const { parent, children } = await liveFamily('Jamie Gill', day(10));
    const account = children.find((t) => /disable and decommission/.test(t.subject));
    const phone = children.find((t) => /Phone/.test(t.subject));
    const laptop = children.find((t) => /Laptop/.test(t.subject));
    expect([account.assignedTechId, phone.assignedTechId, laptop.assignedTechId]).toEqual([2, 3, null]);
    const to = day(12);
    const ev = await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(ev).toMatchObject({ decision: 'move_dates', outcome: 'done' });
    expect([account.assignedTechId, phone.assignedTechId]).toEqual([2, 3]);
    expect(ticketSvc.assignTicket).not.toHaveBeenCalled();
    expect(notesOn(account.id)).toContain(`Contract end date moved from ${fmt(day(10))} to ${fmt(to)}; kept Muhammad Shahidullah.`);
    expect(notesOn(phone.id)).toContain('; kept Gaby Tonnova.');
    expect(notesOn(laptop.id)).not.toMatch(/kept|reassigned/);
    expect(notesOn(parent.id)).toContain('; kept Vahid Haeri.');
    expect(ev.details.owners).toEqual(expect.arrayContaining([
      expect.objectContaining({ ticketId: account.id, action: 'kept', from: 2 }),
      expect.objectContaining({ ticketId: parent.id, action: 'kept', role: 'parent' }),
    ]));
  });

  test('the owner is away on the new date: handed to someone else on the ticket\'s list; the others are kept', async () => {
    const list = (await hr.getSettings(1)).templates.offboarding_standard;
    await hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'disable_account' ? { ...i, assigneeTechId: 2, assigneeTechIds: [2, 4] } : i)) } }, { email: 'vahid@x.ca' });
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = children.find((t) => /disable and decommission/.test(t.subject));
    const phone = children.find((t) => /Phone/.test(t.subject));
    expect(account.assignedTechId).toBe(2);
    const to = day(12);
    offOn(2, to);
    const ev = await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(account.assignedTechId).toBe(4);
    expect(phone.assignedTechId).toBe(3);
    expect(notesOn(account.id)).toContain(`Contract end date moved from ${fmt(day(10))} to ${fmt(to)}; reassigned to Adrian Lo because Muhammad Shahidullah is away on ${fmt(to)}.`);
    expect(ev.details.owners).toEqual(expect.arrayContaining([expect.objectContaining({ ticketId: account.id, action: 'reassigned', why: 'away', from: 2, to: 4 })]));
  });

  test('away and nobody else on the list: the TP-born ticket goes to AI routing, and the safety net waits', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = children.find((t) => /disable and decommission/.test(t.subject));
    const to = day(11);
    offOn(2, to);
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(ticketSvc.assignTicket).toHaveBeenCalledWith(account.id, 1, null, expect.anything(), { familyOwnerBypass: true });
    expect(ticketSvc._startAiTriage).toHaveBeenCalledWith(account.id, 1);
    expect(account.assignedTechId).toBeNull();
    expect(notesOn(account.id)).toContain(`reassigned because Muhammad Shahidullah is away on ${fmt(to)}: nobody else is set for this ticket, so AI routing picks the owner.`);
    expect(db.events.some((e) => e.ticketId === account.id && e.decision === 'assign_due')).toBe(true);
    // QA 12-08 review: the wake / safety net never hands it back to the away owner before the dates pass.
    expect(db.families[0].details[`avoid:${account.id}`]).toEqual({ techId: 2, until: addDays(to, 7) });
    jest.clearAllMocks();
    await hr.onTicketAwake(account.id, 1, { reason: 'unparked' });
    expect(account.assignedTechId).toBeNull();
    expect(ticketSvc._startAiTriage).toHaveBeenCalledWith(account.id, 1);
  });

  test('away and the row routes by group: handed back to its group, no AI routing', async () => {
    const list = (await hr.getSettings(1)).templates.offboarding_standard;
    await hr.updateSettings(1, { templates: { offboarding_standard: list.map((i) => (i.key === 'disable_account' ? { ...i, groupId: 50 } : i)) } }, { email: 'vahid@x.ca' });
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = children.find((t) => /disable and decommission/.test(t.subject));
    const to = day(11);
    offOn(2, to);
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(account.assignedTechId).toBeNull();
    expect(ticketSvc._startAiTriage).not.toHaveBeenCalled();
    expect(notesOn(account.id)).toContain('handed back to its group, as this ticket is routed by group.');
  });

  test('the new date is more than two weeks out: children go back to sleep with no owner (assigned when they wake); the parent is kept', async () => {
    const { parent, children } = await liveFamily('Jamie Gill', day(10));
    const account = children.find((t) => /disable and decommission/.test(t.subject));
    const laptop = children.find((t) => /Laptop/.test(t.subject));
    const to = day(20);
    const ev = await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(account.assignedTechId).toBeNull();
    expect(account.parkedUntil).toBeTruthy();
    expect(notesOn(account.id)).toMatch(new RegExp(`Contract end date moved from ${fmt(day(10))} to ${fmt(to)}; reassigned because the date is more than two weeks out: it sleeps with no owner until .+ and is assigned then\\.`));
    // Unassigned: as before (a wake under two weeks away leaves an awake ticket awake).
    expect(laptop.parkedUntil).toBeNull();
    expect(notesOn(laptop.id)).not.toMatch(/reassigned|kept/);
    expect(parent.assignedTechId).toBe(1);
    expect(notesOn(parent.id)).toContain('; kept Vahid Haeri (the parent stays with its owner');
    expect(ev.details.owners).toEqual(expect.arrayContaining([expect.objectContaining({ ticketId: account.id, action: 'released', why: 'far' })]));
  });
});

describe('QA 12-08 review', () => {
  const accountOf = (children) => children.find((t) => /disable and decommission/.test(t.subject));
  const phase2Calls = () => ticketSvc.createTicket.mock.calls.filter((c) => /Phase II/.test(c[1].subject));

  test('the combined task gets "Step 1 today" on the last day, once', async () => {
    const last = day(10);
    const { children } = await liveFamily('Jamie Gill', last);
    const account = accountOf(children);
    const now = new Date(`${last}T20:00:00Z`);
    expect((await hr.accountSweep({ now })).stepNotes).toBe(1);
    expect(notesOn(account.id)).toContain(`Step 1 today: disable the account. Step 2 (decommission) on ${fmt(addDays(last, 7))}.`);
    expect((await hr.accountSweep({ now })).stepNotes).toBe(0);
    // Before the last day: nothing.
    expect(db.families[0].details[`stepNoted:${account.id}`]).toBe(last);
    jest.clearAllMocks();
    delete db.families[0].details[`stepNoted:${account.id}`];
    expect((await hr.accountSweep({ now: new Date(`${day(5)}T20:00:00Z`) })).stepNotes).toBe(0);
    // A failed stamp write posts nothing (never twice): the next pass does it.
    prismaMock.$executeRawUnsafe.mockRejectedValueOnce(new Error('db blip'));
    expect((await hr.accountSweep({ now })).stepNotes).toBe(0);
    expect(notesOn(account.id)).toBe('');
    expect((await hr.accountSweep({ now })).stepNotes).toBe(1);
  });

  test('closed BEFORE the decommission date: a dated Phase II child carries on (same owner), once', async () => {
    const last = day(10);
    const { parent, children } = await liveFamily('Jamie Gill', last);
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date();
    expect((await hr.accountSweep()).phase2).toBe(1);
    const [call] = phase2Calls();
    expect(call[1]).toMatchObject({ subject: `Child Ticket - Phase II (decommission) — Jamie Gill - ${parent.subject}`, dueBy: dueInstant(addDays(last, 7)), assignedTechId: 2 });
    const p2 = db.tickets.find((t) => t.subject === call[1].subject);
    expect(db.members.find((m) => m.ticketId === p2.id)).toMatchObject({ templateKey: 'decommission_account', dueOffsetDays: 7 });
    expect(notesOn(account.id)).toMatch(/closed before the decommission date .* step 2 carries on in TP-/);
    expect(notesOn(p2.id)).toMatch(/This ticket is step 2: decommission the account, due/);
    expect((await hr.accountSweep()).phase2).toBe(0);
    expect(phase2Calls()).toHaveLength(1);
    // A later date move takes the dated Phase II along (decommission offset).
    jest.clearAllMocks();
    await hr.onTicketCreated(contractEnd('Jamie Gill', last, day(12)).id, 1);
    expect(p2.dueBy.toISOString()).toBe(dueInstant(addDays(day(12), 7)));
  });

  test('closed on or after the decommission date: the work is done, no Phase II', async () => {
    const last = day(10);
    const { children } = await liveFamily('Jamie Gill', last);
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date(`${addDays(last, 8)}T20:00:00Z`);
    expect((await hr.accountSweep({ now: new Date(`${addDays(last, 8)}T21:00:00Z`) })).phase2).toBe(0);
    expect(phase2Calls()).toHaveLength(0);
  });

  test('several change notices in a row: owners kept each time, the step list and due follow the latest date', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), day(12)).id, 1);
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(12), day(13)).id, 1);
    expect(account.assignedTechId).toBe(2);
    expect(account.dueBy.toISOString()).toBe(dueInstant(addDays(day(13), 7)));
    const notes = notesOn(account.id);
    expect(notes).toContain(`Contract end date moved from ${fmt(day(10))} to ${fmt(day(12))}; kept Muhammad Shahidullah.`);
    expect(notes).toContain(`Contract end date moved from ${fmt(day(12))} to ${fmt(day(13))}; kept Muhammad Shahidullah.`);
    expect(account.description).toContain(`Disable the account — on the last day, ${fmt(day(13))}.`);
    expect(account.description).toContain(`7 days after the last day, ${fmt(addDays(day(13), 7))}.`);
    // Only the step list is rewritten (the rest of the body is never touched).
    expect(account.description.match(/<ol>.*<\/ol>/)[0]).not.toContain(fmt(day(10)));
    // An agent's edit inside the list is never overwritten.
    account.description = account.description.replace('Disable the account — ', 'Disable the account (done by Kim) — ');
    const edited = account.description;
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(13), day(14)).id, 1);
    expect(account.description).toBe(edited);
  });

  test('far out (more than the lead time): the combined task sleeps with no owner', async () => {
    await setMode('live');
    const parent = departure('Lou Ray', day(40));
    await hr.onTicketCreated(parent.id, 1);
    const call = ticketSvc.createTicket.mock.calls.find((c) => /disable and decommission/.test(c[1].subject));
    expect(call[1].assignedTechId).toBeUndefined();
    expect(call[1].dueBy).toBe(dueInstant(addDays(day(40), 7)));
    expect(db.tickets.find((t) => t.subject === call[1].subject).parkedUntil).toBeTruthy();
  });

  test('the parent owner away on the new date: covered by the Settings parent owner', async () => {
    const { parent } = await liveFamily('Jamie Gill', day(10));
    parent.assignedTechId = 4; // somebody took it
    const to = day(12);
    offOn(4, to);
    await hr.onTicketCreated(contractEnd('Jamie Gill', day(10), to).id, 1);
    expect(parent.assignedTechId).toBe(1);
    expect(notesOn(parent.id)).toContain(`reassigned to Vahid Haeri because Adrian Lo is away on ${fmt(to)}.`);
  });

  test('a FreshService child with a date more than two weeks out keeps its owner, with a by-hand note', async () => {
    await setMode('live');
    const parent = departure('Fay Lin', day(8));
    const fsLaptop = fsNotice({ subject: `Child Ticket - Laptop - ${parent.subject}`, text: 'Please take the necessary steps' });
    fsLaptop.assignedTechId = 4;
    await hr.organise(parent.id, 1, { email: 'vahid@x.ca' });
    const phone = db.tickets.find((t) => t.subject === `Child Ticket - Phone - ${parent.subject}`);
    expect(phone.assignedTechId).toBe(3);
    jest.clearAllMocks();
    const to = day(25);
    await hr.onTicketCreated(fsNotice({ subject: 'Departure Notification: Fay Lin departure date has changed', text: `The departure date has changed from ${day(8)} to ${to} for Fay Lin in the Calgary office. ${PROFILE}` }).id, 1);
    expect(fsLaptop.assignedTechId).toBe(4);
    expect(notesOn(fsLaptop.id)).toContain('; kept Adrian Lo: the date is more than two weeks out, but this FreshService ticket cannot wait here without its owner. Reassign it by hand if Adrian Lo will not be in then.');
    expect(ticketSvc.updateFsTicket.mock.calls.some((c) => c[0] === fsLaptop.id && c[2].assignedTechId !== undefined)).toBe(false);
    // The TP-born phone goes back to sleep with no owner.
    expect(phone.assignedTechId).toBeNull();
  });

  test('after the fact with no account row in the lists: no Phase II', async () => {
    const list = (await hr.getSettings(1)).templates.offboarding_standard;
    await setMode('live', { templates: { offboarding_standard: list.filter((i) => !['disable_account', 'decommission_account'].includes(i.key)) } });
    const parent = departure('Kai Lo', day(-3));
    await hr.onTicketCreated(parent.id, 1);
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].subject.split(' - ')[1])).toEqual(['Laptop', 'Phone', 'iPad']);
    expect(db.families[0].details.accountPlan).toBeUndefined();
  });

  test('switch when the combined task is already closed: Phase II is still created', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    accountOf(children).status = 'Closed';
    const out = await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(out.closed).toEqual([]);
    expect(out.created).toHaveLength(1);
    expect(phase2Calls()).toHaveLength(1);
    expect(db.families[0].details.accountPlan).toBe('phase2');
  });

  test('switch: a double click switches once', async () => {
    await liveFamily('Jamie Gill', day(10));
    const id = db.families[0].id;
    const r = await Promise.allSettled([hr.switchToAfterTheFact(id, 1, { email: 'a@x.ca' }), hr.switchToAfterTheFact(id, 1, { email: 'b@x.ca' })]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(phase2Calls()).toHaveLength(1);
  });

  test('switch: Phase II first; when it fails the combined task stays open and the sweep finishes the switch', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    ticketSvc.createTicket.mockImplementationOnce(async () => { throw new Error('mail store down'); });
    const out = await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca' });
    expect(out.created).toBeUndefined();
    expect(account.status).toBe('Open');
    expect(db.families[0]).toMatchObject({ afterTheFact: true });
    expect(db.families[0].details.accountPlan).toBe('combined');
    // The failed try still holds the claim: nothing until it is stale (10 minutes).
    expect((await hr.accountSweep()).finished).toBe(0);
    db.families[0].details.phase2Claim = new Date(Date.now() - 11 * 60e3).toISOString();
    expect((await hr.accountSweep()).finished).toBe(1);
    expect(notesOn(db.families[0].parentTicketId)).toContain('Switched to after the fact</strong> by Ticket Pulse (finishing the switch)');
    expect(db.events.at(-1)).toMatchObject({ decision: 'switch_after_the_fact', summary: expect.stringMatching(/finished by Ticket Pulse/) });
    expect(phase2Calls()).toHaveLength(2); // the failed try + the sweep's
    expect(account.status).toBe('Closed');
    expect(db.families[0].details.accountPlan).toBe('phase2');
    // Phase II existed before the account task closed.
    const created = ticketSvc.createTicket.mock.invocationCallOrder.at(-1);
    const closedAt = ticketSvc.changeStatus.mock.invocationCallOrder.at(-1);
    expect(created).toBeLessThan(closedAt);
  });

  test('switch: Phase II takes the after-the-fact list\'s own decommission row when it has one', async () => {
    const s = await hr.getSettings(1);
    await setMode('live', { templates: { offboarding_after_fact: [...s.templates.offboarding_after_fact, { key: 'decommission_account', title: 'Decommissioning Account', dueOffsetDays: 0, assigneeTechId: 4 }] } });
    const parent = departure('Jamie Gill', day(10));
    await hr.onTicketCreated(parent.id, 1);
    jest.clearAllMocks();
    await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca' });
    expect(phase2Calls()[0][1].assignedTechId).toBe(4);
  });

  test('organise now, after the fact: an existing FreshService Decommission ticket is taken in as Phase II with the hold note', async () => {
    await setMode('live');
    const parent = departure('Kai Lo', day(-3));
    const fsDecom = fsNotice({ subject: `Child Ticket - Decommissioning Account - ${parent.subject}`, text: 'Please proceed' });
    jest.clearAllMocks();
    await hr.organise(parent.id, 1, { email: 'vahid@x.ca' });
    expect(ticketSvc.createTicket.mock.calls.map((c) => c[1].subject.split(' - ')[1])).toEqual(['Laptop', 'Phone', 'iPad']);
    expect(db.members.find((m) => m.ticketId === fsDecom.id)).toMatchObject({ templateKey: 'decommission_account', title: 'Phase II (decommission)' });
    expect(notesOn(fsDecom.id)).toMatch(/Phase II:<\/strong> After-the-fact exit.*FreshService keeps a due date on every ticket/s);
    expect(ticketSvc.updateFsTicket.mock.calls.some((c) => c[0] === fsDecom.id && c[2].dueBy !== undefined)).toBe(false);
  });

  test('Phase II with a date a person set: a move keeps it and says so', async () => {
    await setMode('live');
    await hr.onTicketCreated(departure('Kai Lo', day(-3)).id, 1);
    const p2 = db.tickets.find((t) => /Phase II/.test(t.subject));
    p2.dueBy = new Date(dueInstant(day(20)));
    jest.clearAllMocks();
    await hr.onTicketCreated(fsNotice({ subject: 'Departure Notification: Kai Lo departure date has changed', text: `The departure date has changed from ${day(-3)} to ${day(-2)} for Kai Lo in the Calgary office. ${PROFILE}` }).id, 1);
    expect(notesOn(p2.id)).toContain(`Phase II keeps the due date set on it (${fmt(day(20))}); the date move does not change it.`);
    expect(notesOn(p2.id)).not.toContain('still has no due date');
  });

  test('Phase II waiting for HR: a weekly reminder; the parent says once that it waits and keeps its due date', async () => {
    await setMode('live');
    const parent = departure('Kai Lo', day(-3));
    await hr.onTicketCreated(parent.id, 1);
    expect(notesOn(parent.id)).toContain('This ticket closes after Phase II; its due date is left as it is');
    const parentDue = new Date(parent.dueBy).toISOString();
    const p2 = db.tickets.find((t) => /Phase II/.test(t.subject));
    jest.clearAllMocks();
    expect((await hr.accountSweep({ now: new Date(Date.now() + 3 * 86400e3) })).reminders).toBe(0); // not a week yet
    const now = new Date(Date.now() + 8 * 86400e3);
    expect((await hr.accountSweep({ now })).reminders).toBe(1);
    expect(notesOn(p2.id)).toMatch(/Phase II reminder:<\/strong> this still waits for HR to confirm the timing/);
    expect((await hr.accountSweep({ now })).reminders).toBe(0);
    expect((await hr.accountSweep({ now: new Date(Date.now() + 15 * 86400e3) })).reminders).toBe(1);
    // The parent is never pushed and gets no further notes from the sweep.
    expect(new Date(parent.dueBy).toISOString()).toBe(parentDue);
    expect(notesOn(parent.id)).toBe('');
  });

  test('a family with no last day, then a date: the notes say "moved to", never "from no date"', async () => {
    await setMode('live');
    const parent = fsNotice({ subject: 'Departure Notification: Pat Doe from the Calgary office will be departing', text: `Hello, Name: Pat Doe Office: Calgary ${PROFILE}` });
    await hr.onTicketCreated(parent.id, 1);
    const account = db.tickets.find((t) => /disable and decommission/.test(t.subject));
    jest.clearAllMocks();
    const to = day(12);
    await hr.onTicketCreated(contractEnd('Pat Doe', day(10), to).id, 1);
    const notes = notesOn(account.id);
    expect(notes).toContain(`HR set the date to ${fmt(to)}.`);
    expect(notes).toContain(`Contract end date moved to ${fmt(to)}; kept Muhammad Shahidullah.`);
    expect(notes).not.toMatch(/no date/);
  });
});

describe('QA 12-08 second review: the account sweep is safe to run twice', () => {
  const accountOf = (children) => children.find((t) => /disable and decommission/.test(t.subject));
  const phase2Calls = () => ticketSvc.createTicket.mock.calls.filter((c) => /Phase II/.test(c[1].subject));
  const stale = () => { db.families[0].details.phase2Claim = new Date(Date.now() - 11 * 60e3).toISOString(); };

  test('race: a switch finishing while the sweep runs makes exactly one Phase II', async () => {
    await liveFamily('Jamie Gill', day(10));
    const family = db.families[0];
    Object.assign(family, { afterTheFact: true, template: 'offboarding_after_fact' }); // claimed by a switch, account part not done yet
    const settings = await hr.getSettings(1);
    await Promise.all([
      hr._finishSwitch({ ...family }, settings, { warnings: [], created: [] }),
      hr.accountSweep(),
      new HrLifecycleService().accountSweep(), // a second instance
    ]);
    expect(phase2Calls()).toHaveLength(1);
    expect(db.members.filter((m) => m.templateKey === 'decommission_account')).toHaveLength(1);
  });

  test('race: two instances never both create the dated Phase II after an early close', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date();
    await Promise.all([hr.accountSweep(), new HrLifecycleService().accountSweep(), new HrLifecycleService().accountSweep()]);
    expect(phase2Calls()).toHaveLength(1);
    expect(db.families[0].details[`closedVerdict:${account.id}`]).toMatch(/^early:/);
  });

  test('closed early is judged once: a reopen and a later close do not change the verdict', async () => {
    const last = day(10);
    const { children } = await liveFamily('Jamie Gill', last);
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date(`${addDays(last, 9)}T20:00:00Z`); // on/after the decommission date: done
    await hr.accountSweep({ now: new Date(`${addDays(last, 9)}T21:00:00Z`) });
    expect(db.families[0].details[`closedVerdict:${account.id}`]).toBe('done');
    account.closedAt = new Date();
    await hr.accountSweep();
    expect(phase2Calls()).toHaveLength(0);
  });

  test('no Phase II once the parent is closed', async () => {
    const { parent, children } = await liveFamily('Jamie Gill', day(10));
    accountOf(children).status = 'Closed';
    parent.status = 'Closed';
    await hr.accountSweep();
    expect(phase2Calls()).toHaveLength(0);
  });

  test('a switch after an early close turns the dated Phase II into the HR hold (never closes it, never makes another)', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date();
    await hr.accountSweep();
    const p2 = db.tickets.find((t) => t.subject === phase2Calls()[0][1].subject);
    expect(p2.dueBy).toBeTruthy();
    expect((await hr.getFamily(db.families[0].id, 1)).afterTheFactCloses).toEqual([]);
    jest.clearAllMocks();
    const out = await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca', name: 'Vahid Haeri' });
    expect(out.held).toMatchObject({ ticketId: p2.id });
    expect(out.closed).toEqual([]);
    expect(p2.status).toBe('Open');
    expect(p2.dueBy).toBeNull();
    expect(ticketSvc.createTicket).not.toHaveBeenCalled();
    expect(notesOn(p2.id)).toMatch(/Switched to after the fact: this Phase II no longer has a fixed date\. After-the-fact exit/);
    expect(db.families[0].details.accountPlan).toBe('phase2');
  });

  test('the switch does not flip the plan while the account task could not be closed; the sweep closes it later', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    ticketSvc.changeStatus.mockImplementationOnce(async () => { throw new Error('locked'); });
    const out = await hr.switchToAfterTheFact(db.families[0].id, 1, { email: 'vahid@x.ca' });
    expect(out.pending).toBe(true);
    expect(account.status).toBe('Open');
    expect(db.families[0].details.accountPlan).toBe('combined');
    expect((await hr.accountSweep()).finished).toBe(1);
    expect(account.status).toBe('Closed');
    expect(phase2Calls()).toHaveLength(1); // made once, by the switch
    expect(db.families[0].details.accountPlan).toBe('phase2');
    // The close note was written once, by the first run.
    expect(ticketSvc.addPrivateNote.mock.calls.filter((c) => c[0] === account.id && /account was disabled outside Ticket Pulse/.test(c[2].bodyHtml))).toHaveLength(1);
  });

  test('retry cap: after 6 failed tries Phase II is left for a person — one warning, one parent note', async () => {
    const { parent, children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date();
    const make = ticketSvc.createTicket.getMockImplementation();
    ticketSvc.createTicket.mockImplementation(async (ws, input) => { if (/Phase II/.test(input.subject)) throw new Error('store down'); return make(ws, input); });
    try {
      for (let i = 0; i < 6; i += 1) { await hr.accountSweep(); stale(); }
      expect(db.families[0].details.phase2Tries).toBe(6);
      expect(phase2Calls()).toHaveLength(6);
      await hr.accountSweep();
      await hr.accountSweep();
      expect(phase2Calls()).toHaveLength(6);
      expect(ticketSvc.addPrivateNote.mock.calls.filter((c) => c[0] === parent.id && /could not create the Phase II/.test(c[2].bodyHtml))).toHaveLength(1);
    } finally {
      ticketSvc.createTicket.mockImplementation(make);
    }
  });

  test('idempotent: a ticket created by a try whose record failed is taken on the next try, never made twice', async () => {
    const { children } = await liveFamily('Jamie Gill', day(10));
    const account = accountOf(children);
    account.status = 'Closed';
    account.closedAt = new Date();
    prismaMock.hrLifecycleFamilyMember.create.mockImplementationOnce(async () => { throw new Error('db blip'); });
    expect((await hr.accountSweep()).phase2).toBe(0);
    expect(phase2Calls()).toHaveLength(1);
    const orphan = db.tickets.find((t) => /Phase II/.test(t.subject));
    stale();
    expect((await hr.accountSweep()).phase2).toBe(1);
    expect(phase2Calls()).toHaveLength(1);
    expect(db.members.find((m) => m.templateKey === 'decommission_account')).toMatchObject({ ticketId: orphan.id });
  });
});
