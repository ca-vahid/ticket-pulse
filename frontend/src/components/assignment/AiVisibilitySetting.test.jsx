/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AiVisibilitySetting, { AI_VISIBILITY_OPTIONS } from './AiVisibilitySetting';

// QA 12-08 #5: a short radio list, one example line per level.

afterEach(() => cleanup());

describe('AiVisibilitySetting', () => {
  test('four levels, in order, each with an example line', () => {
    render(<AiVisibilitySetting value={1} onChange={() => {}} />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(AI_VISIBILITY_OPTIONS.map((o) => o.label)).toEqual(['Hidden', 'Top 3 suggestions', '+ the AI’s reasoning', '+ link to the full run']);
    for (const opt of AI_VISIBILITY_OPTIONS) expect(screen.getByText(opt.example)).toBeInTheDocument();
    expect(screen.getByTestId('ai-visibility-1')).toBeChecked();
  });

  test('picking a level reports its number', () => {
    const onChange = vi.fn();
    render(<AiVisibilitySetting value={1} onChange={onChange} />);
    fireEvent.click(screen.getByTestId('ai-visibility-3'));
    expect(onChange).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByTestId('ai-visibility-0'));
    expect(onChange).toHaveBeenCalledWith(0);
  });

  test('the Top 3 example shows names without scores (team-safe)', () => {
    expect(AI_VISIBILITY_OPTIONS[1].example).not.toMatch(/%|\d\.\d/);
  });
});
