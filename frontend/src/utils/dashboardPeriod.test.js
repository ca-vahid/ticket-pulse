// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from 'vitest';
import { readPeriod, savePeriod } from './dashboardPeriod';

const KEY = 'dashboardSelectedWeek';
const week = new Date(2026, 10, 23);

describe('the dashboard period that is remembered', () => {
  beforeEach(() => localStorage.clear());

  test('survives a refresh on the same day', () => {
    savePeriod(KEY, week, new Date(2026, 11, 23, 9));
    expect(readPeriod(KEY, new Date(2026, 11, 23, 17))).toEqual(week);
  });

  test('is forgotten the next day', () => {
    savePeriod(KEY, week, new Date(2026, 11, 23, 9));
    expect(readPeriod(KEY, new Date(2026, 11, 24, 8))).toBeNull();
  });

  test('a week saved before this rule existed is ignored', () => {
    localStorage.setItem(KEY, week.toISOString());
    expect(readPeriod(KEY)).toBeNull();
  });

  test('a broken value is ignored', () => {
    savePeriod(KEY, week);
    localStorage.setItem(KEY, 'nonsense');
    expect(readPeriod(KEY)).toBeNull();
  });
});
