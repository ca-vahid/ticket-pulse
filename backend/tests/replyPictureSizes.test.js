import zlib from 'node:zlib';
import { jest, describe, expect, test, beforeEach, afterEach } from '@jest/globals';

/**
 * 13 Dec 2026: a requester at "Northwind Geo" wrote in with a 2.4 MB screenshot pasted in the
 * body and a 40 KB high-resolution logo in her Outlook signature, drawn small by the <img> size.
 * In the agent's reply, the quoted history drew the logo at its natural width (300+ px tall) and
 * showed the screenshot as "[Image: picture-1-…png]".
 *
 * - intake reads the size the writer drew each picture at (style > attributes > Word VML);
 * - the reply draws a picture at that size; an older entry without one caps a logo-like
 *   received picture at 160 px, and leaves a screenshot alone;
 * - a picture over 1.5 MB is resized (sharp) and carried; without sharp, a friendly line.
 */

const attachments = jest.fn();
const bufferFor = jest.fn();
const warn = jest.fn();
const debug = jest.fn();
const info = jest.fn();
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: { ticketAttachment: { findMany: attachments } } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info, warn, error: jest.fn(), debug },
}));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({
  default: { bufferFor, isConfigured: () => true },
}));
jest.unstable_mockModule('../src/services/userPhotoService.js', () => ({
  inlinePhotoAttachment: jest.fn(async () => null),
  default: { inlinePhotoAttachment: jest.fn(async () => null) },
}));

const size = await import('../src/services/inlinePictureSize.js');
const pictures = await import('../src/services/replyEmailPictures.js');
const { imagePixelSize } = await import('../src/services/approvalNoteImages.js');
const { default: sharp } = await import('sharp');

// A PNG header saying width x height, padded to `bytes`.
const pngHeader = (width, height, bytes = 2000) => {
  const b = Buffer.alloc(bytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};
const emailFile = (over = {}) => ({
  id: 8, fileName: 'picture-2-AbCdEf-image002.png', contentType: 'image/png', sizeBytes: 40 * 1024, blobName: 'b',
  source: 'email', threadEntryId: 50, createdAt: new Date('2026-12-10T17:00:00Z'), ...over,
});
// A real, uncompressed screenshot-like PNG (no transparency): width x height x 3 bytes and more.
async function bigPng(width = 1600, height = 900, channels = 3) {
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * channels;
      raw[p] = x & 0xff;
      raw[p + 1] = y & 0xff;
      raw[p + 2] = ((x + y) >> 3) & 0xff;
      if (channels === 4) raw[p + 3] = 128 + (x & 0x7f);
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).png({ compressionLevel: 0 }).toBuffer();
}

beforeEach(() => {
  for (const fn of [attachments, bufferFor, warn, debug, info]) fn.mockReset();
  attachments.mockResolvedValue([]);
});
afterEach(() => pictures._setSharpImporter(null));

