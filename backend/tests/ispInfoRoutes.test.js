import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Emergency ISP information routes (QA 12-15 item 3): who may read (the
 * on-call rotation, anyone with a cover on now or to come, admins) and edit (admins), the
 * import preview/write, and the edit guard that refuses credentials. The real
 * service runs against a mocked Prisma; all values are synthetic.
 */
const settingsSvc = { technicianForEmail: jest.fn(), getSettings: jest.fn() };
const onCallSvc = { current: jest.fn() };
const wsRepo = { getAccessRole: jest.fn() };

let rows = [];
let changes = [];
let covers = [];
let last = 0;
// The real clock, but never twice the same instant (ordering within one test).
const later = () => { last = Math.max(Date.now(), last + 1); return new Date(last); };
const changeRows = ({ where = {} } = {}) => changes
  .filter((c) => (where.siteId === undefined || c.siteId === where.siteId)
    && (where.workspaceId === undefined || c.workspaceId === where.workspaceId)
    && (where.action === undefined || (typeof where.action === 'string' ? c.action === where.action : where.action.in.includes(c.action))))
  .map((c) => structuredClone(c))
  .sort((a, b) => b.createdAt - a.createdAt);
const changeModel = {
  create: jest.fn(async ({ data }) => { const c = { id: changes.length + 1, ...structuredClone(data), createdAt: later() }; changes.push(c); return c; }),
  findMany: jest.fn(async (args) => changeRows(args)),
  update: jest.fn(async ({ where, data }) => {
    const c = changes.find((x) => x.id === where.id);
    if (data.before !== undefined) c.before = structuredClone(data.before);
    if (data.after !== undefined) c.after = structuredClone(data.after);
    return c;
  }),
};
const tx = {
  ispSite: {
    findUnique: jest.fn(async ({ where }) => {
      const r = rows.find((x) => x.workspaceId === where.workspaceId_slug.workspaceId && x.slug === where.workspaceId_slug.slug);
      return r ? structuredClone(r) : null;
    }),
    update: jest.fn(async ({ where, data }) => { const r = rows.find((x) => x.id === where.id); Object.assign(r, structuredClone(data), { updatedAt: new Date() }); return structuredClone(r); }),
    create: jest.fn(async ({ data }) => { const r = { id: rows.length + 1, ...structuredClone(data) }; rows.push(r); return structuredClone(r); }),
  },
  ispSiteChange: changeModel,
};
const prismaMock = {
  ispSite: {
    count: jest.fn(async ({ where }) => rows.filter((r) => r.workspaceId === where.workspaceId).length),
    findMany: jest.fn(async ({ where }) => rows.filter((r) => r.workspaceId === where.workspaceId).map((r) => structuredClone(r))),
    findFirst: jest.fn(async ({ where }) => { const r = rows.find((x) => x.id === where.id && x.workspaceId === where.workspaceId); return r ? structuredClone(r) : null; }),
  },
  ispSiteChange: changeModel,
  urgentResponseOnCallCover: {
    findFirst: jest.fn(async ({ where }) => covers.find((c) => c.workspaceId === where.workspaceId && c.coverTechnicianId === where.coverTechnicianId && !c.cancelledAt && c.endsAt > where.endsAt.gt) || null),
  },
  $transaction: jest.fn(async (fn) => fn(tx)),
};

jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({ default: wsRepo }));
jest.unstable_mockModule('../src/services/urgentResponse/settingsService.js', () => ({ default: settingsSvc }));
jest.unstable_mockModule('../src/services/urgentResponse/onCallService.js', () => ({ default: onCallSvc }));

const { default: router } = await import('../src/routes/ispInfo.routes.js');

