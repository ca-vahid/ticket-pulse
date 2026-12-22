/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ON_CALL, PREVIEW, SETTINGS, TECHS, ok } from './urgentResponse.fixtures';

// Rules tab (QA 12-21 #6, the mockup): Basics, the four-step timeline and the
// impact estimate. Numbers are edited in the sentences, problems are said in
// plain words and block Save, Save sends only what changed (the same per-step
// fields as before), and the estimate follows the draft.

const api = vi.hoisted(() => ({}));
vi.mock('../../../services/api', () => ({ get urgentResponseAPI() { return api; } }));
vi.mock('../../../hooks/useRequesterPhoto', () => ({ useRequesterPhoto: () => null }));

const { default: RulesTab } = await import('./RulesTab');

const CHANGE = { id: 3, changedBy: 'vahid@x.ca', changedByName: 'Vahid Haeri', field: 'clockNotifyMinutes', before: 20, after: 15, createdAt: '2026-10-09T18:00:00Z' };

function setup(props = {}) {
  const onSaved = vi.fn();
  const onOpenLog = vi.fn();
  render(
    <RulesTab
      settings={SETTINGS}
      technicians={TECHS}
      techById={new Map(TECHS.map((t) => [t.id, t]))}
      teamsEnabled
      onCall={ON_CALL}
      timezone="America/Vancouver"
      previewDelayMs={0}
      onSaved={onSaved}
      onOpenLog={onOpenLog}
      {...props}
    />,
  );
  return { onSaved, onOpenLog };
}

const num = (name) => screen.getByRole('spinbutton', { name });
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const step = (name) => screen.getByRole('region', { name });
const pick = (comboName, optionName) => {
  fireEvent.click(screen.getByRole('combobox', { name: comboName }));
  fireEvent.click(screen.getByRole('option', { name: optionName }));
};
const GRACE = 'On shift now, or starting within';
const LEFT = 'With at least this much shift left';
const TELL = 'Notify after';
const MOVE = 'Move it after';
const MOVES = 'Moves before a coordinator';
const STEP1 = 'When it is assigned';
const STEP2 = 'When it becomes urgent and its owner is away';
const STEP3 = 'When no agent touches it';
const STEP4 = 'When it keeps moving';

