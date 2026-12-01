/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import AssigneePicker from './AssigneePicker';
import { pickerHandOverTeamsFrom } from '../../utils/handOver';

// DS hand-over (Nov 2026): "Hand over to <team>" in the assignee picker.
// Invented names only.
const assign = vi.fn().mockResolvedValue({});
vi.mock('../../services/api', () => ({
  assignmentAPI: { decide: vi.fn(), recordOverrideReason: vi.fn() },
  ticketsAPI: { assign: (...a) => assign(...a), triage: vi.fn() },
}));

afterEach(() => { cleanup(); assign.mockClear(); });

const team = [{ id: 49, name: 'Alex Rivera', origin: 'freshservice' }];
const others = [{ id: 50, name: 'Sam Example', origin: 'freshservice', assignableOnly: true }];
const META = {
  teamForwards: [
    { id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', handover: true, showInAssignee: true, notifyRequester: true },
    { id: 4, label: 'Facilities', email: 'facilities@example.com', handover: true, showInAssignee: false, notifyRequester: true },
    { id: 5, label: 'Records', email: 'records@example.com', handover: false, showInAssignee: false, notifyRequester: true },
  ],
};

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: /assign|Assignee/i }));
  return screen.findByTestId('assignee-panel');
};

describe('AssigneePicker hand-over rows', () => {
  test('only rows with hand-over AND "show in assignee list" are offered', () => {
    expect(pickerHandOverTeamsFrom(META).map((t) => t.id)).toEqual([3]);
    expect(pickerHandOverTeamsFrom({ teamForwards: [{ ...META.teamForwards[0], email: null }] })).toEqual([]);
    expect(pickerHandOverTeamsFrom(null)).toEqual([]);
  });

  test('after the team\'s people (the other teams\' people leave, QA 11-30); picking it opens the dialog, never an assign', async () => {
    const onHandOver = vi.fn();
    render(<AssigneePicker ticketId={501} value={null} technicians={[...team, ...others]} showAi={false} handOverTeams={pickerHandOverTeamsFrom(META)} onHandOver={onHandOver} />);
    const panel = await open();
    const options = within(panel).getAllByRole('option').map((o) => o.getAttribute('aria-label') || o.textContent);
    expect(options.slice(-2)).toEqual(['Alex Rivera', 'Hand over to Example Solutions Team']);
    expect(within(panel).queryByText('Other teams')).not.toBeInTheDocument();
    expect(within(panel).getByText('Teams')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('option', { name: 'Hand over to Example Solutions Team' }));
    expect(onHandOver).toHaveBeenCalledWith(expect.objectContaining({ id: 3, label: 'Example Solutions Team' }));
    expect(assign).not.toHaveBeenCalled();
    expect(screen.queryByTestId('assignee-panel')).not.toBeInTheDocument();
  });

  test('a "Teams" header when there are no other-team people', async () => {
    render(<AssigneePicker ticketId={501} value={null} technicians={team} handOverTeams={pickerHandOverTeamsFrom(META)} onHandOver={vi.fn()} />);
    const panel = await open();
    expect(within(panel).getByText('Teams')).toBeInTheDocument();
    expect(within(panel).getByRole('option', { name: 'Hand over to Example Solutions Team' })).toBeInTheDocument();
  });

  test('no row without the callback or the teams (and typing filters it by name)', async () => {
    const { unmount } = render(<AssigneePicker ticketId={501} value={null} technicians={team} handOverTeams={pickerHandOverTeamsFrom(META)} />);
    let panel = await open();
    expect(within(panel).queryByTestId('hand-over-option')).not.toBeInTheDocument();
    unmount();

    render(<AssigneePicker ticketId={501} value={null} technicians={team} handOverTeams={[]} onHandOver={vi.fn()} />);
    panel = await open();
    expect(within(panel).queryByTestId('hand-over-option')).not.toBeInTheDocument();
    cleanup();

    render(<AssigneePicker ticketId={501} value={null} technicians={team} handOverTeams={pickerHandOverTeamsFrom(META)} onHandOver={vi.fn()} />);
    panel = await open();
    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: 'solutions' } });
    expect(within(panel).getByRole('option', { name: 'Hand over to Example Solutions Team' })).toBeInTheDocument();
    expect(within(panel).queryByText('No member matches “solutions”.')).not.toBeInTheDocument();
    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: 'alex' } });
    expect(within(panel).queryByTestId('hand-over-option')).not.toBeInTheDocument();
  });

  test('Enter on the active hand-over row runs it', async () => {
    const onHandOver = vi.fn();
    render(<AssigneePicker ticketId={501} value={null} technicians={team} showAi={false} handOverTeams={pickerHandOverTeamsFrom(META)} onHandOver={onHandOver} />);
    const panel = await open();
    const box = within(panel).getByRole('combobox');
    fireEvent.change(box, { target: { value: 'solutions' } });
    fireEvent.keyDown(box, { key: 'End' }); // the options now: Unassigned, then the hand-over row
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onHandOver).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });
});
