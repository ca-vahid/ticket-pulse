import { jest } from '@jest/globals';

/**
 * QA 12-01 review: workspaceRepository.create also serves FreshService-linked
 * workspaces, so it never stores a category-system default. Only
 * createNativeWorkspace (a Ticket Pulse-native workspace) starts on modern.
 */

const prismaMock = {
  workspace: { create: jest.fn() },
  appSettings: { upsert: jest.fn(), create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: workspaceRepository } = await import('../src/services/workspaceRepository.js');
const flags = await import('../src/utils/workspaceFeatureFlags.js');

test('creating a FreshService-linked workspace writes no category_system setting', async () => {
  prismaMock.workspace.create.mockResolvedValue({ id: 44, name: 'Linked', slug: 'linked' });
  const ws = await workspaceRepository.create({ name: 'Linked', slug: 'linked', freshserviceWorkspaceId: 9 });
  expect(ws.id).toBe(44);
  expect(prismaMock.appSettings.upsert).not.toHaveBeenCalled();
  expect(prismaMock.appSettings.create).not.toHaveBeenCalled();
  expect(flags.categorySystemSettingMode(44)).toBeNull();
});
