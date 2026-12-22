import { jest } from '@jest/globals';

/** Who a new laptop is for (22 Dec 2026): read off the ticket, never guessed, never an HR address. */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  requester: { findFirst: jest.fn(), findMany: jest.fn() },
  hrLifecycleFamilyMember: { findFirst: jest.fn() },
  hrLifecycleFamily: { findFirst: jest.fn() },
  assetronReservation: { findMany: jest.fn() },
  ticketApproval: { findMany: jest.fn() },
};
const azureMock = { searchUsers: jest.fn(), resolveAddress: jest.fn(), isConfigured: () => true };
const recipientsMock = { ownMailboxAddresses: jest.fn(), isOwnAddress: jest.fn((a, own) => own.includes(a)) };
const machineMock = { machineSenderMatch: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: azureMock }));
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => recipientsMock);
jest.unstable_mockModule('../src/services/machineSenderService.js', () => machineMock);
jest.unstable_mockModule('../src/services/hardwareHandoutService.js', () => ({
  usernameFromSubject: (s) => (/^NH .* - (\w+) - \d{4}-\d{2}-\d{2}$/.exec(s)?.[1]?.toLowerCase() || null),
}));

const {
  ownerForTicket, assertOwnerIsPerson, notAPersonReason, newHireNameFromSubject, namedPersonInSubject, samePersonName,
} = await import('../src/services/hardwareOwnerService.js');
const { requestedFor, withRequestedFor } = await import('../src/services/approvalRequestedFor.js');

const HR = { name: 'HR Notices', email: 'notifications@app.bamboohr.com' };
const user = (displayName, mail, jobTitle = null) => ({ displayName, mail, jobTitle });
const t = (subject, requester = HR) => ({ id: 5, workspaceId: 1, subject, requester });

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['example.com'] });
  prismaMock.requester.findFirst.mockResolvedValue(null);
  prismaMock.requester.findMany.mockResolvedValue([]);
  prismaMock.hrLifecycleFamilyMember.findFirst.mockResolvedValue(null);
  prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue(null);
  prismaMock.assetronReservation.findMany.mockResolvedValue([]);
  prismaMock.ticketApproval.findMany.mockResolvedValue([]);
  azureMock.searchUsers.mockResolvedValue([]);
  azureMock.resolveAddress.mockResolvedValue({ status: 'absent' });
  recipientsMock.ownMailboxAddresses.mockResolvedValue(['desk@example.com']);
  machineMock.machineSenderMatch.mockResolvedValue(null);
});

test('names in subjects', () => {
  expect(newHireNameFromSubject('Child Ticket - Laptop and Workstation Setup - New Hire: Zoé Tremblay')).toBe('Zoé Tremblay');
  expect(newHireNameFromSubject('New Hire: Ana Maria Lopez-Ruiz - 2026-11-02')).toBe('Ana Maria Lopez-Ruiz');
  expect(newHireNameFromSubject('New hire laptops')).toBeNull();
  expect(namedPersonInSubject('New laptop for Zoé Tremblay - pick up Friday')).toBe('Zoé Tremblay');
  expect(namedPersonInSubject('Request for a faster laptop')).toBeNull();
});

test('same name: accents, middle names and hyphens; never a different person', () => {
  expect(samePersonName('Zoé Tremblay', 'Zoe Tremblay')).toBe(true);
  expect(samePersonName('Ana Maria Lopez', 'Ana Lopez')).toBe(true);
  expect(samePersonName('Ana Lopez', 'Ann Lopez')).toBe(false);
  expect(samePersonName('John Adam Smith', 'John Brian Smith')).toBe(false);
  expect(samePersonName('Ana', 'Ana')).toBe(false);
  expect(samePersonName('John A Smith', 'John B Smith')).toBe(false);
  expect(samePersonName('John A Smith', 'John Adam Smith')).toBe(true);
  expect(samePersonName('John James', 'John James Miller')).toBe(false);
});

test('the onboarding record names the person and one directory match is filled in', async () => {
  prismaMock.hrLifecycleFamilyMember.findFirst.mockResolvedValue({ family: { personName: 'Zoé Tremblay' } });
  azureMock.searchUsers.mockResolvedValue([user('Zoe Tremblay', 'ztremblay@example.com', 'Geologist')]);
  const o = await ownerForTicket(t('Laptop setup'));
  expect(o).toMatchObject({ requesterReason: 'hr', source: 'new_hire', status: 'matched', person: { email: 'ztremblay@example.com', name: 'Zoe Tremblay' } });
});