const GLOBAL_ADMIN = { email: 'root@example.com', name: 'Root', role: 'admin' };
const WS_ADMIN = { email: 'wsadmin@example.com', name: 'Workspace Admin', role: 'user' };
const ROTATION = { email: 'rota@example.com', name: 'Rota Person', role: 'agent' };
const COVER = { email: 'cover@example.com', name: 'Cover Person', role: 'agent' };
const OUTSIDER = { email: 'outsider@example.com', name: 'Outsider', role: 'user' };
const TECHS = { [ROTATION.email]: { id: 11 }, [COVER.email]: { id: 33 }, [OUTSIDER.email]: { id: 44 }, [WS_ADMIN.email]: { id: 55 } };

function app(user, workspaceId = 1) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.session = { user }; req.workspaceId = workspaceId; next(); });
  a.use('/isp', router);
  // eslint-disable-next-line no-unused-vars
  a.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message, code: err.code, details: err.details }));
  return a;
}

const EXPORT = `# ISP sheets

## Contents

- [Riverton, BC](#riverton-bc)
- [Port Example, AUS](#port-example-aus)

## Riverton, BC

> **Page info**
> *Owner:* Pat Example · *Last verified:* 15 Jan 2026 · *Next review:* YYYY-MM-DD

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Riverton |
| Key holder | Facilities desk |

#### 2) Outage Quick Look

| Field | Value |
| --- | --- |
| Primary ISP (Provider + circuit name) | Northwind Fibre + NWF-0001 |
| Primary ISP support | 📞 1-800-555-0199 · https://support.example.com · 🔐 Vault: Northwind portal |

### 4) ISP A (Primary)

| Field | Value |
| --- | --- |
| Provider | Northwind Fibre |
| Support PIN / verification info | PINVALUE-SYNTH |

##### Optional / conditional circuit fields

| PPPoE username (only if PPPoE) | 🔐 Vault: <entry name / username field> |
| --- | --- |
| PPPoE password (only if PPPoE) | PPPOEVALUE-SYNTH |

## Port Example, AUS

> **Page info**
> *Owner:* <Name> · *Last verified:* 2026-02-11 · *Next review:* YYYY-MM-DD

#### 1) Site Summary

| Field | Value |
| --- | --- |
| Site / Office name | Port Example |
`;

beforeEach(() => {
  jest.clearAllMocks();
  rows = [];
  changes = [];
  wsRepo.getAccessRole.mockImplementation(async (email) => (email === WS_ADMIN.email ? 'admin' : 'viewer'));
  settingsSvc.technicianForEmail.mockImplementation(async (_ws, email) => (TECHS[email] ? { id: TECHS[email].id, email } : null));
  settingsSvc.getSettings.mockResolvedValue({ onCallOrder: [11, 22] });
  onCallSvc.current.mockResolvedValue({ technician: null });
  // Cover Person accepted a cover that starts next week; an old cover of Outsider's is over.
  covers = [
    { workspaceId: 1, coverTechnicianId: 33, cancelledAt: null, endsAt: new Date(Date.now() + 9 * 86400000) },
    { workspaceId: 1, coverTechnicianId: 44, cancelledAt: null, endsAt: new Date(Date.now() - 86400000) },
  ];
});

async function seed() {
  const res = await request(app(GLOBAL_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false });
  expect(res.status).toBe(200);
  return res;
}

describe('access', () => {
  test.each([
    ['global admin', GLOBAL_ADMIN, true, true],
    ['workspace admin', WS_ADMIN, true, true],
    ['rotation member', ROTATION, true, false],
    ['an accepted cover, on now or to come', COVER, true, false],
    ['technician outside the rotation', OUTSIDER, false, false],
  ])('%s', async (_label, user, canRead, canEdit) => {
    const res = await request(app(user)).get('/isp/access');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ canRead, canEdit });
    if (!canRead) expect(res.body.data.count).toBeNull();
    const sites = await request(app(user)).get('/isp/sites');
    expect(sites.status).toBe(canRead ? 200 : 403);
  });

  test('a suggested (unsaved) rotation grants nothing: the saved order is read', async () => {
    await request(app(ROTATION)).get('/isp/access');
    expect(settingsSvc.getSettings).toHaveBeenCalledWith(1, { suggest: false });
  });

  test('a person with no technician row here reads nothing', async () => {
    const res = await request(app({ email: 'stranger@example.com', role: 'user' })).get('/isp/access');
    expect(res.body.data).toMatchObject({ canRead: false, canEdit: false });
  });

  test('rotation members cannot import, edit or verify', async () => {
    await seed();
    const a = app(ROTATION);
    expect((await request(a).post('/isp/import').send({ text: EXPORT })).status).toBe(403);
    expect((await request(a).put('/isp/sites/1/sections/s1').send({ section: { title: 'X', blocks: [] } })).status).toBe(403);
    expect((await request(a).post('/isp/sites/1/verify')).status).toBe(403);
    expect((await request(a).put('/isp/sites/1/details').send({ owner: 'Me' })).status).toBe(403);
  });
});

