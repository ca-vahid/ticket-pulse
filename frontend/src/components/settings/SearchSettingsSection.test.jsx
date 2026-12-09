/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock('../../services/api', () => ({ searchAPI: api }));

const { default: SearchSettingsSection } = await import('./SearchSettingsSection');

const settings = (over = {}) => ({
  areas: { conversations: true, similar: true, knowledge: false, pages: true, requesters: true, agents: true, tasks: true, departments: true, ...(over.areas || {}) },
  defaultHistory: over.defaultHistory || 'recent',
});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  api.getSettings.mockResolvedValue({ data: settings() });
  api.updateSettings.mockImplementation((body) => Promise.resolve({ data: body }));
});

describe('SearchSettingsSection', () => {
  test('loads and shows current switches', async () => {
    render(<SearchSettingsSection />);
    const knowledge = await screen.findByRole('switch', { name: /Knowledge/ });
    await waitFor(() => expect(knowledge).toHaveAttribute('aria-checked', 'false'));
    expect(screen.getByRole('switch', { name: /In conversations/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Published articles (shown to people who can open them)')).toBeInTheDocument();
    expect(screen.getByLabelText('Results page starts on')).toHaveValue('recent');
  });

  test('Tickets has no switch', async () => {
    render(<SearchSettingsSection />);
    await screen.findByRole('switch', { name: /Knowledge/ });
    expect(screen.queryByRole('switch', { name: /^Tickets/ })).toBeNull();
    expect(screen.getAllByRole('switch')).toHaveLength(8);
  });

  test('toggling saves and rolls back on error', async () => {
    render(<SearchSettingsSection />);
    const knowledge = await screen.findByRole('switch', { name: /Knowledge/ });
    await waitFor(() => expect(knowledge).not.toBeDisabled());
    fireEvent.click(knowledge);
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ areas: expect.objectContaining({ knowledge: true }) })));
    await waitFor(() => expect(knowledge).toHaveAttribute('aria-checked', 'true'));
    expect(await screen.findByText('Saved')).toBeInTheDocument();

    api.updateSettings.mockRejectedValueOnce(new Error('nope'));
    fireEvent.click(knowledge);
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
    await waitFor(() => expect(knowledge).toHaveAttribute('aria-checked', 'true'));
  });

  test('history select saves', async () => {
    render(<SearchSettingsSection />);
    const select = await screen.findByLabelText('Results page starts on');
    fireEvent.change(select, { target: { value: 'all' } });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultHistory: 'all' })));
  });
});
