/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { act as run, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('./holidayState', () => ({ useHoliday: () => 'christmas' }));

import HolidayLights from './HolidayLights';

let go;
function Nav() { go = useNavigate(); return null; }
const show = () => render(
  <MemoryRouter initialEntries={['/tickets']}>
    <Nav /><HolidayLights />
    <div data-testid="page" /><div role="dialog" data-testid="popup" />
  </MemoryRouter>,
);
const scroll = (id, top) => {
  const el = screen.getByTestId(id);
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 2000 });
  el.scrollTop = top;
  fireEvent.scroll(el);
};
const lights = () => screen.getByTestId('holiday-lights');

afterEach(cleanup);

describe('string lights', () => {
  test('step aside while the page is scrolled and come back at the top', () => {
    show();
    scroll('page', 200);
    expect(lights()).toHaveClass('opacity-0');
    scroll('page', 0);
    expect(lights()).not.toHaveClass('opacity-0');
  });

  test('scrolling inside a pop-up leaves them alone', () => {
    show();
    scroll('popup', 200);
    expect(lights()).not.toHaveClass('opacity-0');
  });

  test('come back on the next page, even when the scrolled one is gone', () => {
    show();
    scroll('page', 200);
    run(() => go('/dashboard'));
    expect(lights()).not.toHaveClass('opacity-0');
  });
});
