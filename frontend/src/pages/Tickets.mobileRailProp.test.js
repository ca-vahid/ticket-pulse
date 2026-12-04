import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

// 4 Dec 2026 hotfix: a typo merged `sheet` and `mobileOpen` into one unknown
// prop, so the mobile filter sheet rendered as a second desktop rail and the
// ticket list came up blank on load. Guard the two props on that element.
describe('Tickets page: the mobile filter rail stays a sheet', () => {
  const src = readFileSync(new URL('./Tickets.jsx', import.meta.url), 'utf8');

  test('the mobile rail passes `sheet` and `mobileOpen` as separate props', () => {
    expect(src).not.toMatch(/sheetmobileOpen/);
    expect(src).toMatch(/<TicketFilterRail[^>]*\ssheet\s+mobileOpen=\{mobileFilters\}/);
  });
});
