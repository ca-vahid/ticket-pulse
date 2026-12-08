import { jest } from '@jest/globals';

/**
 * FreshService exit A4, part 2 (2 Dec 2026): pictures pasted in descriptions
 * and replies are copied into our storage and the <img> becomes the
 * "[Image: name]" placeholder the app already shows in place.
 */

const settings = new Map();
const db = { tickets: new Map(), entries: new Map(), attachments: [] };
const sqlCalls = [];
const prismaMock = {
  $queryRawUnsafe: jest.fn(async (sql, ...p) => {
    sqlCalls.push(sql);
    if (/FROM tickets t\s+WHERE t.workspace_id = \$1/.test(sql)) {
      const [ws, beforeId, floor, limit, scope] = p;
      const has = (t) => String(t.description || '').includes('attachment.freshservice.com/inline/attachment')
        || [...db.entries.values()].some((e) => e.ticketId === t.id && String(e.html || '').includes('attachment.freshservice.com/inline/attachment'));
      return [...db.tickets.values()].filter((t) => t.workspaceId === ws && t.id < beforeId && t.id >= floor && has(t) && (scope === 'noise') === Boolean(t.isNoise)).sort((a, b) => b.id - a.id).slice(0, limit).map((t) => ({ id: t.id, workspaceId: t.workspaceId }));
    }
    if (/FROM tickets WHERE id = \$1/.test(sql)) {
      const t = db.tickets.get(p[0]);
      return t ? [{ id: t.id, workspaceId: t.workspaceId, description: t.description }] : [];
    }
    if (/FROM ticket_thread_entries WHERE ticket_id = \$1/.test(sql)) {
      return [...db.entries.values()].filter((e) => e.ticketId === p[0] && String(e.html || '').includes('attachment.freshservice.com/inline/attachment')).map((e) => ({ id: e.id, html: e.html }));
    }
    return [];
  }),
  $executeRawUnsafe: jest.fn(async (sql, id, next, prev) => {
    // restore() writes without a guard.
    if (/UPDATE tickets SET description = \$2 WHERE id = \$1$/.test(sql)) { db.tickets.get(id).description = next; return 1; }
    if (/UPDATE tickets SET description/.test(sql)) {
      const t = db.tickets.get(id);
      if (t && t.description === prev) { t.description = next; return 1; }
      return 0;
    }
    if (/UPDATE ticket_thread_entries SET body_html = \$2 WHERE id = \$1 AND ticket_id/.test(sql)) { db.entries.get(id).html = next; return 1; }
    if (/UPDATE ticket_thread_entries SET body_html/.test(sql)) {
      const e = db.entries.get(id);
      if (e && e.html === prev) { e.html = next; return 1; }
      return 0;
    }
    return 0;
  }),
  ticketAttachment: {
    findFirst: jest.fn(async ({ where }) => db.attachments.find((a) => a.ticketId === where.ticketId && a.source === where.source && a.blobName.startsWith(where.blobName.startsWith)) || null),
    create: jest.fn(async ({ data }) => { const row = { id: db.attachments.length + 1, ...data }; db.attachments.push(row); return row; }),
  },
  ticket: { update: jest.fn() },
};
const blobs = new Map();
const container = {
  getBlockBlobClient: (name) => ({
    uploadData: jest.fn(async (buf, opts) => { blobs.set(name, { buf, opts }); }),
    exists: jest.fn(async () => blobs.has(name)),
    downloadToBuffer: jest.fn(async () => blobs.get(name).buf),
  }),
  listBlobsFlat: ({ prefix }) => (async function* list() { for (const name of [...blobs.keys()].filter((n) => n.startsWith(prefix))) yield { name }; }()),
};
const attachmentServiceMock = { isConfigured: () => true, _container: () => container };
const axiosGet = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: { get: jest.fn(async (k) => settings.get(k) ?? null), set: jest.fn(async (k, v) => { settings.set(k, v); }) },
}));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: attachmentServiceMock }));
jest.unstable_mockModule('axios', () => ({ default: { get: axiosGet } }));

