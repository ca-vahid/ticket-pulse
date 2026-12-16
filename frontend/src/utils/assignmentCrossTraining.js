/**
 * Cross-training (QA 12-15 item 2): the editor's checks and words, shared by
 * the tab and its test. The server checks again (assignmentCrossTraining/rules.js).
 */
const whole = (v, lo, hi) => Number.isInteger(Number(v)) && v !== '' && Number(v) >= lo && Number(v) <= hi;

export const shortDate = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

/** The same checks as the server, as plain sentences. */
export function draftProblems(d) {
  const problems = [];
  if (!whole(d.oneInEvery, 1, 20)) problems.push('“1 in every …” must be a whole number from 1 to 20.');
  if (!whole(d.perWeek, 1, 25)) problems.push('The weekly limit must be a whole number from 1 to 25.');
  if (d.end.kind === 'closed' && !whole(d.end.count, 1, 500)) problems.push('The number of closed tickets must be from 1 to 500.');
  if (d.end.kind === 'date' && !d.end.date) problems.push('Pick the date learning ends.');
  if (d.mode !== 'off') {
    if (!d.categoryIds.length) problems.push('Pick at least one category before switching it on.');
    if (!d.learners.length) problems.push('Add at least one learner before switching it on.');
  }
  return problems;
}

/** "until they reach intermediate" / "until they have closed 10 while learning" / "until 31 Dec". */
export function endWords(end) {
  if (!end) return '';
  if (end.kind === 'closed') return `until they have closed ${end.count} while learning`;
  if (end.kind === 'date') return end.date ? `until ${shortDate(end.date)}` : 'until a date';
  return `until they reach ${end.level}`;
}