describe('import', () => {
  test('a dry run by default: counts and dropped field NAMES, nothing written', async () => {
    const res = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dryRun: true, sites: 2, contents: 2, creates: 2, replaces: 0 });
    expect(res.body.data.dropped.fieldNames).toEqual(['PPPoE password (only if PPPoE)', 'Support PIN / verification info']);
    expect(JSON.stringify(res.body)).not.toMatch(/SYNTH/);
    expect(tx.ispSite.create).not.toHaveBeenCalled();
  });

  test('a multipart file upload works too', async () => {
    const res = await request(app(WS_ADMIN)).post('/isp/import').field('dryRun', 'true').attach('file', Buffer.from(EXPORT, 'utf8'), 'isp.md');
    expect(res.status).toBe(200);
    expect(res.body.data.sites).toBe(2);
  });

  test('dryRun=false writes every site; nothing secret reaches the database or the API', async () => {
    const res = await seed();
    expect(res.body.data).toMatchObject({ dryRun: false, imported: true, sites: 2 });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/SYNTH/);
    expect(changes.map((c) => c.action)).toEqual(['import', 'import']);
    const list = await request(app(ROTATION)).get('/isp/sites');
    expect(list.status).toBe(200);
    expect(list.body.data.sites.map((s) => s.slug)).toEqual(['riverton-bc', 'port-example-aus']);
    expect(list.body.data.canEdit).toBe(false);
    expect(JSON.stringify(list.body)).not.toMatch(/SYNTH/);
    const riverton = list.body.data.sites[0];
    expect(riverton.owner).toBe('Pat Example');
    expect(riverton.lastVerifiedAt).toBe('2026-01-15T12:00:00.000Z');
    const pin = riverton.sections.flatMap((s) => s.blocks).flatMap((b) => b.fields || []).find((f) => /PIN/.test(f.key));
    expect(pin).toEqual({ key: 'Support PIN / verification info', redacted: true, vault: null });
  });

  test('re-import replaces by slug and keeps the previous version in history', async () => {
    await seed();
    await request(app(GLOBAL_ADMIN)).post('/isp/import').send({ text: EXPORT.replace('Facilities desk', 'Night guard'), dryRun: false });
    expect(rows).toHaveLength(2);
    const summary = rows[0].sections[0].blocks[0].fields.find((f) => f.key === 'Key holder');
    expect(summary.value).toBe('Night guard');
    const second = changes.filter((c) => c.siteId === 1);
    expect(second).toHaveLength(2);
    expect(JSON.stringify(second[1].before)).toContain('Facilities desk');
  });

  test('a file with no site pages is refused', async () => {
    const res = await request(app(WS_ADMIN)).post('/isp/import').send({ text: '# nothing here\n\nJust text.' });
    expect(res.status).toBe(400);
  });
});

