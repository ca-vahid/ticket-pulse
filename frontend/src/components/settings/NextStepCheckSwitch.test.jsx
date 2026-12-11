/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../../services/api', () => ({ settingsAPI: { getTicketStatuses: vi.fn().mockResolvedValue({ data: { data: [] } }) } }));
const { default: NextStepCheckSwitch, nextStepCheckMode, NEXT_STEP_CHECK_LABEL, silentCloseWorkflows, closingStatusNames } = await import('./NextStepCheckSwitch');

// "Check who owes the next step" on a requester-silent trigger (10 Dec 2026).
afterEach(cleanup);

describe('NextStepCheckSwitch', () => {
  test('a trigger saved before the switch existed reads Off; a pick writes nextStepCheck', () => {
    const onPatch = vi.fn();
    render(<NextStepCheckSwitch data={{ triggerType: 'ticket.requester_silent_for', silentHours: 72 }} onPatch={onPatch} />);
    const group = screen.getByRole('radiogroup', { name: NEXT_STEP_CHECK_LABEL });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Off/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Every silent ticket gets the reminder, as before/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Shadow/ }));
    expect(onPatch).toHaveBeenLastCalledWith({ nextStepCheck: 'shadow' });
    fireEvent.click(screen.getByRole('radio', { name: /Live/ }));
    expect(onPatch).toHaveBeenLastCalledWith({ nextStepCheck: 'live' });
    // The active choice does not write again.
    onPatch.mockClear();
    fireEvent.click(screen.getByRole('radio', { name: /Off/ }));
    expect(onPatch).not.toHaveBeenCalled();
  });

  test('each mode says what it does in plain words', () => {
    const { rerender } = render(<NextStepCheckSwitch data={{ nextStepCheck: 'shadow' }} onPatch={() => {}} />);
    expect(screen.getByTestId('next-step-check-switch')).toHaveAttribute('data-mode', 'shadow');
    expect(screen.getByText(/The reminder still goes out/)).toBeInTheDocument();
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} />);
    expect(screen.getByText(/the requester is not reminded/)).toBeInTheDocument();
    expect(screen.getByText(/When the check is unsure or fails, the reminder goes out/)).toBeInTheDocument();
    expect(nextStepCheckMode({ nextStepCheck: 'bogus' })).toBe('off');
    expect(nextStepCheckMode(null)).toBe('off');
  });

  test('review C1: Live warns about a sibling close workflow; Shadow and Off do not', () => {
    const close = { id: 2, name: 'Pending Response — close after 96 h of silence', triggerType: 'ticket.requester_silent_for', isEnabled: true, publishedDefinition: { nodes: [{ type: 'update_ticket', data: { setStatus: 'Closed' } }] } };
    const reminder = { id: 1, name: 'Reminder', triggerType: 'ticket.requester_silent_for', isEnabled: true, publishedDefinition: { nodes: [{ type: 'send_email', data: {} }] } };
    const other = { id: 3, name: 'Old close', triggerType: 'ticket.aging', isEnabled: true, publishedDefinition: { nodes: [{ type: 'update_ticket', data: { setStatus: 'Closed' } }] } };
    const off = { ...close, id: 4, isEnabled: false };
    const workflows = [reminder, close, other, off];
    expect(silentCloseWorkflows(workflows, 1).map((w) => w.id)).toEqual([2]);
    expect(silentCloseWorkflows([close], 2)).toEqual([]);
    const loadStatuses = vi.fn().mockResolvedValue({ data: { data: [] } });
    const { rerender } = render(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} workflows={workflows} currentId={1} loadStatuses={loadStatuses} />);
    expect(screen.getByTestId('next-step-check-close-warning')).toHaveTextContent('“Pending Response — close after 96 h of silence” also closes silent tickets. A ticket whose reminder this check holds back is never closed by it');
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'shadow' }} onPatch={() => {}} workflows={workflows} currentId={1} loadStatuses={loadStatuses} />);
    expect(screen.queryByTestId('next-step-check-close-warning')).toBeNull();
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} workflows={[reminder]} currentId={1} loadStatuses={loadStatuses} />);
    expect(screen.queryByTestId('next-step-check-close-warning')).toBeNull();
  });

  test('fix round 2: a custom status whose base is Resolved or Closed counts as closing (status registry)', async () => {
    const archive = { id: 5, name: 'Archive silent tickets', triggerType: 'ticket.requester_silent_for', isEnabled: true, publishedDefinition: { nodes: [{ type: 'update_ticket', data: { setStatus: 'Done - No Reply' } }] } };
    const park = { id: 6, name: 'Move to waiting', triggerType: 'ticket.requester_silent_for', isEnabled: true, publishedDefinition: { nodes: [{ type: 'update_ticket', data: { setStatus: 'Awaiting Parts' } }] } };
    const loadStatuses = vi.fn().mockResolvedValue({ data: { data: [
      { name: 'Done - No Reply', baseStatus: 'Closed', isActive: true },
      { name: 'Awaiting Parts', baseStatus: 'Pending', isActive: true },
    ] } });
    expect([...closingStatusNames([{ name: 'Done - No Reply', baseStatus: 'Closed' }, { name: 'Awaiting Parts', baseStatus: 'Pending' }])].sort()).toEqual(['closed', 'done - no reply', 'resolved']);
    render(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} workflows={[archive, park]} currentId={1} loadStatuses={loadStatuses} />);
    const warning = await screen.findByTestId('next-step-check-close-warning');
    expect(warning).toHaveTextContent('“Archive silent tickets” also closes silent tickets.');
    expect(warning).not.toHaveTextContent('Move to waiting');
    expect(loadStatuses).toHaveBeenCalledTimes(1);
  });

  test('the registry is read only when Live and a sibling sets a status; a refused read falls back to the names', async () => {
    const loadStatuses = vi.fn().mockRejectedValue(new Error('403'));
    const close = { id: 2, name: 'Close', triggerType: 'ticket.requester_silent_for', isEnabled: true, publishedDefinition: { nodes: [{ type: 'update_ticket', data: { setStatus: 'Resolved' } }] } };
    const { rerender } = render(<NextStepCheckSwitch data={{ nextStepCheck: 'shadow' }} onPatch={() => {}} workflows={[close]} currentId={1} loadStatuses={loadStatuses} />);
    expect(loadStatuses).not.toHaveBeenCalled();
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} workflows={[close]} currentId={1} loadStatuses={loadStatuses} />);
    await waitFor(() => expect(loadStatuses).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('next-step-check-close-warning')).toHaveTextContent('“Close” also closes silent tickets.');
  });
});