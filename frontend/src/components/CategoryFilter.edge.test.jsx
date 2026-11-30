/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import CategoryFilter from './CategoryFilter';
import CanonicalCategoryFilter from './CanonicalCategoryFilter';

// QA 11-27 #1: on the monthly Dashboard the toolbar wraps and the Categories
// button lands at the start of a line; its list hung from the right edge and
// ran off the left of the page. It now opens from whichever side fits.

const rectAt = (left, right) => () => ({ left, right, top: 200, bottom: 236, width: right - left, height: 36, x: left, y: 200 });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('category filters stay on screen', () => {
  test('Canonical: a button near the left edge opens the panel to the right', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rectAt(128, 290));
    render(<CanonicalCategoryFilter categoryTree={[{ id: 1, name: 'Hardware', subcategories: [] }]} selectedCategoryIds={[]} selectedSubcategoryIds={[]} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /categories/i }));
    expect(screen.getByTestId('canonical-category-panel')).toHaveAttribute('data-side', 'left');
  });

  test('Canonical: a button at the end of the toolbar keeps the panel right-aligned', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rectAt(900, 1010));
    render(<CanonicalCategoryFilter categoryTree={[{ id: 1, name: 'Hardware', subcategories: [] }]} selectedCategoryIds={[]} selectedSubcategoryIds={[]} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /categories/i }));
    expect(screen.getByTestId('canonical-category-panel')).toHaveAttribute('data-side', 'right');
  });

  test('Category list: same rule', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rectAt(40, 160));
    render(<CategoryFilter categories={['Hardware', 'Software']} selected={[]} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /category/i }));
    const panel = screen.getByTestId('category-filter-panel');
    expect(panel).toHaveAttribute('data-side', 'left');
    expect(panel.style.left).toBe('0px');
  });
});
