/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TicketAiRunView from './TicketAiRunView';
import { assignmentAPI, ticketsAPI } from '../services/api';

// QA 12-08 #5: the read-only run view for people who are not workspace
// admins — no decide / re-run / reassign controls, no admin-only reads, and a
// quiet refusal when the workspace does not share full runs.

vi.mock('../services/api', () => ({
  ticketsAPI: { getAiRun: vi.fn() },
  assignmentAPI: {
    getFreshServiceDomain: vi.fn().mockResolvedValue({ domain: null }),
    getRunFreshness: vi.fn().mockResolvedValue({ data: null }),
    getCompetencyTechnicians: vi.fn().mockResolvedValue({ data: [] }),
    rerunPipeline: vi.fn(),
  },
  handBacksAPI: { forTicket: vi.fn().mockResolvedValue({ data: [] }) },
  dashboardAPI: { getTicketHistory: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../components/AppHeader', () => ({ default: () => null }));
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 7, defaultTimezone: 'America/Vancouver' } }) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const RUN_L3 = {
  id: 77, ticketId: 501, status: 'completed', decision: 'pending_review', triggerSource: 'webhook',
  createdAt: '2026-12-08T17:00:00.000Z', assignedTechId: null, visibilityLevel: 3,
  recommendation: {
    recommendations: [
      { techId: 4, techName: 'Rowan Example', reasoning: 'Closed four VPN tickets this month.' },
      { techId: 5, techName: 'Sam Ortiz', reasoning: 'Works from the same office.' },
      { techId: 6, techName: 'Lee Park', reasoning: 'Has the Networking competency.' },
    ],
    overallReasoning: 'A VPN request from the Vancouver office.',
  },
  steps: [{ id: 1, stepNumber: 1, stepName: 'classification', status: 'completed', durationMs: 900 }],
  ticket: { id: 501, subject: 'VPN drops every hour', status: 'Open', priority: 2, createdAt: '2026-12-08T16:00:00.000Z', requester: { name: 'Jo Example' } },
};

function renderView() {
  return render(
    <MemoryRouter initialEntries={['/tickets/501/ai-run/77']}>
      <Routes>
        <Route path="/tickets/:id/ai-run/:runId" element={<TicketAiRunView />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TicketAiRunView', () => {
  test('renders the scrubbed run read-only: no decision panel, no re-run, no admin reads', async () => {
    ticketsAPI.getAiRun.mockResolvedValue({ success: true, data: RUN_L3, visibility: { level: 3, full: false } });
    renderView();
    await waitFor(() => expect(screen.getByText('VPN drops every hour')).toBeInTheDocument());
    expect(ticketsAPI.getAiRun).toHaveBeenCalledWith('501', '77');
    expect(screen.getByTestId('ai-run-readonly-note')).toBeInTheDocument();
    expect(screen.getByText('Rowan Example')).toBeInTheDocument();
    expect(screen.getByText('Closed four VPN tickets this month.')).toBeInTheDocument();
    expect(screen.queryByText('Decision')).toBeNull();
    expect(screen.queryByRole('button', { name: /re-run/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /reassign/i })).toBeNull();
    expect(screen.queryByText(/%/)).toBeNull();
    // No transcript section ("No full transcript…") on the read-only view.
    expect(screen.queryByText('Full Conversation')).toBeNull();
    expect(assignmentAPI.getFreshServiceDomain).not.toHaveBeenCalled();
    expect(assignmentAPI.getRunFreshness).not.toHaveBeenCalled();
    expect(assignmentAPI.getCompetencyTechnicians).not.toHaveBeenCalled();
  });

  test('a noise-closed run points at the ticket instead of promising a reopen button', async () => {
    const noise = { ...RUN_L3, decision: 'noise_dismissed', recommendation: { recommendations: [] }, ticket: { ...RUN_L3.ticket, isNoise: true } };
    ticketsAPI.getAiRun.mockResolvedValue({ success: true, data: noise, visibility: { level: 3, full: false } });
    renderView();
    await waitFor(() => expect(screen.getByText('This ticket was closed as noise.')).toBeInTheDocument());
    expect(screen.getByText('If it needed a person, reopen the ticket.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reopen/i })).toBeNull();
  });

  test('a 403 shows the quiet refusal', async () => {
    const err = Object.assign(new Error('AI assignment details are not shown to your role in this workspace'), { status: 403 });
    ticketsAPI.getAiRun.mockRejectedValue(err);
    renderView();
    await waitFor(() => expect(screen.getByTestId('ai-run-refused')).toBeInTheDocument());
  });
});
