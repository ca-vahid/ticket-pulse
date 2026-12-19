import { describe, expect, test } from 'vitest';
import { isNoReasonCode, handBackLabel } from './handBack';

// QA 12-18 #5 (review round 1): every reader treats not_asked like skipped.
describe('isNoReasonCode', () => {
  test('skipped and not_asked are no reason; real reasons are', () => {
    expect(isNoReasonCode('skipped')).toBe(true);
    expect(isNoReasonCode('not_asked')).toBe(true);
    for (const code of ['location', 'capacity', 'competency', 'access', 'other', 'escalate', null, undefined]) expect(isNoReasonCode(code)).toBe(false);
    expect(handBackLabel('not_asked')).toBe('Not asked');
  });
});