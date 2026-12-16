import prisma from '../prisma.js';
import logger from '../../utils/logger.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import settingsService from '../urgentResponse/settingsService.js';
import onCallService from '../urgentResponse/onCallService.js';
import { parseIspExport, droppedFieldNames, parseLooseDate } from './ispImportParser.js';
import { findSecretsInSection, redactSections } from './ispSecrets.js';

/**
 * Emergency ISP information (QA 12-15 item 3) — the office sites' ISP sheets
 * on the On-call page.
 *
 * WHO
 *   read: workspace admins (and global admins), the people in the saved
 *         on-call rotation, and whoever holds the phone right now (a cover);
 *   edit: workspace admins and global admins. The rotation has no "owner"
 *         of its own (admins run it in Settings), so editing stays with them.
 *
 * WHAT IS STORED
 *   isp_sites.sections — the page verbatim, with every credential removed by
 *   ispSecrets.js before it is written; the API serializer runs the same
 *   redaction again on the way out, and an edit that would put a credential
 *   back is refused (names only in the message, never the value).
 *
 * RE-IMPORT: by slug. The file wins: a site's sections, page info and owner
 * are replaced by the file's; the previous version is kept in
 * isp_site_changes (action 'import'), so a manual edit the file overwrote can
 * be looked up. Sites that are not in the file are left alone.
 */

const MAX_SITES = 300;
const LIMITS = { blocks: 80, fields: 400, columns: 24, rows: 600, items: 400, key: 300, value: 4000, text: 20000, title: 200, vault: 300 };
const BLOCK_TYPES = new Set(['fields', 'table', 'list', 'text', 'note']);

const str = (v, max) => String(v ?? '').slice(0, max);
const actorEmail = (actor) => (actor?.email ? String(actor.email).toLowerCase().slice(0, 255) : null);
const actorName = (actor) => (actor?.name ? String(actor.name).slice(0, 255) : null);

/** Missing table (migration not applied yet) reads as "nothing here yet". */
function isMissingTable(err) {
  return err?.code === 'P2021' || /does not exist/i.test(err?.message || '');
}

