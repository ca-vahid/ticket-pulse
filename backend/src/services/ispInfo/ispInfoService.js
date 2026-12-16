import prisma from '../prisma.js';
import logger from '../../utils/logger.js';
import { NotFoundError, ServiceBusyError, ValidationError } from '../../utils/errors.js';
import settingsService from '../urgentResponse/settingsService.js';
import { parseIspExport, droppedFieldNames, parseLooseDate } from './ispImportParser.js';
import { findInlineSecret, findSecretsInSection, redactSections, scrubField } from './ispSecrets.js';

/**
 * Emergency ISP information (QA 12-15 item 3) — the office sites' ISP sheets
 * on the On-call page.
 *
 * WHO
 *   read: workspace admins (and global admins), the people in the saved
 *         on-call rotation, and anyone holding an on-call cover that is on now
 *         or still to come (a cover is only stored once it was set or accepted);
 *   edit: workspace admins and global admins. The rotation has no "owner"
 *         of its own (admins run it in Settings), so editing stays with them.
 *   A lookup that fails is a 503 ("try again"), never a quiet "no".
 *
 * WHAT IS STORED
 *   isp_sites.sections — the page verbatim, with every credential removed by
 *   ispSecrets.js before it is written; the API serializer runs the same
 *   redaction again on the way out, and an edit that would put a credential
 *   back is refused (names only in the message, never the value). An admin
 *   can scrub a field's values from a site and its whole history.
 *
 * RE-IMPORT: by slug. A site edited in Ticket Pulse since its last import is
 * skipped unless the import says `overwriteEdited`; otherwise the file wins
 * (sections, page info replaced; the owner is kept when the file only has a
 * placeholder) and the previous version is kept in isp_site_changes (action
 * 'import'). Sites that are not in the file are left alone. An import may
 * also mark more names as secret (`extraSecrets`), applied before anything
 * is stored and recorded (names and counts) in each site's import row. Fields
 * scrubbed before are remembered and applied to every later import of that
 * site, overwrite or not, unless unticked (`forgetSecrets`).
 */

const MAX_SITES = 300;
const LIMITS = { blocks: 80, fields: 400, columns: 24, rows: 600, items: 400, key: 300, value: 4000, text: 20000, title: 200, vault: 300 };
const BLOCK_TYPES = new Set(['fields', 'table', 'list', 'text', 'note']);
const EDIT_ACTIONS = ['edit', 'details', 'scrub'];

const str = (v, max) => String(v ?? '').slice(0, max);
const actorEmail = (actor) => (actor?.email ? String(actor.email).toLowerCase().slice(0, 255) : null);
const actorName = (actor) => (actor?.name ? String(actor.name).slice(0, 255) : null);

/** Missing table (migration not applied yet) reads as "nothing here yet". Nothing else does. */
export function isMissingTable(err) {
  return err?.code === 'P2021' || /relation "?[^"\s]*"? does not exist/i.test(err?.message || '');
}

function dateOnly(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** A site row as the API sends it. Runs the redaction again: nothing secret ever leaves. */
export function toSiteJson(row) {
  if (!row) return null;
  const info = row.pageInfo && typeof row.pageInfo === 'object' ? row.pageInfo : null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    heading: row.heading || row.name,
    region: row.region || null,
    country: row.country || null,
    group: row.siteGroup || 'other',
    sortOrder: row.sortOrder ?? 0,
    owner: row.owner || null,
    pageInfo: info ? {
      ...info,
      ownerText: findInlineSecret(info.ownerText) ? null : (info.ownerText ?? null),
      notes: (Array.isArray(info.notes) ? info.notes : []).filter((n) => !findInlineSecret(n)),
    } : null,
    lastVerifiedAt: row.lastVerifiedAt || null,
    lastVerifiedBy: row.lastVerifiedBy || null,
    nextReviewAt: dateOnly(row.nextReviewAt),
    importedAt: row.importedAt || null,
    updatedAt: row.updatedAt || null,
    updatedBy: row.updatedBy || null,
    sections: redactSections(row.sections),
  };
}

