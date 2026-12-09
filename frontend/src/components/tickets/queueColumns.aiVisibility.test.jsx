/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BypassBadge, QUEUE_COLUMNS } from './queueColumns';

// QA 12-08 #5 (review): the queue follows the viewer's AI level too.
//  - "Handled in FreshService" links by the same rule as the AI runs card.
//  - The live "AI choosing…" chip shows a stage label only where stages are shared.

vi.mock('../../services/api', () => ({ ticketsAPI: {}, assignmentAPI: {} }));
vi.mock('../../hooks/useRequesterPhoto', () => ({ useRequesterPhoto: () => null }));

afterEach(() => cleanup());

const BYPASS = { kind: 'handled_in_fs', runId: 77, byActorName: 'Agent A', selfPicked: true };
const wrap = (node) => render(<MemoryRouter>{node}</MemoryRouter>);

describe('BypassBadge link', () => {
  test('admins open Assignment Review', () => {
    wrap(<BypassBadge bypass={BYPASS} ticketId={501} isAdmin visibility={{ level: 3, full: true }} />);
    expect(screen.getByTestId('bypass-badge')).toHaveAttribute('href', '/assignments/history/77');
  });

  test('a reviewer opens the read-only run on the ticket', () => {
    wrap(<BypassBadge bypass={BYPASS} ticketId={501} isAdmin={false} visibility={{ level: 3, full: true }} />);
    expect(screen.getByTestId('bypass-badge')).toHaveAttribute('href', '/tickets/501/ai-run/77');
  });

  test('below level 3 it is a plain mark, not a link', () => {
    wrap(<BypassBadge bypass={BYPASS} ticketId={501} isAdmin={false} visibility={{ level: 2, full: false }} />);
    const badge = screen.getByTestId('bypass-badge');
    expect(badge.tagName).toBe('SPAN');
    expect(badge).not.toHaveAttribute('href');
    expect(badge.getAttribute('title')).not.toMatch(/Click for assignment history/);
  });
});

describe('live AI chip (non-reviewer)', () => {
  const assignee = QUEUE_COLUMNS.find((c) => c.key === 'assignee');
  const ticket = { id: 501, assignedTech: null, ai: { state: 'analyzing' } };
  const ctx = (extra) => ({
    aiLive: true, canReview: false, canSeeAi: true, fx: null, isEditable: false, fsRowEditable: false, resolvedLike: false,
    technicians: [], cell: () => '', cellStyle: () => undefined, setAiTicket: () => {},
    aiProgress: { step: 3, tool: 'find_matching_agents' },
    ...extra,
  });

  test('levels 1–2: a neutral "AI working…", no stage label', () => {
    wrap(assignee.render(ticket, ctx({ showAiStages: false, aiProgress: undefined })));
    expect(screen.getByText('AI working…')).toBeInTheDocument();
    expect(screen.queryByText(/matching skills/)).toBeNull();
    expect(screen.queryByText('AI choosing…')).toBeNull();
  });

  test('level 3: the stage label shows', () => {
    wrap(assignee.render(ticket, ctx({ showAiStages: true })));
    expect(screen.getByText('AI choosing…')).toBeInTheDocument();
    expect(screen.getByText('matching skills · step 3')).toBeInTheDocument();
  });
});
