/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import NextStepCheckSwitch, { nextStepCheckMode, NEXT_STEP_CHECK_LABEL } from './NextStepCheckSwitch';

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
});
