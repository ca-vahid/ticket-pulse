/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import AssigneePicker from './AssigneePicker';
import MobileAssignSheet from './MobileAssignSheet';
import { handOverHidesOtherTeams, pickerHandOverTeamsFrom, visibleOtherTeams } from '../../utils/handOver';

// QA 11-30: a workspace whose assignee list shows a "Hand over to <team>" row
// hands work to the team — the assignable-only "Other teams" people leave the
// pickers. Someone who already owns the ticket keeps showing. Invented names.
vi.mock('vaul', () => {
  const Pass = ({ children }) => children;
  return {
    Drawer: {
      Root: ({ children, open }) => (open ? children : null),
      Portal: Pass,
      Overlay: () => null,
      Content: ({ children }) => <div>{children}</div>,
      Title: ({ children }) => <div>{children}</div>,
    },
  };
});
vi.mock('../../services/api', () => ({
  assignmentAPI: { decide: vi.fn(), recordOverrideReason: vi.fn() },
  ticketsAPI: { assign: vi.fn().mockResolvedValue({}), triage: vi.fn() },
}));

afterEach(cleanup);

const team = [{ id: 49, name: 'Alex Rivera', origin: 'freshservice' }];
const outsider = { id: 50, name: 'Sam Example', origin: 'freshservice', assignableOnly: true };
const META = {
  nativeTicketingEnabled: true,
  teamForwards: [{ id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', handover: true, showInAssignee: true, notifyRequester: true }],
};
const HAND_OVERS = pickerHandOverTeamsFrom(META);

const openPicker = () => {
  fireEvent.click(screen.getByRole('button', { name: /assign|Assignee/i }));
  return screen.findByTestId('assignee-panel');
};

describe('handOverHidesOtherTeams / visibleOtherTeams', () => {
  test('on only with a hand-over row the picker shows', () => {
    expect(handOverHidesOtherTeams(META)).toBe(true);
    expect(handOverHidesOtherTeams({ ...META, forwardAvailable: false })).toBe(false);
    expect(handOverHidesOtherTeams({ ...META, nativeTicketingEnabled: false })).toBe(false);
    expect(handOverHidesOtherTeams({ teamForwards: [{ ...META.teamForwards[0], showInAssignee: false }] })).toBe(false);
    expect(handOverHidesOtherTeams(null)).toBe(false);
  });

  test('keeps only the current assignee when hiding', () => {
    expect(visibleOtherTeams([outsider], { hide: false })).toEqual([outsider]);
    expect(visibleOtherTeams([outsider], { hide: true, currentId: null })).toEqual([]);
    expect(visibleOtherTeams([outsider], { hide: true, currentId: 50 })).toEqual([outsider]);
  });
});

describe('AssigneePicker "Other teams" with a hand-over row', () => {
  test('hides them (and the heading) when a hand-over row is shown', async () => {
    render(<AssigneePicker ticketId={501} value={null} technicians={[...team, outsider]} showAi={false} handOverTeams={HAND_OVERS} onHandOver={vi.fn()} />);
    const panel = await openPicker();
    expect(within(panel).queryByRole('option', { name: 'Sam Example' })).not.toBeInTheDocument();
    expect(within(panel).queryByText('Other teams')).not.toBeInTheDocument();
    expect(within(panel).getByRole('option', { name: 'Alex Rivera' })).toBeInTheDocument();
    expect(within(panel).getByRole('option', { name: 'Hand over to Example Solutions Team' })).toBeInTheDocument();
  });

  test('the workspace flag hides them even on a ticket that cannot be handed over', async () => {
    render(<AssigneePicker ticketId={501} value={null} technicians={[...team, outsider]} showAi={false} handOverTeams={[]} onHandOver={vi.fn()} hideOtherTeams />);
    const panel = await openPicker();
    expect(within(panel).queryByRole('option', { name: 'Sam Example' })).not.toBeInTheDocument();
    expect(within(panel).queryByText('Other teams')).not.toBeInTheDocument();
  });

  test('still lists them with no hand-over row', async () => {
    render(<AssigneePicker ticketId={501} value={null} technicians={[...team, outsider]} showAi={false} handOverTeams={[]} onHandOver={vi.fn()} />);
    const panel = await openPicker();
    expect(within(panel).getByText('Other teams')).toBeInTheDocument();
    expect(within(panel).getByRole('option', { name: 'Sam Example' })).toBeInTheDocument();
  });

  test('a current assignee from another team still shows, on the button and in the list', async () => {
    render(<AssigneePicker ticketId={501} value={50} technicians={[...team, outsider]} showAi={false} handOverTeams={HAND_OVERS} onHandOver={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Assignee: Sam Example — change' })).toBeInTheDocument();
    const panel = await openPicker();
    expect(within(panel).getByRole('option', { name: 'Sam Example' })).toBeInTheDocument();
  });

  test('typing only their name says nothing matches', async () => {
    render(<AssigneePicker ticketId={501} value={null} technicians={[...team, outsider]} showAi={false} handOverTeams={HAND_OVERS} onHandOver={vi.fn()} />);
    const panel = await openPicker();
    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: 'sam' } });
    expect(within(panel).getByText('No member matches “sam”.')).toBeInTheDocument();
  });
});

describe('MobileAssignSheet "Other teams" with a hand-over row', () => {
  const ticket = { id: 9, subject: 'Example', origin: 'ticketpulse', assignedTechId: null, assignedTech: null, ai: null };

  test('hides them when a hand-over row is shown; lists them without one', () => {
    const { unmount } = render(<MobileAssignSheet ticket={ticket} open onClose={vi.fn()} technicians={[...team, outsider]} handOverTeams={HAND_OVERS} onHandOver={vi.fn()} />);
    expect(screen.queryByText('Sam Example')).not.toBeInTheDocument();
    expect(screen.queryByText('Other teams')).not.toBeInTheDocument();
    expect(screen.getByTestId('hand-over-option')).toBeInTheDocument();
    unmount();

    render(<MobileAssignSheet ticket={ticket} open onClose={vi.fn()} technicians={[...team, outsider]} />);
    expect(screen.getByText('Other teams')).toBeInTheDocument();
    expect(screen.getByText('Sam Example')).toBeInTheDocument();
  });

  test('the current assignee keeps showing', () => {
    const owned = { ...ticket, assignedTechId: 50, assignedTech: { id: 50, name: 'Sam Example' } };
    render(<MobileAssignSheet ticket={owned} open onClose={vi.fn()} technicians={[...team, outsider]} handOverTeams={HAND_OVERS} onHandOver={vi.fn()} hideOtherTeams />);
    expect(screen.getAllByText('Sam Example').length).toBeGreaterThan(0);
  });
});
