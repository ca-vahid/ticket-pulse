/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CrossTrainingTab from './CrossTrainingTab';
import { draftProblems, endWords } from '../../utils/assignmentCrossTraining';
import { assignmentRuleLines } from './assignmentRuleLines';

// QA 12-15 item 2: Assignment Review → Cross-training. Invented people.
const { getSpy, saveSpy } = vi.hoisted(() => ({ getSpy: vi.fn(), saveSpy: vi.fn() }));
vi.mock('../../services/api', () => ({
  assignmentCrossTrainingAPI: { get: (...a) => getSpy(...a), saveSettings: (...a) => saveSpy(...a) },
  assignmentSharesAPI: { get: vi.fn(), preview: vi.fn(), saveSettings: vi.fn() },
}));

const RULE = {
  id: 'r1', name: '', mode: 'shadow', categoryIds: [10], learners: [{ techId: 11, since: '2026-12-01T08:00:00Z' }],
  maxLevel: 'basic', oneInEvery: 3, expertsStepBack: false, perWeek: 3, end: { kind: 'level', level: 'intermediate', count: 10, date: null },
  updatedAt: '2026-12-01T08:00:00Z', updatedBy: 'Dana Fox',
};
const DATA = {
  settings: { rules: [RULE], updatedAt: '2026-12-01T08:00:00Z', history: [] },
  people: [{ id: 11, name: 'Nora Vance' }, { id: 12, name: 'Ravi Holt' }, { id: 20, name: 'Omar Quill' }],
  categories: [{ id: 10, name: 'Vendor Invoices', subcategories: [] }, { id: 11, name: 'Disputes', subcategories: [] }],
  canManage: true,
  days: 14,
  tally: { total: 3, eligible: 2, trained: 1, kept: 0, notTurn: 1, noLearner: 0, notRoutine: 1, noLevel: 0, priority: 0, yielded: 0, trainingHeld: 0 },
  runs: [
    {
      runId: 3, ticketId: 501, ref: 'TP-88', subject: 'Invoice 4410', at: '2026-12-15T17:00:00Z', mode: 'shadow', outcome: 'trained', ruleId: 'r1',
      requiredLevel: 'basic', requiredLevelReason: 'A standard vendor invoice.', pick: { techId: 11, name: 'Nora Vance' },
      from: { techId: 20, name: 'Omar Quill', source: 'share' }, holder: { techId: 20, name: 'Omar Quill' },
      sentence: 'Shadow: would go to Nora Vance. Cross-training: Nora Vance is learning Vendor Invoices.',
    },
    {
      runId: 2, ticketId: 502, ref: 'TP-89', subject: 'Disputed charge', at: '2026-12-15T16:00:00Z', mode: 'shadow', outcome: 'not_routine', ruleId: 'r1',
      requiredLevel: 'advanced', pick: null, from: { techId: 20, name: 'Omar Quill', source: 'ai' }, holder: { techId: 20, name: 'Omar Quill' },
      sentence: 'Needs advanced: more than a learner takes on (basic only), so it stays with someone experienced.',
    },
  ],
  progress: {
    weeks: ['2026-12-07', '2026-12-14'],
    rules: [{
      id: 'r1', label: 'Vendor Invoices', mode: 'shadow', end: RULE.end,
      learners: [{
        techId: 11, name: 'Nora Vance', active: true, since: '2026-12-01T08:00:00Z', closedWhileLearning: 1, picks: { live: 0, shadow: 1 }, finished: false,
        categories: [{
          categoryId: 10, name: 'Vendor Invoices', received: 2, closed: 1, finished: null,
          skill: { level: 'basic', auto: true, inSubcategory: false, changedAt: '2026-12-09T20:00:00Z' },
          weekly: [{ week: '2026-12-07', received: 1, closed: 1 }, { week: '2026-12-14', received: 1, closed: 0 }],
        }],
      }],
    }],
  },
};

const mount = () => render(<MemoryRouter><CrossTrainingTab workspaceTimezone="America/Vancouver" /></MemoryRouter>);

