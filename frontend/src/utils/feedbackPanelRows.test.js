import { describe, it, expect } from 'vitest';
import { feedbackPanelRows, feedbackPanelSummary } from './feedbackPanelRows';

const r = (id, score, at) => ({ id, feedbackScore: score, feedbackSubmittedAt: at });

describe('feedbackPanelRows', () => {
  it('keeps every response when one low score exists, low ones first', () => {
    const low = r(3, 1, '2026-11-23');
    const rows = feedbackPanelRows({
      lowScoreTickets: [low],
      recentResponses: [r(1, 5, '2026-12-01'), r(2, 5, '2026-11-30'), low],
    });
    expect(rows.map((x) => x.id)).toEqual([3, 1, 2]);
  });

  it('shows recent responses when there are no low scores', () => {
    expect(feedbackPanelRows({ lowScoreTickets: [], recentResponses: [r(1, 5), r(2, 4)] }).map((x) => x.id)).toEqual([1, 2]);
  });

  it('copes with a missing payload', () => {
    expect(feedbackPanelRows(undefined)).toEqual([]);
  });
});

describe('feedbackPanelSummary', () => {
  it('states the total, the low count and when the list is cut', () => {
    expect(feedbackPanelSummary({ responses: 47, lowScoreCount: 1 }, 47)).toBe('47 responses · 1 low (1–2)');
    expect(feedbackPanelSummary({ responses: 150, lowScoreCount: 0 }, 100)).toBe('150 responses · no low scores · showing 100');
    expect(feedbackPanelSummary({ responses: 1, lowScoreCount: 0 }, 1)).toBe('1 response · no low scores');
  });
});
