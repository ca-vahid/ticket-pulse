/**
 * 4.4.81: values documented as plain text go out as plain text when the stored
 * value really is markup — plainTextOut (utils/htmlText.js), the webhook
 * payload's event.extra, and Teams card text. Text that only mentions a tag is
 * left alone (review of #815): with an HTML companion the value must be the
 * same markup; without one it must pass the strict trigger. Invented text only.
 */
import {
  looksLikeStoredMarkup, plainTextOut, sameMarkup, storedTextIsMarkup,
} from '../src/utils/htmlText.js';
import { webhookPayloadFromContext, plainTextExtra } from '../src/services/ticketLifecycleNotificationService.js';
import { textToCardMarkdown } from '../src/services/teamsCards.js';

const NOTE_HTML = '<p>Hello <b>team</b></p><ul><li>one</li></ul>';
const NOTE_TEXT = 'Hello team\n\none'; // htmlToPlainText's format: block and list items on their own lines

// Stored text that mentions tags but is text (the review table + API Dev's cases).
const LITERAL = [
  'use <b> for bold',
  'Please use <b> for bold\nThanks',
  'List<Option>',
  '<Button onClick>',
  'Error 5 < 10 > 3 <u>',
  'Call Pat <pat@example.com> about <b>',
  'Page <title> missing',
  'My signature shows <br> tags',
  'Fetch failed: <title>Error</title>',
  'a < b',
  'use <hostname> here',
  // Re-review: only FORMATTING tags count towards "two or more".
  'Set List<Option> and Optional<Time>',
  '<Input> and <Select> components',
  '<code>x</code> and <kbd>y</kbd>',
];

describe('the strict trigger (no HTML companion)', () => {
  test.each(LITERAL)('text, not markup: %j', (value) => {
    expect(looksLikeStoredMarkup(value)).toBe(false);
    expect(plainTextOut(value)).toBe(value);
  });

  test('markup: starts with a formatting tag, has a closing block tag, or two or more known tags', () => {
    expect(looksLikeStoredMarkup(NOTE_HTML)).toBe(true); // the production shape: <p><b><ul><li>
    expect(looksLikeStoredMarkup('  <div>Printer jammed')).toBe(true);
    expect(looksLikeStoredMarkup('Printer jammed</p>')).toBe(true);
    expect(looksLikeStoredMarkup('Line one<br>line <b>two</b>')).toBe(true);
    expect(looksLikeStoredMarkup('cell</td>')).toBe(true);
  });

  test('accepted: two formatting tags in a sentence still read as markup (rare)', () => {
    expect(plainTextOut('Hi <b>Bob</b>, see <i>this</i>')).toBe('Hi Bob, see this');
    expect(looksLikeStoredMarkup('Use <p> and </p> tags')).toBe(true);
  });
});

describe('the HTML companion', () => {
  test('equal, or the same plain text, is the same markup', () => {
    expect(sameMarkup(NOTE_HTML, NOTE_HTML)).toBe(true);
    expect(sameMarkup(` ${NOTE_HTML}\n`, NOTE_HTML)).toBe(true);
    expect(sameMarkup('Hello <b>team</b> one', NOTE_HTML)).toBe(true);
  });

  test('text whose HTML says the brackets are text is not', () => {
    expect(sameMarkup('use <b> for bold', '<p>use &lt;b&gt; for bold</p>')).toBe(false);
    expect(plainTextOut('use <b> for bold', '<p>use &lt;b&gt; for bold</p>')).toBe('use <b> for bold');
  });

  test('a companion that disagrees wins over the strict trigger', () => {
    expect(storedTextIsMarkup('<p>Literal markup example</p>', '<p>&lt;p&gt;Literal markup example&lt;/p&gt;</p>')).toBe(false);
  });

  test('companion == stored converts even a single tag', () => {
    expect(plainTextOut('see <b>this</b>', 'see <b>this</b>')).toBe('see this');
  });
});

describe('plainTextOut', () => {
  test('stored markup goes out as htmlToPlainText of it', () => {
    expect(plainTextOut(NOTE_HTML)).toBe(NOTE_TEXT);
    expect(plainTextOut(NOTE_HTML, NOTE_HTML)).toBe(NOTE_TEXT);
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

  test('extra.bodyText that is markup goes out as plain text; the event itself is not changed', () => {
    const extra = { entryId: 3, author: 'Pat Example', bodyText: NOTE_HTML };
    const payload = webhookPayloadFromContext(ctx(extra));
    expect(payload.extra.bodyText).toBe(NOTE_TEXT);
    expect(payload.extra.entryId).toBe(3);
    expect(extra.bodyText).toBe(NOTE_HTML);
  });

  test('a freshly written note marks its text as plain: a typed "<div>x</div>" stays as typed', () => {
    // The shape ticketService emits for ticket.note_added / public_reply_added.
    const extra = { entryId: 4, isPrivate: true, bodyText: '<div>x</div>', bodyTextIsPlain: true };
    const payload = webhookPayloadFromContext(ctx(extra));
    expect(payload.extra.bodyText).toBe('<div>x</div>');
    expect(payload.extra).toBe(extra);
    // Without the mark, the same value reads as stored markup.
    expect(plainTextExtra({ bodyText: '<div>x</div>' }).bodyText).toBe('x');
  });

  test('extra.bodyHtml is the companion when present', () => {
    expect(plainTextExtra({ bodyText: 'see <b>this</b>', bodyHtml: 'see <b>this</b>' }).bodyText).toBe('see this');
    expect(plainTextExtra({ bodyText: 'use <b> for bold', bodyHtml: '<p>use &lt;b&gt; for bold</p>' }).bodyText).toBe('use <b> for bold');
  });

  test.each(LITERAL)('literal text is untouched: %j', (value) => {
    const extra = { bodyText: value };
    expect(webhookPayloadFromContext(ctx(extra)).extra).toBe(extra);
  });

  test('non-text fields and other keys are untouched', () => {
    expect(plainTextExtra(null)).toBeNull();
    expect(plainTextExtra({ descriptionText: '<div>Printer jammed</div>', subject: '<b>kept</b>' }))
      .toEqual({ descriptionText: 'Printer jammed', subject: '<b>kept</b>' });
  });
});

describe('Teams card text', () => {
  test('stored markup reads as markdown, never as tags', () => {
    const md = textToCardMarkdown(NOTE_HTML);
    expect(md).not.toMatch(/<\/?(p|b|ul|li)>/);
    expect(md).toContain('**team**');
    expect(md).toContain('- one');
  });

  test('a converted link becomes a markdown link', () => {
    expect(textToCardMarkdown('<p>See <a href="https://example.com/kb">the guide</a></p>')).toBe('See [the guide](https://example.com/kb)');
  });

  test.each(LITERAL)('literal text keeps its old treatment: %j', (value) => {
    expect(textToCardMarkdown(value)).not.toBe('');
    expect(textToCardMarkdown(value)).toContain('<');
  });

  test('plain text keeps paragraphs as before', () => {
    expect(textToCardMarkdown('a < b\nnext')).toBe('a < b\n\nnext');
  });
});
