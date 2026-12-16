/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const api = {
  assetronStatus: vi.fn(),
  assetronDevices: vi.fn(),
  requesterSearch: vi.fn(),
};
vi.mock('../../services/api', () => ({ ticketsAPI: new Proxy({}, { get: (_t, k) => (...a) => api[k](...a) }) }));

const { default: LaptopPicker, warrantyLabel } = await import('./LaptopPicker');

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Approval redesign D1 + E1 (29 Sep 2026): one load, filters with counts, sortable paged table.
const dev = (i, over = {}) => ({
  id: `d${i}`, make: 'Dell', model: 'Pro 14', serialNumber: `SN${String(i).padStart(3, '0')}`, cpu: 'Intel Core Ultra 5 235U',
  ram: '16 GB', storage: '512 GB', gpu: 'Intel Graphics', screenSize: '14"', touchScreen: false, location: 'Vancouver', warrantyEndDate: '2029-05-02', ...over,
});
const STOCK = [
  ...Array.from({ length: 30 }, (_, i) => dev(i + 1)),
  dev(31, { model: 'Pro 16', ram: '64 GB', storage: '2 TB', gpu: 'RTX 4070', screenSize: '16"', touchScreen: true, location: 'Calgary' }),
  dev(32, { model: 'Pro 16', ram: '32 GB', storage: '1 TB', location: 'Calgary' }),
];
const load = (items = STOCK) => {
  api.assetronStatus.mockResolvedValue({ data: { configured: true } });
  api.assetronDevices.mockResolvedValue({ data: { items, total: items.length, truncated: false } });
};
const renderPicker = (props = {}) => render(<LaptopPicker recipient={{ email: 'jsmith@bgc.ca', name: 'Jordan Smith' }} onRecipient={() => {}} value={null} onChange={() => {}} {...props} />);