/** A submitted section, cut to shape. Keeps the stored id/kind/number/heading. */
export function cleanSection(input, existing = {}) {
  if (!input || typeof input !== 'object') throw new ValidationError('Send the section to save');
  const title = str(input.title ?? existing.title, LIMITS.title).trim();
  if (!title) throw new ValidationError('A section needs a title');
  const blocksIn = Array.isArray(input.blocks) ? input.blocks : [];
  if (blocksIn.length > LIMITS.blocks) throw new ValidationError(`A section holds at most ${LIMITS.blocks} parts`);
  const seen = new Set();
  const blocks = blocksIn.map((b, i) => {
    const type = BLOCK_TYPES.has(b?.type) ? b.type : null;
    if (!type) throw new ValidationError('Each part must be fields, a table, a list or text');
    let id = /^[A-Za-z0-9_-]{1,40}$/.test(String(b.id || '')) ? String(b.id) : `n${i + 1}`;
    while (seen.has(id)) id = `${id}x`;
    seen.add(id);
    const base = { id, title: b.title === null || b.title === undefined || b.title === '' ? null : str(b.title, LIMITS.title), type };
    if (type === 'fields') {
      const fields = (Array.isArray(b.fields) ? b.fields : []).slice(0, LIMITS.fields).map((f) => (f?.redacted
        ? { key: str(f.key, LIMITS.key), redacted: true, vault: f.vault ? str(f.vault, LIMITS.vault).trim() || null : null, ...(String(f.value ?? '').trim() ? { value: str(f.value, LIMITS.value) } : {}) }
        : { key: str(f?.key, LIMITS.key), value: str(f?.value, LIMITS.value) }));
      return { ...base, fields };
    }
    if (type === 'table') {
      const columns = (Array.isArray(b.columns) ? b.columns : []).slice(0, LIMITS.columns).map((c) => str(c, LIMITS.title));
      if (!columns.length) throw new ValidationError('A table needs at least one column');
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, LIMITS.rows)
        .map((r) => columns.map((_, k) => str(Array.isArray(r) ? r[k] : '', LIMITS.value)));
      const out = { ...base, columns, rows };
      if (Array.isArray(b.redactedColumns) && b.redactedColumns.length) out.redactedColumns = b.redactedColumns.slice(0, LIMITS.columns).map((c) => str(c, LIMITS.title));
      return out;
    }
    if (type === 'list') {
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, LIMITS.items).map((x) => str(x, LIMITS.value));
      const levels = Array.isArray(b.levels) ? items.map((_, k) => Math.max(0, Math.min(6, Number(b.levels[k]) || 0))) : null;
      return { ...base, items, ...(levels && levels.some((l) => l > 0) ? { levels } : {}) };
    }
    return { ...base, text: str(b.text, LIMITS.text) };
  });
  return {
    id: existing.id,
    title,
    number: existing.number ?? null,
    heading: existing.heading ?? null,
    kind: existing.kind || 'other',
    blocks,
  };
}

const extraKey = (x) => [x.siteSlug || '', x.section || '', x.field || ''].map((s) => String(s).trim().toLowerCase()).join('|');

/** `extraSecrets` from a request: [{ siteSlug?, section?, field }], cut to shape. */
export function cleanExtraSecrets(input) {
  let list = input;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { throw new ValidationError('extraSecrets must be a list'); }
  }
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) throw new ValidationError('extraSecrets must be a list');
  return list.slice(0, 500)
    .filter((x) => x && typeof x === 'object' && String(x.field || '').trim())
    .map((x) => ({
      field: str(x.field, LIMITS.key).trim(),
      ...(x.siteSlug ? { siteSlug: str(x.siteSlug, 120).trim() } : {}),
      ...(x.section ? { section: str(x.section, LIMITS.title).trim() } : {}),
    }));
}

const busy = (what, err) => {
  logger.warn(`ISP access: ${what} lookup failed (${err?.message || err})`);
  return Object.assign(new ServiceBusyError('Could not check access to the ISP information. Try again.'), { code: 'service_busy' });
};