beforeEach(() => {
  Object.assign(api, {
    preview: vi.fn(async () => ok(PREVIEW)),
    getChanges: vi.fn(async () => ok([CHANGE])),
    updateSettings: vi.fn(async (patch) => ok({ settings: { ...SETTINGS, ...patch }, changes: Object.keys(patch).map((field, i) => ({ id: 100 + i, field })) })),
    updateCoordinators: vi.fn(async (body) => ok({ ...body, fromLegacy: false, saved: true, changed: true })),
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Urgent response: Rules (QA 12-21 mockup)', () => {
  test('Basics, then the four steps in order, drawn from the settings', async () => {
    setup();
    expect(screen.getByRole('region', { name: 'Basics' })).toBeInTheDocument();
    // Each Basics row is a fieldset with its legend.
    ['Applies to', '“At work” means', 'Who is notified'].forEach((name) => expect(screen.getByRole('group', { name })).toBeInTheDocument());
    const steps = within(screen.getByRole('region', { name: 'What happens to an urgent ticket' })).getAllByRole('listitem')
      .filter((li) => li.dataset.testid?.startsWith('urgent-q-'))
      .map((li) => li.querySelector('h3').textContent);
    expect(steps).toEqual([STEP1, STEP2, STEP3, STEP4]);
    expect(num(GRACE)).toHaveValue(30);
    expect(num(LEFT)).toHaveValue(30);
    expect(num(TELL)).toHaveValue(15);
    expect(num(MOVE)).toHaveValue(30);
    expect(num(MOVES)).toHaveValue(2);
    // Each step's switch is on the right, named by its caption.
    ['When it is assigned', STEP2, STEP3].forEach((name) => expect(screen.getByRole('switch', { name: `${name}: on or off` })).toBeChecked());
    // Applies to: High is "when assigning only" (assign has High, the others not).
    expect(screen.getByRole('combobox', { name: 'High tickets' })).toHaveTextContent('when assigning only');
    expect(screen.getByRole('combobox', { name: 'If a person picked that owner by hand' })).toHaveTextContent('leave it and notify instead');
    expect(screen.getByRole('combobox', { name: 'Person told when nobody is at work' })).toHaveTextContent('Susan Xu');
    expect(screen.getByTestId('urgent-who-summary')).toHaveTextContent('Everyone at work, by Teams and e-mail');
    // The fixed pick order is a collapsed disclosure with its four steps.
    const order = screen.getByTestId('urgent-pick-order');
    expect(order).not.toHaveAttribute('open');
    expect(within(order).getByText('How the next owner is picked (fixed order)')).toBeInTheDocument();
    expect(within(order).getAllByRole('listitem', { hidden: true })).toHaveLength(4);
    expect(saveButton()).toBeDisabled();
    await waitFor(() => expect(api.preview).toHaveBeenCalled());
  });

  test('the plain words ride under each step, with the numbers on screen', () => {
    setup();
    expect(screen.getByTestId('urgent-q-nobody')).toHaveTextContent('If nobody is, it stays with its owner and Susan Xu is told.');
    expect(step(STEP3)).toHaveTextContent('If an Urgent ticket sits untouched 15 business minutes, the people at work are told; after 30 business minutes it moves.');
    fireEvent.change(num(TELL), { target: { value: '10' } });
    pick('If nobody is at work', 'give it to on-call and text them');
    expect(step(STEP3)).toHaveTextContent('If an Urgent ticket sits untouched 10 business minutes');
    expect(screen.getByTestId('urgent-q-nobody')).toHaveTextContent('If nobody is, the on-call person gets it and is texted. If they are on leave with no cover, Susan Xu is told.');
    expect(step(STEP4)).toHaveTextContent('After 2 moves, it goes to the coordinator, and the clock stops.');
  });

  test('a step switched off says what is skipped and folds its controls; its numbers are kept', () => {
    setup();
    fireEvent.click(screen.getByRole('switch', { name: `${STEP3}: on or off` }));
    expect(within(step(STEP3)).queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.getByTestId('urgent-q-clock-sentence')).toHaveTextContent('Off: nobody is chased about an untouched urgent ticket');
    expect(step(STEP4)).toHaveTextContent('Only used while step 3 is on.');
    fireEvent.click(screen.getByRole('switch', { name: `${STEP3}: on or off` }));
    expect(num(TELL)).toHaveValue(15);
  });

  test('with assigning off, "at work" stays editable, the nobody-at-work choice stays, and Save sends the three fields', async () => {
    setup();
    fireEvent.click(screen.getByRole('switch', { name: `${STEP1}: on or off` }));
    expect(screen.getByTestId('urgent-q-assign-sentence')).toHaveTextContent('Off: urgent tickets are assigned as usual');
    // Still used by steps 2 and 3.
    expect(screen.getByTestId('urgent-q-nobody')).toBeInTheDocument();
    fireEvent.change(num(GRACE), { target: { value: '20' } });
    fireEvent.change(num(LEFT), { target: { value: '45' } });
    // The unit and the hint are read with each field.
    expect(num(GRACE)).toHaveAccessibleDescription(/0 means on shift right now.*min/);
    expect(num(LEFT)).toHaveAccessibleDescription(/min of shift left\./);
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ assignEnabled: false, assignGraceMinutes: 20, assignMinShiftLeftMinutes: 45 }));
  });

  test('with every step off, "at work" and "nobody at work" say they are not used', () => {
    setup();
    [STEP1, STEP2, STEP3].forEach((name) => fireEvent.click(screen.getByRole('switch', { name: `${name}: on or off` })));
    expect(screen.getByRole('group', { name: '“At work” means' })).toHaveTextContent('Not used: every step is off.');
    expect(screen.queryByTestId('urgent-q-nobody')).toBeNull();
  });

  test('hidden-field handling: a step switched off while its number is wrong stays open, and "Show what to fix" focuses it', () => {
    setup();
    fireEvent.change(num(MOVE), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('switch', { name: `${STEP3}: on or off` }));
    expect(screen.getByTestId('urgent-q-clock-held-open')).toHaveTextContent('a number here still needs fixing');
    expect(num(MOVE)).toHaveAttribute('aria-invalid', 'true');
    expect(saveButton()).toBeDisabled();
    expect(screen.getByTestId('urgent-save-blocked')).toHaveTextContent('Can’t save yet: one thing to fix.');
    fireEvent.click(screen.getByRole('button', { name: 'Show what to fix' }));
    expect(num(MOVE)).toHaveFocus();
    // Fixed: the step folds again and Save is back.
    fireEvent.change(num(MOVE), { target: { value: '30' } });
    expect(within(step(STEP3)).queryByRole('spinbutton')).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  describe('Applies to: the High choice maps onto the per-step priorities', () => {
    test('"always" puts High in every step', async () => {
      setup();
      pick('High tickets', 'always');
      expect(screen.getByTestId('urgent-priorities-words')).toHaveTextContent('Every step acts on Urgent and High tickets.');
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ raisePriorities: [4, 3], clockPriorities: [4, 3] }));
    });

    test('"never" takes High out of every step', async () => {
      setup();
      pick('High tickets', 'never');
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ assignPriorities: [4] }));
    });

    test('"when assigning only" from "always" puts High back on assigning only', async () => {
      setup({ settings: { ...SETTINGS, raisePriorities: [4, 3], clockPriorities: [4, 3] } });
      expect(screen.getByRole('combobox', { name: 'High tickets' })).toHaveTextContent('always');
      pick('High tickets', 'when assigning only');
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ raisePriorities: [4], clockPriorities: [4] }));
    });

    test('lists saved some other way read "set per step", are kept as they are, and say so', () => {
      setup({ settings: { ...SETTINGS, assignPriorities: [4], clockPriorities: [4, 3] } });
      expect(screen.getByRole('combobox', { name: 'High tickets' })).toHaveTextContent('set per step');
      expect(screen.getByTestId('urgent-priorities-words')).toHaveTextContent('Set per step: Urgent tickets: every step. High tickets: if nobody touches it only.');
      expect(saveButton()).toBeDisabled();
    });

    test('review: "Adjust per step" keeps custom lists editable (opens by itself for them)', async () => {
      setup({ settings: { ...SETTINGS, assignPriorities: [4], clockPriorities: [4, 3] } });
      expect(screen.getByRole('button', { name: 'Adjust per step' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('checkbox', { name: 'If nobody touches it: applies to High' })).toBeChecked();
      fireEvent.click(screen.getByRole('checkbox', { name: 'When it becomes urgent: applies to High' }));
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ raisePriorities: [4, 3] }));
    });

    test('review: with a High choice the per-step matrix starts closed and opens on request', () => {
      setup();
      const toggle = screen.getByRole('button', { name: 'Adjust per step' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('urgent-priorities-per-step')).toBeNull();
      fireEvent.click(toggle);
      expect(screen.getByRole('checkbox', { name: 'When assigning: applies to High' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'When it becomes urgent: applies to High' })).not.toBeChecked();
    });
  });

  test('the − and + keep to the limits', () => {
    setup();
    const left = num(LEFT);
    fireEvent.click(screen.getByRole('button', { name: `${LEFT}: more` }));
    expect(left).toHaveValue(35);
    fireEvent.change(left, { target: { value: '238' } });
    fireEvent.click(screen.getByRole('button', { name: `${LEFT}: more` }));
    expect(left).toHaveValue(240);
    expect(screen.getByRole('button', { name: `${LEFT}: more` })).toBeDisabled();
    fireEvent.change(num(GRACE), { target: { value: '0' } });
    expect(screen.getByRole('button', { name: `${GRACE}: less` })).toBeDisabled();
  });

  test('the impact estimate: three big numbers, a short list, the sentence for screen readers, and a link to the Log', async () => {
    const { onOpenLog } = setup();
    const box = screen.getByTestId('urgent-preview');
    await waitFor(() => expect(screen.getByTestId('urgent-preview-sentence')).toHaveTextContent('With these settings, the last 30 days would have had 12 redirected, 3 moved, 5 team notices and 1 clock move (estimate).'));
    expect(screen.getByTestId('urgent-impact-big')).toHaveTextContent('redirected12moved3to coordinator0');
    const list = screen.getByTestId('urgent-impact-list');
    expect(list).toHaveTextContent('Team notices5');
    expect(list).toHaveTextContent('Owner-away notices0');
    expect(list).toHaveTextContent('Left for review0');
    expect(list).toHaveTextContent('Clock moves1');
    expect(box).toHaveTextContent('Replayed from past tickets (41 in scope).');
    expect(box).toHaveTextContent('Every action is written to the Log and can be undone.');
    fireEvent.click(within(box).getByRole('button', { name: 'Log' }));
    expect(onOpenLog).toHaveBeenCalled();
    expect(api.preview).toHaveBeenLastCalledWith(expect.objectContaining({ clockNotifyMinutes: 15, clockMoveMinutes: 30 }));
    fireEvent.change(num(TELL), { target: { value: '10' } });
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith(expect.objectContaining({ clockNotifyMinutes: 10 })));
  });

  test('Save sends only what changed', async () => {
    const { onSaved } = setup();
    fireEvent.change(num(TELL), { target: { value: '10' } });
    pick('If a person picked that owner by hand', 'move it anyway');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(api.updateSettings).toHaveBeenCalledWith({ raiseManualAction: 'move', clockNotifyMinutes: 10 });
    expect(await screen.findByText('Saved. 2 changes recorded below.')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ clockNotifyMinutes: 10 }));
  });

  test('Discard puts the draft back', () => {
    setup();
    fireEvent.change(num(TELL), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(num(TELL)).toHaveValue(15);
    expect(saveButton()).toBeDisabled();
  });

  test('QA 12-21: "move after" may be shorter than "notify after"; the plain words say the move comes first', async () => {
    setup();
    fireEvent.change(num(MOVE), { target: { value: '15' } });
    fireEvent.change(num(TELL), { target: { value: '30' } });
    expect(screen.queryByTestId('urgent-rule-problems')).not.toBeInTheDocument();
    expect(step(STEP3)).toHaveTextContent('If an Urgent ticket sits untouched 15 business minutes, it moves to someone at work; if it is still untouched 30 business minutes after it first became urgent, the people at work are told, once.');
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ clockNotifyMinutes: 30, clockMoveMinutes: 15 }));
  });

  test('problems are said in plain words and block Save', async () => {
    setup();
    fireEvent.change(num(MOVE), { target: { value: '0' } });
    const problems = () => screen.getByTestId('urgent-rule-problems');
    expect(problems()).toHaveTextContent('The minutes before the ticket moves need a whole number from 1 to 480.');
    expect(saveButton()).toBeDisabled();
    fireEvent.change(num(MOVE), { target: { value: '30' } });
    expect(screen.queryByTestId('urgent-rule-problems')).not.toBeInTheDocument();

    // Named people needs a person: the chooser opens and stays open until one is ticked.
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Named people' }));
    expect(problems()).toHaveTextContent('“Named people” needs at least one person.');
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Show what to fix' }));
    expect(screen.getByTestId('urgent-who-chooser')).toHaveFocus();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Maria Lee' }));
    expect(screen.queryByTestId('urgent-rule-problems')).not.toBeInTheDocument();
    expect(screen.getByTestId('urgent-who-summary')).toHaveTextContent('Maria Lee, by Teams and e-mail');
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ notifyAudience: 'named', notifyTechnicianIds: [3] }));
  });

  test('a step on with no priority (lists saved elsewhere) is a problem until it is switched off', () => {
    setup({ settings: { ...SETTINGS, raisePriorities: [] } });
    expect(screen.getByTestId('urgent-rule-problems')).toHaveTextContent('“When it becomes urgent” is on but applies to nothing: pick one of the High choices, or switch the step off.');
    // The matrix is open and cannot close while that holds.
    expect(screen.getByRole('button', { name: 'Adjust per step' })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: `${STEP2}: on or off` }));
    expect(screen.queryByTestId('urgent-rule-problems')).not.toBeInTheDocument();
  });

  test('the grace minutes go from 0 (strictly at work) to 480', async () => {
    setup();
    fireEvent.change(num(GRACE), { target: { value: '481' } });
    expect(screen.getByTestId('urgent-rule-problems')).toHaveTextContent('from 0 to 480');
    fireEvent.change(num(GRACE), { target: { value: '0' } });
    expect(screen.queryByTestId('urgent-rule-problems')).not.toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ assignGraceMinutes: 0 }));
  });

  test('"min of shift left" is 0 to 240', async () => {
    setup();
    fireEvent.change(num(LEFT), { target: { value: '241' } });
    expect(screen.getByTestId('urgent-rule-problems')).toHaveTextContent('“Minutes of their shift left” needs a whole number from 0 to 240.');
    fireEvent.change(num(LEFT), { target: { value: '45' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ assignMinShiftLeftMinutes: 45 }));
  });

  test('the estimate waits while there is a problem', async () => {
    setup();
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
    fireEvent.change(num(MOVE), { target: { value: '' } });
    expect(screen.getByTestId('urgent-preview-state')).toHaveTextContent(/Fix the points? below/);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.preview).toHaveBeenCalledTimes(1);
  });

  test('who is notified: Change opens the chooser; Teams shows as unavailable when the workspace has it off', () => {
    setup({ teamsEnabled: false });
    expect(screen.getByTestId('urgent-who-summary')).toHaveTextContent('Everyone at work, by e-mail');
    expect(screen.queryByRole('checkbox', { name: 'Teams' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('checkbox', { name: 'Teams' })).toBeDisabled();
    expect(screen.getByText('Teams is not available: it is switched off for this workspace.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'E-mail' })).toBeChecked();
  });

  test('named people show as faces and names', () => {
    setup({ settings: { ...SETTINGS, notifyAudience: 'named', notifyTechnicianIds: [1, 3, 4] } });
    expect(screen.getByTestId('urgent-who-summary')).toHaveTextContent('David Zapata, Maria Lee and Susan Xu, by Teams and e-mail');
  });

  test('step 1: the in-app selects; the on-call choice names who is on call, with a Schedule link', async () => {
    const onOpenOnCall = vi.fn();
    setup({ onOpenOnCall });
    fireEvent.click(screen.getByRole('combobox', { name: 'Person told when nobody is at work' }));
    // Inactive people are not offered.
    expect(screen.queryByRole('option', { name: /Gone Person/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Maria Lee' }));
    pick('If nobody is at work', 'give it to on-call and text them');
    expect(screen.getByText(/On call now:/)).toHaveTextContent('David Zapata');
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(onOpenOnCall).toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ nobodyMode: 'on_call', nobodyContactTechnicianId: 3 }));
    expect(api.updateCoordinators).not.toHaveBeenCalled();
  });

  describe('QA 12-21: the item-2 switches ("I\'m on it", owner viewing, after-hours page)', () => {
    test('absent from the settings (an older server): no switches, and nothing about them is sent', async () => {
      setup();
      expect(screen.queryByTestId('urgent-ack-enabled')).toBeNull();
      expect(screen.queryByTestId('urgent-owner-view-acks')).toBeNull();
      expect(screen.queryByTestId('urgent-after-hours-auto-page')).toBeNull();
      fireEvent.change(num(TELL), { target: { value: '10' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ clockNotifyMinutes: 10 }));
      await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith(expect.not.objectContaining({ ackEnabled: expect.anything() })));
    });

    test('present: three switches in their steps, drawn from the settings, that save', async () => {
      setup({ settings: { ...SETTINGS, ackEnabled: true, ownerViewAcks: false, afterHoursAutoPage: false } });
      const ack = within(screen.getByTestId('urgent-ack-enabled')).getByRole('switch');
      const view = within(screen.getByTestId('urgent-owner-view-acks')).getByRole('switch');
      const page = within(screen.getByTestId('urgent-after-hours-auto-page')).getByRole('switch');
      expect(step(STEP3)).toContainElement(ack);
      expect(step(STEP3)).toContainElement(view);
      expect(step(STEP1)).toContainElement(page);
      expect(ack).toHaveAccessibleName('Let the owner say “I’m on it”');
      expect(view).toHaveAccessibleName('Owner having it open counts (assignee only)');
      expect(page).toHaveAccessibleName('After hours, page on-call when the AI rates a ticket Urgent');
      expect(ack).toBeChecked();
      expect(view).not.toBeChecked();
      expect(page).not.toBeChecked();
      fireEvent.click(ack);
      fireEvent.click(view);
      fireEvent.click(page);
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ ackEnabled: false, ownerViewAcks: true, afterHoursAutoPage: true }));
    });
  });

  test('lists the changes: who, when, before → after', async () => {
    setup();
    const list = await screen.findByTestId('urgent-changes');
    expect(list).toHaveTextContent('Vahid Haeri');
    expect(list).toHaveTextContent('If nobody touches it: tell people after: 20 min → 15 min');
    expect(list).toHaveTextContent('Oct 9, 11:00 AM');
    expect(api.getChanges).toHaveBeenCalledWith(50);
  });

  test('group coordinators are listed under Edit list, linking to Groups', () => {
    setup({
      groupCoordinators: [
        { groupId: 3, groupName: 'Service Desk', groupActive: true, coordinator: { id: 3, name: 'Maria Lee', isActive: true }, backup: { id: 1, name: 'Andrew Fong', isActive: true } },
        { groupId: 4, groupName: 'Network', groupActive: true, coordinator: { id: 9, name: 'Gone Person', isActive: false }, backup: null },
      ],
    });
    expect(screen.queryByTestId('group-coordinators')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit list' }));
    const list = screen.getByTestId('group-coordinators');
    expect(list).toHaveTextContent('Service Desk — Maria Lee (backup Andrew Fong)');
    expect(list).toHaveTextContent('Network — Gone Person (inactive)');
    expect(within(list).getByRole('link', { name: 'Set them in Groups' })).toHaveAttribute('href', '/settings#groups');
  });
});

