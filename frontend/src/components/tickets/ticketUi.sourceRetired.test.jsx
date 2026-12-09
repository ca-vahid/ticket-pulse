/** @vitest-environment jsdom */
import { describe, expect, test } from 'vitest';
import { SOURCE_OPTIONS, isRetiredSource, sourcePickerOptions, ticketSourceLabel } from './ticketUi';

// QA 12-08 #4: Portal is retired as a pick, never deleted.

describe('retired ticket sources', () => {
  test('Portal is no longer offered for a new pick', () => {
    expect(SOURCE_OPTIONS.map((o) => o.value)).not.toContain(2);
    expect(SOURCE_OPTIONS.map((o) => o.label)).not.toContain('Portal');
  });

  test('historic tickets keep their label', () => {
    expect(ticketSourceLabel(2)).toBe('Portal');
    expect(isRetiredSource(2)).toBe(true);
    expect(isRetiredSource('2')).toBe(true);
    expect(isRetiredSource(1)).toBe(false);
    expect(isRetiredSource(null)).toBe(false);
  });

  test('a Portal ticket shows Portal in its picker, greyed and not selectable', () => {
    const options = sourcePickerOptions(2);
    const portal = options.find((o) => o.value === 2);
    expect(portal).toMatchObject({ label: 'Portal', disabled: true });
    expect(portal.hint).toMatch(/retired/);
    expect(options.filter((o) => !o.disabled).map((o) => o.value)).toEqual(SOURCE_OPTIONS.map((o) => o.value));
  });

  test('another FreshService value stays as it was (shown, not greyed)', () => {
    const options = sourcePickerOptions(1001);
    expect(options.find((o) => o.value === 1001)).toEqual({ value: 1001, label: 'API (FreshService)' });
  });

  test('a pickable current value adds nothing', () => {
    expect(sourcePickerOptions(3)).toHaveLength(SOURCE_OPTIONS.length);
    expect(sourcePickerOptions(null)).toHaveLength(SOURCE_OPTIONS.length);
  });
});