class IspInfoService {
  /**
   * May this person read / edit?
   * @returns {{ canRead: boolean, canEdit: boolean, reason: string }}
   * @throws ServiceBusyError (503) when a lookup fails — the caller retries; it is not a "no".
   */
  async access(workspaceId, user) {
    const ws = Number(workspaceId);
    const email = String(user?.email || '').trim().toLowerCase();
    if (user?.role === 'admin') return { canRead: true, canEdit: true, reason: 'admin' };
    if (!email || !ws) return { canRead: false, canEdit: false, reason: 'none' };
    let role;
    try {
      const { default: wsRepo } = await import('../workspaceRepository.js');
      role = await wsRepo.getAccessRole(email, ws);
    } catch (err) {
      throw busy('role', err);
    }
    if (role === 'admin') return { canRead: true, canEdit: true, reason: 'admin' };
    let me;
    let order;
    try {
      me = await settingsService.technicianForEmail(ws, email);
      if (!me) return { canRead: false, canEdit: false, reason: 'none' };
      const settings = await settingsService.getSettings(ws, { suggest: false });
      order = Array.isArray(settings?.onCallOrder) ? settings.onCallOrder.map(Number) : [];
    } catch (err) {
      throw busy('rotation', err);
    }
    if (order.includes(Number(me.id))) return { canRead: true, canEdit: false, reason: 'rotation' };
    try {
      // A cover on now or still to come (set by an admin, or accepted from a request).
      const cover = await prisma.urgentResponseOnCallCover.findFirst({
        where: { workspaceId: ws, coverTechnicianId: Number(me.id), cancelledAt: null, endsAt: { gt: new Date() } },
        select: { id: true },
      });
      if (cover) return { canRead: true, canEdit: false, reason: 'cover' };
    } catch (err) {
      if (!isMissingTable(err)) throw busy('cover', err);
    }
    return { canRead: false, canEdit: false, reason: 'none' };
  }

  async count(workspaceId) {
    try {
      return await prisma.ispSite.count({ where: { workspaceId: Number(workspaceId) } });
    } catch (err) {
      if (isMissingTable(err)) return 0;
      throw err;
    }
  }

  async list(workspaceId) {
    try {
      const rows = await prisma.ispSite.findMany({
        where: { workspaceId: Number(workspaceId) },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: MAX_SITES,
      });
      return rows.map(toSiteJson);
    } catch (err) {
      if (isMissingTable(err)) return [];
      throw err;
    }
  }

