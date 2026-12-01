/** @vitest-environment jsdom */
/* eslint-env node */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import DashboardKey from './DashboardKey';
import TechCard from './TechCard';
import TechCardCompact from './TechCardCompact';
import { SELF_PICK_THRESHOLD, canSeeRankBadges, rankBadgeTitle, selfBadgeTitle } from './dashboardBadges';

vi.mock('../hooks/usePrefetch', () => ({ prefetchTechDetail: vi.fn() }));

afterEach(cleanup);

// QA 11-30: the Dashboard Key names every badge and icon on the cards, and
// the top-3 badge stays off agent-role screens (team-safe rule).
describe('DashboardKey', () => {
  test('a button opens and closes the key; Escape closes it and returns focus', () => {
    render(<DashboardKey showRanks canHide />);
    const button = screen.getByRole('button', { name: 'Key' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveClass('tp-focus-ring');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: 'What the cards show' });
    expect(button).toHaveAttribute('aria-controls', dialog.id);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  test('lists every card badge and stat icon', () => {
    render(<DashboardKey showRanks canHide />);
    fireEvent.click(screen.getByRole('button', { name: 'Key' }));
    const dialog = screen.getByRole('dialog');
    for (const label of ['Top 3', 'SELF', 'OFF · WFH · OTH', 'Heaviest load', 'Open', 'Today / Total', 'Self', 'Log', 'App', 'Asgn', 'Done', 'Rej', 'CSAT', 'Card tint', 'Open on phones', 'Week tiles', 'CSAT colour', 'Hide']) {
      expect(within(dialog).getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(dialog).toHaveTextContent(`picked up ${SELF_PICK_THRESHOLD} or more tickets from the queue in this view.`);
    expect(dialog).toHaveTextContent('green under 5 open, amber 5 to 9, red 10 or more.');
    expect(dialog).toHaveTextContent('average survey score out of 5, with the number of responses in brackets.');
    expect(dialog).toHaveTextContent('how many open tickets compared with the busiest person: green up to a third, amber up to two thirds, red above. Detailed style.');
  });

  test('without rank badges (agent viewer) the key never mentions them', () => {
    render(<DashboardKey showRanks={false} canHide={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Key' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('Top 3')).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/trophy/i);
    // A read-only view has no Hide button, so the key leaves it out too.
    expect(within(dialog).queryByText('Hide')).not.toBeInTheDocument();
  });

  test('the close button closes it', () => {
    render(<DashboardKey />);
    fireEvent.click(screen.getByRole('button', { name: 'Key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close key' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('rank visibility + badge wording', () => {
  test('agents never see rank badges; coordinators and managers do', () => {
    expect(canSeeRankBadges({ role: 'agent' })).toBe(false);
    expect(canSeeRankBadges(null)).toBe(false);
    expect(canSeeRankBadges({ role: 'admin' })).toBe(true);
    expect(canSeeRankBadges({ role: 'viewer' })).toBe(true);
  });

  test('a view-only grant hides them whatever the global role', () => {
    expect(canSeeRankBadges({ role: 'viewer' }, { viewOnly: true })).toBe(false);
    expect(canSeeRankBadges({ role: 'admin' }, { viewOnly: true })).toBe(false);
    expect(canSeeRankBadges({ role: 'agent' }, { viewOnly: true })).toBe(false);
    expect(canSeeRankBadges({ role: 'viewer' }, { viewOnly: false })).toBe(true);
  });

  test('titles', () => {
    expect(rankBadgeTitle(1)).toBe('Picked up the most tickets from the queue (1st)');
    expect(rankBadgeTitle(3)).toBe('3rd most tickets picked up from the queue');
    expect(rankBadgeTitle(4)).toBe('');
    expect(selfBadgeTitle(4)).toBe('Self-starter: picked up 4 tickets from the queue (3 or more)');
  });
});

describe('Dashboard wiring', () => {
  test('the page gates every card rank on the viewer and renders the Key', () => {
    const page = readFileSync(resolve(process.cwd(), 'src/pages/Dashboard.jsx'), 'utf8');
    expect(page).toContain('const { viewOnly } = useDashboardAccess();');
    expect(page).toContain('const showRanks = canSeeRankBadges(user, { viewOnly });');
    expect(page).not.toMatch(/rank=\{tech\.rank\}/);
    expect(page.match(/rank=\{showRanks \? tech\.rank : null\}/g)).toHaveLength(3);
    expect(page).toContain('<DashboardKey showRanks={showRanks} canHide={!viewOnly} />');
  });
});

const tech = {
  id: 11, name: 'Jordan Example', email: 'jordan@example.com', photoUrl: null,
  selfPickedToday: 4, totalTicketsToday: 6, assignedToday: 1, closedToday: 2, openOnlyCount: 3,
};

describe('card badges carry hover text', () => {
  test.each([
    ['TechCard', TechCard],
    ['TechCardCompact', TechCardCompact],
  ])('%s: rank and SELF badges have titles; no rank prop = no badge', (_n, Card) => {
    const { unmount } = render(<MemoryRouter><Card technician={tech} rank={2} viewMode="daily" /></MemoryRouter>);
    expect(screen.getByRole('img', { name: '2nd most tickets picked up from the queue' })).toHaveAttribute('title', '2nd most tickets picked up from the queue');
    expect(screen.getByTestId('self-badge')).toHaveAttribute('title', 'Self-starter: picked up 4 tickets from the queue (3 or more)');
    unmount();

    // What the Dashboard passes an agent-role viewer.
    render(<MemoryRouter><Card technician={tech} rank={null} viewMode="daily" /></MemoryRouter>);
    expect(screen.queryByTestId('rank-badge')).not.toBeInTheDocument();
  });
});

// QA 11-30: a survey score always shows its sample size inline — "4.6 (12)".
describe('CSAT shows its response count inline', () => {
  const rated = { ...tech, csatCount: 12, csatAverage: 3.68 }; // FS /4 -> 4.6 on the /5 display
  test.each([
    ['TechCard detailed', TechCard, {}],
    ['TechCard simple', TechCard, { simple: true }],
    ['TechCardCompact detailed', TechCardCompact, {}],
    ['TechCardCompact simple', TechCardCompact, { simple: true }],
  ])('%s', (_n, Card, props) => {
    render(<MemoryRouter><Card technician={rated} viewMode="daily" {...props} /></MemoryRouter>);
    const counts = screen.getAllByTestId('csat-count');
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts) {
      expect(c).toHaveTextContent('(12)');
      // Not hidden at any width.
      expect(c.className).not.toMatch(/(^|\s)(hidden|sm:hidden)(\s|$)/);
    }
    expect(screen.getAllByText('4.6').length).toBeGreaterThan(0);
    // The hover stays too.
    expect(screen.getAllByTitle(/CSAT average: 4\.6\/5 .*12 responses/).length).toBeGreaterThan(0);
  });

  test('no responses, no count', () => {
    render(<MemoryRouter><TechCard technician={{ ...tech, csatCount: 0, csatAverage: null }} viewMode="daily" /></MemoryRouter>);
    expect(screen.queryByTestId('csat-count')).not.toBeInTheDocument();
  });
});
