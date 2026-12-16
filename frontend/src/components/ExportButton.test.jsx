/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Perf Phase 2C: xlsx (~430 KB) is no longer in any page chunk — exportUtils
// imports it on the first Export click. The export must still write the file.
const xlsx = vi.hoisted(() => ({
  utils: {
    json_to_sheet: vi.fn((rows) => ({ rows })),
    book_new: vi.fn(() => ({ sheets: [] })),
    book_append_sheet: vi.fn(),
    encode_col: vi.fn(() => 'S'),
  },
  writeFile: vi.fn(),
}));
vi.mock('xlsx', () => xlsx);

const { default: ExportButton } = await import('./ExportButton');

const tickets = [
  { id: 1, freshserviceTicketId: 501, subject: 'Laptop will not boot', requesterName: 'Example Person', status: 'Open', priority: 2, technicianName: 'Sam Example', createdAt: '2026-12-01T17:00:00Z' },
  { id: 2, freshserviceTicketId: 502, subject: 'VPN drops', requesterName: 'Another Person', status: 'Closed', priority: 3, technicianName: 'Sam Example', createdAt: '2026-12-02T17:00:00Z' },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ExportButton with on-demand xlsx', () => {
  test('the main button writes an Excel workbook with Tickets and Summary sheets', async () => {
    render(<ExportButton tickets={tickets} viewMode="daily" selectedDate={new Date('2026-12-02T12:00:00')} />);
    fireEvent.click(screen.getByTitle('Export 2 tickets as Excel'));

    await waitFor(() => expect(xlsx.writeFile).toHaveBeenCalledTimes(1));
    const [, filename, opts] = xlsx.writeFile.mock.calls[0];
    expect(filename).toMatch(/^tickets-daily-2026-12-02_.+\.xlsx$/);
    expect(opts).toEqual(expect.objectContaining({ bookType: 'xlsx' }));
    expect(xlsx.utils.book_append_sheet.mock.calls.map((c) => c[2])).toEqual(['Tickets', 'Summary']);
  });

  // Dec 2026: the CSV is written with utils/csv.csvCell (formula guard), not through xlsx.
  test('the dropdown exports CSV, with spreadsheet formulas neutralised', async () => {
    const blobs = [];
    const downloads = [];
    const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn((blob) => { blobs.push(blob); return 'blob:tickets'; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function record() { downloads.push(this.download); });
    const risky = [{ ...tickets[0], subject: '=HYPERLINK("https://evil.example","x")', requesterName: '+Example, Person' }];

    render(<ExportButton tickets={risky} viewMode="weekly" selectedWeek={new Date('2026-11-30T12:00:00')} />);
    fireEvent.click(screen.getByTitle('More export options'));
    fireEvent.click(screen.getByText('Export as CSV'));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatch(/\.csv$/);
    expect(xlsx.writeFile).not.toHaveBeenCalled();
    const csv = await blobs[0].text();
    expect(csv).toContain('"\'=HYPERLINK(""https://evil.example"",""x"")"');
    expect(csv).toContain('"\'+Example, Person"');
    click.mockRestore();
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
  });

  test('nothing to export: the button is disabled and xlsx is never loaded', () => {
    render(<ExportButton tickets={[]} />);
    expect(screen.getByTitle('No tickets to export')).toBeDisabled();
    expect(xlsx.writeFile).not.toHaveBeenCalled();
  });
});
