import { jest } from '@jest/globals';

const technician = { findMany: jest.fn(), updateMany: jest.fn(async () => ({ count: 0 })) };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: { technician } }));
const { default: repo } = await import('../src/services/technicianRepository.js');

beforeEach(() => { jest.clearAllMocks(); });

test('only origin changes: active and disabled people, and the FreshService id stays', async () => {
  technician.findMany.mockResolvedValue([{ id: 1, name: 'Sam Rivera' }, { id: 2, name: 'Ana Lee' }]);
  expect(await repo.makeMembersLocal(3)).toHaveLength(2);
  expect(technician.findMany.mock.calls[0][0].where).toEqual({ workspaceId: 3, origin: 'freshservice' });
  const { where, data } = technician.updateMany.mock.calls[0][0];
  expect(where).toEqual({ workspaceId: 3, origin: 'freshservice', id: { in: [1, 2] } });
  expect(Object.keys(data).sort()).toEqual(['origin', 'updatedAt']);
  expect(data.origin).toBe('local');
});

test('nothing without a workspace, and nothing when nobody is left', async () => {
  expect(await repo.makeMembersLocal(undefined)).toEqual([]);
  expect(technician.findMany).not.toHaveBeenCalled();
  technician.findMany.mockResolvedValue([]);
  expect(await repo.makeMembersLocal(3)).toEqual([]);
  expect(technician.updateMany).not.toHaveBeenCalled();
});