/**
 * 4.4.81: values documented as plain text go out as plain text, even when the
 * stored value holds real HTML tags — plainTextOut (utils/htmlText.js), the
 * webhook payload's event.extra, and Teams card text. Invented text only.
 */
import { plainTextOut } from '../src/utils/htmlText.js';
import { webhookPayloadFromContext, plainTextExtra } from '../src/services/ticketLifecycleNotificationService.js';
import { textToCardMarkdown } from '../src/services/teamsCards.js';

const NOTE_HTML = '<p>Hello <b>team</b></p><ul><li>one</li></ul>';
const NOTE_TEXT = 'Hello team\n\none'; // htmlToPlainText's format: block and list items on their own lines

describe('plainTextOut', () => {
  test('a stored value with real HTML tags goes out as htmlToPlainText of it', () => {
    expect(plainTextOut(NOTE_HTML)).toBe(NOTE_TEXT);
  });

  test('plain text goes out exactly as stored', () => {
    expect(plainTextOut('a < b')).toBe('a < b');
    expect(plainTextOut('use <hostname> here')).toBe('use <hostname> here');
    expect(plainTextOut('Line one\nline two')).toBe('Line one\nline two');
  });

  test('the [Image: …] marker is kept, bare or inside HTML', () => {
    expect(plainTextOut('See [Image: x.png] above')).toBe('See [Image: x.png] above');
    expect(plainTextOut('<p>See below</p><p><em>[Image: x.png]</em></p>')).toBe('See below\n\n[Image: x.png]');
  });

  test('null and undefined come back as they are', () => {
    expect(plainTextOut(null)).toBeNull();
    expect(plainTextOut(undefined)).toBeUndefined();
  });
});

describe('webhook payload extra', () => {
  const ctx = (extra) => ({
    ticket: { id: 7, nativeNumber: 12, subject: 'Desk phone', status: 'Open' },
    event: { type: 'ticket.note_added', extra },
  });

  test('extra.bodyText with HTML tags goes out as plain text; the event itself is not changed', () => {
    const extra = { entryId: 3, author: 'Pat Example', bodyText: NOTE_HTML };
    const payload = webhookPayloadFromContext(ctx(extra));
    expect(payload.extra.bodyText).toBe(NOTE_TEXT);
    expect(payload.extra.entryId).toBe(3);
    expect(extra.bodyText).toBe(NOTE_HTML);
  });

  test('plain values, markers and non-text fields are untouched', () => {
    const extra = { bodyText: 'a < b [Image: x.png]', changes: { status: { from: 'Open', to: 'Pending' } } };
    expect(webhookPayloadFromContext(ctx(extra)).extra).toBe(extra);
    expect(plainTextExtra(null)).toBeNull();
    expect(plainTextExtra({ descriptionText: '<div>Printer jammed</div>', subject: '<b>kept</b>' }))
      .toEqual({ descriptionText: 'Printer jammed', subject: '<b>kept</b>' });
  });
});

describe('Teams card text', () => {
  test('stored text with HTML tags reads as markdown, never as tags', () => {
    const md = textToCardMarkdown(NOTE_HTML);
    expect(md).not.toMatch(/<\/?(p|b|ul|li)>/);
    expect(md).toContain('**team**');
    expect(md).toContain('- one');
  });

  test('plain text keeps its old treatment', () => {
    expect(textToCardMarkdown('a < b\nnext')).toBe('a < b\n\nnext');
  });
});
