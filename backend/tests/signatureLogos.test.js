import { jest } from '@jest/globals';

/** 8 Dec 2026 (TP-15783): signature logos are kept; tracking dots are not; a kept logo is never lifted. */
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const { isTrackingDot } = await import('../src/services/mailboxIngestService.js');
const { extractInlineImages } = await import('../src/services/ticketService.js');

describe('signature logos', () => {
  test('a tracking dot is tiny in bytes or in pixels; a logo is not', () => {
    expect(isTrackingDot('<img src="cid:a">', 43)).toBe(true);
    expect(isTrackingDot('<img width="1" height="1" src="cid:a">', 2000)).toBe(true);
    expect(isTrackingDot('<img width="90" height="72" src="cid:a">', 3000)).toBe(false);
    expect(isTrackingDot('<img src="cid:a">', 3000)).toBe(false);
  });

  test('a pasted picture becomes a file; a kept signature logo stays in the HTML', () => {
    const png = Buffer.alloc(30, 1).toString('base64');
    const html = `<p>See</p><img src="data:image/png;base64,${png}"><p>Ada</p><img src="data:image/png;base64,${png}" data-tp-logo="1" width="90">`;
    const out = extractInlineImages(html);
    expect(out.files).toHaveLength(1);
    expect(out.html).toContain('[Pasted image attached: pasted-image-1.png]');
    expect(out.html).toContain('data-tp-logo="1" width="90"');
  });
});
