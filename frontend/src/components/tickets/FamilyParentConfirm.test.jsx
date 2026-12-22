/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * QA 12-18 #4: moving a family parent away from the Comings & Goings owner
 * asks "This is the Onboarding family ticket for … Assign anyway?" first, and
 * the confirmed write says so (confirmFamilyParent).
 */
const assign = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', () => ({
  ticketsAPI: { assign: (...a) => assign(...a), triage: vi.fn() },
  assignmentAPI: { decide: vi.fn(), recordOverrideReason: vi.fn() },
  handBacksAPI: { policy: () => Promise.resolve({ data: { mode: 'ask', ask: true, canSkip: false, showAdvancedTeam: true } }) },
}));

import AssigneePicker from './AssigneePicker';
import { familyConfirmText, needsFamilyConfirm } from './FamilyParentConfirm';
import { setCurrentIdentity } from '../../utils/currentIdentity';

const owner = { id: 501, name: 'Rowan Tate', email: 'rowan.tate@example.com', origin: 'ticketpulse' };
const pat = { id: 7, name: 'Pat Example', email: 'pat@example.com', origin: 'ticketpulse' };
const lee = { id: 9, name: 'Lee Other', email: 'lee@example.com', origin: 'ticketpulse' };
const FAMILY = { kind: 'onboarding', personName: 'Alex Doe', ownerTechId: 501, ownerName: 'Rowan Tate' };

beforeEach(() => { assign.mockReset(); assign.mockResolvedValue({}); act(() => setCurrentIdentity({ email: 'coordinator@example.com' })); });
afterEach(() => { cleanup(); act(() => setCurrentIdentity(null)); });

