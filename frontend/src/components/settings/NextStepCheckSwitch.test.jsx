/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import NextStepCheckSwitch, { nextStepCheckMode, NEXT_STEP_CHECK_LABEL, silentCloseWorkflows } from './NextStepCheckSwitch';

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
    const siblings = silentCloseWorkflows([reminder, close, other, off], 1);
    expect(siblings.map((w) => w.id)).toEqual([2]);
    expect(silentCloseWorkflows([close], 2)).toEqual([]);
    const { rerender } = render(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} closeSiblings={siblings} />);
    expect(screen.getByTestId('next-step-check-close-warning')).toHaveTextContent('“Pending Response — close after 96 h of silence” also closes silent tickets. A ticket whose reminder this check holds back is never closed by it');
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'shadow' }} onPatch={() => {}} closeSiblings={siblings} />);
    expect(screen.queryByTestId('next-step-check-close-warning')).toBeNull();
    rerender(<NextStepCheckSwitch data={{ nextStepCheck: 'live' }} onPatch={() => {}} closeSiblings={[]} />);
    expect(screen.queryByTestId('next-step-check-close-warning')).toBeNull();
  });
});
