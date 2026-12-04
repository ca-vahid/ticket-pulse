/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TicketPreview from './TicketPreview';
import { ticketsAPI } from '../../services/api';

// QA 12-03 #1: the peek's "AI suggests" card follows the workspace switch
// (meta.aiSuggestionsForBasic) and the server's aiSuggestionsHidden flag.

const role = vi.hoisted(() => ({ current: 'viewer' }));

vi.mock('../../services/api', () => ({
  ticketsAPI: {
    get: vi.fn(),
    requesterPhoto: vi.fn().mockResolvedValue({ data: { photo: null } }),
    requesterStats: vi.fn().mockResolvedValue({ data: null }),
    customFieldDefinitions: vi.fn().mockResolvedValue({ data: [] }),
    fsUpdate: vi.fn(),
    remove: vi.fn(),
  },
  assignmentAPI: {},
}));
vi.mock('./AssigneePicker', () => ({ default: () => null }));
vi.mock('./AiAssignModal', () => ({ default: () => null }));
vi.mock('./FsSyncConfirm', () => ({ default: () => null }));
vi.mock('../nav/navDestinations', () => ({ useWorkspaceRole: () => role.current }));
vi.mock('../../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ types: [], activeTypes: [], defaultType: null, typeByName: () => null, loading: false, refresh: () => {} }),
  invalidateTicketTypesCache: () => {},
}));

const RUN = {
  id: 77, status: 'completed', decision: 'pending_review', createdAt: '2026-12-01T10:00:00.000Z',
  recommendation: { recommendations: [{ techId: 4, techName: 'Rowan Example', score: 0.94 }] },
};

const baseTicket = {
  id: 7, displayRef: 'TP-1042', origin: 'ticketpulse', freshserviceTicketId: null,
  subject: 'Invoice question', status: 'Open', priority: 2, createdAt: '2026-12-01T09:00:00.000Z',
  dueBy: null, frDueBy: null, resolvedAt: null, closedAt: null,
  assignedTechId: null, assignedTech: null,
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  thread: [], activities: [], pipelineRuns: [RUN], tags: [],
};

const baseMeta = { nativeTicketingEnabled: true, technicians: [], groups: [], sources: [], actor: {} };

const renderPreview = (ticket, meta = baseMeta) => {
  ticketsAPI.get.mockResolvedValue({ data: ticket });
  return render(
    <MemoryRouter initialEntries={['/tickets?peek=7']}>
      <TicketPreview ticketId={7} meta={meta} onClose={vi.fn()} />
    </MemoryRouter>,
  );
};

const loaded = () => waitFor(() => expect(screen.getByText('Invoice question')).toBeInTheDocument());

describe('TicketPreview AI suggestion card', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); role.current = 'viewer'; });

  test('Standard member, switch on: the card shows read-only', async () => {
    renderPreview(baseTicket);
    await loaded();
    expect(screen.getByText('AI suggests')).toBeInTheDocument();
    expect(screen.getByText('Rowan Example')).toBeInTheDocument();
  });

  test('Standard member, switch off: no card', async () => {
    renderPreview(baseTicket, { ...baseMeta, aiSuggestionsForBasic: false });
    await loaded();
    expect(screen.queryByText('AI suggests')).not.toBeInTheDocument();
    expect(screen.queryByText('Rowan Example')).not.toBeInTheDocument();
  });

  test('server says hidden: no card even if a stale run is around', async () => {
    renderPreview({ ...baseTicket, aiSuggestionsHidden: true });
    await loaded();
    expect(screen.queryByText('AI suggests')).not.toBeInTheDocument();
  });

  test('reviewer, switch off: the card still shows', async () => {
    role.current = 'reviewer';
    renderPreview(baseTicket, { ...baseMeta, aiSuggestionsForBasic: false });
    await loaded();
    expect(screen.getByText('AI suggests')).toBeInTheDocument();
  });
});
