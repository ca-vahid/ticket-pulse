import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-18 Q1: names for the To / Cc people. Mailbox -> technician ->
 * requester seen in this workspace -> Entra (own domains, cached) -> the From
 * name on this ticket. Never a phone; never a requester known only to
 * another workspace; at most 50 addresses.
 */
const prismaMock = {
  mailboxConnection: { findMany: jest.fn() },
  workspace: { findUnique: jest.fn() },
  technician: { findMany: jest.fn() },
  requester: { findMany: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const directory = { getDirectoryCard: jest.fn() };
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: directory }));

const { resolvePeople, cleanEmails, _clearDirectoryCache } = await import('../src/services/peopleResolveService.js');
const { default: peopleRoutes } = await import('../src/routes/people.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const WS = 4;
// Invented people. Requesters are global rows; the scope filter decides who is "seen" in a workspace.
const REQUESTERS = [
  { name: 'Jean Example', email: 'jean@example.com', jobTitle: 'Engineer', department: 'Geotech', entraJobTitle: 'Senior Engineer', entraDepartment: null, entraOfficeLocation: 'Vancouver', entraCity: null, phone: '555-0100', workspaces: [WS] },
  { name: 'Other Shop', email: 'other@example.org', jobTitle: 'Buyer', workspaces: [9] }, // another workspace only
  { name: 'Ana Agent', email: 'ana@example.com', entraJobTitle: 'IT Analyst', entraDepartment: 'IT', entraOfficeLocation: 'Calgary', workspaces: [] },
  { name: "Liam O'Brien", email: "o'brien@example.com", entraJobTitle: null, workspaces: [WS] },
];

function inScope(where, r) {
  const scoped = Array.isArray(where.OR) && where.OR.some((c) => c.tickets?.some?.workspaceId);
  if (!scoped) return true;
  const ws = where.OR.find((c) => c.tickets)?.tickets.some.workspaceId;
  return r.workspaces.includes(ws);
}

beforeEach(() => {
  jest.clearAllMocks();
  _clearDirectoryCache();
  prismaMock.mailboxConnection.findMany.mockResolvedValue([
    { address: 'it@example.com', displayName: null, defaultInternalGroup: { name: 'IT Helpdesk' } },
  ]);
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['example.com'] });
  prismaMock.technician.findMany.mockImplementation(async ({ where }) => {
    const wanted = where.OR.map((c) => c.email.equals);
    return [{ name: 'Ana Agent', email: 'Ana@Example.com', isActive: true, workspaceId: WS }]
      .filter((t) => t.workspaceId === where.workspaceId && wanted.includes(t.email.toLowerCase()));
  });
  prismaMock.requester.findMany.mockImplementation(async ({ where, select }) => REQUESTERS
    .filter((r) => where.email.in.includes(r.email) && inScope(where, r))
    .map((r) => Object.fromEntries(Object.keys(select).map((k) => [k, r[k] ?? null]))));
  directory.getDirectoryCard.mockImplementation(async (email) => (email === 'dana@example.com'
    ? { name: 'Dana Directory', jobTitle: 'Payroll', department: 'Finance', office: 'Toronto' } : null));
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([
    { actorEmail: 'Partner@Vendor.example', actorName: 'Pat Partner' },
    { actorEmail: 'raw@vendor.example', actorName: 'raw@vendor.example' },
  ]);
});

