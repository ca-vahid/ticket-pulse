/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AssignmentConfigWarnings, { configWarnings } from './AssignmentConfigWarnings';

// QA 12-03 #2: Facilities turned on Auto-Assign + Auto-Categorize, but the
// pipeline was off, Shadow was on and nobody had a competency.
const FACILITIES = { isEnabled: false, autoAssign: true, autoCategorizeEnabled: true, autoCloseNoise: false, dryRunMode: true };
const COVERED = { activeTechnicians: 5, withCompetencies: 3 };
const keys = (list) => list.map((w) => w.key);

describe('configWarnings', () => {
  test('pipeline off with Auto-Assign and Auto-Categorize on: the exact line', () => {
    const [first] = configWarnings({ ...FACILITIES, dryRunMode: false }, COVERED);
    expect(first.key).toBe('pipeline_off');
    expect(first.text).toBe('The AI is off for this workspace. Auto-Assign and Auto-Categorize do nothing until Enable Assignment Pipeline is on.');
    expect(first.action).toBe('turn_on');
  });

  test('pipeline off names only the switches that are on, singular verb for one', () => {
    const [w] = configWarnings({ isEnabled: false, autoAssign: false, autoCategorizeEnabled: true, dryRunMode: false }, COVERED);
    expect(w.text).toBe('The AI is off for this workspace. Auto-Categorize does nothing until Enable Assignment Pipeline is on.');
  });

  test('pipeline off with no sub-switch on: no pipeline line', () => {
    expect(keys(configWarnings({ isEnabled: false, dryRunMode: false }, COVERED))).toEqual([]);
  });

  test('pipeline on: no pipeline line', () => {
    expect(keys(configWarnings({ ...FACILITIES, isEnabled: true, dryRunMode: false }, COVERED))).toEqual([]);
  });

  test('"The AI is off" reads the SAVED config, not unsaved edits', () => {
    const saved = { ...FACILITIES, dryRunMode: false };
    // Pipeline switched on in the form only: still off on the server — the line
    // stays (without its button), and the unsaved hint joins it.
    const list = configWarnings({ ...saved, isEnabled: true }, COVERED, { saved });
    expect(keys(list)).toEqual(['pipeline_off', 'unsaved_enable']);
    expect(list[0].action).toBeNull();
    expect(list[1].text).toBe('The pipeline is switched on but not saved. Use Save Configuration at the bottom to keep it.');
    // Auto-Assign turned on in the form only (saved: nothing on): no line yet.
    const quiet = { isEnabled: false, dryRunMode: false };
    expect(keys(configWarnings({ ...quiet, autoAssign: true }, COVERED, { saved: quiet }))).toEqual([]);
  });

  test('Shadow on, Auto-Categorize off: the plain Shadow line', () => {
    const list = configWarnings({ isEnabled: true, dryRunMode: true }, COVERED);
    expect(keys(list)).toEqual(['shadow']);
    expect(list[0].text).toBe('Shadow: the AI suggests but never assigns. Turn Shadow off to let it assign.');
  });

  test('Shadow with the pipeline off speaks of "once on"', () => {
    const list = configWarnings({ isEnabled: false, dryRunMode: true }, COVERED);
    expect(list.find((w) => w.key === 'shadow').text).toBe('Shadow: once on, the AI suggests but never assigns. Turn Shadow off to let it assign.');
  });

  test('Shadow on, Auto-Categorize on: says it fills in categories', () => {
    const [w] = configWarnings({ isEnabled: true, dryRunMode: true, autoCategorizeEnabled: true }, COVERED);
    expect(w.text).toBe('Shadow: the AI suggests but never assigns, and fills in categories. Turn Shadow off to let it assign.');
  });

  test('active technicians but none with a competency: the competencies line', () => {
    const list = configWarnings({ isEnabled: true, dryRunMode: false }, { activeTechnicians: 5, withCompetencies: 0 });
    expect(keys(list)).toEqual(['no_competencies']);
  });

  test('no competency line when someone has one, nobody is active, or the count is unknown', () => {
    expect(configWarnings({ isEnabled: true }, COVERED)).toEqual([]);
    expect(configWarnings({ isEnabled: true }, { activeTechnicians: 0, withCompetencies: 0 })).toEqual([]);
    expect(configWarnings({ isEnabled: true }, null)).toEqual([]);
  });

  test('Facilities today: all three, pipeline first', () => {
    expect(keys(configWarnings(FACILITIES, { activeTechnicians: 5, withCompetencies: 0 }))).toEqual(['pipeline_off', 'shadow', 'no_competencies']);
  });
});

describe('<AssignmentConfigWarnings>', () => {
  afterEach(cleanup);

  test('"Turn it on" calls back; the competencies link points at the Competencies tab', () => {
    const onTurnOn = vi.fn();
    render(
      <MemoryRouter>
        <AssignmentConfigWarnings config={FACILITIES} saved={FACILITIES} coverage={{ activeTechnicians: 5, withCompetencies: 0 }} onTurnOn={onTurnOn} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turn it on' }));
    expect(onTurnOn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Add them in Competencies.' })).toHaveAttribute('href', '/assignments/competencies');
    expect(screen.getByText(/No one in this workspace has competencies yet/)).toBeInTheDocument();
  });

  test('after "Turn it on" (unsaved): no button, a save reminder', () => {
    render(
      <MemoryRouter>
        <AssignmentConfigWarnings config={{ ...FACILITIES, isEnabled: true }} saved={FACILITIES} coverage={COVERED} onTurnOn={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: 'Turn it on' })).not.toBeInTheDocument();
    expect(screen.getByText(/switched on but not saved/)).toBeInTheDocument();
  });

  test('renders nothing when all is well', () => {
    const { container } = render(
      <MemoryRouter>
        <AssignmentConfigWarnings config={{ isEnabled: true, autoAssign: true, dryRunMode: false }} coverage={COVERED} />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