// QA 10-15 item 9: one to three workspace coordinators; QA 12-21: summarised in step 4, edited under "Edit list".
describe('Urgent response: workspace coordinators', () => {
  const CREW = [
    { id: 11, name: 'Priya Nair', isActive: true },
    { id: 12, name: 'Sam Okafor', isActive: true },
    { id: 13, name: 'Dana Whitfield', isActive: true },
    { id: 14, name: 'Lena Brooks', isActive: true },
    { id: 15, name: 'Old Hand', isActive: false },
  ];
  const crew = (props = {}) => setup({ technicians: CREW, techById: new Map(CREW.map((t) => [t.id, t])), ...props });
  const openList = () => fireEvent.click(screen.getByRole('button', { name: 'Edit list' }));
  const editor = () => screen.getByTestId('workspace-coordinators');
  const add = (name) => {
    fireEvent.click(within(editor()).getByRole('combobox', { name: 'Add a coordinator' }));
    fireEvent.click(screen.getByRole('option', { name }));
  };
  const listed = () => within(editor()).queryAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label').slice('Remove '.length));

  test('nothing saved yet: the old single coordinator is the first entry, and nothing is unsaved', () => {
    crew({ settings: { ...SETTINGS, coordinatorTechnicianId: 13 } });
    expect(screen.getByTestId('urgent-coordinator-summary')).toHaveTextContent('Dana');
    expect(screen.getByRole('combobox', { name: 'When a ticket reaches the coordinators' })).toHaveTextContent('first one working, in list order');
    openList();
    expect(listed()).toEqual(['Dana Whitfield']);
    expect(saveButton()).toBeDisabled();
  });

  test('add up to three in order, remove, reorder, pick "alert all", and Save sends the list', async () => {
    const { onSaved } = crew({ workspaceCoordinators: { technicianIds: [], mode: 'first_available', fromLegacy: false, saved: false } });
    openList();
    expect(within(editor()).getByText('Nobody yet: the ticket stays with its last owner.')).toBeInTheDocument();

    fireEvent.click(within(editor()).getByRole('combobox', { name: 'Add a coordinator' }));
    expect(screen.queryByRole('option', { name: /Old Hand/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Priya Nair' }));
    add('Sam Okafor');
    fireEvent.click(within(editor()).getByRole('combobox', { name: 'Add a coordinator' }));
    expect(screen.queryByRole('option', { name: 'Priya Nair' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Dana Whitfield' }));
    expect(listed()).toEqual(['Priya Nair', 'Sam Okafor', 'Dana Whitfield']);
    expect(within(editor()).queryByRole('combobox', { name: 'Add a coordinator' })).not.toBeInTheDocument();
    expect(within(editor()).getByText('Three is the most. Remove one to add someone else.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Sam Okafor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Dana Whitfield up' }));
    expect(listed()).toEqual(['Dana Whitfield', 'Priya Nair']);
    expect(within(screen.getByTestId('urgent-coordinator-summary')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['DWDana', 'PNPriya']);

    pick('When a ticket reaches the coordinators', 'alert all; first one working owns it');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateCoordinators).toHaveBeenCalledWith({ technicianIds: [13, 11], mode: 'all' }));
    expect(api.updateSettings).not.toHaveBeenCalled();
    expect(await screen.findByText('Saved. 1 change recorded below.')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledWith({}, { coordinators: { technicianIds: [13, 11], mode: 'all', updatedBy: null, updatedAt: null } });
    expect(saveButton()).toBeDisabled();
  });

  test('a rule change and a coordinator change go out with one Save; Discard puts the list back', async () => {
    crew({ workspaceCoordinators: { technicianIds: [11], mode: 'first_available' } });
    openList();
    fireEvent.change(num(TELL), { target: { value: '10' } });
    add('Lena Brooks');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(listed()).toEqual(['Priya Nair']);
    expect(saveButton()).toBeDisabled();

    fireEvent.change(num(TELL), { target: { value: '10' } });
    add('Lena Brooks');
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateCoordinators).toHaveBeenCalledWith({ technicianIds: [11, 14], mode: 'first_available' }));
    expect(api.updateSettings).toHaveBeenCalledWith({ clockNotifyMinutes: 10 });
    expect(await screen.findByText('Saved. 2 changes recorded below.')).toBeInTheDocument();
  });

  test('a refused save says why and keeps the draft', async () => {
    api.updateCoordinators = vi.fn(async () => { throw new Error('Coordinators: pick active technicians of this workspace'); });
    crew({ workspaceCoordinators: { technicianIds: [], mode: 'first_available' } });
    openList();
    add('Priya Nair');
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Coordinators not saved: Coordinators: pick active technicians of this workspace/)).toBeInTheDocument();
    expect(listed()).toEqual(['Priya Nair']);
  });

  test('an unsaved list says so right under it, with its own Save', async () => {
    crew({ workspaceCoordinators: { technicianIds: [], mode: 'first_available', saved: false } });
    openList();
    expect(screen.queryByTestId('coordinators-unsaved')).toBeNull();
    add('Priya Nair');
    expect(screen.getByTestId('coordinators-unsaved')).toHaveTextContent('Coordinators not saved yet.');
    fireEvent.click(within(screen.getByTestId('coordinators-unsaved')).getByRole('button', { name: 'Save now' }));
    await waitFor(() => expect(api.updateCoordinators).toHaveBeenCalledWith({ technicianIds: [11], mode: 'first_available' }));
    await waitFor(() => expect(screen.queryByTestId('coordinators-unsaved')).toBeNull());
  });

  test('a stored list says who saved it and when', () => {
    crew({ workspaceCoordinators: { technicianIds: [11, 12], mode: 'all', saved: true, updatedBy: 'rita@x.io', updatedAt: '2026-10-16T19:40:00Z' } });
    expect(screen.getByTestId('urgent-coordinator-summary')).toHaveTextContent(/Priya.*Sam/);
    expect(screen.getByTestId('coordinators-saved')).toHaveTextContent('Saved by rita@x.io on Oct 16, 12:40 PM.');
  });

  test('a refused rules change never keeps the coordinators from being stored', async () => {
    api.updateSettings = vi.fn(async () => { throw new Error('Who is told: pick active technicians of this workspace'); });
    crew({ workspaceCoordinators: { technicianIds: [11], mode: 'first_available' } });
    openList();
    fireEvent.change(num(TELL), { target: { value: '10' } });
    add('Lena Brooks');
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.updateCoordinators).toHaveBeenCalledWith({ technicianIds: [11, 14], mode: 'first_available' }));
    expect(await screen.findByText(/The coordinators were saved; the rules were not: Who is told/)).toBeInTheDocument();
    expect(screen.queryByTestId('coordinators-unsaved')).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  test('leaving the page with unsaved coordinators asks first', () => {
    crew({ workspaceCoordinators: { technicianIds: [], mode: 'first_available' } });
    const quiet = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    openList();
    add('Priya Nair');
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  test('a reload of the saved list shows it (the tab stays open)', () => {
    const props = { technicians: CREW, techById: new Map(CREW.map((t) => [t.id, t])), settings: SETTINGS, teamsEnabled: true, onCall: ON_CALL, timezone: 'America/Vancouver', previewDelayMs: 0, onSaved: vi.fn() };
    const { rerender } = render(<RulesTab {...props} workspaceCoordinators={{ technicianIds: [], mode: 'first_available' }} />);
    openList();
    expect(listed()).toEqual([]);
    rerender(<RulesTab {...props} workspaceCoordinators={{ technicianIds: [12], mode: 'first_available', saved: true }} />);
    expect(listed()).toEqual(['Sam Okafor']);
    expect(saveButton()).toBeDisabled();
  });

  test('the change history reads the list in words', async () => {
    api.getChanges = vi.fn(async () => ok([{
      id: 9, changedByName: 'Dana Whitfield', field: 'coordinators', before: { technicianIds: [], mode: 'first_available' }, after: { technicianIds: [11, 12], mode: 'all' }, createdAt: '2026-10-15T18:00:00Z',
    }]));
    crew();
    expect(await screen.findByTestId('urgent-changes')).toHaveTextContent('Coordinators: nobody → Priya Nair, Sam Okafor (all at once)');
  });
});