test('two people with the name: asks, fills in nobody', async () => {
  azureMock.searchUsers.mockResolvedValue([user('John Smith', 'jsmith@example.com'), user('John A Smith', 'jasmith@example.com')]);
  const o = await ownerForTicket(t('New Hire: John Smith'));
  expect(o.status).toBe('choose');
  expect(o.person).toBeNull();
  expect(o.candidates.map((c) => c.email)).toEqual(['jsmith@example.com', 'jasmith@example.com']);
});

test('no account yet: similar names are offered, never filled in; outside addresses never offered', async () => {
  azureMock.searchUsers.mockResolvedValue([user('Paul Smith', 'psmith@example.com'), user('John Smith', 'john@elsewhere.org')]);
  const o = await ownerForTicket(t('New Hire: John Smith'));
  expect(o).toMatchObject({ status: 'no_account', name: 'John Smith', person: null });
  expect(o.candidates.map((c) => c.email)).toEqual(['psmith@example.com']);
});

test('the directory did not answer: a known requester is offered for a check, not filled in', async () => {
  azureMock.searchUsers.mockRejectedValue(new Error('down'));
  prismaMock.requester.findMany.mockResolvedValue([{ name: 'John Smith', email: 'jsmith@example.com' }]);
  expect(await ownerForTicket(t('New Hire: John Smith'))).toMatchObject({ status: 'choose', person: null, candidates: [{ email: 'jsmith@example.com' }] });
});

test('a longer name that starts the same is asked, not filled in', async () => {
  azureMock.searchUsers.mockResolvedValue([user('John James Miller', 'jmiller@example.com')]);
  expect(await ownerForTicket(t('New Hire: John James'))).toMatchObject({ status: 'choose', person: null, candidates: [{ email: 'jmiller@example.com' }] });
});

test('a closed account is never offered, also not through an old requester row', async () => {
  azureMock.searchUsers.mockResolvedValue([{ ...user('John Smith', 'jsmith@example.com'), accountEnabled: false }]);
  prismaMock.requester.findMany.mockResolvedValue([{ name: 'John Smith', email: 'jsmith@example.com' }]);
  expect(await ownerForTicket(t('New Hire: John Smith'))).toMatchObject({ status: 'no_account', person: null, candidates: [] });
});

test('an account much older than the notice may be a namesake: asks', async () => {
  const ticket = { ...t('New Hire: John Smith'), createdAt: '2026-12-01T17:00:00Z' };
  azureMock.searchUsers.mockResolvedValue([{ ...user('John Smith', 'jsmith@example.com'), createdAt: '2021-03-01T00:00:00Z' }]);
  expect(await ownerForTicket(ticket)).toMatchObject({ status: 'choose', person: null });
  azureMock.searchUsers.mockResolvedValue([{ ...user('John Smith', 'jsmith@example.com'), createdAt: '2026-11-20T00:00:00Z' }]);
  expect(await ownerForTicket(ticket)).toMatchObject({ status: 'matched' });
});

test('a shared address with the right name is not a person', async () => {
  azureMock.searchUsers.mockResolvedValue([user('Victoria Reception', 'vreception@example.com')]);
  expect(await ownerForTicket(t('New laptop for Victoria Reception', { name: 'Rita Moss', email: 'rmoss@example.com' }))).toMatchObject({ status: 'none' });
});

test('"laptop for X" is offered beside the requester, never filled in', async () => {
  azureMock.searchUsers.mockResolvedValue([user('Jane Doe', 'jdoe@example.com')]);
  const o = await ownerForTicket(t('New laptop for Jane Doe', { name: 'Rita Moss', email: 'rmoss@example.com' }));
  expect(o).toMatchObject({ status: 'choose', person: null });
  expect(o.candidates.map((c) => c.email)).toEqual(['jdoe@example.com', 'rmoss@example.com']);
});

test('a closed username does not fall through to another domain', async () => {
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['example.com', 'example.org'] });
  azureMock.resolveAddress.mockImplementation(async (a) => ({ status: 'found', owner: a, accountEnabled: a.endsWith('.org') }));
  expect(await ownerForTicket(t('NH Laptop - Ottawa - CA - JDoe - 2026-09-21'))).toMatchObject({ status: 'no_account', person: null });
});

test('"laptop for X": the requester under another spelling is not asked; an outage is', async () => {
  const rita = { name: 'Moss, Rita', email: 'rmoss@example.com' };
  azureMock.searchUsers.mockResolvedValue([user('Rita Moss', 'rmoss@example.com')]);
  expect((await ownerForTicket(t('New laptop for Rita Moss', rita))).status).toBe('none');
  azureMock.searchUsers.mockRejectedValue(new Error('down'));
  expect(await ownerForTicket(t('New laptop for Jane Doe', rita))).toMatchObject({ status: 'unavailable', person: null, candidates: [{ email: 'rmoss@example.com' }] });
});