describe('Assetron device finder', () => {
  test('not connected → says so and loads nothing', async () => {
    api.assetronStatus.mockResolvedValue({ data: { configured: false } });
    renderPicker();
    await waitFor(() => expect(screen.getByText(/Assetron is not connected yet/)).toBeTruthy());
    expect(api.assetronDevices).not.toHaveBeenCalled();
  });

  test('loads once, reports the count, and pages 25 at a time', async () => {
    load();
    const onLoaded = vi.fn();
    renderPicker({ onLoaded });
    await waitFor(() => expect(screen.getByTestId('device-count')).toHaveTextContent('32 of 32 new devices'));
    expect(onLoaded).toHaveBeenCalledWith(32);
    expect(screen.getByTestId('device-pager')).toHaveTextContent('Showing 1–25 of 32');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByTestId('device-pager')).toHaveTextContent('Showing 26–32 of 32');
    expect(api.assetronDevices).toHaveBeenCalledTimes(1);
  });

  test('filter values show counts; ticking one narrows the table and the other counts', async () => {
    load();
    renderPicker();
    const filters = await screen.findByRole('group', { name: 'Filters' });
    const calgary = within(filters).getByRole('checkbox', { name: /Calgary/ });
    expect(calgary.closest('label')).toHaveTextContent('Calgary2');
    fireEvent.click(calgary);
    expect(screen.getByTestId('device-count')).toHaveTextContent('2 of 32');
    expect(within(filters).getByRole('checkbox', { name: /64 GB/ }).closest('label')).toHaveTextContent('64 GB1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Office: Calgary' }));
    expect(screen.getByTestId('device-count')).toHaveTextContent('32 of 32');
  });

  test('search, touch filter and sorting by RAM as a size', async () => {
    load();
    renderPicker();
    await screen.findByTestId('device-count');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search devices' }), { target: { value: 'pro 16' } });
    expect(screen.getByTestId('device-count')).toHaveTextContent('2 of 32');
    fireEvent.click(screen.getByRole('radio', { name: 'Touch' }));
    expect(screen.getByTestId('device-count')).toHaveTextContent('1 of 32');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: /^RAM/ }));
    fireEvent.click(within(table).getByRole('button', { name: /^RAM/ }));
    const firstRow = screen.getAllByRole('row')[1];
    expect(firstRow).toHaveTextContent('64 GB');
  });

  test('filter sections fold: one-value sections start closed and say their value; a click opens them', async () => {
    load([dev(1), dev(2, { location: 'Calgary' })]);
    renderPicker();
    const filters = await screen.findByRole('group', { name: 'Filters' });
    const office = within(filters).getByRole('button', { name: /Office/ });
    const make = within(filters).getByRole('button', { name: /Make/ });
    expect(office).toHaveAttribute('aria-expanded', 'true');
    expect(make).toHaveAttribute('aria-expanded', 'false');
    expect(make).toHaveTextContent('Dell');
    fireEvent.click(make);
    expect(make).toHaveAttribute('aria-expanded', 'true');
  });

  test('devices picked on another item are left out', async () => {
    load();
    renderPicker({ excludeIds: ['d31'] });
    await waitFor(() => expect(screen.getByTestId('device-count')).toHaveTextContent('31 of 31 new devices'));
  });

  test('clicking a row picks the device', async () => {
    load();
    const onChange = vi.fn();
    renderPicker({ onChange });
    await screen.findByTestId('device-count');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    fireEvent.click(screen.getByRole('button', { name: /Choose Dell Pro 16 SN031/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'd31' }));
  });

  test('no new devices: says so', async () => {
    load([]);
    renderPicker();
    await waitFor(() => expect(screen.getByTestId('laptop-no-stock')).toBeTruthy());
    expect(screen.queryByRole('table')).toBeNull();
  });

  // QA 15 Dec 2026: find a laptop with a French keyboard.
  test('keyboard language: French and English always listed, with counts, Not recorded for the rest; ticking narrows', async () => {
    load([
      dev(1, { keyboardLanguage: 'French', keyboardRaw: 'FR-CA' }),
      dev(2, { keyboardLanguage: 'French', keyboardRaw: 'French (Canada)' }),
      dev(3, { keyboardLanguage: 'English', keyboardRaw: 'English' }),
      dev(4, { keyboardLanguage: 'German', keyboardRaw: 'German' }),
      dev(5),
    ]);
    renderPicker();
    const filters = await screen.findByRole('group', { name: 'Filters' });
    const box = (name) => within(filters).getByRole('checkbox', { name });
    expect(box(/French/).closest('label')).toHaveTextContent('French2');
    expect(box(/English/).closest('label')).toHaveTextContent('English1');
    expect(box(/German/).closest('label')).toHaveTextContent('German1');
    expect(box(/Not recorded/).closest('label')).toHaveTextContent('Not recorded1');
    expect(screen.queryByTestId('keyboard-note')).toBeNull();
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('FR-CA');
    fireEvent.click(box(/French/));
    expect(screen.getByTestId('device-count')).toHaveTextContent('2 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Keyboard language: French' }));
    fireEvent.click(box(/Not recorded/));
    expect(screen.getByTestId('device-count')).toHaveTextContent('1 of 5');
  });

  test('keyboard language is part of the search text', async () => {
    load([dev(1, { keyboardLanguage: 'French', keyboardRaw: 'FR-CA' }), dev(2, { keyboardLanguage: 'English', keyboardRaw: 'English' })]);
    renderPicker();
    await screen.findByTestId('device-count');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search devices' }), { target: { value: 'french' } });
    expect(screen.getByTestId('device-count')).toHaveTextContent('1 of 2');
  });

  test('no device carries keyboard language: French and English at 0 and a one-line note', async () => {
    load();
    renderPicker();
    const filters = await screen.findByRole('group', { name: 'Filters' });
    const head = within(filters).getByRole('button', { name: /Keyboard language/ });
    if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head);
    expect(within(filters).getByRole('checkbox', { name: /French/ }).closest('label')).toHaveTextContent('French0');
    expect(within(filters).getByRole('checkbox', { name: /English/ }).closest('label')).toHaveTextContent('English0');
    expect(within(filters).queryByRole('checkbox', { name: /Not recorded/ })).toBeNull();
    expect(screen.getByTestId('keyboard-note')).toHaveTextContent('Assetron doesn’t send keyboard language yet');
    // Review 15 Dec: no keyboard data, no Keyboard column.
    expect(screen.queryByRole('columnheader', { name: /^Keyboard/ })).toBeNull();
  });

  test('the Keyboard column shows once any device has keyboard data', async () => {
    load([dev(1, { keyboardLanguage: 'French', keyboardRaw: 'FR-CA' }), dev(2)]);
    renderPicker();
    await screen.findByTestId('device-count');
    expect(screen.getByRole('columnheader', { name: /^Keyboard/ })).toBeInTheDocument();
  });

  test('warranty reads as month and year; odd values pass through', () => {
    expect(warrantyLabel('2029-05-02')).toBe('May 2029');
    expect(warrantyLabel(null)).toBe('—');
    expect(warrantyLabel('soon')).toBe('soon');
  });
  // 8 Oct 2026: the same device on two pages of Assetron's list left rows from the previous filter behind.
  test('a device listed twice shows once, and a make filter leaves only that make', async () => {
    const lenovo = Array.from({ length: 6 }, (_, i) => dev(100 + i, { make: 'Lenovo', model: 'ThinkPad X9' }));
    const dell = Array.from({ length: 4 }, (_, i) => dev(200 + i));
    load([...lenovo, ...dell, lenovo[1], lenovo[2], dell[0]]);
    renderPicker();
    const filters = await screen.findByRole('group', { name: 'Filters' });
    expect(screen.getByTestId('device-count')).toHaveTextContent('10 of 10 new devices');
    const tick = (name) => fireEvent.click(within(filters).getByRole('checkbox', { name }));
    tick(/Dell/); tick(/Dell/); tick(/Lenovo/); tick(/Lenovo/); tick(/Dell/);
    const rows = [...document.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(4);
    rows.forEach((r) => expect(r).toHaveTextContent('Dell'));
  });
});
