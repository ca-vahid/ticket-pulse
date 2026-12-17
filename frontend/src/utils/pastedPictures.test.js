/** @vitest-environment jsdom */
import { beforeEach, describe, expect, test } from 'vitest';
import {
  STASH_MAX_CHARS, forgetPastedPictures, highestPasteNumber, markerNames, markersToThumbs, pastedInBody,
  restorePastedPictures, stashKey, stashPastedPictures,
} from './pastedPictures';

// QA 12-14 #1: pasted pictures are inline only; a picture taken out of the text is not sent.

const file = (name, body = 'x', type = 'image/png') => new File([body], name, { type });

describe('which pasted pictures are still in the message', () => {
  test('markers in html or text, with &nbsp; and any case', () => {
    expect([...markerNames('<i>[Image:&nbsp;Pasted-Image-1.png]</i>', 'and [Image: pasted-image-3.jpg]')])
      .toEqual(['pasted-image-1.png', 'pasted-image-3.jpg']);
  });

  test('only the files whose marker is there', () => {
    const files = [file('pasted-image-1.png'), file('pasted-image-2.png')];
    expect(pastedInBody(files, '<p>Look <i>[Image: pasted-image-2.png]</i></p>', '').map((f) => f.name)).toEqual(['pasted-image-2.png']);
    expect(pastedInBody(files, '<p>All gone</p>', 'All gone')).toEqual([]);
    expect(pastedInBody(null, 'x', 'x')).toEqual([]);
  });

  test('the next paste number follows the highest one kept', () => {
    expect(highestPasteNumber([file('pasted-image-2.png'), file('pasted-image-7.jpg'), file('notes.png')])).toBe(7);
    expect(highestPasteNumber([])).toBe(0);
  });
});

describe('a restored draft shows its pictures again', () => {
  test('known markers become the preview; unknown ones stay as text', () => {
    const html = '<p>One <i>[Image: pasted-image-1.png]</i> two <i>[Image:&nbsp;pasted-image-2.png]</i></p>';
    const out = markersToThumbs(html, (name) => (name === 'pasted-image-1.png' ? 'blob:one' : null));
    expect(out).toContain('<img class="tp-editor-thumb" data-tp-img="pasted-image-1.png" alt="[Image: pasted-image-1.png]" title="pasted-image-1.png" src="blob:one">');
    expect(out).toContain('<i>[Image:&nbsp;pasted-image-2.png]</i>');
  });

  test('names and URLs are escaped; no resolver leaves the html alone', () => {
    const out = markersToThumbs('<i>[Image: a"b.png]</i>', () => 'blob:x"y');
    expect(out).toContain('data-tp-img="a&quot;b.png"');
    expect(out).toContain('src="blob:x&quot;y"');
    expect(markersToThumbs('<i>[Image: a.png]</i>', null)).toBe('<i>[Image: a.png]</i>');
  });
});

describe('the draft stash keeps the pictures', () => {
  beforeEach(() => localStorage.clear());

  test('kept and restored as files of the same name, type and bytes', async () => {
    await stashPastedPictures(77, [file('pasted-image-1.png', 'PNGDATA')]);
    expect(localStorage.getItem(stashKey(77))).toContain('pasted-image-1.png');
    const [back] = restorePastedPictures(77);
    expect(back.name).toBe('pasted-image-1.png');
    expect(back.type).toBe('image/png');
    const text = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsText(back); });
    expect(text).toBe('PNGDATA');
  });

  test('nothing to keep clears the stash; forget clears it too', async () => {
    await stashPastedPictures(78, [file('pasted-image-1.png')]);
    await stashPastedPictures(78, []);
    expect(localStorage.getItem(stashKey(78))).toBeNull();
    await stashPastedPictures(78, [file('pasted-image-1.png')]);
    forgetPastedPictures(78);
    expect(restorePastedPictures(78)).toEqual([]);
  });

  test('pictures past the size limit are left out, not the whole stash', async () => {
    const big = file('pasted-image-1.png', 'a'.repeat(Math.ceil(STASH_MAX_CHARS)));
    await stashPastedPictures(79, [big, file('pasted-image-2.png', 'small')]);
    expect(restorePastedPictures(79).map((f) => f.name)).toEqual(['pasted-image-2.png']);
  });

  test('a corrupt stash restores nothing', () => {
    localStorage.setItem(stashKey(80), '{not json');
    expect(restorePastedPictures(80)).toEqual([]);
  });
});
