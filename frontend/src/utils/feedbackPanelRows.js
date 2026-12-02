/**
 * Rows for Analytics → Quality → First-Party Feedback.
 *
 * Every response in the range, not just the low ones: low scores (1–2) come
 * first so they get attention, then everything else newest first. Before
 * 4.4.37 a single low score hid every other response (1 Dec 2026: IT showed
 * one 1/5 while 46 other responses were in range).
 */
export function feedbackPanelRows(feedback) {
  const low = Array.isArray(feedback?.lowScoreTickets) ? feedback.lowScoreTickets : [];
  const recent = Array.isArray(feedback?.recentResponses) ? feedback.recentResponses : [];
  const seen = new Set();
  const out = [];
  for (const row of [...low, ...recent]) {
    if (!row) continue;
    const key = row.id ?? `${row.freshserviceTicketId}-${row.feedbackSubmittedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** "47 responses · 1 low (1–2) · showing the latest 100". */
export function feedbackPanelSummary(feedback, shown) {
  const total = Number(feedback?.responses) || 0;
  const low = Number(feedback?.lowScoreCount) || 0;
  const parts = [`${total} response${total === 1 ? '' : 's'}`];
  parts.push(low ? `${low} low (1–2)` : 'no low scores');
  if (shown < total) parts.push(`showing ${shown}`);
  return parts.join(' · ');
}
