/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CategorySystemControl, { CATEGORY_SYSTEM_ENV, CATEGORY_SYSTEM_HELP } from './CategorySystemControl';
import { workspaceAPI } from '../../services/api';

// QA 12-01 #1: the Categories tab says which category system the workspace
// runs, and lets a workspace admin switch it (Legacy asks first).

vi.mock('../../services/api', () => ({
  workspaceAPI: { setCategorySystem: vi.fn(() => Promise.resolve({ success: true })) },
}));

const renderControl = (categorySystem, onChanged = vi.fn()) => {
  render(<CategorySystemControl categorySystem={categorySystem} workspaceId={7} onChanged={onChanged} />);
  return onChanged;
};

describe('CategorySystemControl', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test('shows both choices, the current one checked, and the one line of help', () => {
    renderControl({ mode: 'modern', source: 'setting', canChange: true });
    expect(screen.getByRole('radiogroup', { name: 'Category system' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Multi-level (recommended)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Legacy' })).not.toBeChecked();
    expect(screen.getByText(CATEGORY_SYSTEM_HELP)).toBeInTheDocument();
    expect(CATEGORY_SYSTEM_HELP).toBe('Multi-level turns on category analytics, subcategory reporting and reclassification for this workspace.');
  });

  test('switching to Legacy asks first; Cancel leaves it alone', async () => {
    const onChanged = renderControl({ mode: 'modern', source: 'default', canChange: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Legacy' }));
    expect(screen.getByRole('alertdialog', { name: 'Switch to Legacy?' })).toBeInTheDocument();
    expect(workspaceAPI.setCategorySystem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Multi-level (recommended)' })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'Legacy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Legacy' }));
    await waitFor(() => expect(workspaceAPI.setCategorySystem).toHaveBeenCalledWith(7, 'legacy'));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Legacy' })).toBeChecked());
    expect(onChanged).toHaveBeenCalledWith('legacy');
  });

  test('switching back to Multi-level saves straight away', async () => {
    renderControl({ mode: 'legacy', source: 'setting', canChange: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Multi-level (recommended)' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(workspaceAPI.setCategorySystem).toHaveBeenCalledWith(7, 'modern'));
  });

  test('set by the server: read-only, and it says so', () => {
    renderControl({ mode: 'modern', source: 'env', canChange: true });
    expect(screen.getByText(CATEGORY_SYSTEM_ENV)).toBeInTheDocument();
    expect(CATEGORY_SYSTEM_ENV).toBe('Fixed for this workspace. Ask an admin to change it.');
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();
  });

  test('not an admin: read-only', () => {
    renderControl({ mode: 'legacy', source: 'setting', canChange: false });
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();
    expect(screen.getByText('Only workspace admins can change this.')).toBeInTheDocument();
  });

  test('a failed save says why and keeps the old choice', async () => {
    workspaceAPI.setCategorySystem.mockRejectedValueOnce({ response: { data: { message: 'Workspace admins only' } } });
    renderControl({ mode: 'legacy', source: 'setting', canChange: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Multi-level (recommended)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Workspace admins only');
    expect(screen.getByRole('radio', { name: 'Legacy' })).toBeChecked();
  });

  test('a 409 category_system_locked turns it read-only with the server line', async () => {
    workspaceAPI.setCategorySystem.mockRejectedValueOnce(Object.assign(new Error('Locked'), { status: 409, code: 'category_system_locked' }));
    renderControl({ mode: 'legacy', source: 'setting', canChange: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Multi-level (recommended)' }));
    expect(await screen.findByText(CATEGORY_SYSTEM_ENV)).toBeInTheDocument();
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Legacy' })).toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('an older backend without categorySystem shows nothing', () => {
    const { container } = render(<CategorySystemControl categorySystem={null} workspaceId={7} />);
    expect(container).toBeEmptyDOMElement();
  });
});
