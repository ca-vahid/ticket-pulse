import { describe, expect, test } from 'vitest';
import { hasFreshServiceMembers, pickableFor } from './localMembers';

const fs = { id: 1, name: 'Ana', origin: 'freshservice' };
const local = { id: 2, name: 'Sam', origin: 'local' };

describe('local members on FreshService-born tickets', () => {
  test('left out while the team still has FreshService members', () => {
    expect(pickableFor([fs, local], 'freshservice')).toEqual([fs]);
    expect(pickableFor([fs, local], 'ticketpulse')).toEqual([fs, local]);
  });
  test('all of them once the whole team is local', () => {
    expect(pickableFor([local], 'freshservice')).toEqual([local]);
    expect(hasFreshServiceMembers([local])).toBe(false);
    expect(hasFreshServiceMembers(undefined)).toBe(false);
  });
});