describe('reading the size the writer gave a picture', () => {
  test('lengths: px, unitless, pt, in, cm at 96 dpi; relative values are ignored', () => {
    expect(size.parseLength('66')).toBe(66);
    expect(size.parseLength('66px')).toBe(66);
    expect(size.parseLength('49.5pt')).toBe(66);
    expect(size.parseLength('.6923in')).toBe(66);
    expect(size.parseLength('1.76cm')).toBe(67);
    expect(size.parseLength(' 74.25PX ')).toBe(74);
    for (const v of ['100%', 'auto', '2em', '', null, '0', '99999']) expect(size.parseLength(v)).toBeNull();
  });

  test("an inline style wins over the attributes (Outlook's inches)", () => {
    const tag = '<img width="512" height="570" style="width:.6923in;height:.7708in" src="cid:image002.png@01DB">';
    expect(size.displaySizeOf(tag)).toEqual({ w: 66, h: 74 });
  });

  test('attributes alone, unquoted or quoted; none at all', () => {
    expect(size.displaySizeOf('<img width=90 height=72 src="cid:a">')).toEqual({ w: 90, h: 72 });
    expect(size.displaySizeOf('<img style="max-width:100%;line-height:2" src="cid:a">')).toBeNull();
    expect(size.displaySizeOf('<img width="100%" src="cid:a">')).toBeNull();
  });

  test('both values come from one source, never a mix (Outlook obeys the height attribute)', () => {
    expect(size.displaySizeOf("<img style='width:120px' height='40' src='cid:a'>")).toEqual({ w: 120, h: null });
    const tag = '<img width=1024 height=768 style="width:300px;height:auto" src="cid:a">';
    expect(size.displaySizeOf(tag)).toEqual({ w: 300, h: null });
    expect(pictures.pictureTag('c', 'a', pngHeader(1024, 768), 600, { display: size.displaySizeOf(tag) })).toContain('width="300" height="225"');
  });

  test('a width inside a quoted value is not an attribute', () => {
    expect(size.displaySizeOf('<img alt="Northwind logo width=900 height=900" src="cid:a" width="66">')).toEqual({ w: 66, h: null });
    expect(size.displaySizeOf('<img title=\'style="width:900px"\' src="cid:a">')).toBeNull();
  });

  test("Word's VML shape gives the size when the tag has none (by v:shapes or by the image's cid)", () => {
    const html = '<!--[if gte vml 1]><v:shape id="Picture_x0020_1" type="#_x0000_t75" style=\'width:49.5pt;height:55.5pt\'>'
      + '<v:imagedata src="cid:image002.png@01DB" o:title=""/></v:shape><![endif]-->'
      + '<![if !vml]><img src="cid:image002.png@01DB" v:shapes="Picture_x0020_1"><![endif]>';
    const vml = size.vmlShapeSizes(html);
    expect(size.displaySizeOf('<img src="cid:x" v:shapes="Picture_x0020_1">', { vml })).toEqual({ w: 66, h: 74 });
    expect(size.displaySizeOf('<img src="cid:image002.png@01DB">', { vml, cid: 'image002.png@01DB' })).toEqual({ w: 66, h: 74 });
    expect(size.displaySizeOf('<img width="80" src="cid:image002.png@01DB">', { vml, cid: 'image002.png@01DB' })).toEqual({ w: 80, h: null });
  });

  test('a repeated VML id keeps its first shape; <v:shapetype> is not a shape', () => {
    const html = '<v:shapetype id="s1" style="width:9pt"></v:shapetype>'
      + '<v:shape id="s1" style="width:49.5pt;height:55.5pt"></v:shape><v:shape id="S1" style="width:300pt;height:300pt"></v:shape>';
    expect(size.vmlShapeSizes(html).byId.get('s1')).toEqual({ w: 66, h: 74 });
  });

  test('a megabyte of unclosed VML shapes is read in linear time', () => {
    const html = '<v:shape id="x" style="width:10pt;height:10pt">'.repeat(22000);
    expect(html.length).toBeGreaterThan(1000000);
    const started = Date.now();
    const vml = size.vmlShapeSizes(html);
    expect(Date.now() - started).toBeLessThan(500);
    expect(vml.byId.size).toBe(0);
  });

  test('a recorded size is read back by the lower-cased name; junk is ignored', () => {
    expect(size.recordedSize({ 'picture-2-abc-logo.png': { w: 66, h: 74 } }, 'Picture-2-ABC-logo.png')).toEqual({ w: 66, h: 74 });
    expect(size.recordedSize({ 'a.png': { w: 'x' } }, 'a.png')).toBeNull();
    expect(size.recordedSize(null, 'a.png')).toBeNull();
  });

  test('picture headers give width and height', () => {
    expect(imagePixelSize(pngHeader(512, 570))).toEqual({ w: 512, h: 570 });
  });
});

describe('drawing the picture in the e-mail', () => {
  test('at the recorded size, width and height (Outlook ignores max-width)', () => {
    const tag = pictures.pictureTag('tp-pic-1', 'logo.png', pngHeader(512, 570), 480, { display: { w: 66, h: 74 } });
    expect(tag).toContain('width="66" height="74"');
  });

  test('a recorded width alone gets the height from the picture; wider than the column is scaled down', () => {
    expect(pictures.pictureTag('c', 'a', pngHeader(500, 250), 480, { display: { w: 200, h: null } })).toContain('width="200" height="100"');
    expect(pictures.pictureTag('c', 'a', pngHeader(2000, 1000), 480, { display: { w: 960, h: 480 } })).toContain('width="480" height="240"');
  });

  test('a recorded pair that disagrees with the picture by more than 5% keeps the width, not the distortion', () => {
    expect(pictures.pictureTag('c', 'a', pngHeader(1024, 768), 600, { display: { w: 300, h: 300 } })).toContain('width="300" height="225"');
    expect(pictures.pictureTag('c', 'a', pngHeader(1024, 768), 600, { display: { w: 300, h: 230 } })).toContain('width="300" height="230"');
    expect(pictures.pictureTag('c', 'a', pngHeader(1024, 768), 600, { display: { w: null, h: 150 } })).toContain('width="200" height="150"');
  });

  test('without a record: natural width capped at maxWidth, as before; capped logos get a height too', () => {
    expect(pictures.pictureTag('c', 'a', pngHeader(1600, 900), 480)).toMatch(/width="480"(?! height)/);
    expect(pictures.pictureTag('c', 'a', pngHeader(512, 570), 480, { cap: 160 })).toContain('width="160" height="178"');
  });
});

