/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * QA 12-18 #5: the workspace decides how firmly the hand-back reason is asked
 * (Settings → AI & Routing → Hand-back reason): always / anyone can skip /
 * these people can skip / don't ask, and whether Escalate is offered.
 */
const policyCall = vi.hoisted(() => vi.fn());
const getSettings = vi.hoisted(() => vi.fn());
const saveSettings = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', () => ({
  getWorkspaceId: () => 3,
  handBacksAPI: { policy: (...a) => policyCall(...a), getSettings: (...a) => getSettings(...a), saveSettings: (...a) => saveSettings(...a) },
}));

import HandBackReasonDialog from './HandBackReasonDialog';
import HandBackReasonSettings from '../settings/HandBackReasonSettings';
import { resetHandBackPolicyCache } from '../../hooks/useHandBackPolicy';

const ASK = { mode: 'ask', ask: true, canSkip: false, showAdvancedTeam: true };

beforeEach(() => {
  resetHandBackPolicyCache();
  policyCall.mockReset();
  getSettings.mockReset();
  saveSettings.mockReset();
});
afterEach(cleanup);

describe('the dialog follows the workspace setting', () => {
  test('ask (default): no Skip on your own ticket; a coordinator on someone else\'s may skip', () => {
    render(<HandBackReasonDialog open requireReason policy={ASK} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('hand-back-skip')).toBeNull();
    cleanup();
    render(<HandBackReasonDialog open requireReason={false} policy={ASK} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId('hand-back-skip')).toBeInTheDocument();
  });

  test('anyone / these people can skip: Skip shows on your own ticket and records "skipped"', () => {
    const onSubmit = vi.fn();
    render(<HandBackReasonDialog open requireReason policy={{ ...ASK, mode: 'skip_all', canSkip: true }} onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByTestId('hand-back-skip'));
    expect(onSubmit).toHaveBeenCalledWith({ code: 'skipped', note: null });
    cleanup();
    // skip_some, and this person is not on the list.
    render(<HandBackReasonDialog open requireReason policy={{ ...ASK, mode: 'skip_some', canSkip: false }} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('hand-back-skip')).toBeNull();
  });

  test("don't ask: no dialog; the change goes ahead as \"not_asked\", once", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<HandBackReasonDialog open policy={{ ...ASK, mode: 'off', ask: false }} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('hand-back-dialog')).toBeNull();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ code: 'not_asked', note: null });
    rerender(<HandBackReasonDialog open busy policy={{ ...ASK, mode: 'off', ask: false }} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test('Escalate is offered only when the workspace offers it', () => {
    render(<HandBackReasonDialog open mode="unassign" policy={{ ...ASK, showAdvancedTeam: false }} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('hand-back-escalate')).toBeNull();
    cleanup();
    render(<HandBackReasonDialog open mode="unassign" policy={ASK} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId('hand-back-escalate')).toBeInTheDocument();
  });

  test('without a policy prop it reads the server once: "off" submits not_asked', async () => {
    policyCall.mockResolvedValue({ data: { mode: 'off', ask: false, canSkip: false, showAdvancedTeam: true } });
    const onSubmit = vi.fn();
    render(<HandBackReasonDialog open onSubmit={onSubmit} onCancel={vi.fn()} />);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ code: 'not_asked', note: null }));
    expect(policyCall).toHaveBeenCalledTimes(1);
  });

  test('a failed read keeps today\'s behaviour (ask)', async () => {
    policyCall.mockRejectedValue(new Error('offline'));
    const onSubmit = vi.fn();
    render(<HandBackReasonDialog open requireReason onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(screen.getByTestId('hand-back-dialog')).toBeInTheDocument();
    await waitFor(() => expect(policyCall).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('Settings → Hand-back reason', () => {
  const people = [{ id: 11, name: 'Alex Doe' }, { id: 12, name: 'Kai Morgan' }];

  test('radio choices in plain words; "these people" opens a people list; Save sends the choice', async () => {
    getSettings.mockResolvedValue({ data: { settings: { mode: 'ask', skipTechIds: [], showAdvancedTeam: true }, people, canManage: true, advancedAvailable: true } });
    saveSettings.mockImplementation((body) => Promise.resolve({ data: { settings: body } }));
    render(<HandBackReasonSettings />);
    await screen.findByLabelText(/Always ask why/);
    expect(screen.getByLabelText(/Ask, but anyone can skip/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Don't ask/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Ask, but these people can skip/));
    expect(screen.getByTestId('hand-back-skip-people')).toBeInTheDocument();
    // Nobody picked yet: Save waits.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    const box = screen.getByRole('combobox', { name: 'Add a person who can skip' });
    fireEvent.focus(box);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Kai Morgan' }));
    expect(screen.getByText('Kai Morgan')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ mode: 'skip_some', skipTechIds: [12], showAdvancedTeam: false }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  test('not an admin: read-only', async () => {
    getSettings.mockResolvedValue({ data: { settings: { mode: 'off', skipTechIds: [], showAdvancedTeam: false }, people, canManage: false, advancedAvailable: false } });
    render(<HandBackReasonSettings />);
    expect(await screen.findByText('Only a workspace admin can change this.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Don't ask/)).toBeChecked();
    expect(screen.getByLabelText(/Don't ask/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