  async _site(workspaceId, siteId) {
    const id = Number(siteId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('That site id is not valid');
    const row = await prisma.ispSite.findFirst({ where: { id, workspaceId: Number(workspaceId) } });
    if (!row) throw new NotFoundError('That site is not here');
    return row;
  }

  async get(workspaceId, siteId) {
    return toSiteJson(await this._site(workspaceId, siteId));
  }

  /** What an import would do. Writes nothing; names dropped fields, never their values. */
  async preview(workspaceId, text, { extraSecrets = [], forgetSecrets = [], overwriteEdited = false } = {}) {
    const existing = await this._existing(workspaceId);
    const { extras, remembered } = await this._effectiveExtras(workspaceId, existing, extraSecrets, forgetSecrets);
    const parsed = this._parse(text, extras);
    return { ...this._previewJson(parsed, existing, { overwriteEdited }), rememberedSecrets: remembered };
  }

  /**
   * Fields an admin scrubbed from a site are remembered (read from the 'scrub'
   * history rows) and treated as secret by every later import of that site —
   * also when edited sites are overwritten — unless the admin unticks them for
   * an import (`forgetSecrets`).
   */
  async _rememberedSecrets(workspaceId, existing) {
    const slugById = new Map(existing.map((r) => [r.id, r.slug]));
    let rows = [];
    try {
      rows = await prisma.ispSiteChange.findMany({
        where: { workspaceId: Number(workspaceId), action: 'scrub' },
        select: { siteId: true, sectionTitle: true, after: true },
        take: 2000,
      });
    } catch (err) {
      if (!isMissingTable(err)) throw err;
    }
    const seen = new Set();
    const out = [];
    for (const r of rows || []) {
      const field = r.after && typeof r.after === 'object' ? String(r.after.field || '').trim() : '';
      const siteSlug = slugById.get(r.siteId);
      if (!field || !siteSlug) continue;
      const item = { siteSlug, ...(r.sectionTitle ? { section: r.sectionTitle } : {}), field };
      const k = extraKey(item);
      if (!seen.has(k)) { seen.add(k); out.push(item); }
    }
    return out;
  }

  /** The ticks of this import plus the remembered scrubs not unticked; `remembered` says which were applied. */
  async _effectiveExtras(workspaceId, existing, extraSecrets, forgetSecrets) {
    const asked = cleanExtraSecrets(extraSecrets);
    const forget = new Set(cleanExtraSecrets(forgetSecrets).map(extraKey));
    const remembered = (await this._rememberedSecrets(workspaceId, existing)).map((x) => ({ ...x, applied: !forget.has(extraKey(x)) }));
    const keys = new Set(asked.map(extraKey));
    const extras = [...asked];
    for (const x of remembered) {
      if (!x.applied || keys.has(extraKey(x))) continue;
      keys.add(extraKey(x));
      extras.push({ siteSlug: x.siteSlug, ...(x.section ? { section: x.section } : {}), field: x.field });
    }
    return { extras, remembered };
  }

  _parse(text, extraSecrets = []) {
    const body = String(text ?? '');
    if (!body.trim()) throw new ValidationError('The file is empty');
    if (body.length > 5 * 1024 * 1024) throw new ValidationError('The file is too large (5 MB at most)');
    const parsed = parseIspExport(body, { extraSecrets: cleanExtraSecrets(extraSecrets) });
    if (!parsed.sites.length) throw new ValidationError('No site pages were found in that file. Use the Confluence export of the ISP pages (Markdown).');
    return parsed;
  }

  /** The workspace's sites, each with `editedSinceImport` (edited, owner/review changed or scrubbed in TP after its last import). */
  async _existing(workspaceId) {
    const ws = Number(workspaceId);
    let rows;
    try {
      rows = await prisma.ispSite.findMany({ where: { workspaceId: ws }, select: { id: true, slug: true, name: true, heading: true, importedAt: true }, take: MAX_SITES });
    } catch (err) {
      if (isMissingTable(err)) return [];
      throw err;
    }
    if (!rows.length) return [];
    const changes = await prisma.ispSiteChange.findMany({
      where: { workspaceId: ws, action: { in: EDIT_ACTIONS } },
      select: { siteId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });
    const lastEdit = new Map();
    for (const c of changes) if (!lastEdit.has(c.siteId)) lastEdit.set(c.siteId, c.createdAt);
    return rows.map((r) => {
      const edited = lastEdit.get(r.id);
      return { ...r, editedSinceImport: Boolean(edited && (!r.importedAt || new Date(edited) > new Date(r.importedAt))) };
    });
  }

  _previewJson(parsed, existing, { overwriteEdited = false } = {}) {
    const bySlug = new Map(existing.map((r) => [r.slug, r]));
    const inFile = new Set(parsed.sites.map((s) => s.slug));
    const edited = parsed.sites.filter((s) => bySlug.get(s.slug)?.editedSinceImport);
    return {
      sites: parsed.counts.sites,
      contents: parsed.counts.contents,
      missingFromContents: parsed.counts.missingFromContents,
      headingWarnings: parsed.counts.headingWarnings,
      sections: parsed.counts.sections,
      rows: parsed.counts.rows,
      blankRowsSkipped: parsed.counts.blankRowsSkipped,
      perSite: parsed.counts.perSite.map((s) => ({
        ...s,
        existing: bySlug.has(s.slug),
        editedSinceImport: Boolean(bySlug.get(s.slug)?.editedSinceImport),
        willSkip: Boolean(bySlug.get(s.slug)?.editedSinceImport) && !overwriteEdited,
      })),
      dropped: {
        count: parsed.dropped.length,
        fieldNames: droppedFieldNames(parsed.dropped),
        bySite: parsed.dropped.map((d) => ({ site: d.site, section: d.section, field: d.field, reason: d.reason })),
      },
      extraSecrets: parsed.extraSecrets,
      fieldsBySite: parsed.fieldsBySite,
      creates: parsed.sites.filter((s) => !bySlug.has(s.slug)).length,
      replaces: parsed.sites.filter((s) => bySlug.has(s.slug) && !(bySlug.get(s.slug).editedSinceImport && !overwriteEdited)).length,
      editedSinceImport: edited.map((s) => s.heading),
      overwriteEdited: Boolean(overwriteEdited),
      notInFile: existing.filter((r) => !inFile.has(r.slug)).map((r) => r.heading || r.name),
    };
  }

  /**
   * Import: upsert every site of the file by slug. Sites edited in TP since
   * their last import are skipped unless `overwriteEdited`; the previous
   * version of each replaced site is kept in its history.
   */
  async importText(workspaceId, text, actor, { extraSecrets = [], forgetSecrets = [], overwriteEdited = false } = {}) {
    const ws = Number(workspaceId);
    const existing = await this._existing(ws);
    const { extras, remembered } = await this._effectiveExtras(ws, existing, extraSecrets, forgetSecrets);
    const parsed = this._parse(text, extras);
    const preview = { ...this._previewJson(parsed, existing, { overwriteEdited }), rememberedSecrets: remembered };
    const skip = new Set(preview.perSite.filter((s) => s.willSkip).map((s) => s.slug));
    const now = new Date();
    const by = actorEmail(actor);
    await prisma.$transaction(async (tx) => {
      for (const site of parsed.sites) {
        if (skip.has(site.slug)) continue;
        const before = await tx.ispSite.findUnique({ where: { workspaceId_slug: { workspaceId: ws, slug: site.slug } } });
        const lastVerifiedFromFile = site.lastVerifiedAt ? new Date(`${site.lastVerifiedAt}T12:00:00Z`) : null;
        // A "Mark as verified" made in Ticket Pulse after the file's date is kept.
        const keepVerified = before?.lastVerifiedAt && before.lastVerifiedBy && (!lastVerifiedFromFile || before.lastVerifiedAt > lastVerifiedFromFile);
        const data = {
          name: site.name,
          heading: site.heading,
          region: site.region,
          country: site.country,
          siteGroup: site.group,
          sortOrder: site.sortOrder,
          sections: redactSections(site.sections),
          pageInfo: site.pageInfo,
          // The file's owner; a placeholder ("<Name>") keeps whoever is named here.
          owner: site.owner || before?.owner || null,
          lastVerifiedAt: keepVerified ? before.lastVerifiedAt : (lastVerifiedFromFile ?? before?.lastVerifiedAt ?? null),
          lastVerifiedBy: keepVerified ? before.lastVerifiedBy : (lastVerifiedFromFile ? null : (before?.lastVerifiedBy ?? null)),
          nextReviewAt: site.nextReviewAt ? new Date(`${site.nextReviewAt}T00:00:00Z`) : (before?.nextReviewAt ?? null),
          sourceHash: parsed.sourceHash,
          importedAt: now,
          importedBy: by,
          updatedBy: by,
        };
        const row = before
          ? await tx.ispSite.update({ where: { id: before.id }, data })
          : await tx.ispSite.create({ data: { workspaceId: ws, slug: site.slug, ...data } });
        await tx.ispSiteChange.create({
          data: {
            siteId: row.id,
            workspaceId: ws,
            action: 'import',
            actorEmail: by,
            actorName: actorName(actor),
            before: before ? { sections: redactSections(before.sections), owner: before.owner, pageInfo: before.pageInfo } : null,
            // Names only: which "also treat as secret" ticks matched on this site, and how often.
            after: { sourceHash: parsed.sourceHash, sections: data.sections.length, ...(site.extraSecrets?.length ? { extraSecrets: site.extraSecrets } : {}) },
          },
        });
      }
    }, { timeout: 60_000 });
    logger.info(`ISP info: imported ${parsed.sites.length - skip.size} site(s) into workspace ${ws}, skipped ${skip.size} edited (${parsed.dropped.length} secret value(s) left out)`);
    return { ...preview, imported: true, importedSites: parsed.sites.length - skip.size, skipped: parsed.sites.filter((s) => skip.has(s.slug)).map((s) => s.heading) };
  }

  /** Replace one section of a site. Refuses anything that would put a credential on the page. */
  async updateSection(workspaceId, siteId, sectionId, body, actor) {
    const row = await this._site(workspaceId, siteId);
    const sections = Array.isArray(row.sections) ? row.sections : [];
    const isNew = sectionId === 'new';
    const index = isNew ? -1 : sections.findIndex((s) => s?.id === sectionId);
    if (!isNew && index < 0) throw new NotFoundError('That section is not on this site any more. Reload the page.');
    const existing = isNew ? { id: this._nextSectionId(sections), kind: 'other' } : sections[index];
    const next = cleanSection(body, existing);
    const problems = findSecretsInSection(next);
    if (problems.length) {
      const names = [...new Set(problems.map((p) => p.field))].join(', ');
      throw new ValidationError(`Passwords, PINs and keys stay in the vault. Put the vault entry's name instead, then save again (${names}).`, { fields: problems });
    }
    const [clean] = redactSections([next]);
    const updated = isNew ? [...sections, clean] : sections.map((s, k) => (k === index ? clean : s));
    const by = actorEmail(actor);
    const saved = await prisma.$transaction(async (tx) => {
      const out = await tx.ispSite.update({ where: { id: row.id }, data: { sections: updated, updatedBy: by } });
      await tx.ispSiteChange.create({
        data: {
          siteId: row.id,
          workspaceId: row.workspaceId,
          action: 'edit',
          sectionId: clean.id,
          sectionTitle: clean.title,
          actorEmail: by,
          actorName: actorName(actor),
          before: isNew ? null : redactSections([sections[index]])[0],
          after: clean,
        },
      });
      return out;
    });
    return toSiteJson(saved);
  }

  _nextSectionId(sections) {
    let n = sections.length + 1;
    const ids = new Set(sections.map((s) => s?.id));
    while (ids.has(`s${n}`)) n += 1;
    return `s${n}`;
  }

  /** Owner and next review date (the page header). */
  async updateDetails(workspaceId, siteId, body, actor) {
    const row = await this._site(workspaceId, siteId);
    const data = {};
    if (body && Object.prototype.hasOwnProperty.call(body, 'owner')) {
      const owner = str(body.owner, 200).trim();
      if (findInlineSecret(owner)) throw new ValidationError('The owner looks like a credential. Name a person.');
      data.owner = owner || null;
    }
    if (body && Object.prototype.hasOwnProperty.call(body, 'nextReviewAt')) {
      if (!body.nextReviewAt) data.nextReviewAt = null;
      else {
        const d = parseLooseDate(body.nextReviewAt);
        if (!d) throw new ValidationError('Give the next review date as YYYY-MM-DD');
        data.nextReviewAt = new Date(`${d}T00:00:00Z`);
      }
    }
    if (!Object.keys(data).length) return toSiteJson(row);
    const by = actorEmail(actor);
    const saved = await prisma.$transaction(async (tx) => {
      const out = await tx.ispSite.update({ where: { id: row.id }, data: { ...data, updatedBy: by } });
      await tx.ispSiteChange.create({
        data: {
          siteId: row.id,
          workspaceId: row.workspaceId,
          action: 'details',
          actorEmail: by,
          actorName: actorName(actor),
          before: { owner: row.owner, nextReviewAt: dateOnly(row.nextReviewAt) },
          after: { owner: out.owner, nextReviewAt: dateOnly(out.nextReviewAt) },
        },
      });
      return out;
    });
    return toSiteJson(saved);
  }

  async verify(workspaceId, siteId, actor) {
    const row = await this._site(workspaceId, siteId);
    const by = actorEmail(actor) || 'unknown';
    const saved = await prisma.$transaction(async (tx) => {
      const out = await tx.ispSite.update({ where: { id: row.id }, data: { lastVerifiedAt: new Date(), lastVerifiedBy: actorName(actor) || by, updatedBy: by } });
      await tx.ispSiteChange.create({
        data: { siteId: row.id, workspaceId: row.workspaceId, action: 'verify', actorEmail: by, actorName: actorName(actor), before: { lastVerifiedAt: row.lastVerifiedAt }, after: { lastVerifiedAt: out.lastVerifiedAt } },
      });
      return out;
    });
    return toSiteJson(saved);
  }

  /**
   * Scrub: remove every value of one field (optionally in one section) from a
   * site AND from all of its history rows — for a value the rule missed. The
   * field becomes "In the vault"; the scrub itself is recorded (name only).
   */
  async scrub(workspaceId, siteId, { field, section = null } = {}, actor) {
    const name = str(field, LIMITS.key).trim();
    if (!name) throw new ValidationError('Name the field to remove');
    if (findInlineSecret(name)) throw new ValidationError('Give the field name only, not its value');
    const sectionTitle = section ? str(section, LIMITS.title).trim() : null;
    const row = await this._site(workspaceId, siteId);
    const by = actorEmail(actor);
    const result = await prisma.$transaction(async (tx) => {
      const current = scrubField(Array.isArray(row.sections) ? row.sections : [], name, sectionTitle);
      const history = await tx.ispSiteChange.findMany({ where: { siteId: row.id, workspaceId: row.workspaceId }, select: { id: true, before: true, after: true }, take: 10000 });
      let historyRows = 0;
      let historyValues = 0;
      for (const h of history) {
        const b = scrubField(h.before, name, sectionTitle);
        const a = scrubField(h.after, name, sectionTitle);
        if (b.count || a.count) {
          historyRows += 1;
          historyValues += b.count + a.count;
          await tx.ispSiteChange.update({ where: { id: h.id }, data: { before: b.value ?? undefined, after: a.value ?? undefined } });
        }
      }
      const out = await tx.ispSite.update({ where: { id: row.id }, data: { sections: current.value, updatedBy: by } });
      await tx.ispSiteChange.create({
        data: {
          siteId: row.id,
          workspaceId: row.workspaceId,
          action: 'scrub',
          sectionTitle,
          actorEmail: by,
          actorName: actorName(actor),
          before: null,
          after: { field: name, values: current.count, historyRows, historyValues },
        },
      });
      return { out, removed: current.count, historyRows, historyValues };
    }, { timeout: 60_000 });
    logger.info(`ISP info: scrubbed a field from site ${row.id} (${result.removed} current, ${result.historyValues} in ${result.historyRows} history row(s))`);
    return { site: toSiteJson(result.out), removed: result.removed, historyRows: result.historyRows, historyValues: result.historyValues };
  }

  /** Who changed what and when (newest first). Section snapshots are redacted copies. */
  async history(workspaceId, siteId, { limit = 50 } = {}) {
    const row = await this._site(workspaceId, siteId);
    const rows = await prisma.ispSiteChange.findMany({
      where: { siteId: row.id, workspaceId: row.workspaceId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(limit) || 50, 1), 200),
      select: { id: true, action: true, sectionId: true, sectionTitle: true, actorEmail: true, actorName: true, createdAt: true, after: true },
    });
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      sectionId: r.sectionId,
      sectionTitle: r.sectionTitle,
      ...(r.action === 'scrub' && r.after && typeof r.after === 'object' ? { field: r.after.field ?? null } : {}),
      ...(r.action === 'import' && Array.isArray(r.after?.extraSecrets) && r.after.extraSecrets.length
        ? { extraSecrets: r.after.extraSecrets.map((x) => ({ section: x.section ?? null, field: String(x.field ?? ''), matched: Number(x.matched) || 0 })) }
        : {}),
      actor: r.actorName || r.actorEmail || null,
      at: r.createdAt,
    }));
  }
}

export default new IspInfoService();
