/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  STASH_MAX_AGE_MS, _setPictureBackend, forgetPastedPictures, highestPasteNumber, markerNames, markersToThumbs, memoryBackend,
  missingPictures, pastedInBody, picturesSignature, restorePastedPictures, stashPastedPictures, sweepPastedPictures,
} from './pastedPictures';

// QA 12-14 #1: pasted pictures are inline only; a picture taken out of the text is not sent.
// Review round 1: the draft's pictures live in IndexedDB (here an in-memory stand-in), capped and swept.

const file = (name, body = 'x', type = 'image/png', lastModified = 1000) => new File([body], name, { type, lastModified });
const readText = (f) => new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsText(f); });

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

  test('pictures the text names that are not held', () => {
    expect(missingPictures([file('pasted-image-1.png')], '<i>[Image: pasted-image-1.png]</i> <i>[Image: pasted-image-2.png]</i>')).toEqual(['pasted-image-2.png']);
    expect(missingPictures([], 'no pictures')).toEqual([]);
  });

  test('the next paste number follows the highest one kept or named', () => {
    expect(highestPasteNumber([file('pasted-image-2.png'), file('pasted-image-7.jpg'), file('notes.png')])).toBe(7);
    expect(highestPasteNumber(['pasted-image-9.png', 'other.png'])).toBe(9);
    expect(highestPasteNumber([])).toBe(0);
  });

  test('a signature changes with the names, the sizes and an edit', () => {
    const a = picturesSignature([file('pasted-image-1.png', 'ab', 'image/png', 5)]);
    expect(picturesSignature([file('pasted-image-1.png', 'ab', 'image/png', 5)])).toBe(a);
    expect(picturesSignature([file('pasted-image-1.png', 'abc', 'image/png', 5)])).not.toBe(a);
    expect(picturesSignature([file('pasted-image-1.png', 'ab', 'image/png', 6)])).not.toBe(a);
  });
});

describe('a restored draft shows its pictures again', () => {
  test('known markers become the (focusable) preview; unknown ones stay as text', () => {
    const html = '<p>One <i>[Image: pasted-image-1.png]</i> two <i>[Image:&nbsp;pasted-image-2.png]</i></p>';
    const out = markersToThumbs(html, (name) => (name === 'pasted-image-1.png' ? 'blob:one' : null));
    expect(out).toContain('<img class="tp-editor-thumb" data-tp-img="pasted-image-1.png" alt="[Image: pasted-image-1.png]" title="pasted-image-1.png" tabindex="0" src="blob:one">');
    expect(out).toContain('<i>[Image:&nbsp;pasted-image-2.png]</i>');
  });

  test('names and URLs are escaped; no resolver leaves the html alone', () => {
    const out = markersToThumbs('<i>[Image: a"b.png]</i>', () => 'blob:x"y');
    expect(out).toContain('data-tp-img="a&quot;b.png"');
    expect(out).toContain('src="blob:x&quot;y"');
    expect(markersToThumbs('<i>[Image: a.png]</i>', null)).toBe('<i>[Image: a.png]</i>');
  });
});

describe('the draft keeps its pictures in IndexedDB', () => {
  let db;
  beforeEach(() => { db = memoryBackend(); _setPictureBackend(db); });
  afterEach(() => _setPictureBackend(undefined));

  test('kept and restored as files of the same name, type and bytes', async () => {
    expect(await stashPastedPictures(77, [file('pasted-image-1.png', 'PNGDATA')])).toBe(true);
    const [back] = await restorePastedPictures(77);
    expect(back.name).toBe('pasted-image-1.png');
    expect(back.type).toBe('image/png');
    expect(await readText(back)).toBe('PNGDATA');
    expect(await restorePastedPictures(78)).toEqual([]);
  });

  test('stashing again replaces the set; an unchanged picture is not written again', async () => {
    const one = file('pasted-image-1.png', 'one');
    await stashPastedPictures(77, [one, file('pasted-image-2.png', 'two')], { now: 10 });
    const written = db.records.get('77::pasted-image-1.png');
    await stashPastedPictures(77, [one], { now: 20 });
    expect([...db.records.keys()]).toEqual(['77::pasted-image-1.png']);
    expect(db.records.get('77::pasted-image-1.png')).toBe(written);
    // An annotated picture (same name, new bytes) is written again.
    await stashPastedPictures(77, [file('pasted-image-1.png', 'annotated', 'image/png', 2000)], { now: 30 });
    expect(db.records.get('77::pasted-image-1.png').createdAt).toBe(30);
  });

  test('all tickets together stay under the cap: the oldest go first', async () => {
    await stashPastedPictures(1, [file('pasted-image-1.png', 'a'.repeat(40))], { now: 1, cap: 100 });
    await stashPastedPictures(2, [file('pasted-image-1.png', 'b'.repeat(40))], { now: 2, cap: 100 });
    await stashPastedPictures(3, [file('pasted-image-1.png', 'c'.repeat(40))], { now: 3, cap: 100 });
    expect([...db.records.keys()].sort()).toEqual(['2::pasted-image-1.png', '3::pasted-image-1.png']);
  });

  test('storage full: that picture is left out, the others are kept, nothing throws', async () => {
    db = memoryBackend({ quotaBytes: 50 });
    _setPictureBackend(db);
    const ok = await stashPastedPictures(5, [file('pasted-image-1.png', 'a'.repeat(30)), file('pasted-image-2.png', 'b'.repeat(30))]);
    expect(ok).toBe(false);
    expect((await restorePastedPictures(5)).map((f) => f.name)).toEqual(['pasted-image-1.png']);
  });

  test('a store that fails outright costs nothing but the pictures', async () => {
    _setPictureBackend({ getAll: async () => { throw new Error('IndexedDB blocked'); }, put: async () => {}, delete: async () => {} });
    expect(await stashPastedPictures(5, [file('pasted-image-1.png')])).toBe(false);
    expect(await restorePastedPictures(5)).toEqual([]);
    await expect(forgetPastedPictures(5)).resolves.toBeUndefined();
    _setPictureBackend(null);
    expect(await stashPastedPictures(5, [file('pasted-image-1.png')])).toBe(false);
  });

  test('forget clears one ticket only', async () => {
    await stashPastedPictures(7, [file('pasted-image-1.png')]);
    await stashPastedPictures(8, [file('pasted-image-1.png')]);
    await forgetPastedPictures(7);
    expect([...db.records.keys()]).toEqual(['8::pasted-image-1.png']);
  });

  test('the sweep removes pictures past 14 days and those whose text draft is gone', async () => {
    const now = 100 * 24 * 3600 * 1000;
    await stashPastedPictures(1, [file('pasted-image-1.png')], { now: now - STASH_MAX_AGE_MS - 1 });
    await stashPastedPictures(2, [file('pasted-image-1.png')], { now: now - 1000 });
    await stashPastedPictures(3, [file('pasted-image-1.png')], { now: now - 1000 });
    const removed = await sweepPastedPictures({ now, hasDraft: (id) => id !== '3' });
    expect(removed).toBe(2);
    expect([...db.records.keys()]).toEqual(['2::pasted-image-1.png']);
  });
});