describe('editing', () => {
  const summaryEdit = (fields) => ({ section: { title: 'Site Summary', blocks: [{ id: 'b1', type: 'fields', fields }] } });

  test('an admin saves a section; history records who and which section', async () => {
    await seed();
    const res = await request(app(WS_ADMIN)).put('/isp/sites/1/sections/s1').send(summaryEdit([{ key: 'Site / Office name', value: 'Riverton (main)' }, { key: 'Key holder', value: 'Front desk' }]));
    expect(res.status).toBe(200);
    expect(res.body.data.sections[0].blocks[0].fields).toEqual([{ key: 'Site / Office name', value: 'Riverton (main)' }, { key: 'Key holder', value: 'Front desk' }]);
    const edit = changes.find((c) => c.action === 'edit');
    expect(edit).toMatchObject({ sectionId: 's1', sectionTitle: 'Site Summary', actorEmail: WS_ADMIN.email });
    const history = await request(app(ROTATION)).get('/isp/sites/1/history');
    expect(history.status).toBe(200);
    expect(history.body.data.find((h) => h.action === 'edit')).toMatchObject({ sectionTitle: 'Site Summary', actor: 'Workspace Admin' });
  });

  test.each([
    ['a value in a secret field', [{ key: 'PPPoE password (only if PPPoE)', value: 'typed-SYNTH' }], 'PPPoE password (only if PPPoE)'],
    ['a PIN in a renamed field', [{ key: 'Support PIN', value: '1234-SYNTH' }], 'Support PIN'],
    ['a password spelled out in notes', [{ key: 'Notes', value: 'Password: typed-SYNTH' }], 'Notes'],
  ])('the guard refuses %s, naming the field and never echoing the value', async (_label, fields, name) => {
    await seed();
    const res = await request(app(GLOBAL_ADMIN)).put('/isp/sites/1/sections/s1').send(summaryEdit(fields));
    expect(res.status).toBe(400);
    expect(res.body.message).toContain(name);
    expect(JSON.stringify(res.body)).not.toMatch(/SYNTH/);
    expect(JSON.stringify(rows)).not.toMatch(/SYNTH/);
  });

  test('a secret column in a table refuses values', async () => {
    await seed();
    const res = await request(app(GLOBAL_ADMIN)).put('/isp/sites/1/sections/s1').send({
      section: { title: 'Site Summary', blocks: [{ type: 'table', columns: ['SSID', 'Wi-Fi key'], rows: [['Guest', 'k-SYNTH']] }] },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Wi-Fi key');
  });

  test('naming the vault entry for a secret field is fine', async () => {
    await seed();
    const res = await request(app(GLOBAL_ADMIN)).put('/isp/sites/1/sections/s3').send({
      section: { title: 'ISP A (Primary)', blocks: [{ type: 'fields', fields: [{ key: 'Support PIN / verification info', redacted: true, vault: 'Northwind account' }] }] },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.sections[2].blocks[0].fields[0]).toEqual({ key: 'Support PIN / verification info', redacted: true, vault: 'Northwind account' });
    expect(res.body.data.sections[2].kind).toBe('isp');
  });

  test('an unknown section is a 404; another workspace sees nothing', async () => {
    await seed();
    expect((await request(app(GLOBAL_ADMIN)).put('/isp/sites/1/sections/s99').send(summaryEdit([]))).status).toBe(404);
    expect((await request(app(GLOBAL_ADMIN, 2)).put('/isp/sites/1/sections/s1').send(summaryEdit([]))).status).toBe(404);
  });

  test('mark as verified and details', async () => {
    await seed();
    const v = await request(app(WS_ADMIN)).post('/isp/sites/2/verify');
    expect(v.status).toBe(200);
    expect(v.body.data.lastVerifiedBy).toBe('Workspace Admin');
    const d = await request(app(WS_ADMIN)).put('/isp/sites/2/details').send({ owner: 'Jordan Example', nextReviewAt: '2027-06-30' });
    expect(d.status).toBe(200);
    expect(d.body.data).toMatchObject({ owner: 'Jordan Example', nextReviewAt: '2027-06-30' });
    expect((await request(app(WS_ADMIN)).put('/isp/sites/2/details').send({ nextReviewAt: 'soon' })).status).toBe(400);
  });
});

describe('review 15 Dec', () => {
  test('a failed access lookup is a 503, not a quiet no', async () => {
    wsRepo.getAccessRole.mockRejectedValueOnce(new Error('pool exhausted')).mockRejectedValueOnce(new Error('pool exhausted'));
    expect((await request(app(ROTATION)).get('/isp/access')).status).toBe(503);
    expect((await request(app(ROTATION)).get('/isp/sites')).status).toBe(503);
    settingsSvc.getSettings.mockRejectedValueOnce(new Error('timeout'));
    expect((await request(app(ROTATION)).get('/isp/access')).status).toBe(503);
  });

  test('a cover that is over grants nothing', async () => {
    const res = await request(app(OUTSIDER)).get('/isp/access');
    expect(res.body.data).toMatchObject({ canRead: false });
  });

  test('upload: only .md / .txt; a byte-order mark is fine', async () => {
    const bad = await request(app(WS_ADMIN)).post('/isp/import').attach('file', Buffer.from('%PDF-1.7'), { filename: 'isp.pdf', contentType: 'application/pdf' });
    expect(bad.status).toBe(400);
    const good = await request(app(WS_ADMIN)).post('/isp/import').attach('file', Buffer.from(`\ufeff${EXPORT}`, 'utf8'), { filename: 'isp.txt', contentType: 'text/plain' });
    expect(good.status).toBe(200);
    expect(good.body.data).toMatchObject({ sites: 2, contents: 2 });
  });

  test('"also treat as secret": the preview offers the names, applies the ticks and says which matched', async () => {
    const plain = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT });
    const riverton = plain.body.data.fieldsBySite.find((s) => s.slug === 'riverton-bc');
    expect(riverton.sections.find((s) => s.title === 'Site Summary').fields).toEqual(['Site / Office name', 'Key holder']);
    const extraSecrets = [{ siteSlug: 'riverton-bc', section: 'Site Summary', field: 'Key holder' }];
    const ticked = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, extraSecrets });
    expect(ticked.body.data.extraSecrets).toEqual([{ siteSlug: 'riverton-bc', section: 'site summary', field: 'key holder', matched: 1 }]);
    expect(ticked.body.data.dropped.bySite).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'Key holder', reason: 'marked secret at import' })]));
    // As multipart, the list rides as JSON text.
    const multi = await request(app(WS_ADMIN)).post('/isp/import').field('extraSecrets', JSON.stringify(extraSecrets)).field('dryRun', 'false')
      .attach('file', Buffer.from(EXPORT, 'utf8'), { filename: 'isp.md', contentType: 'text/markdown' });
    expect(multi.status).toBe(200);
    expect(JSON.stringify(rows)).not.toContain('Facilities desk');
  });

  test('re-import skips a site edited here unless told to overwrite; a placeholder owner keeps ours', async () => {
    await seed();
    await request(app(WS_ADMIN)).put('/isp/sites/2/details').send({ owner: 'Jordan Example' });
    await request(app(WS_ADMIN)).put('/isp/sites/1/sections/s1').send({ section: { title: 'Site Summary', blocks: [{ type: 'fields', fields: [{ key: 'Key holder', value: 'Front desk' }] }] } });
    const preview = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT });
    expect(preview.body.data.editedSinceImport).toEqual(['Riverton, BC', 'Port Example, AUS']);
    expect(preview.body.data.perSite.every((s) => s.editedSinceImport && s.willSkip)).toBe(true);
    const skipped = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false });
    expect(skipped.body.data.skipped).toEqual(['Riverton, BC', 'Port Example, AUS']);
    expect(rows[0].sections[0].blocks[0].fields).toEqual([{ key: 'Key holder', value: 'Front desk' }]);
    const forced = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false, overwriteEdited: true });
    expect(forced.body.data.skipped).toEqual([]);
    expect(rows[0].sections[0].blocks[0].fields.find((f) => f.key === 'Key holder').value).toBe('Facilities desk');
    expect(rows[1].owner).toBe('Jordan Example');
    const after = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT });
    expect(after.body.data.editedSinceImport).toEqual([]);
  });

  test('scrub removes a field from the site and from every history row', async () => {
    await seed();
    await request(app(WS_ADMIN)).put('/isp/sites/1/sections/s1').send({ section: { title: 'Site Summary', blocks: [{ type: 'fields', fields: [{ key: 'Key holder', value: 'Missed-SYNTH' }] }] } });
    await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false, overwriteEdited: true });
    expect(JSON.stringify(changes)).toContain('Missed-SYNTH');
    const res = await request(app(WS_ADMIN)).post('/isp/sites/1/scrub').send({ field: 'Key holder' });
    expect(res.status).toBe(200);
    expect(res.body.data.historyRows).toBeGreaterThan(0);
    expect(JSON.stringify(changes)).not.toContain('Missed-SYNTH');
    expect(JSON.stringify(rows)).not.toContain('Facilities desk');
    expect(changes.at(-1)).toMatchObject({ action: 'scrub', after: expect.objectContaining({ field: 'Key holder' }) });
    expect((await request(app(ROTATION)).post('/isp/sites/1/scrub').send({ field: 'Key holder' })).status).toBe(403);
    expect((await request(app(WS_ADMIN)).post('/isp/sites/1/scrub').send({ field: 'PIN: 1234' })).status).toBe(400);
  });

  test('labels and titles that spell out a secret are refused on edit, named by kind only', async () => {
    await seed();
    const res = await request(app(WS_ADMIN)).put('/isp/sites/1/sections/s1').send({
      section: { title: 'Site Summary', blocks: [{ type: 'fields', title: 'Door code: 7777-SYNTH', fields: [{ key: 'Gate code: 1234-SYNTH', value: 'x' }] }] },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('a row label');
    expect(JSON.stringify(res.body)).not.toMatch(/SYNTH/);
  });
});

