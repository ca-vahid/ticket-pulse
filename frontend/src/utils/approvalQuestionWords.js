/**
 * QA 12-01 add-on: the words and links for "an approver asked you a
 * question" — the ticket banner and the Approvals page list share them.
 */

/** "Sam Lee asked you a question about this approval" */
export function askedYouLine(askedByName) {
  return `${String(askedByName || '').trim() || 'An approver'} asked you a question about this approval`;
}

/** Where "Answer" goes: the ticket's Approvals tab, at that question. */
export function answerLink(item) {
  const qs = new URLSearchParams({ tab: 'approvals' });
  if (item?.questionId !== null && item?.questionId !== undefined) qs.set('question', String(item.questionId));
  return `/tickets/${item?.ticketId}?${qs.toString()}`;
}
