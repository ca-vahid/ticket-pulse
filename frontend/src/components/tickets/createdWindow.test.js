/** @vitest-environment jsdom */
import { afterEach, describe, expect, test } from 'vitest';
import { DEFAULT_WINDOW, WINDOW_CHOICES, isWindowKey, readStoredWindow, resolveCreatedWindow, storeWindow, windowChoice } from './createdWindow';

afterEach(() => localStorage.clear());

describe('resolveCreatedWindow (QA 10-16 #7)', () => {
  test('90 days by default, applied to the list and the cards', () => {
    expect(DEFAULT_WINDOW).toBe('90d');
    expect(resolveCreatedWindow()).toEqual({ key: '90d', custom: false, applied: true, statsKey: '90d', searching: false });
  });

  test('the URL token beats the person\'s default; unknown values fall back', () => {
    expect(resolveCreatedWindow({ token: 'all', pref: '7d' })).toMatchObject({ key: 'all', applied: false, statsKey: null });
    expect(resolveCreatedWindow({ token: '30d', pref: '7d' })).toMatchObject({ key: '30d', applied: true });
    expect(resolveCreatedWindow({ token: 'junk', pref: '7d' })).toMatchObject({ key: '7d' });
    expect(resolveCreatedWindow({ pref: 'junk' })).toMatchObject({ key: '90d' });
  });

  test('the header search\'s 12-month window is valid in the URL but never offered as a choice', () => {
    expect(isWindowKey('365d')).toBe(true);
    expect(WINDOW_CHOICES.map((c) => c.key)).not.toContain('365d');
    expect(windowChoice('365d')).toMatchObject({ short: '12m', label: '12 months' });
    expect(resolveCreatedWindow({ token: '365d', q: 'printer' })).toMatchObject({ key: '365d', applied: true, statsKey: '365d' });
  });

  test('perf D2: a typed search keeps the window; All time still widens it', () => {
    expect(resolveCreatedWindow({ q: 'printer' })).toMatchObject({ key: '90d', applied: true, searching: true, statsKey: '90d' });
    expect(resolveCreatedWindow({ q: 'printer', token: 'all' })).toMatchObject({ applied: false, searching: true });
  });

  test('explicit dates and the created_* cards step the window aside; the cards still count in it', () => {
    expect(resolveCreatedWindow({ createdFrom: '2026-01-01' })).toMatchObject({ applied: false, custom: true, statsKey: '90d' });
    expect(resolveCreatedWindow({ segment: 'created_month' })).toMatchObject({ applied: false });
  });

  test('the local mirror round-trips and ignores garbage', () => {
    expect(readStoredWindow()).toBe('90d');
    storeWindow('7d');
    expect(readStoredWindow()).toBe('7d');
    localStorage.setItem('tp_queue_created_window', 'forever');
    expect(readStoredWindow()).toBe('90d');
  });
});