function dateOnly(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** A site row as the API sends it. Runs the redaction again: nothing secret ever leaves. */
export function toSiteJson(row) {
  if (!row) return null;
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
    pageInfo: row.pageInfo || null,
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
      return { ...base, items: (Array.isArray(b.items) ? b.items : []).slice(0, LIMITS.items).map((x) => str(x, LIMITS.value)) };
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

class IspInfoService {
  /**
   * May this person read / edit? Never throws: a failed lookup is a "no".
   * @returns {{ canRead: boolean, canEdit: boolean, reason: string }}
   */
  async access(workspaceId, user) {
    const ws = Number(workspaceId);
    const email = String(user?.email || '').trim().toLowerCase();
    if (user?.role === 'admin') return { canRead: true, canEdit: true, reason: 'admin' };
    if (!email || !ws) return { canRead: false, canEdit: false, reason: 'none' };
    try {
      const { default: wsRepo } = await import('../workspaceRepository.js');
      if ((await wsRepo.getAccessRole(email, ws)) === 'admin') return { canRead: true, canEdit: true, reason: 'admin' };
    } catch (err) {
      logger.debug?.(`ISP access: role lookup failed (${err.message})`);
    }
    try {
      const me = await settingsService.technicianForEmail(ws, email);
      if (!me) return { canRead: false, canEdit: false, reason: 'none' };
      const settings = await settingsService.getSettings(ws, { suggest: false });
      const order = Array.isArray(settings?.onCallOrder) ? settings.onCallOrder.map(Number) : [];
      if (order.includes(Number(me.id))) return { canRead: true, canEdit: false, reason: 'rotation' };
      const now = await onCallService.current(ws, new Date());
      if ((now?.technician?.id ?? null) !== null && Number(now.technician.id) === Number(me.id)) return { canRead: true, canEdit: false, reason: 'on_call_now' };
    } catch (err) {
      logger.debug?.(`ISP access: rotation lookup failed (${err.message})`);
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
  async preview(workspaceId, text) {
    const parsed = this._parse(text);
    const existing = await this._existingSlugs(workspaceId);
    return this._previewJson(parsed, existing);
  }

  _parse(text) {
    const body = String(text ?? '');
    if (!body.trim()) throw new ValidationError('The file is empty');
    if (body.length > 5 * 1024 * 1024) throw new ValidationError('The file is too large (5 MB at most)');
    const parsed = parseIspExport(body);
    if (!parsed.sites.length) throw new ValidationError('No site pages were found in that file. Use the Confluence export of the ISP pages (Markdown).');
    return parsed;
  }

  async _existingSlugs(workspaceId) {
    try {
      const rows = await prisma.ispSite.findMany({ where: { workspaceId: Number(workspaceId) }, select: { slug: true, name: true, heading: true }, take: MAX_SITES });
      return rows;
    } catch (err) {
      if (isMissingTable(err)) return [];
      throw err;
    }
  }

  _previewJson(parsed, existing) {
    const known = new Set(existing.map((r) => r.slug));
    const inFile = new Set(parsed.sites.map((s) => s.slug));
    return {
      sites: parsed.counts.sites,
      contents: parsed.counts.contents,
      missingFromContents: parsed.counts.missingFromContents,
      sections: parsed.counts.sections,
      rows: parsed.counts.rows,
      blankRowsSkipped: parsed.counts.blankRowsSkipped,
      perSite: parsed.counts.perSite.map((s) => ({ ...s, existing: known.has(s.slug) })),
      dropped: {
        count: parsed.dropped.length,
        fieldNames: droppedFieldNames(parsed.dropped),
        bySite: parsed.dropped.map((d) => ({ site: d.site, section: d.section, field: d.field, reason: d.reason })),
      },
      creates: parsed.sites.filter((s) => !known.has(s.slug)).length,
      replaces: parsed.sites.filter((s) => known.has(s.slug)).length,
      notInFile: existing.filter((r) => !inFile.has(r.slug)).map((r) => r.heading || r.name),
    };
  }

  /** Import: upsert every site of the file by slug (the file wins; history keeps the previous version). */
  async importText(workspaceId, text, actor) {
    const ws = Number(workspaceId);
    const parsed = this._parse(text);
    const existing = await this._existingSlugs(ws);
    const preview = this._previewJson(parsed, existing);
    const now = new Date();
    const by = actorEmail(actor);
    await prisma.$transaction(async (tx) => {
      for (const site of parsed.sites) {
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
          owner: site.owner,
          lastVerifiedAt: keepVerified ? before.lastVerifiedAt : lastVerifiedFromFile,
          lastVerifiedBy: keepVerified ? before.lastVerifiedBy : null,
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
            after: { sourceHash: parsed.sourceHash, sections: data.sections.length },
          },
        });
      }
    }, { timeout: 60_000 });
    logger.info(`ISP info: imported ${parsed.sites.length} site(s) into workspace ${ws} (${parsed.dropped.length} secret value(s) left out)`);
    return { ...preview, imported: true };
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
    if (body && Object.prototype.hasOwnProperty.call(body, 'owner')) data.owner = str(body.owner, 200).trim() || null;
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

  /** Who changed what and when (newest first). Section snapshots are redacted copies. */
  async history(workspaceId, siteId, { limit = 50 } = {}) {
    const row = await this._site(workspaceId, siteId);
    const rows = await prisma.ispSiteChange.findMany({
      where: { siteId: row.id, workspaceId: row.workspaceId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(limit) || 50, 1), 200),
      select: { id: true, action: true, sectionId: true, sectionTitle: true, actorEmail: true, actorName: true, createdAt: true },
    });
    return rows.map((r) => ({ id: r.id, action: r.action, sectionId: r.sectionId, sectionTitle: r.sectionTitle, actor: r.actorName || r.actorEmail || null, at: r.createdAt }));
  }
}

export default new IspInfoService();
