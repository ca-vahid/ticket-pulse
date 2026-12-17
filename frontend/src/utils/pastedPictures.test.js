/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  STASH_MAX_AGE_MS, _setPictureBackend, forgetPastedPictures, indexedDbBackend, highestPasteNumber, markerNames, markersToThumbs, memoryBackend,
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
  beforeEach(() => { db = memoryBackend(); _setPictureBackend(db); sessionStorage.setItem('tp_draft_session', 's1'); });
  afterEach(() => _setPictureBackend(undefined));

  // Review round 2: two tabs on one ticket each keep their own pictures.
  test('another tab pasting "pasted-image-1" never overwrites this tab\'s', async () => {
    await stashPastedPictures(9, [file('pasted-image-1.png', 'tab A')], { now: 1 });
    sessionStorage.setItem('tp_draft_session', 's2');
    await stashPastedPictures(9, [file('pasted-image-1.png', 'tab B')], { now: 2 });
    await stashPastedPictures(9, [], { now: 3 }); // tab B clears its own only
    sessionStorage.setItem('tp_draft_session', 's1');
    const [mine] = await restorePastedPictures(9);
    expect(await readText(mine)).toBe('tab A');
    expect([...db.records.keys()]).toEqual(['9::s1::pasted-image-1.png']);
  });

  test('a draft written in a tab now closed: its pictures come back in a new tab', async () => {
    sessionStorage.setItem('tp_draft_session', 'old');
    await stashPastedPictures(9, [file('pasted-image-1.png', 'from the closed tab')], { now: 5 });
    sessionStorage.setItem('tp_draft_session', 'new');
    const [back] = await restorePastedPictures(9);
    expect(await readText(back)).toBe('from the closed tab');
  });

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
    const written = db.records.get('77::s1::pasted-image-1.png');
    await stashPastedPictures(77, [one], { now: 20 });
    expect([...db.records.keys()]).toEqual(['77::s1::pasted-image-1.png']);
    expect(db.records.get('77::s1::pasted-image-1.png')).toBe(written);
    // An annotated picture (same name, new bytes) is written again.
    await stashPastedPictures(77, [file('pasted-image-1.png', 'annotated', 'image/png', 2000)], { now: 30 });
    expect(db.records.get('77::s1::pasted-image-1.png').createdAt).toBe(30);
  });

  test('all tickets together stay under the cap: the oldest go first', async () => {
    await stashPastedPictures(1, [file('pasted-image-1.png', 'a'.repeat(40))], { now: 1, cap: 100 });
    await stashPastedPictures(2, [file('pasted-image-1.png', 'b'.repeat(40))], { now: 2, cap: 100 });
    await stashPastedPictures(3, [file('pasted-image-1.png', 'c'.repeat(40))], { now: 3, cap: 100 });
    expect([...db.records.keys()].sort()).toEqual(['2::s1::pasted-image-1.png', '3::s1::pasted-image-1.png']);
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
    expect([...db.records.keys()]).toEqual(['8::s1::pasted-image-1.png']);
  });

  test('the sweep removes pictures past 14 days and those whose text draft is gone', async () => {
    const now = 100 * 24 * 3600 * 1000;
    await stashPastedPictures(1, [file('pasted-image-1.png')], { now: now - STASH_MAX_AGE_MS - 1 });
    await stashPastedPictures(2, [file('pasted-image-1.png')], { now: now - 1000 });
    await stashPastedPictures(3, [file('pasted-image-1.png')], { now: now - 1000 });
    const removed = await sweepPastedPictures({ now, hasDraft: (id) => id !== '3' });
    expect(removed).toBe(2);
    expect([...db.records.keys()]).toEqual(['2::s1::pasted-image-1.png']);
  });
});

// Review round 2: the IndexedDB lane itself, against a small fake of the API.
// A write counts only once its transaction commits (a quota error arrives as an
// abort at commit, after the put request succeeded); a versionchange closes the
// connection and the next call opens a fresh one.
function fakeIndexedDb({ abortWrites = false } = {}) {
  const rows = new Map();
  const opens = [];
  const later = (fn) => setTimeout(fn, 0);
  const makeDb = () => {
    const db = {
      closed: false,
      objectStoreNames: { contains: () => true },
      createObjectStore: () => {},
      close() { this.closed = true; },
      transaction(_name, mode) {
        if (db.closed) { const err = new Error('The database connection is closing.'); err.name = 'InvalidStateError'; throw err; }
        const tx = { error: null };
        const pending = [];
        const request = (apply) => {
          const req = { result: undefined };
          pending.push(() => { req.result = apply(); req.onsuccess?.(); });
          return req;
        };
        tx.objectStore = () => ({
          getAll: () => request(() => [...rows.values()]),
          put: (record) => request(() => { if (!(abortWrites && mode === 'readwrite')) rows.set(record.key, record); return record.key; }),
          delete: (key) => request(() => { rows.delete(key); }),
        });
        later(() => {
          pending.forEach((run) => run());
          if (abortWrites && mode === 'readwrite') {
            const err = new Error('The quota has been exceeded.');
            err.name = 'QuotaExceededError';
            tx.error = err;
            tx.onabort?.();
          } else {
            tx.oncomplete?.();
          }
        });
        return tx;
      },
    };
    return db;
  };
  return {
    rows,
    opens,
    open() {
      const req = {};
      later(() => { const db = makeDb(); opens.push(db); req.result = db; req.onsuccess?.(); });
      return req;
    },
  };
}

describe('the IndexedDB lane', () => {
  beforeEach(() => sessionStorage.setItem('tp_draft_session', 's1'));
  afterEach(() => _setPictureBackend(undefined));

  test('a quota error at commit is reported (ok = false) and nothing is kept', async () => {
    const idb = fakeIndexedDb({ abortWrites: true });
    _setPictureBackend(indexedDbBackend(idb));
    expect(await stashPastedPictures(4, [file('pasted-image-1.png', 'big')])).toBe(false);
    expect(idb.rows.size).toBe(0);
  });

  test('a committed write is kept and read back', async () => {
    const idb = fakeIndexedDb();
    _setPictureBackend(indexedDbBackend(idb));
    expect(await stashPastedPictures(4, [file('pasted-image-1.png', 'ok')])).toBe(true);
    expect((await restorePastedPictures(4)).map((f) => f.name)).toEqual(['pasted-image-1.png']);
  });

  test('another tab upgrading the database closes this connection; the next call opens a new one', async () => {
    const idb = fakeIndexedDb();
    _setPictureBackend(indexedDbBackend(idb));
    await stashPastedPictures(4, [file('pasted-image-1.png', 'one')]);
    expect(idb.opens).toHaveLength(1);
    idb.opens[0].onversionchange();
    expect(idb.opens[0].closed).toBe(true);
    expect((await restorePastedPictures(4)).map((f) => f.name)).toEqual(['pasted-image-1.png']);
    expect(idb.opens).toHaveLength(2);
  });

  test('a connection closed under us is dropped and opened again', async () => {
    const idb = fakeIndexedDb();
    _setPictureBackend(indexedDbBackend(idb));
    await stashPastedPictures(4, [file('pasted-image-1.png', 'one')]);
    idb.opens[0].closed = true; // closed without a versionchange event
    expect((await restorePastedPictures(4)).map((f) => f.name)).toEqual(['pasted-image-1.png']);
    expect(idb.opens).toHaveLength(2);
  });
});
