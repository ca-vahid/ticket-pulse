/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TeamForwardsSection from './TeamForwardsSection';
import { parseMemberEmails } from '../../utils/handOver';

// DS hand-over relay (Dec 2026): a hand-over row lists its members' own
// addresses. Invented names and example.com addresses only.
const getTeamForwards = vi.fn();
const saveTeamForwards = vi.fn();
vi.mock('../../services/api', () => ({
  settingsAPI: { getTeamForwards: (...a) => getTeamForwards(...a), saveTeamForwards: (...a) => saveTeamForwards(...a) },
}));

afterEach(() => { cleanup(); getTeamForwards.mockReset(); saveTeamForwards.mockReset(); });

const HANDOVER_ROW = {
  id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', enabled: true,
  handoverEnabled: true, showInAssignee: true, notifyRequester: true, memberEmails: ['rafael.example@example.com'],
};
const PLAIN_ROW = { id: 4, label: 'Facilities', email: 'facilities@example.com', enabled: true, handoverEnabled: false, memberEmails: [] };

describe('Team forwards: team members\' addresses', () => {
  test('shown only on hand-over rows, with the helper text, prefilled one per line', async () => {
    getTeamForwards.mockResolvedValue({ data: [HANDOVER_ROW, PLAIN_ROW] });
    render(<TeamForwardsSection />);
    const box = await screen.findByLabelText('Team members’ e-mail addresses');
    expect(box).toHaveValue('rafael.example@example.com');
    expect(screen.getAllByLabelText('Team members’ e-mail addresses')).toHaveLength(1);
    expect(box).toHaveAccessibleDescription(/Replies from these people on a handed-over ticket count as the team’s, and they don’t get the requester notice\./);
  });

  test('typed with new lines and commas, saved as a list on the row', async () => {
    getTeamForwards.mockResolvedValue({ data: [HANDOVER_ROW] });
    saveTeamForwards.mockImplementation(async (rows) => ({ data: rows.map((r) => ({ ...r, memberEmails: r.memberEmails.map((m) => m.toLowerCase()) })) }));
    render(<TeamForwardsSection />);
    const box = await screen.findByLabelText('Team members’ e-mail addresses');
    fireEvent.change(box, { target: { value: 'rafael.example@example.com\nDana.Example@example.com, lee.example@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveTeamForwards).toHaveBeenCalled());
    expect(saveTeamForwards.mock.calls[0][0][0]).toMatchObject({
      id: 3, handoverEnabled: true, memberEmails: ['rafael.example@example.com', 'Dana.Example@example.com', 'lee.example@example.com'],
    });
    await waitFor(() => expect(box).toHaveValue('rafael.example@example.com\ndana.example@example.com\nlee.example@example.com'));
  });

  test('turning hand-over on shows the field', async () => {
    getTeamForwards.mockResolvedValue({ data: [PLAIN_ROW] });
    render(<TeamForwardsSection />);
    await screen.findByDisplayValue('Facilities');
    expect(screen.queryByLabelText('Team members’ e-mail addresses')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Hand over/ }));
    expect(screen.getByLabelText('Team members’ e-mail addresses')).toBeInTheDocument();
  });

  test('parseMemberEmails splits on new lines, commas, semicolons and spaces, without repeats', () => {
    expect(parseMemberEmails(' a@example.com,\nb@example.com; c@example.com a@example.com ')).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
    expect(parseMemberEmails('')).toEqual([]);
    expect(parseMemberEmails(undefined)).toEqual([]);
  });
});
