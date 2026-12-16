import { describe, expect, test } from 'vitest';
import { decodeEntities } from './decodeEntities';
import { cleanNoteText } from './noteText';
import { snippetText } from '../components/search/highlight';

// Dec 2026: stored plain text showed codes like "&quot;". The display-side
// decoder is pure (no DOM) and decodes exactly once. Invented text only.
describe('decodeEntities', () => {
  test('named, numeric and hex entities', () => {
    expect(decodeEntities('Claim &quot;acct&quot; &amp; &#39;sub&#39; &#x27;x&#x27;')).toBe('Claim "acct" & \'sub\' \'x\'');
    expect(decodeEntities('&ldquo;Hi&rdquo; &ndash; caf&eacute; &hellip; &copy;')).toBe('“Hi” – café … ©');
    expect(decodeEntities('don&#146;t &#128522;')).toBe('don’t 😊');
  });

  test('decodes once: "&amp;quot;" reads "&quot;"', () => {
    expect(decodeEntities('&amp;quot;')).toBe('&quot;');
    expect(decodeEntities('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
  });

  test('nbsp becomes a space; unknown codes and bare ampersands stay', () => {
    expect(decodeEntities('a&nbsp;b&#160;c')).toBe('a b c');
    expect(decodeEntities('AT&T &zzz; &#0;')).toBe('AT&T &zzz; &#0;');
  });

  test('empty and null', () => {
    expect(decodeEntities('')).toBe('');
    expect(decodeEntities(null)).toBeNull();
    expect(decodeEntities(undefined)).toBeUndefined();
  });

  test('a decoded tag is only text', () => {
    expect(decodeEntities('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<script>alert(1)</script>');
  });
});

describe('cleanNoteText', () => {
  test('decodes every entity once', () => {
    expect(cleanNoteText('Order the &ldquo;standard&rdquo; dock &mdash; it&#39;s fine')).toBe('Order the “standard” dock — it\'s fine');
    expect(cleanNoteText('Literal &amp;quot; stays')).toBe('Literal &quot; stays');
  });

  test('a double-escaped no-break space is still a space (as before)', () => {
    expect(cleanNoteText('a &amp;nbsp; b')).toBe('a b');
  });
});

describe('search snippets', () => {
  test('a snippet with codes reads as characters and keeps its marks', () => {
    const out = snippetText('Claim &quot;[[acct]]&quot;');
    const text = out.map((node) => (typeof node === 'string' ? node : node.props.children)).join('');
    expect(text).toBe('Claim "acct"');
  });
});
