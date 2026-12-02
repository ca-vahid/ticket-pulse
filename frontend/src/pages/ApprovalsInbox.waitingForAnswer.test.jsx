/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// QA 12-01 add-on: the Approvals page opens with the questions an approver
// asked ME, each linking to the ticket's Approvals tab at that question.

const askedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
const ITEMS = [
  { ticketId: 501, ticketRef: 'TP-77', subject: 'New laptop for Rita', approvalId: 11, questionId: 90, excerpt: 'Which screen size?', askedByName: 'Sam Lee', askedAt },
];

const apiOverrides = {
  approvalInbox: vi.fn(() => Promise.resolve([])),
  approvalsNeedingMyInfo: vi.fn(() => Promise.resolve([])),
  approvalsWaitingOnAnswer: vi.fn(() => Promise.resolve([])),
  approvalsWaitingOnMe: vi.fn(() => Promise.resolve(ITEMS)),
};
const pending = () => new Promise(() => {});
vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'dana@example.com', name: 'Dana Fox' } }) }));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' }, isWorkspaceSelected: true }),
}));
vi.mock('../components/nav/navDestinations', () => ({ useWorkspaceRole: () => 'viewer' }));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/settings/ApprovalCategoriesPanel', () => ({ default: () => null }));

import ApprovalsInbox from './ApprovalsInbox';

afterEach(() => cleanup());

describe('ApprovalsInbox — Waiting for your answer', () => {
  test('lists each question first, with who asked, the question and a link to answer it', async () => {
    render(<MemoryRouter initialEntries={['/approvals']}><ApprovalsInbox /></MemoryRouter>);
    const section = await screen.findByRole('region', { name: 'Waiting for your answer' });
    expect(section).toHaveTextContent('Waiting for your answer1');
    const item = within(section).getByTestId('waiting-for-your-answer-item');
    expect(item).toHaveTextContent('TP-77');
    expect(item).toHaveTextContent('New laptop for Rita');
    expect(item).toHaveTextContent('Sam Lee asked you · 30m ago');
    expect(item).toHaveTextContent('“Which screen size?”');
    expect(within(item).getByRole('link', { name: 'Answer the question on TP-77' })).toHaveAttribute('href', '/tickets/501?tab=approvals&question=90');
    expect(within(item).getByRole('link', { name: 'Open ticket TP-77' })).toHaveAttribute('href', '/tickets/501?tab=approvals');
    // the page's one-line count mentions it too
    await waitFor(() => expect(screen.getByTestId('approvals-hero')).toHaveTextContent('1 question to answer'));
    // first thing on the page, above "For you"
    const table = await screen.findByTestId('for-you-table');
    expect(section.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
