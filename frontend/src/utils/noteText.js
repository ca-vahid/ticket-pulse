/**
 * Plain-text notes as people read them (23 Sep 2026).
 *
 * Approval notes were stored with HTML entities left in the plain text —
 * "storage -&nbsp; instead of ordering …" — and every place that shows the
 * text (the ticket's approval card, the Approvals page) printed them as-is.
 * Decode the entities once with the shared decoder (Dec 2026), turn
 * non-breaking spaces into spaces, and tidy the whitespace without losing line
 * breaks. The one exception to "once": a double-escaped no-break space
 * ("&amp;nbsp;") is still read as a space, as before — nobody means it literally.
 */
import { decodeEntities } from './decodeEntities';

export function cleanNoteText(value) {
  if (value === null || value === undefined) return '';
  return decodeEntities(String(value))
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export default cleanNoteText;