beforeEach(() => {
  getSpy.mockResolvedValue({ data: DATA });
  saveSpy.mockImplementation(async (body) => ({
    data: { ruleId: 'r1', settings: { ...DATA.settings, rules: [{ ...RULE, ...body.rule, learners: body.rule.learners.map((l) => ({ techId: l.techId, since: '2026-12-15T18:00:00Z' })) }] } },
  }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('CrossTrainingTab', () => {
  test('the report: who would get each ticket and why, next to who really did', async () => {
    mount();
    expect(await screen.findByTestId('cross-training-tab')).toBeInTheDocument();
    const table = screen.getByTestId('ct-runs');
    // Every ticket by default, the not-routine ones included (QA reads those).
    expect(screen.getByLabelText('Only tickets for a learner')).not.toBeChecked();
    expect(within(table).getByText('TP-88')).toBeInTheDocument();
    expect(within(table).getByText('Needs more than routine')).toBeInTheDocument();
    expect(within(table).getByText('Nora Vance')).toBeInTheDocument();
    expect(within(table).getByText('the share rule')).toBeInTheDocument();
    expect(within(table).getAllByTestId('ct-sentence')[0]).toHaveTextContent('Nora Vance is learning Vendor Invoices');
    fireEvent.click(screen.getByLabelText('Only tickets for a learner'));
    expect(within(screen.getByTestId('ct-runs')).queryByText('TP-89')).toBeNull();
    expect(screen.getByTestId('ct-tally')).toHaveTextContent('Would go to a learner');
  });

  test('progress: received / closed per week, the skill now, learning or finished', async () => {
    mount();
    const row = await screen.findByTestId('ct-learner-r1-11');
    expect(row).toHaveTextContent('Nora Vance');
    expect(row).toHaveTextContent('basic');
    expect(row).toHaveTextContent('(learned)');
    expect(row).toHaveTextContent('Learning');
    expect(within(row).getByLabelText('Week of 7 Dec: 1 received, 1 closed')).toBeInTheDocument();
  });

  test('progress: a caption under the week headers says what the week cells count', async () => {
    mount();
    await screen.findByTestId('ct-learner-r1-11');
    expect(screen.getByText('received / closed', { selector: 'td' })).toBeInTheDocument();
  });

  test('the editor: add a learner with no skill, every routine ticket, Live — saved as a rule, not JSON', async () => {
    mount();
    await screen.findByTestId('ct-editor');
    fireEvent.change(screen.getByLabelText('Add learner'), { target: { value: '12' } });
    expect(within(screen.getByTestId('ct-learners')).getByText('Ravi Holt')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Every routine ticket while a learner is free (experts step back)'));
    fireEvent.click(screen.getByLabelText('Live'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveSpy).toHaveBeenCalled());
    const body = saveSpy.mock.calls[0][0];
    expect(body).toMatchObject({
      expectedUpdatedAt: '2026-12-01T08:00:00Z',
      rule: { id: 'r1', mode: 'live', expertsStepBack: true, learners: [{ techId: 11 }, { techId: 12 }], categoryIds: [10] },
    });
    expect(body.rule.__for).toBeUndefined();
    expect(await screen.findByText('Saved. It applies to the next ticket.')).toBeInTheDocument();
  });

  test('the skills learner switched off: a "reach a level" end is warned about', async () => {
    getSpy.mockResolvedValue({ data: { ...DATA, skillsLearnerOn: false } });
    mount();
    expect(await screen.findByTestId('ct-skills-learner-off')).toHaveTextContent('Choose a number of closed tickets or a date instead');
    fireEvent.click(screen.getByLabelText('They have closed a number of tickets'));
    expect(screen.queryByTestId('ct-skills-learner-off')).toBeNull();
  });

  test('a non-admin sees the rule but cannot change it', async () => {
    getSpy.mockResolvedValue({ data: { ...DATA, canManage: false } });
    mount();
    await screen.findByTestId('ct-editor');
    expect(screen.getByText('Only an admin can change these.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByLabelText('Add learner')).toBeNull();
  });

  test('the checks and the words', () => {
    const base = { mode: 'live', categoryIds: [], learners: [], oneInEvery: 3, perWeek: 3, end: { kind: 'date', date: null } };
    expect(draftProblems(base)).toEqual([
      'Pick the date learning ends.',
      'Pick at least one category before switching it on.',
      'Add at least one learner before switching it on.',
    ]);
    expect(endWords({ kind: 'level', level: 'intermediate' })).toBe('until they reach intermediate');
    expect(endWords({ kind: 'closed', count: 10 })).toBe('until they have closed 10 while learning');
  });

  test('the run detail shows the cross-training sentence', () => {
    const lines = assignmentRuleLines({ recommendation: { crossTraining: { mode: 'shadow', sentence: 'Shadow: would go to Nora Vance.' } } });
    expect(lines).toEqual([expect.objectContaining({ key: 'cross_training', label: 'Cross-training', note: 'Shadow: nothing was changed.' })]);
  });
});
