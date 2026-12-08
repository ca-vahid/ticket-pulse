import { jest } from '@jest/globals';

// 8 Dec 2026 review: the back-from-team claim rows live in app_settings (one
// per hand-over, keyed `returned_from_team:…`). They are bookkeeping, not
// settings: GET /api/settings never shows them, so a Settings save never
// writes them back.

const prismaMock = { appSettings: { findMany: jest.fn() } };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: settingsRepository, INTERNAL_KEY_PREFIXES } = await import('../src/services/settingsRepository.js');

test('getAll leaves out the return claims and keeps every real setting', async () => {
  prismaMock.appSettings.findMany.mockResolvedValue([
    { key: 'sync_interval_minutes', value: '5' },
    { key: 'returned_from_team:t900:h4400', value: '{"ticketId":900}' },
    { key: 'workspace_coordinators_ws1', value: '{"technicianIds":[2]}' },
  ]);
  const all = await settingsRepository.getAll();
  expect(INTERNAL_KEY_PREFIXES).toContain('returned_from_team:');
  expect(all.sync_interval_minutes).toBe('5');
  expect(all.workspace_coordinators_ws1).toBe('{"technicianIds":[2]}');
  expect(Object.keys(all).some((k) => k.startsWith('returned_from_team:'))).toBe(false);
});