const { FsInlinePictureService, findPictures, rewriteBody, pictureFileName, pictureType, SOURCE } = await import('../src/services/fsInlinePictureService.js');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);

const NIGHT = new Date('2026-12-03T05:00:00Z'); // Wed 22:00 PT
const NOON = new Date('2026-12-02T20:00:00Z');
const url = (n) => `https://attachment.freshservice.com/inline/attachment?token=tok${n}.part`;
const img = (n, extra = '') => `<img style="width: 100px" src="${url(n)}" class="inline-image" data-id = "10360000${n}" data-store-type = "1"${extra}>`;
const state = () => JSON.parse(settings.get('fs_inline_pictures_state'));
// The writer's tag, its FreshService link swapped for our attachment id.
const kept = (n, id, extra = '') => `<img style="width: 100px" class="inline-image" data-id = "10360000${n}" data-store-type = "1"${extra}${/alt=/.test(extra) ? '' : ` alt="picture-10360000${n}.png"`} data-tp-picture="${id}" loading="lazy">`;
const finalImport = (plan) => settings.set('fs_final_import_state', JSON.stringify({ plan, current: 0, done: false }));

let svc;
beforeEach(() => {
  settings.clear();
  db.tickets.clear();
  db.entries.clear();
  db.attachments.length = 0;
  blobs.clear();
  sqlCalls.length = 0;
  jest.clearAllMocks();
  // FreshService sends application/octet-stream; the type comes from the bytes.
  axiosGet.mockImplementation(async () => ({ data: PNG, headers: { 'content-type': 'application/octet-stream' } }));
  svc = new FsInlinePictureService();
});

describe('reading and rewriting a body', () => {
  test('finds each distinct FreshService picture, keyed by its data-id', () => {
    const html = `<p>Hi</p>${img(1)}<p>x</p>${img(2)}${img(1)}<img src="https://example.com/logo.png">`;
    expect(findPictures(html)).toEqual([{ url: url(1), key: '103600001' }, { url: url(2), key: '103600002' }]);
    const noId = findPictures(`<img src="${url(3)}">`);
    expect(noId[0].key).toMatch(/^[0-9a-f]{16}$/);
  });

  test('keeps the writer’s tag (size, style, alt), swaps only the stored links for our attachment id; others stay', () => {
    const html = `<p>A</p>${img(1, ' width="100" height="100" alt="Logo"')}<p>B</p>${img(2)}${img(1, ' width="100" height="100" alt="Logo"')}`;
    const out = rewriteBody(html, new Map([[url(1), { id: 41, fileName: 'picture-103600001.png' }]]));
    expect(out).toBe(`<p>A</p>${kept(1, 41, ' width="100" height="100" alt="Logo"')}<p>B</p>${img(2)}${kept(1, 41, ' width="100" height="100" alt="Logo"')}`);
    expect(out).not.toContain('freshservice.com/inline/attachment?token=tok1');
    // A tag that already says how to load, or closes with "/>", keeps that.
    expect(rewriteBody(`<img src="${url(3)}" loading="eager"/>`, new Map([[url(3), 7]]))).toBe('<img loading="eager" data-tp-picture="7" />');
  });

  test('the type comes from the bytes; a web page is never a picture', () => {
    expect(pictureType(PNG, 'application/octet-stream')).toBe('image/png');
    expect(pictureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), '')).toBe('image/jpeg');
    expect(pictureType(Buffer.from('GIF89a....'), null)).toBe('image/gif');
    expect(pictureType(Buffer.from('<!DOCTYPE html><html>'), 'image/png')).toBeNull();
    expect(pictureType(Buffer.from('plain bytes'), 'application/octet-stream')).toBeNull();
    expect(pictureType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), '')).toBe('image/svg+xml');
  });

  test('the file name carries the picture type', () => {
    expect(pictureFileName('9', 'image/jpeg')).toBe('picture-9.jpg');
    expect(pictureFileName('9', 'image/gif; charset=binary')).toBe('picture-9.gif');
    expect(pictureFileName('9', 'application/weird')).toBe('picture-9.png');
  });
});

