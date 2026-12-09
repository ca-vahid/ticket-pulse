/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TicketAiTab, { fullRunHref } from './TicketAiTab';
import { ticketsAPI } from '../../services/api';

// QA 12-08 #5: the AI runs card renders what the server sends for the
// viewer's level — names only, + reasoning, + stages and the run link — and
// drops empty sections quietly. Reviewers and admins see everything.

vi.mock('../../services/api', () => ({
  ticketsAPI: { getAiRuns: vi.fn() },
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const TICKET = { id: 501, createdAt: '2026-12-08T16:00:00.000Z', activities: [], assignmentEpisodes: [], assignedTechId: null };
const NAMES = [{ techId: 4, techName: 'Rowan Example' }, { techId: 5, techName: 'Sam Ortiz' }, { techId: 6, techName: 'Lee Park' }];
const base = { id: 77, status: 'completed', decision: 'pending_review', triggerSource: 'webhook', createdAt: '2026-12-08T17:00:00.000Z', assignedTechId: null };

// What the server sends at each level (aiSuggestionVisibility.scrubRunForLevel).
const RUN_L1 = { ...base, recommendation: { recommendations: NAMES }, visibilityLevel: 1 };
const RUN_L2 = {
  ...base, visibilityLevel: 2,
  recommendation: { recommendations: NAMES.map((n, i) => ({ ...n, reasoning: `Reason ${i + 1}: closed VPN tickets.` })), overallReasoning: 'A VPN request.' },
};
const RUN_L3 = {
  ...RUN_L2, visibilityLevel: 3, llmProvider: 'anthropic', llmModel: 'model-x', totalDurationMs: 5400, syncStatus: 'synced',
  steps: [{ id: 1, stepNumber: 1, stepName: 'classification', status: 'completed', durationMs: 900 }],
};
const RUN_FULL = {
  ...RUN_L3,
  recommendation: { recommendations: NAMES.map((n, i) => ({ ...n, score: [0.94, 0.81, 0.66][i], reasoning: `Reason ${i + 1}` })) },
};

function renderTab({ run, visibility, isAdmin = false, canReview = false }) {
  ticketsAPI.getAiRuns.mockResolvedValue({ success: true, data: run ? [run] : [], visibility });
  return render(
    <MemoryRouter>
      <TicketAiTab ticket={TICKET} technicians={[]} aiVisibility={visibility} isAdmin={isAdmin} canReview={canReview} />
    </MemoryRouter>,
  );
}

const loaded = () => waitFor(() => expect(screen.getByText('Who the AI considered')).toBeInTheDocument());

describe('TicketAiTab per level', () => {
  test('level 0: no request, the quiet reviewers-only line', async () => {
    renderTab({ run: null, visibility: { level: 0, full: false } });
    expect(screen.getByTestId('ai-runs-hidden')).toBeInTheDocument();
    expect(ticketsAPI.getAiRuns).not.toHaveBeenCalled();
  });

  test('level 1: three names in rank order, no %, no reasoning, no stages, no link', async () => {
    renderTab({ run: RUN_L1, visibility: { level: 1, full: false } });
    await loaded();
    const names = ['Rowan Example', 'Sam Ortiz', 'Lee Park'].map((n) => screen.getByText(n));
    expect(names[0].compareDocumentPosition(names[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.queryByText(/Reason 1/)).toBeNull();
    expect(screen.queryByText('Pipeline stages')).toBeNull();
    expect(screen.queryByTestId('ai-full-run-link')).toBeNull();
    // No "reasoning hidden" notice either — the quieter choice.
    expect(screen.queryByText(/hidden by your workspace/i)).toBeNull();
  });

  test('level 2: + reasoning, still no stages or link', async () => {
    renderTab({ run: RUN_L2, visibility: { level: 2, full: false } });
    await loaded();
    expect(screen.getByText('Reason 1: closed VPN tickets.')).toBeInTheDocument();
    expect(screen.queryByText('Pipeline stages')).toBeNull();
    expect(screen.queryByTestId('ai-full-run-link')).toBeNull();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  test('level 3: + stages and the read-only run link on the ticket, labelled plainly "Full run"', async () => {
    renderTab({ run: RUN_L3, visibility: { level: 3, full: false } });
    await loaded();
    expect(screen.getByText('Pipeline stages')).toBeInTheDocument();
    const link = screen.getByTestId('ai-full-run-link');
    expect(link).toHaveAttribute('href', '/tickets/501/ai-run/77');
    expect(link).toHaveTextContent(/^Full run$/);
    expect(screen.queryByText(/%/)).toBeNull();
  });

  test('the title says what the run is; the badge alone says how it ended', async () => {
    renderTab({ run: RUN_L1, visibility: { level: 1, full: false } });
    await loaded();
    expect(screen.getByText('Assignment suggestion')).toBeInTheDocument();
    expect(screen.getAllByText(/pending review/i)).toHaveLength(1);
  });

  test('a classification-only run is a "Category suggestion"', async () => {
    renderTab({ run: { ...RUN_L1, decision: 'classified_only', triggerSource: 'classification_only' }, visibility: { level: 1, full: false } });
    await waitFor(() => expect(screen.getByText('Category suggestion')).toBeInTheDocument());
    expect(screen.getAllByText(/classified only/i)).toHaveLength(1);
  });

  test('reviewer: everything, scores included; the link goes to the read-only view', async () => {
    renderTab({ run: RUN_FULL, visibility: { level: 3, full: true }, canReview: true });
    await loaded();
    expect(screen.getByText('94%')).toBeInTheDocument();
    expect(screen.getByTestId('ai-full-run-link')).toHaveAttribute('href', '/tickets/501/ai-run/77');
  });

  test('workspace admin: the link stays on Assignment Review', async () => {
    renderTab({ run: RUN_FULL, visibility: { level: 3, full: true }, canReview: true, isAdmin: true });
    await loaded();
    expect(screen.getByTestId('ai-full-run-link')).toHaveAttribute('href', '/assignments/history/77');
    expect(screen.getByTestId('ai-full-run-link')).toHaveTextContent('Full run in Assignment Review');
  });
});

describe('fullRunHref', () => {
  test('null below level 3 for non-admins', () => {
    expect(fullRunHref({ id: 1 }, { ticketId: 9, isAdmin: false, visibility: { level: 2, full: false } })).toBeNull();
    expect(fullRunHref({ id: 1 }, { ticketId: 9, isAdmin: false, visibility: { level: 3, full: false } })).toBe('/tickets/9/ai-run/1');
    expect(fullRunHref({ id: 1 }, { ticketId: 9, isAdmin: true, visibility: null })).toBe('/assignments/history/1');
  });
});