test('no answer from the directory is not "no account"', async () => {
  azureMock.searchUsers.mockRejectedValue(new Error('down'));
  expect(await ownerForTicket(t('New Hire: John Smith'))).toMatchObject({ status: 'unavailable', person: null });
  azureMock.resolveAddress.mockResolvedValue({ status: 'unavailable' });
  expect(await ownerForTicket(t('NH Laptop - Ottawa - CA - JDoe - 2026-09-21'))).toMatchObject({ status: 'unavailable', person: null });
});

test('an NH username uses the mail address, and skips a closed account', async () => {
  azureMock.resolveAddress.mockResolvedValue({ status: 'found', owner: 'jdoe-signin@example.com', mail: 'Jane.Doe@example.com', displayName: 'Jane Doe' });
  expect((await ownerForTicket(t('NH Laptop - Ottawa - CA - JDoe - 2026-09-21'))).person.email).toBe('jane.doe@example.com');
  azureMock.resolveAddress.mockResolvedValue({ status: 'found', owner: 'jdoe@example.com', accountEnabled: false });
  expect((await ownerForTicket(t('NH Laptop - Ottawa - CA - JDoe - 2026-09-21'))).status).toBe('no_account');
});

test('an NH subject resolves the username', async () => {
  azureMock.resolveAddress.mockResolvedValue({ status: 'found', owner: 'JDoe@example.com', displayName: 'Jane Doe' });
  expect(await ownerForTicket(t('NH Laptop - Ottawa - CA - JDoe - 2026-09-21'))).toMatchObject({ status: 'matched', person: { email: 'jdoe@example.com', name: 'Jane Doe' } });
});

test('a person asking for themselves is left alone, and a place is not a person', async () => {
  const rita = { name: 'Rita Moss', email: 'rmoss@example.com' };
  expect(await ownerForTicket(t('New laptop for Rita Moss', rita))).toMatchObject({ requesterReason: null, status: 'none' });
  expect(await ownerForTicket(t('Monitors for Calgary Office', rita))).toMatchObject({ status: 'none', name: null });
});

test('addresses that are not people', async () => {
  const why = (e) => notAPersonReason(e, { workspaceId: 1 });
  expect(await why('humanresources@example.com')).toBe('hr');
  expect(await why('noreply@example.com')).toBe('automated');
  expect(await why('vreception@example.com')).toBe('shared');
  expect(await why('desk@example.com')).toBe('shared');
  expect(await why('rmoss@example.com')).toBeNull();
  prismaMock.requester.findFirst.mockResolvedValue({ id: 3 });
  expect(await why('robot@example.com')).toBe('automated');
  await expect(assertOwnerIsPerson(HR, 1)).rejects.toThrow('HR Notices is an HR address, not a person. Choose who the laptop is for.');
});

describe('who a request is for', () => {
  const hold = (over = {}) => ({ requestGroupId: 'g1', recipientEmail: 'ztremblay@example.com', recipientName: 'Zoe Tremblay', ...over });
  test('the laptop owner, with who it came through', async () => {
    prismaMock.assetronReservation.findMany.mockResolvedValue([hold()]);
    expect(await requestedFor({ requestGroupId: 'g1' }, HR)).toMatchObject({ name: 'Zoe Tremblay', through: 'HR Notices' });
  });
  test('the requester themselves → nothing extra', async () => {
    prismaMock.assetronReservation.findMany.mockResolvedValue([hold()]);
    expect(await requestedFor({ requestGroupId: 'g1' }, { name: 'Zoe', email: 'ZTremblay@example.com' })).toBeNull();
  });
  test('hand-entered hardware keeps its owner; the laptop wins when both exist', async () => {
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ requestGroupId: 'g1', requestedForName: 'Jane Doe', requestedForEmail: null }]);
    expect((await requestedFor({ requestGroupId: 'g1' }, HR)).name).toBe('Jane Doe');
    prismaMock.assetronReservation.findMany.mockResolvedValue([hold()]);
    expect((await requestedFor({ requestGroupId: 'g1' }, HR)).name).toBe('Zoe Tremblay');
  });
  test('list rows: one read for the list, others untouched, a failed read changes nothing', async () => {
    prismaMock.assetronReservation.findMany.mockResolvedValue([hold()]);
    const rows = [{ requestGroupId: 'g1', requesterEmail: HR.email }, { requestGroupId: 'g2', requesterEmail: 'a@example.com' }];
    const out = await withRequestedFor(rows);
    expect(out[0].requestedForName).toBe('Zoe Tremblay');
    expect(out[1]).toBe(rows[1]);
    expect(prismaMock.assetronReservation.findMany).toHaveBeenCalledTimes(1);
    prismaMock.assetronReservation.findMany.mockRejectedValue(new Error('db'));
    expect(await withRequestedFor(rows)).toEqual(rows);
  });
});
