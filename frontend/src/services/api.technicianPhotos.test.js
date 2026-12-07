/** @vitest-environment jsdom */
import { describe, expect, test } from 'vitest';
import { mergeListPhotos, mergeMetaPhotos } from './api';

// Perf Phase 1 (6 Dec 2026): technician photos left /tickets/meta and the list
// rows; the client puts them back from the cached /tickets/meta/photos map so
// every avatar keeps reading `photoUrl`.
const photos = new Map([[5, 'data:image/png;base64,AAA'], [9, 'data:image/png;base64,BBB']]);

describe('technician photo merge', () => {
  test('meta technicians and members (by technicianId) get their photo back', () => {
    const res = {
      success: true,
      data: {
        technicians: [{ id: 5, name: 'Dana Field' }, { id: 6, name: 'No Photo' }],
        members: [{ email: 'dana@example.com', technicianId: 5 }, { email: 'observer@example.com', technicianId: null }],
        groups: [{ id: 1 }],
      },
    };
    const out = mergeMetaPhotos(res, photos);
    expect(out.data.technicians).toEqual([
      { id: 5, name: 'Dana Field', photoUrl: 'data:image/png;base64,AAA' },
      { id: 6, name: 'No Photo' },
    ]);
    expect(out.data.members[0].photoUrl).toBe('data:image/png;base64,AAA');
    expect(out.data.members[1]).not.toHaveProperty('photoUrl');
    expect(out.data.groups).toBe(res.data.groups);
    expect(res.data.technicians[0]).not.toHaveProperty('photoUrl'); // input untouched
  });

  test('list rows get the assignee photo; unassigned rows and an already-set photo stay as they are', () => {
    const res = {
      success: true,
      data: {
        total: 3,
        items: [
          { id: 1, assignedTech: { id: 9, name: 'Lee' } },
          { id: 2, assignedTech: null },
          { id: 3, assignedTech: { id: 5, name: 'Dana', photoUrl: 'keep-me' } },
        ],
      },
    };
    const out = mergeListPhotos(res, photos);
    expect(out.data.items[0].assignedTech.photoUrl).toBe('data:image/png;base64,BBB');
    expect(out.data.items[1].assignedTech).toBeNull();
    expect(out.data.items[2].assignedTech.photoUrl).toBe('keep-me');
    expect(out.data.total).toBe(3);
  });

  test('no photos, or an unexpected shape, returns the response unchanged', () => {
    const res = { data: { items: [{ id: 1, assignedTech: { id: 9 } }] } };
    expect(mergeListPhotos(res, new Map())).toBe(res);
    expect(mergeMetaPhotos(undefined, photos)).toBeUndefined();
    expect(mergeListPhotos({ data: {} }, photos)).toEqual({ data: {} });
  });
});
