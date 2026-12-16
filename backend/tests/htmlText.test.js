/**
 * The shared HTML → text converter and entity decoder (Dec 2026): ticket text
 * showed codes like "&quot;" because each helper decoded only some entities.
 * Invented text only.
 */
import { decodeEntities, hasEntities, htmlToPlainText, htmlToDescriptionText, ENTITY_RE } from '../src/utils/htmlText.js';
import { decodeBasicEntities, plainTextToHtml, escapeHtml } from '../src/utils/htmlContent.js';
import { htmlToCardMarkdown } from '../src/services/teamsCards.js';
import { textExcerpt } from '../src/services/approvalEmailTemplate.js';
import { textToHtml, htmlToText } from '../src/utils/forwardedMailParser.js';
import { descriptionAlreadyContains } from '../src/utils/descriptionRevisions.js';

const NBSP = String.fromCharCode(160);

describe('decodeEntities', () => {
  test('named entities common in mail', () => {
    expect(decodeEntities('Optional claim &quot;acct&quot; &amp; &#39;sub&#39;')).toBe('Optional claim "acct" & \'sub\'');
    expect(decodeEntities('a &lt;b&gt; c &apos;d&apos;')).toBe("a <b> c 'd'");
    expect(decodeEntities('&ldquo;Hi&rdquo; &lsquo;x&rsquo; &ndash; &mdash; &hellip; &bull; &middot;')).toBe('“Hi” ‘x’ – — … • ·');
    expect(decodeEntities('&copy; &reg; &trade; &euro; &pound;')).toBe('© ® ™ € £');
    expect(decodeEntities('caf&eacute; &Eacute;cole &agrave; gar&ccedil;on &egrave; &uuml;')).toBe('café École à garçon è ü');
  });

  test('numeric and hex references, Windows-1252 numbers, emoji', () => {
    expect(decodeEntities('it&#39;s &#x27;ok&#x27; &#X41;')).toBe("it's 'ok' A");
    expect(decodeEntities('don&#146;t &#150; &#133;')).toBe('don’t – …');
    expect(decodeEntities('smile &#128522; &#x1F600;')).toBe('smile 😊 😀');
  });

  test('decodes exactly once: a double-escaped code becomes the single code, never the character', () => {
    expect(decodeEntities('&amp;quot;')).toBe('&quot;');
    expect(decodeEntities('&amp;amp;')).toBe('&amp;');
    expect(decodeEntities('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;');
    expect(decodeEntities(decodeEntities('&amp;quot;'))).toBe('"');
  });

  test('no-break space becomes a space, by name or number', () => {
    expect(decodeEntities('a&nbsp;b&#160;c&#xA0;d')).toBe('a b c d');
  });

  test('unknown names, invalid numbers and bare ampersands are left as written', () => {
    expect(decodeEntities('&zzz; &#0; &#xD800; &#99999999; Tom & Jerry &amp')).toBe('&zzz; &#0; &#xD800; &#99999999; Tom & Jerry &amp');
    expect(decodeEntities('AT&T R&D')).toBe('AT&T R&D');
  });

  test('empty, null and non-strings', () => {
    expect(decodeEntities('')).toBe('');
    expect(decodeEntities(null)).toBeNull();
    expect(decodeEntities(undefined)).toBeUndefined();
    expect(decodeEntities(42)).toBe('42');
  });

  test('hasEntities / ENTITY_RE', () => {
    expect(hasEntities('say &quot;hi&quot;')).toBe(true);
    expect(hasEntities('Tom & Jerry')).toBe(false);
    expect(hasEntities(null)).toBe(false);
    expect(ENTITY_RE.test('&#39;')).toBe(true);
  });

  test('htmlContent.decodeBasicEntities is the shared decoder', () => {
    expect(decodeBasicEntities('TEst&nbsp; &ldquo;x&rdquo; &amp;quot;')).toBe('TEst  “x” &quot;');
    expect(decodeBasicEntities(null)).toBeNull();
  });
});

describe('htmlToPlainText', () => {
  test('blocks become lines, tags go, entities decode once after the tags', () => {
    const html = '<html><head><style>p{}</style></head><body><p>Optional ID token claim &quot;acct&quot;</p><div>A &amp; B</div><p>C<br>\nD</p></body></html>';
    expect(htmlToPlainText(html)).toBe('Optional ID token claim "acct"\n\nA & B\n\nC\nD');
  });

  test('an escaped tag in the mail stays visible text and is not stripped', () => {
    expect(htmlToPlainText('<p>Type &lt;script&gt;alert(1)&lt;/script&gt; here</p>')).toBe('Type <script>alert(1)</script> here');
  });

  test('double-escaped stays one level', () => {
    expect(htmlToPlainText('<p>&amp;quot;x&amp;quot;</p>')).toBe('&quot;x&quot;');
  });

  test('nbsp and empty input', () => {
    expect(htmlToPlainText(`<p>a&nbsp;&nbsp;b${NBSP}c</p>`)).toBe('a b c');
    expect(htmlToPlainText('')).toBe('');
    expect(htmlToPlainText(null)).toBe('');
  });

  test('forwardedMailParser.htmlToText is the shared converter', () => {
    expect(htmlToText('<div>it&rsquo;s</div>')).toBe('\nit’s\n');
    expect(htmlToPlainText('<div>it&rsquo;s</div>', { trim: false })).toBe('\nit’s\n');
  });
});

describe('htmlToDescriptionText (stored description_text / body_text)', () => {
  test('keeps the ticket flavour: inline tags become spaces, closers newlines', () => {
    expect(htmlToDescriptionText('<p>Hello <b>there</b></p><p>Claim &quot;acct&quot; &#39;x&#39;</p>')).toBe('Hello there \n Claim "acct" \'x\'');
  });

  test('a <br> with text after it is a line break; style/script dropped', () => {
    expect(htmlToDescriptionText('<style>.a{}</style>one<br>two<script>x()</script>')).toBe('one\ntwo');
  });

  test('decodes once and never turns an escaped tag into a real one', () => {
    expect(htmlToDescriptionText('<p>&amp;lt;b&amp;gt;</p>')).toBe('&lt;b&gt;');
    expect(htmlToDescriptionText('<p>&lt;b&gt;bold?&lt;/b&gt;</p>')).toBe('<b>bold?</b>');
  });

  test('empty input', () => {
    expect(htmlToDescriptionText('')).toBe('');
    expect(htmlToDescriptionText(null)).toBe('');
  });
});

describe('descriptionAlreadyContains vs older rows (review of #813)', () => {
  test('an older description still holding &quot; codes already contains the decoded resubmission', () => {
    expect(descriptionAlreadyContains('Optional claim &quot;acct&quot; is &#39;on&#39;', 'claim "acct" is \'on\'')).toBe(true);
    expect(descriptionAlreadyContains('Optional claim "acct"', 'claim &quot;acct&quot;')).toBe(true);
    expect(descriptionAlreadyContains('Optional claim &quot;acct&quot;', 'something else')).toBe(false);
    expect(descriptionAlreadyContains(null, '')).toBe(true);
  });
});

describe('plain text back into HTML is escaped exactly once, after decoding', () => {
  test('textToHtml decodes the text first, so &quot; is not stored as &amp;quot;', () => {
    expect(textToHtml('Claim &quot;acct&quot;')).toBe('<p>Claim &quot;acct&quot;</p>');
    expect(textToHtml('Claim &quot;acct&quot;')).not.toContain('&amp;quot;');
  });

  test('decoded <script> text is escaped when put in HTML (no XSS)', () => {
    expect(textToHtml('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(plainTextToHtml(decodeEntities('&lt;img src=x onerror=alert(1)&gt;'))).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(escapeHtml(htmlToPlainText('<p>&lt;script&gt;</p>'))).toBe('&lt;script&gt;');
  });

  test('approval e-mail excerpt reads quotes as characters', () => {
    expect(textExcerpt('<p>Claim &quot;acct&quot; &mdash; it&#39;s set</p>')).toEqual({ text: 'Claim "acct" — it\'s set', truncated: false });
  });

  test('Teams card markdown decodes every entity once', () => {
    expect(htmlToCardMarkdown('<p>Claim &quot;acct&quot; &amp;quot; &hellip;</p>')).toBe('Claim "acct" &quot; …');
  });
});