const pick = (from, name) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Assignee: ${from}`) }));
  fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }));
};

describe('needsFamilyConfirm', () => {
  test('only a move away from the owner', () => {
    expect(needsFamilyConfirm(FAMILY, 501, 7)).toBe(true);
    expect(needsFamilyConfirm(FAMILY, 501, null)).toBe(true);
    expect(needsFamilyConfirm(FAMILY, 7, 501)).toBe(false);
    expect(needsFamilyConfirm(FAMILY, 7, 7)).toBe(false);
    expect(needsFamilyConfirm(null, 59, 7)).toBe(false);
    expect(familyConfirmText(FAMILY)).toBe('This is the Onboarding family ticket for Alex Doe. Family tickets stay with Rowan Tate. Assign anyway?');
  });
});

describe('AssigneePicker on a family parent', () => {
  test('asks first; Cancel writes nothing', async () => {
    render(<AssigneePicker ticketId={100} value={501} technicians={[owner, pat, lee]} familyParent={FAMILY} />);
    pick('Rowan Tate', 'Pat Example');
    const dialog = await screen.findByTestId('family-parent-confirm');
    expect(dialog).toHaveTextContent('This is the Onboarding family ticket for Alex Doe. Family tickets stay with Rowan Tate. Assign anyway?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('family-parent-confirm')).toBeNull());
    expect(screen.queryByTestId('hand-back-dialog')).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  test('Assign anyway → the reason question → the write carries confirmFamilyParent', async () => {
    render(<AssigneePicker ticketId={100} value={501} technicians={[owner, pat, lee]} familyParent={FAMILY} />);
    pick('Rowan Tate', 'Pat Example');
    fireEvent.click(await screen.findByRole('button', { name: 'Assign anyway' }));
    await screen.findByTestId('hand-back-dialog');
    fireEvent.click(screen.getByLabelText(/Capacity full/));
    fireEvent.click(screen.getByRole('button', { name: 'Reassign' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(100, 7, { handBack: { code: 'capacity', note: null }, confirmFamilyParent: true }));
  });

  test('back to the owner never asks', async () => {
    render(<AssigneePicker ticketId={100} value={null} technicians={[owner, pat]} familyParent={FAMILY} />);
    fireEvent.click(screen.getByRole('button', { name: /Unassigned — assign a member/ }));
    fireEvent.click(screen.getByRole('option', { name: /Rowan Tate/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(100, 501));
    expect(screen.queryByTestId('family-parent-confirm')).toBeNull();
  });

  test('the server refuses a move the row did not know about: asked then, retried with the flag', async () => {
    const refusal = Object.assign(new Error('This is the Offboarding family ticket for Robin Roe. Family tickets stay with Rowan Tate. Assign anyway?'), {
      response: { status: 409, data: { code: 'family_parent_owner', message: 'This is the Offboarding family ticket for Robin Roe. Family tickets stay with Rowan Tate. Assign anyway?' } },
    });
    assign.mockRejectedValueOnce(refusal).mockResolvedValueOnce({});
    render(<AssigneePicker ticketId={101} value={null} technicians={[owner, pat]} />);
    fireEvent.click(screen.getByRole('button', { name: /Unassigned — assign a member/ }));
    fireEvent.click(screen.getByRole('option', { name: /Pat Example/ }));
    expect(await screen.findByTestId('family-parent-confirm')).toHaveTextContent('Robin Roe');
    fireEvent.click(screen.getByRole('button', { name: 'Assign anyway' }));
    await waitFor(() => expect(assign).toHaveBeenLastCalledWith(101, 7, { confirmFamilyParent: true }));
    expect(assign).toHaveBeenCalledTimes(2);
  });
});

describe('QA 12-21 (Q3): an Urgent ticket to someone on leave', () => {
  test('the server asks "On leave until …"; Assign anyway retries once with confirmOnLeave', async () => {
    const question = 'On leave until Thu 24 Dec. This is an Urgent ticket. Assign anyway?';
    assign.mockRejectedValueOnce(Object.assign(new Error(question), { code: 'assignee_on_leave', status: 409 })).mockResolvedValueOnce({});
    render(<AssigneePicker ticketId={102} value={null} technicians={[owner, pat]} />);
    fireEvent.click(screen.getByRole('button', { name: /Unassigned — assign a member/ }));
    fireEvent.click(screen.getByRole('option', { name: /Pat Example/ }));
    const dialog = await screen.findByTestId('family-parent-confirm');
    expect(dialog).toHaveTextContent('On leave');
    expect(dialog).toHaveTextContent(question);
    expect(dialog).not.toHaveTextContent('Family ticket');
    fireEvent.click(screen.getByRole('button', { name: 'Assign anyway' }));
    await waitFor(() => expect(assign).toHaveBeenLastCalledWith(102, 7, { confirmOnLeave: true }));
    expect(assign).toHaveBeenCalledTimes(2);
  });

  test('Cancel leaves it where it was', async () => {
    assign.mockRejectedValueOnce(Object.assign(new Error('On leave until Thu 24 Dec. This is a High ticket. Assign anyway?'), { code: 'assignee_on_leave', status: 409 }));
    render(<AssigneePicker ticketId={103} value={null} technicians={[owner, pat]} />);
    fireEvent.click(screen.getByRole('button', { name: /Unassigned — assign a member/ }));
    fireEvent.click(screen.getByRole('option', { name: /Pat Example/ }));
    await screen.findByTestId('family-parent-confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('family-parent-confirm')).toBeNull());
    expect(assign).toHaveBeenCalledTimes(1);
  });

  test('"Assign anyway" on the picker\'s own away question answers the server too (asked once)', async () => {
    const away = { firstDay: '2026-12-21', lastDay: '2026-12-24', backOn: '2026-12-29', workingDaysAway: 4, fromToday: true };
    render(<AssigneePicker ticketId={104} value={null} technicians={[owner, { ...pat, away }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Unassigned — assign a member/ }));
    fireEvent.click(screen.getByRole('option', { name: /Pat Example/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assign anyway' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(104, 7, { confirmOnLeave: true }));
    expect(screen.queryByTestId('family-parent-confirm')).toBeNull();
  });
});