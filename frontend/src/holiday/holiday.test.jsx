/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act as run, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { listSpy } = vi.hoisted(() => ({ listSpy: vi.fn() }));
vi.mock('../services/api', () => ({
  ticketsAPI: { list: listSpy },
  uiPreferencesAPI: { get: () => new Promise(() => {}), set: () => Promise.resolve() },
  getWorkspaceId: () => 1,
}));
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 1 } }) }));

import { ACTS, actAt, countdownText, greetingFor, msToNextChange } from './acts';
import { applyHoliday, celebrateClosed, setHolidayOff, stampedAct } from './holidayState';
import HolidayBanner, { HolidayEmpty } from './HolidayBanner';
import HolidayControl from './HolidayControl';
import HolidayMoment from './HolidayMoment';
import { ThemeProvider, useTheme } from '../contexts/ThemeContext';

const at = (iso) => Date.parse(iso);
// Pacific midnight is 07:00Z all year since 1 Nov 2026.
const pt = (day, time = '12:00:00') => at(`${day}T${time}-07:00`);
const setNow = (ms) => vi.spyOn(Date, 'now').mockReturnValue(ms);

beforeEach(() => {
  window.__tpHolidayTest = true;
  localStorage.clear(); sessionStorage.clear();
  listSpy.mockReset().mockResolvedValue({ data: { items: [], total: 214 } });
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  delete window.__tpHolidayTest;
  delete document.documentElement.dataset.holiday;
  delete document.documentElement.dataset.motion;
  document.documentElement.classList.remove('dark');
});

describe('the calendar', () => {
  test.each([
    ['2026-12-22', null], ['2026-12-23', 'christmas'], ['2026-12-25', 'christmas'],
    ['2026-12-26', 'boxing'], ['2026-12-28', 'boxing'], ['2026-12-29', 'between'],
    ['2026-12-30', 'eve'], ['2026-12-31', 'eve'], ['2027-01-01', 'newyear'], ['2027-01-04', 'newyear'], ['2027-01-05', null],
  ])('%s at noon Pacific: %s', (day, act) => { expect(actAt(pt(day))).toBe(act); });

  test('changes at midnight Pacific and ends Tuesday 5 January at 6 AM', () => {
    expect(actAt(pt('2026-12-31', '23:59:59'))).toBe('eve');
    expect(actAt(pt('2027-01-01', '00:00:00'))).toBe('newyear');
    expect(actAt(pt('2027-01-05', '05:59:59'))).toBe('newyear');
    expect(actAt(pt('2027-01-05', '06:00:00'))).toBeNull();
    expect(msToNextChange(pt('2026-12-25', '23:00:00'))).toBe(3600e3);
    expect(msToNextChange(pt('2027-02-01'))).toBeNull();
  });

  test('the acts leave no gap, and index.html carries the same dates', () => {
    ACTS.slice(1).forEach((a, i) => expect(a.from).toBe(ACTS[i].to));
    const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
    ACTS.forEach((a) => expect(html).toContain(`['${a.id}', '${a.from}', '${a.to}']`));
  });

  test('greetings follow the Pacific day', () => {
    expect(greetingFor('christmas', pt('2026-12-24', '23:30:00')).title).toBe('It’s Christmas Eve');
    expect(greetingFor('christmas', pt('2026-12-25', '00:30:00')).title).toBe('Merry Christmas');
    expect(greetingFor('boxing', pt('2026-12-28')).title).toBe('Welcome back');
    expect(greetingFor('between', pt('2026-12-29')).title).toBe('It’s Tuesday. Probably.');
    expect(countdownText(97 * 1000)).toBe('00:01:37');
    expect(countdownText(90061 * 1000)).toBe('1d 01:01:01');
  });
});

describe('the look', () => {
  test('stamps the act, and leaves high contrast alone', () => {
    setNow(pt('2026-12-24'));
    applyHoliday();
    expect(stampedAct()).toBe('christmas');
    const original = window.matchMedia;
    window.matchMedia = (q) => ({ matches: q.includes('contrast') });
    applyHoliday();
    window.matchMedia = original;
    expect(stampedAct()).toBeNull();
  });

  test('someone on dark sees the light cards, keeps the saved choice, and gets dark back', () => {
    localStorage.setItem('tp_theme', 'dark');
    setNow(pt('2026-12-24'));
    applyHoliday();
    const Probe = () => { const { theme, resolvedTheme } = useTheme(); return <p>{theme}/{resolvedTheme}</p>; };
    render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(screen.getByText('dark/light')).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass('dark');
    setNow(pt('2027-01-05'));
    run(() => { applyHoliday(); });
    expect(screen.getByText('dark/dark')).toBeInTheDocument();
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('tp_theme')).toBe('dark');
  });

  test('the off switch appears on 28 December and works both ways', () => {
    setNow(pt('2026-12-24')); applyHoliday();
    const { unmount } = render(<HolidayControl />);
    expect(screen.queryByTestId('holiday-control')).not.toBeInTheDocument();
    unmount();
    setNow(pt('2026-12-28')); applyHoliday();
    render(<HolidayControl />);
    fireEvent.click(screen.getByText('Turn off the holiday look'));
    expect(stampedAct()).toBeNull();
    fireEvent.click(screen.getByText('Bring back the holiday look'));
    expect(stampedAct()).toBe('boxing');
    run(() => setHolidayOff(false));
  });

  test('the banner shows the countdown and the team count; nothing on an ordinary day', async () => {
    setNow(pt('2026-12-24')); applyHoliday();
    const { unmount } = render(<HolidayBanner />);
    expect(screen.getByText('12:00:00')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('holiday-count')).toHaveTextContent('214'));
    expect(listSpy).toHaveBeenCalledWith({ segment: 'resolved', resolvedFrom: '2026-12-23', pageSize: 1 });
    unmount();
    delete document.documentElement.dataset.holiday;
    render(<><HolidayBanner /><HolidayEmpty fallback={<span>plain</span>} /></>);
    expect(screen.queryByTestId('holiday-banner')).not.toBeInTheDocument();
    expect(screen.getByText('plain')).toBeInTheDocument();
  });
});

describe('closing a ticket', () => {
  test('sends the sleigh for resolved and closed only', () => {
    document.documentElement.dataset.holiday = 'christmas';
    render(<HolidayMoment />);
    run(() => celebrateClosed('Open'));
    expect(screen.queryByTestId('holiday-moment')).not.toBeInTheDocument();
    run(() => celebrateClosed('Closed'));
    expect(screen.getByTestId('holiday-moment')).toBeInTheDocument();
  });

  test('stays still when motion is off', () => {
    document.documentElement.dataset.holiday = 'christmas';
    document.documentElement.dataset.motion = 'reduce';
    render(<HolidayMoment />);
    run(() => celebrateClosed('Closed'));
    expect(screen.queryByTestId('holiday-moment')).not.toBeInTheDocument();
  });
});