describe('resolvePeople', () => {
  test('mailbox, agent, requester and unknown, in the order asked', async () => {
    const out = await resolvePeople({ workspaceId: WS, emails: ['IT Desk <IT@example.com>', 'ana@example.com', 'jean@example.com', 'nobody@elsewhere.example'] });
    expect(out).toEqual([
      { email: 'it@example.com', name: 'IT Helpdesk', jobTitle: null, department: null, office: null, kind: 'mailbox', source: 'mailbox' },
      { email: 'ana@example.com', name: 'Ana Agent', jobTitle: 'IT Analyst', department: 'IT', office: 'Calgary', kind: 'agent', source: 'technician' },
      { email: 'jean@example.com', name: 'Jean Example', jobTitle: 'Senior Engineer', department: 'Geotech', office: 'Vancouver', kind: 'requester', source: 'requester' },
      { email: 'nobody@elsewhere.example', name: null, jobTitle: null, department: null, office: null, kind: 'unknown', source: null },
    ]);
    // Never a phone, never an id or photo.
    expect(JSON.stringify(out)).not.toMatch(/555-0100|phone|photo|"id"/);
  });

  test('a plus address is its mailbox', async () => {
    const [box] = await resolvePeople({ workspaceId: WS, emails: ['it+ap12@example.com'] });
    expect(box).toMatchObject({ kind: 'mailbox', name: 'IT Helpdesk' });
  });

  test('a requester known only to another workspace is not named', async () => {
    const [other] = await resolvePeople({ workspaceId: WS, emails: ['other@example.org'] });
    expect(other).toMatchObject({ kind: 'unknown', name: null });
    const where = prismaMock.requester.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ tickets: { some: { workspaceId: WS } } }, { workspaceContacts: { some: { workspaceId: WS } } }]);
    // Technicians are looked up in this workspace only.
    expect(prismaMock.technician.findMany.mock.calls[0][0].where.workspaceId).toBe(WS);
  });

  test('Entra only for our own domains, and cached', async () => {
    const out = await resolvePeople({ workspaceId: WS, emails: ['dana@example.com', 'stranger@gmail.example'] });
    expect(out[0]).toMatchObject({ name: 'Dana Directory', jobTitle: 'Payroll', department: 'Finance', office: 'Toronto', kind: 'requester', source: 'directory' });
    expect(out[1]).toMatchObject({ kind: 'unknown', name: null });
    expect(directory.getDirectoryCard).toHaveBeenCalledTimes(1);
    expect(directory.getDirectoryCard).toHaveBeenCalledWith('dana@example.com', expect.any(Object));
    await resolvePeople({ workspaceId: WS, emails: ['dana@example.com'] });
    expect(directory.getDirectoryCard).toHaveBeenCalledTimes(1);
  });

  test('the From name on this ticket names an outside person; a bare address as a name does not', async () => {
    const out = await resolvePeople({ workspaceId: WS, ticketId: 77, emails: ['partner@vendor.example', 'raw@vendor.example'] });
    expect(out[0]).toMatchObject({ name: 'Pat Partner', kind: 'unknown', source: 'email' });
    expect(out[1]).toMatchObject({ name: null, kind: 'unknown' });
    expect(prismaMock.ticketThreadEntry.findMany.mock.calls[0][0].where).toMatchObject({ ticketId: 77, workspaceId: WS });
  });

  test("addresses with ' or / are kept as given and looked up safely", async () => {
    expect(cleanEmails(["o'brien@example.com", 'a/b@example.com', 'not an address', 'A/B@example.com'])).toEqual(["o'brien@example.com", 'a/b@example.com']);
    const [liam] = await resolvePeople({ workspaceId: WS, emails: ["o'brien@example.com"] });
    expect(liam).toMatchObject({ name: "Liam O'Brien", kind: 'requester' });
  });

  test('a failing read never throws: the address stays unknown', async () => {
    prismaMock.requester.findMany.mockRejectedValue(new Error('db down'));
    prismaMock.technician.findMany.mockRejectedValue(new Error('db down'));
    const [jean] = await resolvePeople({ workspaceId: WS, emails: ['jean@example.com'] });
    expect(jean.kind).toBe('unknown');
  });
});

describe('POST /people/resolve', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; next(); });
  app.use('/people', peopleRoutes);
  app.use(errorHandler);

  test('a batch of 50 is the cap', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `p${i}@elsewhere.example`);
    const ok = await request(app).post('/people/resolve').send({ emails: fifty });
    expect(ok.status).toBe(200);
    expect(ok.body.data.people).toHaveLength(50);
    const tooMany = await request(app).post('/people/resolve').send({ emails: [...fifty, 'one-more@elsewhere.example'] });
    expect(tooMany.status).toBe(400);
  });

  test('emails must be a list', async () => {
    const res = await request(app).post('/people/resolve').send({ emails: 'jean@example.com' });
    expect(res.status).toBe(400);
  });
});