describe('the fallback for older entries (no recorded size)', () => {
  const sig = '<p>The printer on 3 is jammed again.</p><p>Kind regards,</p><p>Rowan Field</p><p>Northwind Geo | 604 555 0100</p><p><em>[Image: picture-2-AbCdEf-image002.png]</em></p>';
  const atSig = { html: sig, index: sig.indexOf('[Image:') };
  const logo = { source: 'email', bytes: 40 * 1024, natural: { w: 512, h: 570 }, ...atSig };

  test('a small, near-square picture from an e-mail, in the signature block at the end, is a logo: 160 px', () => {
    expect(pictures.signatureCap(logo)).toBe(160);
  });

  test('both tests must hold: position alone or shape alone is not enough', () => {
    expect(pictures.signatureCap({ ...logo, html: '', index: -1 })).toBeNull();
    expect(pictures.signatureCap({ ...logo, bytes: 90 * 1024, natural: { w: 900, h: 300 } })).toBeNull();
  });

  test('not for pictures pasted in Ticket Pulse, nor screenshots, nor logos already small', () => {
    expect(pictures.signatureCap({ ...logo, source: 'upload' })).toBeNull();
    expect(pictures.signatureCap({ ...logo, bytes: 2.4 * 1024 * 1024, natural: { w: 1900, h: 1000 } })).toBeNull();
    expect(pictures.signatureCap({ ...logo, natural: { w: 120, h: 130 } })).toBeNull();
  });

  test('a small square screenshot in the middle of a message is not shrunk; nor under a bare "Thanks"', () => {
    const mid = '<p>The licence screen shows this:</p><p><em>[Image: picture-1-x-shot.png]</em></p>'
      + `<p>${'It started after the update on Monday and nobody in the office can log in. '.repeat(10)}</p><p>Thanks,</p><p>Rowan</p>`;
    expect(pictures.signatureCap({ source: 'email', bytes: 30 * 1024, natural: { w: 400, h: 400 }, html: mid, index: mid.indexOf('[Image:') })).toBeNull();
    const shot = '<p>It fails here.</p><p>Thanks</p><p><em>[Image: picture-1-x-shot.png]</em></p>';
    expect(pictures.signatureCap({ ...logo, html: shot, index: shot.indexOf('[Image:') })).toBeNull();
  });

  test("inlinePictures: an old entry's signature logo comes out 160 px; a recorded entry draws at its record, or natural", async () => {
    attachments.mockResolvedValue([emailFile()]);
    bufferFor.mockResolvedValue(pngHeader(512, 570, 40 * 1024));
    const old = await pictures.inlinePictures(sig, { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50, maxWidth: 480 });
    expect(old).toContain('width="160" height="178"');
    const sized = await pictures.inlinePictures(sig, {
      budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50, maxWidth: 480, sizes: { 'picture-2-abcdef-image002.png': { w: 66, h: 74 } },
    });
    expect(sized).toContain('width="66" height="74"');
    // Recorded at intake with no size in the mail: the writer gave none, so no guess.
    const none = await pictures.inlinePictures(sig, { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50, maxWidth: 480, sizes: {} });
    expect(none).toMatch(/width="480"(?! height)/);
  });
});

describe('the plain-text part', () => {
  test('never shows an internal picture file name', () => {
    expect(pictures.plainTextPictures('See below\n[Image: picture-1-AbCdEf-image001.png]\n> [Image:&nbsp;logo.png]'))
      .toBe('See below\n[picture]\n> [picture]');
  });
});

