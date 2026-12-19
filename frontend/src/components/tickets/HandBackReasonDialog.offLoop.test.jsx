/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * QA 12-18 #5, review round 1: in "Don't ask" mode a failed write (403/409)
 * used to re-submit forever — the picker reopened the dialog with the error,
 * the dialog saw "open" again and submitted again. Now it submits once and
 * shows the error.
 */
const assign = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', () => ({
  getWorkspaceId: () => 7,
  ticketsAPI: { assign: (...a) => assign(...a), triage: vi.fn() },
  assignmentAPI: { decide: vi.fn(), recordOverrideReason: vi.fn() },
  handBacksAPI: { policy: () => Promise.resolve({ data: { mode: 'off', ask: false, canSkip: false, showAdvancedTeam: true } }) },
}));

import AssigneePicker from './AssigneePicker';
import HandBackReasonDialog from './HandBackReasonDialog';
import { resetHandBackPolicyCache } from '../../hooks/useHandBackPolicy';
import { setCurrentIdentity } from '../../utils/currentIdentity';

const alex = { id: 7, name: 'Alex Doe', email: 'alex@example.com', origin: 'ticketpulse' };
const kai = { id: 9, name: 'Kai Morgan', email: 'kai@example.com', origin: 'ticketpulse' };

beforeEach(() => { resetHandBackPolicyCache(); assign.mockReset(); act(() => setCurrentIdentity({ email: 'coordinator@example.com' })); });
afterEach(() => { cleanup(); act(() => setCurrentIdentity(null)); });

describe("Don't ask: a failed write is shown, never retried", () => {
  test('the picker: a 403 fires exactly once and the error shows', async () => {
    assign.mockRejectedValue(Object.assign(new Error('Reviewer access required'), { response: { status: 403, data: { message: 'Reviewer access required' } } }));
    render(<AssigneePicker ticketId={501} value={7} technicians={[alex, kai]} />);
    // Let the policy land first (the dialog then never shows).
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: /Assignee: Alex Doe/ }));
    fireEvent.click(screen.getByRole('option', { name: /Kai Morgan/ }));
    expect(await screen.findByTestId('hand-back-failed')).toHaveTextContent('Reviewer access required');
    await new Promise((r) => { setTimeout(r, 30); });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(501, 9, { handBack: { code: 'not_asked', note: null } });
    // Close ends it; nothing more is sent.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('hand-back-failed')).toBeNull());
    expect(assign).toHaveBeenCalledTimes(1);
  });

  test('the dialog alone: reopened with an error, it does not submit again; a fresh open after Cancel does', () => {
    const onSubmit = vi.fn();
    const off = { mode: 'off', ask: false, canSkip: false, showAdvancedTeam: true };
    const { rerender } = render(<HandBackReasonDialog open policy={off} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    rerender(<HandBackReasonDialog open={false} policy={off} onSubmit={onSubmit} onCancel={vi.fn()} />);
    rerender(<HandBackReasonDialog open policy={off} error="Not allowed" onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('hand-back-failed')).toHaveTextContent('Not allowed');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    rerender(<HandBackReasonDialog open={false} policy={off} onSubmit={onSubmit} onCancel={vi.fn()} />);
    rerender(<HandBackReasonDialog open policy={off} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