describe('one ticket', () => {
  test('stores each picture once, as a ticket or reply attachment, rewrites the HTML with undo kept, never moves updated_at', async () => {
    db.tickets.set(5, { id: 5, workspaceId: 1, description: `<p>Desc</p>${img(1)}` });
    db.entries.set(50, { id: 50, ticketId: 5, html: `<p>Reply</p>${img(2)}${img(3)}` });
    const t = await svc.processTicket({ id: 5, workspaceId: 1 });

    expect(t).toMatchObject({ tickets: 1, bodies: 2, pictures: 3, stored: 3, failed: 0, bytes: 3 * PNG.length });
    expect(db.tickets.get(5).description).toBe(`<p>Desc</p>${kept(1, 1)}`);
    expect(db.entries.get(50).html).toBe(`<p>Reply</p>${kept(2, 2)}${kept(3, 3)}`);
    expect(db.attachments).toEqual([
      expect.objectContaining({ ticketId: 5, threadEntryId: null, fileName: 'picture-103600001.png', contentType: 'image/png', source: SOURCE, blobName: 'fs-inline/ws-1/t5-d-103600001.png' }),
      expect.objectContaining({ ticketId: 5, threadEntryId: 50, fileName: 'picture-103600002.png', source: SOURCE }),
      expect.objectContaining({ ticketId: 5, threadEntryId: 50, fileName: 'picture-103600003.png', source: SOURCE }),
    ]);
    // The originals are kept for undo, before anything changed.
    expect(JSON.parse(blobs.get('fs-inline-undo/ws-1/ticket-5/description.json').buf).html).toBe(`<p>Desc</p>${img(1)}`);
    expect(JSON.parse(blobs.get('fs-inline-undo/ws-1/ticket-5/entry-50.json').buf).html).toBe(`<p>Reply</p>${img(2)}${img(3)}`);
    // Plain SQL only: no Prisma ticket update (it would stamp updated_at), and the pictures are served by our signed-in download.
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(axiosGet).toHaveBeenCalledTimes(3);
  });

  test('restore puts the description and replies back from the undo files', async () => {
    db.tickets.set(9, { id: 9, workspaceId: 1, description: `<p>D</p>${img(1)}` });
    db.entries.set(90, { id: 90, ticketId: 9, html: `<p>R</p>${img(2)}` });
    await svc.processTicket({ id: 9, workspaceId: 1 });
    expect(db.tickets.get(9).description).toContain('data-tp-picture=');
    expect((await svc.restore(9)).sort()).toEqual(['description', 'entry-90']);
    expect(db.tickets.get(9).description).toBe(`<p>D</p>${img(1)}`);
    expect(db.entries.get(90).html).toBe(`<p>R</p>${img(2)}`);
  });

  test('a picture that cannot be fetched, or is not a picture, stays as it was and is counted', async () => {
    db.tickets.set(6, { id: 6, workspaceId: 2, description: `${img(1)}${img(2)}` });
    axiosGet.mockImplementation(async (u) => {
      if (u === url(1)) throw Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } });
      return { data: Buffer.from('<html>'), headers: { 'content-type': 'text/html' } };
    });
    const t = await svc.processTicket({ id: 6, workspaceId: 2 });
    expect(t).toMatchObject({ pictures: 2, stored: 0, failed: 2 });
    expect(db.tickets.get(6).description).toBe(`${img(1)}${img(2)}`);
    expect(blobs.size).toBe(0);
  });

  test('a second run reuses what is stored: no new download, no second row, the first undo kept', async () => {
    db.tickets.set(7, { id: 7, workspaceId: 1, description: `${img(1)}` });
    await svc.processTicket({ id: 7, workspaceId: 1 });
    // A later sync wrote FreshService's HTML back.
    db.tickets.get(7).description = `<p>again</p>${img(1)}`;
    axiosGet.mockClear();
    const t = await svc.processTicket({ id: 7, workspaceId: 1 });
    expect(axiosGet).not.toHaveBeenCalled();
    expect(t).toMatchObject({ stored: 0, reused: 1 });
    expect(db.attachments).toHaveLength(1);
    expect(db.tickets.get(7).description).toBe(`<p>again</p>${kept(1, 1)}`);
    expect(JSON.parse(blobs.get('fs-inline-undo/ws-1/ticket-7/description.json').buf).html).toBe(`${img(1)}`);
  });

  test('a body changed while it was being worked on is left alone', async () => {
    db.tickets.set(8, { id: 8, workspaceId: 1, description: `${img(1)}` });
    axiosGet.mockImplementation(async () => {
      db.tickets.get(8).description = 'someone edited it';
      return { data: PNG, headers: { 'content-type': 'application/octet-stream' } };
    });
    const t = await svc.processTicket({ id: 8, workspaceId: 1 });
    expect(t.skippedChanged).toBe(1);
    expect(db.tickets.get(8).description).toBe('someone edited it');
  });
});