describe('a picture too big for the e-mail', () => {
  test('a 1.5 MB+ screenshot is resized to at most 1200 px, re-encoded as JPEG and carried', async () => {
    const shot = await bigPng();
    expect(shot.length).toBeGreaterThan(pictures.MAX_PICTURE_BYTES);
    attachments.mockResolvedValue([emailFile({ id: 9, fileName: 'picture-1-AbCdEf-image001.png', sizeBytes: shot.length })]);
    bufferFor.mockResolvedValue(shot);
    const budget = pictures.createInlineBudget();
    const html = await pictures.inlinePictures('<p>It fails here:</p><p><em>[Image: picture-1-AbCdEf-image001.png]</em></p>', { budget, ticketId: 1, entryId: 50, maxWidth: 480 });
    expect(html).toContain('<img src="cid:tp-pic-1"');
    expect(html).toContain('width="480"');
    expect(html).not.toContain('[Image:');
    const [sent] = pictures.inlineAttachments(budget);
    expect(sent).toMatchObject({ name: 'picture-1-AbCdEf-image001.jpg', contentType: 'image/jpeg', contentId: 'tp-pic-1' });
    const bytes = Buffer.from(sent.contentBytes, 'base64');
    expect(bytes.length).toBeLessThanOrEqual(pictures.MAX_PICTURE_BYTES);
    const meta = await sharp(bytes).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(1200);
  });

  test('with a recorded display size the resize stops at twice that width; transparency stays PNG', async () => {
    const shot = await bigPng(1000, 700, 4);
    attachments.mockResolvedValue([emailFile({ id: 9, fileName: 'picture-1-x-diagram.png', sizeBytes: shot.length })]);
    bufferFor.mockResolvedValue(shot);
    const budget = pictures.createInlineBudget();
    const html = await pictures.inlinePictures('<p><em>[Image: picture-1-x-diagram.png]</em></p>', {
      budget, ticketId: 1, entryId: 50, sizes: { 'picture-1-x-diagram.png': { w: 300, h: 210 } },
    });
    expect(html).toContain('width="300" height="210"');
    const [sent] = pictures.inlineAttachments(budget);
    expect(sent.contentType).toBe('image/png');
    const meta = await sharp(Buffer.from(sent.contentBytes, 'base64')).metadata();
    expect(meta.width).toBe(600);
  });

  test('without sharp, the requester reads a short line, not the file name; the failure is logged once', async () => {
    pictures._setSharpImporter(() => Promise.reject(new Error("Cannot find module '@img/sharp-linux-x64'")));
    attachments.mockResolvedValue([emailFile({ id: 9, fileName: 'picture-1-AbCdEf-image001.png', sizeBytes: 2.4 * 1024 * 1024 })]);
    bufferFor.mockResolvedValue(pngHeader(1900, 1000, Math.floor(2.4 * 1024 * 1024)));
    const body = '<p><em>[Image: picture-1-AbCdEf-image001.png]</em></p>';
    const first = await pictures.inlinePictures(body, { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50 });
    expect(first).toBe('<p><span style="font-size:12px;font-style:italic;color:#64748b;">(picture not included &mdash; too large; it is on the ticket)</span></p>');
    await pictures.inlinePictures(body, { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('sharp did not load');
    expect(info).not.toHaveBeenCalled();
  });

  test('the first successful load logs one line naming sharp, libvips and the platform', async () => {
    pictures._setSharpImporter(null);
    expect(await pictures.loadSharp()).toBe(sharp);
    await pictures.loadSharp();
    const ready = info.mock.calls.map((c) => c[0]).filter((m) => m.startsWith('Image resizing ready'));
    expect(ready).toEqual([`Image resizing ready (sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips}, ${process.platform}-${process.arch})`]);
    expect(warn).not.toHaveBeenCalled();
  });

  test('when the e-mail has no room left (the picture itself is fine) the line does not say "too large"', async () => {
    pictures._setSharpImporter(() => Promise.reject(new Error('no sharp here')));
    attachments.mockResolvedValue([emailFile({ id: 9, fileName: 'picture-3-x-shot.png', sizeBytes: 500 * 1024 })]);
    bufferFor.mockResolvedValue(pngHeader(1200, 800, 500 * 1024));
    const budget = pictures.createInlineBudget();
    budget.used = pictures.INLINE_BUDGET_BYTES - 50 * 1024;
    const html = await pictures.inlinePictures('<p><em>[Image: picture-3-x-shot.png]</em></p>', { budget, ticketId: 1, entryId: 50 });
    expect(html).toContain('(picture not included &mdash; it is on the ticket)');
  });

  test('a file that is not on the ticket keeps its marker (it may be words, not a picture)', async () => {
    const html = await pictures.inlinePictures('<p>[Image: gone.png]</p>', { budget: pictures.createInlineBudget(), ticketId: 1 });
    expect(html).toBe('<p>[Image: gone.png]</p>');
  });
});

describe('sharp only gets pictures it should read (anyone can e-mail the helpdesk)', () => {
  // A real PNG header claiming 10000 x 10000 (100 M pixels), padded past 1.5 MB.
  const hugePng = () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(10000, 0);
    ihdr.writeUInt32BE(10000, 4);
    ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
      const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
      return Buffer.concat([len, body, crc]);
    };
    const idat = zlib.deflateSync(Buffer.alloc(10001 * 40));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)), Buffer.alloc(1.6 * 1024 * 1024)]);
  };
  // A fake sharp: reads metadata, then fails (or counts) when asked for the picture.
  const fakeSharp = (toBuffer) => {
    const pipeline = {
      metadata: async () => ({ format: 'png', width: 2000, height: 1000, hasAlpha: false }),
      timeout() { return pipeline; }, rotate() { return pipeline; }, resize() { return pipeline; },
      jpeg() { return pipeline; }, png() { return pipeline; }, toBuffer,
    };
    const fn = () => pipeline;
    fn.cache = jest.fn();
    fn.concurrency = jest.fn();
    return fn;
  };

  test('more pixels than the cap: refused before decoding, and the e-mail says so', async () => {
    const buffer = hugePng();
    expect(await pictures.shrinkPicture(buffer, { maxBytes: 1024 * 1024 })).toBeNull();
    expect(debug.mock.calls.map((c) => c[0]).join('\n')).toMatch(/resize (refused \(png 10000x10000\)|failed \(Input image exceeds pixel limit\))/);
    attachments.mockResolvedValue([emailFile({ id: 11, fileName: 'picture-1-x-huge.png', sizeBytes: buffer.length })]);
    bufferFor.mockResolvedValue(buffer);
    const html = await pictures.inlinePictures('<p><em>[Image: picture-1-x-huge.png]</em></p>', { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50 });
    expect(html).toContain('(picture not included &mdash; too large; it is on the ticket)');
  });

  test('an SVG stored as image/png is never rasterised', async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="3000"><rect width="3000" height="3000" fill="red"/></svg><!--${'x'.repeat(4096)}-->`);
    expect(await pictures.shrinkPicture(svg, { maxBytes: 1024 })).toBeNull();
    expect(debug.mock.calls.map((c) => c[0]).join('\n')).toContain('resize refused (svg');
  });

  test('sharp throwing in the middle of a resize costs the picture only (the friendly line)', async () => {
    const sharpStub = fakeSharp(async () => { throw new Error('VipsJpeg: Premature end of input file'); });
    pictures._setSharpImporter(async () => ({ default: sharpStub }));
    attachments.mockResolvedValue([emailFile({ id: 12, fileName: 'picture-1-x-shot.png', sizeBytes: 2 * 1024 * 1024 })]);
    bufferFor.mockResolvedValue(pngHeader(2000, 1000, 2 * 1024 * 1024));
    const html = await pictures.inlinePictures('<p><em>[Image: picture-1-x-shot.png]</em></p>', { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50 });
    expect(html).toContain('(picture not included &mdash; too large; it is on the ticket)');
    expect(sharpStub.cache).toHaveBeenCalledWith(false);
    expect(sharpStub.concurrency).toHaveBeenCalledWith(2);
  });

  test('a picture resized once is reused for the next e-mail (same file, same width)', async () => {
    const toBuffer = jest.fn(async () => Buffer.alloc(300 * 1024, 1));
    pictures._setSharpImporter(async () => ({ default: fakeSharp(toBuffer) }));
    attachments.mockResolvedValue([emailFile({ id: 13, fileName: 'picture-1-x-shot.png', sizeBytes: 2 * 1024 * 1024 })]);
    bufferFor.mockResolvedValue(pngHeader(2000, 1000, 2 * 1024 * 1024));
    const body = '<p><em>[Image: picture-1-x-shot.png]</em></p>';
    for (let i = 0; i < 2; i += 1) {
      const html = await pictures.inlinePictures(body, { budget: pictures.createInlineBudget(), ticketId: 1, entryId: 50 });
      expect(html).toContain('<img src="cid:tp-pic-1"');
    }
    expect(toBuffer).toHaveBeenCalledTimes(1);
  });
});