describe('review round 2', () => {
  test('a scrubbed field stays out of later imports, even when edited sites are overwritten, unless unticked', async () => {
    await seed();
    const scrub = await request(app(WS_ADMIN)).post('/isp/sites/1/scrub').send({ field: 'Key holder', section: 'Site Summary' });
    expect(scrub.status).toBe(200);
    const preview = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, overwriteEdited: true });
    expect(preview.body.data.rememberedSecrets).toEqual([{ siteSlug: 'riverton-bc', section: 'Site Summary', field: 'Key holder', applied: true }]);
    expect(preview.body.data.extraSecrets).toEqual([expect.objectContaining({ field: 'key holder', matched: 1 })]);
    await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false, overwriteEdited: true });
    expect(JSON.stringify(rows)).not.toContain('Facilities desk');
    // Explicitly unticked: the value comes back.
    const forget = [{ siteSlug: 'riverton-bc', section: 'Site Summary', field: 'Key holder' }];
    const again = await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false, overwriteEdited: true, forgetSecrets: forget });
    expect(again.body.data.rememberedSecrets[0].applied).toBe(false);
    expect(JSON.stringify(rows)).toContain('Facilities desk');
  });

  test('"also treat as secret" leaves a trace: the import history row names the field and its count', async () => {
    await request(app(WS_ADMIN)).post('/isp/import').send({ text: EXPORT, dryRun: false, extraSecrets: [{ siteSlug: 'riverton-bc', field: 'Key holder' }] });
    const importRow = changes.find((c) => c.action === 'import' && c.siteId === 1);
    expect(importRow.after.extraSecrets).toEqual([{ section: 'Site Summary', field: 'Key holder', matched: 1 }]);
    const history = await request(app(ROTATION)).get('/isp/sites/1/history');
    expect(history.body.data.find((h) => h.action === 'import').extraSecrets).toEqual([{ section: 'Site Summary', field: 'Key holder', matched: 1 }]);
    expect(JSON.stringify(history.body)).not.toContain('Facilities desk');
  });
});