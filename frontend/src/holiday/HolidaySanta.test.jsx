/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { existsSync } from 'node:fs';
import { act as run, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let act = 'christmas';
vi.mock('./holidayState', () => ({ useHoliday: () => act }));

import HolidaySanta from './HolidaySanta';
import { VISITS, visitTiming } from './santaVisits';

const show = (path = '/tickets/701', extra = null) => render(<MemoryRouter initialEntries={[path]}><HolidaySanta />{extra}</MemoryRouter>);
const wait = (s) => run(() => { vi.advanceTimersByTime(s * 1000); });
const santa = () => screen.queryByTestId('holiday-santa');

beforeEach(() => {
  act = 'christmas'; localStorage.clear();
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 10) });
  vi.stubGlobal('Image', class { set src(_) { this.onload(); } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Santa', () => {
  test('visits a ticket page, says a line and leaves by himself', () => {
    show();
    wait(5); expect(santa()).toBeNull();
    wait(2); expect(santa()).toHaveTextContent(/\w{2,}/);
    wait(11); wait(2); expect(santa()).toBeNull();
  });

  test('then stays away for at least four minutes, in every tab', () => {
    show(); wait(7); wait(11); wait(2);
    wait(200); expect(santa()).toBeNull();
    cleanup(); show('/tickets'); wait(10); expect(santa()).toBeNull();
    wait(420); expect(santa()).toBeInTheDocument();
  });

  test('does not come while somebody types or has a window open', () => {
    show('/tickets/701', <textarea data-testid="reply" />);
    screen.getByTestId('reply').focus();
    wait(60); expect(santa()).toBeNull();
    cleanup(); show('/tickets/701', <div role="dialog" />);
    wait(60); expect(santa()).toBeNull();
  });

  test('goes as soon as somebody starts typing', () => {
    show('/tickets/701', <textarea data-testid="reply" />);
    wait(7);
    fireEvent.input(screen.getByTestId('reply'), { target: { value: 'Hello' } });
    expect(santa()).toHaveClass('tp-santa--out');
    wait(2); expect(santa()).toBeNull();
  });

  test('Shoo keeps him away for the rest of the day', () => {
    show(); wait(7);
    fireEvent.click(screen.getByText('Shoo'));
    wait(2); expect(santa()).toBeNull();
    wait(3600); expect(santa()).toBeNull();
    cleanup(); vi.setSystemTime(new Date(2026, 11, 25, 9)); show(); wait(7);
    expect(santa()).toBeInTheDocument();
  });

  test('poking him gets an answer, then he leaves', () => {
    show(); wait(7);
    fireEvent.click(santa().querySelector('.tp-santa-body'));
    expect(screen.queryByText('Shoo')).toBeNull();
    wait(2); wait(2); expect(santa()).toBeNull();
  });

  test('stays out of other pages, and out of an ordinary day', () => {
    expect(visitTiming('/settings')).toBeNull();
    expect(visitTiming('/tickets/new')).toBeNull();
    act = null; show(); wait(60); expect(santa()).toBeNull();
  });

  test('every pose has its picture', () => {
    for (const { pose } of Object.values(VISITS).flat()) expect(existsSync(`public/brand/holiday/santa-${pose}.webp`), pose).toBe(true);
  });
});
