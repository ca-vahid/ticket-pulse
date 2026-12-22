/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ScheduleRepeatPicker from './ScheduleRepeatPicker';
import { defaultWeek, effectiveWeek, nthWeekdayLabel, repeatRequest, repeatWords, weekChoices, weekdayPosition } from '../../utils/scheduleRepeat';

// QA 12-21 #3: scheduled tickets repeat "monthly on the 3rd Thursday" / "the last Friday".

afterEach(() => cleanup());

function Harness({ at, onState = () => {} }) {
  const [repeat, setRepeat] = useState('none');
  const [week, setWeek] = useState('');
  onState({ repeat, week, request: repeatRequest(repeat, effectiveWeek(at, week)) });
  return <ScheduleRepeatPicker at={at} repeat={repeat} week={week} onRepeat={setRepeat} onWeek={setWeek} />;
}

describe('where a date sits in its month', () => {
  test('17 Dec 2026 is the 3rd Thursday; 24 Dec the 4th (not the last); 31 Dec the 5th, offered as "last"', () => {
    expect(weekdayPosition('2026-12-17T09:00')).toEqual({ week: 3, isLast: false, weekday: 4, weekdayName: 'Thursday' });
    expect(nthWeekdayLabel('2026-12-17T09:00')).toBe('3rd Thursday');
    expect(weekdayPosition('2026-12-24').isLast).toBe(false);
    expect(defaultWeek('2026-12-31')).toBe('last');
    expect(nthWeekdayLabel('2026-12-31')).toBe('last Thursday');
    expect(nthWeekdayLabel('2026-12-25', 'last')).toBe('last Friday');
    expect(weekdayPosition('')).toBeNull();
    expect(weekChoices('2026-12-17')).toEqual([3]);
    expect(weekChoices('2026-12-25')).toEqual([4, 'last']);
    expect(weekChoices('2026-12-31')).toEqual(['last']);
    // A week picked for another date falls back to this date's own.
    expect(effectiveWeek('2026-12-17', 'last')).toBe(3);
    expect(effectiveWeek('2026-12-25', 'last')).toBe('last');
  });

  test('the request and the words for the list', () => {
    expect(repeatRequest('monthly_nth', 3)).toEqual({ recurrence: 'monthly', recurrenceWeek: 3 });
    expect(repeatRequest('monthly_nth', 'last')).toEqual({ recurrence: 'monthly', recurrenceWeek: 'last' });
    expect(repeatRequest('monthly', 3)).toEqual({ recurrence: 'monthly' });
    expect(repeatRequest('none')).toEqual({ recurrence: 'none' });
    expect(repeatWords({ recurrence: 'monthly', recurrenceWeek: 3, recurrenceWeekday: 4 })).toBe('monthly, 3rd Thursday');
    expect(repeatWords({ recurrence: 'monthly', recurrenceWeek: -1, recurrenceWeekday: 5 })).toBe('monthly, last Friday');
    expect(repeatWords({ recurrence: 'monthly', recurrenceWeek: null })).toBe('monthly');
    expect(repeatWords({ recurrence: 'none' })).toBe('');
  });
});

describe('the repeat choice', () => {
  test('picking 17 Dec 2026 offers "3rd Thursday" next to "Repeat monthly", and sends week 3', () => {
    let state;
    render(<Harness at="2026-12-17T09:00" onState={(s) => { state = s; }} />);
    const repeat = screen.getByRole('combobox', { name: 'Repeat' });
    const labels = [...repeat.querySelectorAll('option')].map((o) => o.textContent);
    expect(labels).toEqual(['One time', 'Repeat weekly', 'Repeat monthly', 'Repeat monthly on the 3rd Thursday', 'Repeat yearly']);
    fireEvent.change(repeat, { target: { value: 'monthly_nth' } });
    // Review: only the weeks the date really is; 17 Dec is only the 3rd Thursday, so no week select.
    expect(screen.queryByRole('combobox', { name: 'Which week of the month' })).toBeNull();
    expect(screen.getByTestId('schedule-repeat-hint')).toHaveTextContent('then the 3rd Thursday of each month, at the same time.');
    expect(state.request).toEqual({ recurrence: 'monthly', recurrenceWeek: 3 });
  });

  test('a date that is both the 4th and the last offers the two; "last" can be picked; plain monthly drops the week', () => {
    let state;
    render(<Harness at="2026-12-25T08:30" onState={(s) => { state = s; }} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Repeat' }), { target: { value: 'monthly_nth' } });
    const week = screen.getByRole('combobox', { name: 'Which week of the month' });
    expect([...week.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['4th Friday', 'last Friday']);
    fireEvent.change(week, { target: { value: 'last' } });
    expect(screen.getByTestId('schedule-repeat-hint')).toHaveTextContent('the last Friday of each month');
    expect(state.request).toEqual({ recurrence: 'monthly', recurrenceWeek: 'last' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Repeat' }), { target: { value: 'monthly' } });
    expect(screen.queryByRole('combobox', { name: 'Which week of the month' })).toBeNull();
    expect(state).toMatchObject({ week: '', request: { recurrence: 'monthly' } });
  });

  test('before a date is picked, the choice says a weekday will repeat', () => {
    render(<Harness at="" />);
    expect(screen.getByRole('option', { name: 'Repeat monthly on a weekday (3rd Thursday…)' })).toBeInTheDocument();
  });
});
