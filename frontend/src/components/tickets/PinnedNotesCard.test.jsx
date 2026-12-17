/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import PinnedNotesCard, { PINNED_VISIBLE } from './PinnedNotesCard';
import { TicketTimeProvider, makeTicketTime } from './TicketTime';

const ZONES = { viewerZone: 'America/Vancouver', workspaceZone: 'America/Vancouver' };

// QA 12-07 #1: the pinned internal notes under the description.

const note = (n, extra = {}) => ({
  id: 100 + n,
  entryId: 900 + n,
  bodyHtml: null,
  bodyText: `Pinned body ${n}`,
  authorName: `Author ${n}`,
  occurredAt: '2026-12-07T16:00:00.000Z',
  editedAt: null,
  pinnedBy: 'sam@example.com',
  pinnedByName: 'Sam Ortiz',
  pinnedAt: '2026-12-07T17:00:00.000Z',
  ...extra,
});

afterEach(() => cleanup());

describe('PinnedNotesCard', () => {
  test('renders nothing without notes', () => {
    const { container } = render(<PinnedNotesCard notes={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('reads as private: the lock line, the body, author and "Pinned by"', () => {
    // Review round 1: on the ticket page, the page's one time-zone rule.
    render(<TicketTimeProvider zones={ZONES}><PinnedNotesCard notes={[note(1, { bodyHtml: '<p>Spare laptop in <strong>locker 4</strong></p>' })]} /></TicketTimeProvider>);
    const card = screen.getByRole('region', { name: 'Pinned note' });
    expect(card).toHaveTextContent('Internal, only your team sees this');
    expect(card.className).toMatch(/bg-amber-50/);
    expect(within(card).getByText('locker 4').tagName).toBe('STRONG');
    expect(within(card).getByText('Author 1')).toBeInTheDocument();
    // An absolute date only, no "· 50m ago".
    const by = within(card).getByTestId('pinned-note-by');
    expect(by).toHaveTextContent(/^Pinned by Sam Ortiz · \S/);
    expect(by.textContent).not.toMatch(/ago|·.*·/);
    // Tooltips give the workspace time and city, like the header.
    expect(by).toHaveAttribute('title', makeTicketTime(ZONES).title('2026-12-07T17:00:00.000Z'));
    expect(by.getAttribute('title')).toMatch(/ in Vancouver$/);
    expect(card.querySelector('time')).toHaveAttribute('title', makeTicketTime(ZONES).title('2026-12-07T16:00:00.000Z'));
  });

  test(`shows ${PINNED_VISIBLE}, then "N more pinned" opens the rest`, () => {
    render(<PinnedNotesCard notes={[1, 2, 3, 4, 5].map((n) => note(n))} />);
    expect(screen.getAllByTestId('pinned-note')).toHaveLength(3);
    const more = screen.getByTestId('pinned-notes-more');
    expect(more).toHaveTextContent('2 more pinned');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(screen.getAllByTestId('pinned-note')).toHaveLength(5);
    expect(more).toHaveTextContent('Show fewer');
    expect(screen.getByRole('heading', { name: 'Pinned notes (5)' })).toBeInTheDocument();
  });

  test('three or fewer: no expander', () => {
    render(<PinnedNotesCard notes={[1, 2, 3].map((n) => note(n))} />);
    expect(screen.queryByTestId('pinned-notes-more')).not.toBeInTheDocument();
  });

  test('Unpin and Jump to note call back with the entry id; no Unpin without the right', () => {
    const onUnpin = vi.fn();
    const onJump = vi.fn();
    const { rerender } = render(<PinnedNotesCard notes={[note(1)]} canUnpin onUnpin={onUnpin} onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unpin the note from Author 1' }));
    expect(onUnpin).toHaveBeenCalledWith(901);
    fireEvent.click(screen.getByRole('button', { name: /Jump to note/ }));
    expect(onJump).toHaveBeenCalledWith(901);
    rerender(<PinnedNotesCard notes={[note(1)]} canUnpin={false} onUnpin={onUnpin} onJump={onJump} />);
    expect(screen.queryByRole('button', { name: /Unpin/ })).not.toBeInTheDocument();
  });

  test('an edited note says so', () => {
    render(<PinnedNotesCard notes={[note(1, { editedAt: '2026-12-07T18:00:00.000Z' })]} />);
    expect(screen.getByTestId('pinned-note')).toHaveTextContent('· edited');
  });
});
