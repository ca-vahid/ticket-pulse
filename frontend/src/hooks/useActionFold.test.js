import { describe, expect, test } from 'vitest';
import { FOLD_ORDER, FOLD_ORDER_CLOSED, chipsOnRowAt, computeFoldLevel, foldedAt, maxFoldLevel, neededWidth } from './useActionFold';

// Dec 2026 header fold: chips leave the row first, then Delete, Mark as noise,
// Macros and Mark as solution fold into More, in that order.
const M = {
  fixedWidth: 192,
  foldWidths: { delete: 80, noise: 120, macros: 90, solution: 130 },
  available: ['delete', 'noise', 'macros', 'solution'],
  chipsWidth: 300,
  pagerWidth: 0,
  gapA: 6,
  gapX: 12,
  gapEnd: 8,
};

describe('fold levels', () => {
  test('the order: chips, then Delete, Mark as noise, Macros, Turn into an article, Mark as solution', () => {
    expect(FOLD_ORDER).toEqual(['delete', 'noise', 'macros', 'article', 'solution']);
    expect(maxFoldLevel()).toBe(6);
    expect(chipsOnRowAt(0)).toBe(true);
    expect(chipsOnRowAt(1)).toBe(false);
    expect(foldedAt(1)).toEqual([]);
    expect(foldedAt(2)).toEqual(['delete']);
    expect(foldedAt(3)).toEqual(['delete', 'noise']);
    expect(foldedAt(6)).toEqual(['delete', 'noise', 'macros', 'article', 'solution']);
  });

  test('needed widths shrink level by level (no article on this ticket: that level costs nothing)', () => {
    const widths = [0, 1, 2, 3, 4, 5, 6].map((l) => neededWidth(l, M));
    expect(widths).toEqual([948, 636, 550, 424, 328, 328, 192]);
  });

  test('a button present but empty (no Knowledge rights) costs no room, not the fallback', () => {
    const withEmptyArticle = { ...M, available: [...M.available, 'article'], foldWidths: { ...M.foldWidths, article: 0 } };
    expect(neededWidth(1, withEmptyArticle)).toBe(636);
    const unmeasured = { ...M, available: [...M.available, 'article'] };
    expect(neededWidth(1, unmeasured)).toBe(636 + 110 + 6);
  });

  test('the pager always counts; the chips only on the row', () => {
    const withPager = { ...M, pagerWidth: 90 };
    expect(neededWidth(0, withPager)).toBe(948 + 8 + 90);
    expect(neededWidth(1, withPager)).toBe(636 + 12 + 90);
  });

  test('picks the roomiest level that fits', () => {
    expect(computeFoldLevel({ ...M, rowWidth: 1000 })).toBe(0);
    expect(computeFoldLevel({ ...M, rowWidth: 700 })).toBe(1);
    expect(computeFoldLevel({ ...M, rowWidth: 500 })).toBe(3);
    expect(computeFoldLevel({ ...M, rowWidth: 330 })).toBe(4);
    expect(computeFoldLevel({ ...M, rowWidth: 200 })).toBe(6);
    expect(computeFoldLevel({ ...M, rowWidth: 100 })).toBe(6);
  });

  test('an item missing on this ticket never costs room', () => {
    const noDelete = { ...M, available: ['noise', 'macros', 'solution'] };
    expect(neededWidth(1, noDelete)).toBe(636 - 86);
    expect(computeFoldLevel({ ...noDelete, rowWidth: 560 })).toBe(1);
  });

  test('a resolved or closed ticket: Close (beside Reopen) first, then noise, article and solution', () => {
    expect(FOLD_ORDER_CLOSED).toEqual(['close', 'noise', 'article', 'solution', 'delete', 'macros']);
    expect(maxFoldLevel(FOLD_ORDER_CLOSED)).toBe(7);
    expect(foldedAt(3, FOLD_ORDER_CLOSED)).toEqual(['close', 'noise']);
    // A closed ticket (no Close, no article here): those levels cost nothing.
    const closed = { ...M, order: FOLD_ORDER_CLOSED };
    expect(neededWidth(2, closed)).toBe(636);
    expect(neededWidth(3, closed)).toBe(636 - 126);
    expect(neededWidth(5, closed)).toBe(636 - 126 - 136);
    expect(computeFoldLevel({ ...closed, rowWidth: 500 })).toBe(5);
    // A resolved ticket: Close is there, and goes first.
    const resolved = { ...closed, available: ['close', ...M.available], foldWidths: { ...M.foldWidths, close: 60 } };
    expect(neededWidth(1, resolved)).toBe(636 + 66);
    expect(computeFoldLevel({ ...resolved, rowWidth: 650 })).toBe(2);
  });

  test('hysteresis: a level comes back only with 8 px to spare', () => {
    // At level 3, the row grows to exactly what level 2 needs: stay at 3.
    expect(computeFoldLevel({ ...M, rowWidth: 550 }, 3)).toBe(3);
    expect(computeFoldLevel({ ...M, rowWidth: 557 }, 3)).toBe(3);
    expect(computeFoldLevel({ ...M, rowWidth: 558 }, 3)).toBe(2);
    // Shrinking folds at once.
    expect(computeFoldLevel({ ...M, rowWidth: 549 }, 2)).toBe(3);
    // A 1 px wobble around the edge never flips it.
    expect(computeFoldLevel({ ...M, rowWidth: 551 }, 3)).toBe(3);
    expect(computeFoldLevel({ ...M, rowWidth: 550 }, 2)).toBe(2);
  });
});
