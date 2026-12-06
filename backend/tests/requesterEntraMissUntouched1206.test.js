import { jest } from '@jest/globals';

/**
 * Absent from Entra is not fabricated (phantom-requesters lesson): when the
 * directory has no profile, the refresh only records the miss. It never
 * deactivates, hides, suppresses, merges or deletes the person, never touches
 * `unattended`, and never clears the profile fields it found before.
 * Invented addresses only.
 */

const prismaMock = { requester: { update: jest.fn(async ({ data }) => ({ id: 7, ...data })), delete: jest.fn(), deleteMany: jest.fn() } };
const azureMock = { isConfigured: jest.fn(() => true), getUserProfile: jest.fn(async () => null) };
const graphMock = { isConfigured: jest.fn(() => false) };
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: azureMock }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMock }));

const { refreshRequesterEntraProfile } = await import('../src/services/requesterProfileService.js');

beforeEach(() => jest.clearAllMocks());

test('a contractor absent from Entra keeps everything; only the miss is stamped', async () => {
  const contractor = {
    id: 7, email: 'contractor@partner.example', isActive: true, unattended: false,
    entraJobTitle: 'Field Lead', entraDepartment: 'Operations', entraProfileSyncedAt: null,
  };
  await refreshRequesterEntraProfile(contractor);
  expect(prismaMock.requester.update).toHaveBeenCalledTimes(1);
  const { where, data } = prismaMock.requester.update.mock.calls[0][0];
  expect(where).toEqual({ id: 7 });
  expect(Object.keys(data)).toEqual(['entraMissingAt']);
  expect(data.entraMissingAt).toBeInstanceOf(Date);
  expect(prismaMock.requester.delete).not.toHaveBeenCalled();
  expect(prismaMock.requester.deleteMany).not.toHaveBeenCalled();
});

test('an unattended system mailbox is never looked up or written', async () => {
  await refreshRequesterEntraProfile({ id: 8, email: 'monitor@ourco.example', unattended: true, entraProfileSyncedAt: null });
  expect(azureMock.getUserProfile).not.toHaveBeenCalled();
  expect(prismaMock.requester.update).not.toHaveBeenCalled();
});