describe('the walk', () => {
  test('idle until armed; quiet hours only; waits until the final import has read the workspace', async () => {
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'not_armed' });
    await svc.arm([1, 2]);
    expect(await svc.tick(NOON)).toEqual({ skipped: 'working_hours' });
    finalImport([{ workspaceId: 1, beforeId: null, done: false }, { workspaceId: 2, beforeId: null, done: false }]);
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'waiting_for_final_import' });
  });

  test('takes only tickets the final import has already read, newest first, then waits for it', async () => {
    await svc.arm([1]);
    finalImport([{ workspaceId: 1, beforeId: 40, done: false }]);
    for (const id of [90, 60, 40, 30]) db.tickets.set(id, { id, workspaceId: 1, description: img(id % 9) });
    const first = await svc.tick(NIGHT);
    expect(first.cursor).toBe(40);
    expect(db.tickets.get(30).description).toBe(img(3)); // not read by the final import yet
    expect(await svc.tick(NIGHT)).toMatchObject({ skipped: 'waiting_for_final_import', floor: 40 });
    finalImport([{ workspaceId: 1, beforeId: 10, done: false }]);
    await svc.tick(NIGHT);
    expect(db.tickets.get(30).description).toContain('data-tp-picture=');
  });

  test('a noise lap rewrites only the tickets marked noise (7 Dec 2026)', async () => {
    const st = await svc.arm([{ workspaceId: 1, scope: 'noise' }]);
    expect(st.plan[0].scope).toBe('noise');
    finalImport([{ workspaceId: 1, beforeId: 5, done: true, scope: 'noise' }]);
    db.tickets.set(14, { id: 14, workspaceId: 1, description: img(4), isNoise: true });
    db.tickets.set(13, { id: 13, workspaceId: 1, description: img(5) });
    await svc.tick(NIGHT);
    expect(db.tickets.get(14).description).toContain('data-tp-picture=');
    expect(db.tickets.get(13).description).toBe(img(5));
  });

  test('a workspace finishes when the final import is done there, then the plan moves on', async () => {
    await svc.arm([1, 2]);
    finalImport([{ workspaceId: 1, beforeId: 5, done: true }, { workspaceId: 2, beforeId: 5, done: true }]);
    db.tickets.set(12, { id: 12, workspaceId: 1, description: img(1) });
    await svc.tick(NIGHT);
    expect(await svc.tick(NIGHT)).toEqual({ finished: 1, done: false });
    expect(await svc.tick(NIGHT)).toEqual({ finished: 2, done: true });
    expect(state().plan[0].totals).toMatchObject({ tickets: 1, stored: 1 });
  });
});

describe('names for readers (API Dev, 2 Dec 2026)', () => {
  test('a picture with no alt gets its file name as alt; the writer’s alt is kept', () => {
    const out = rewriteBody(`<img src="${url(5)}" width="10">${img(6, ' alt="Chart"')}`, new Map([[url(5), { id: 9, fileName: 'picture-x5.png' }], [url(6), { id: 10, fileName: 'picture-103600006.png' }]]));
    expect(out).toContain('<img width="10" alt="picture-x5.png" data-tp-picture="9" loading="lazy">');
    expect(out).toContain('alt="Chart" data-tp-picture="10"');
    expect(out).not.toContain('alt="picture-103600006.png"');
  });
});
