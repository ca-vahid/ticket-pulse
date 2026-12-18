#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Read-only scan (QA 12-17 Q-A): mail workflows whose requester link switch
 * ("Check status", "Raise urgency", "After-hours support", "Feedback") is on
 * only on the Template step — the copy the editor never showed, which kept
 * the link in the e-mail after someone switched it off on the Send step.
 *
 * Prints, per workspace: workflow id, name, live/draft/archived, and which
 * links are hidden-on in the PUBLISHED definition and in the saved DRAFT.
 * Reads workflow definitions only — no ticket data, no e-mail addresses.
 * Writes nothing. Per hit it also prints whether a send reading the template
 * has more than one parent, whether a propose_reply or a gated send reads the
 * template, and whether a save in the editor (4.4.83+) would move the copy
 * onto the send step ("fold", the same mail) or keep it ("keep").
 *
 * Usage (from backend/):
 *   node scripts/scan-hidden-link-flags.mjs          DATABASE_URL from the environment, else backend/.env
 *   node scripts/scan-hidden-link-flags.mjs --prod   PROD_DATABASE_URL from scripts/.env.prod
 * It prints which database it targets in words, never its address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hiddenLinkFlags, LINK_FLAG_LABELS } from '../src/services/workflowLinkFlags.js';

const argv = process.argv.slice(2);
const PROD = argv.includes('--prod');
const here = path.dirname(fileURLToPath(import.meta.url));

const describeLinks = (findings) => [...new Set(findings.flatMap((f) => f.keys))]
  .map((key) => LINK_FLAG_LABELS[key] || key)
  .join(', ');

/** The scan itself, with Prisma passed in (tests drive it with a mock). */
export async function scanHiddenLinkFlags({ prisma, log = console.log } = {}) {
  const [workspaces, workflows] = await Promise.all([
    prisma.workspace.findMany({ select: { id: true, name: true }, orderBy: { id: 'asc' } }),
    prisma.notificationWorkflow.findMany({
      select: {
        id: true, workspaceId: true, name: true, isEnabled: true, archivedAt: true,
        draftDefinition: true, publishedDefinition: true,
      },
      orderBy: [{ workspaceId: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const names = new Map(workspaces.map((w) => [w.id, w.name]));
  const found = [];
  for (const wf of workflows) {
    const published = wf.publishedDefinition ? hiddenLinkFlags(wf.publishedDefinition) : [];
    const draft = wf.draftDefinition ? hiddenLinkFlags(wf.draftDefinition) : [];
    if (!published.length && !draft.length) continue;
    found.push({
      workspaceId: wf.workspaceId,
      workflowId: wf.id,
      name: wf.name,
      state: wf.archivedAt ? 'archived' : (wf.isEnabled ? 'live' : 'off'),
      publishedLinks: describeLinks(published),
      draftLinks: describeLinks(draft),
      published,
      draft,
    });
  }

  log(`Workflows scanned: ${workflows.length}; with a hidden link switch: ${found.length}`);
  let currentWs = null;
  for (const row of found) {
    if (row.workspaceId !== currentWs) {
      currentWs = row.workspaceId;
      log(`\nWorkspace ${row.workspaceId} — ${names.get(row.workspaceId) || '(unknown)'}`);
    }
    const parts = [
      row.publishedLinks ? `published: ${row.publishedLinks}` : null,
      row.draftLinks ? `draft: ${row.draftLinks}` : null,
    ].filter(Boolean).join(' · ');
    log(`  #${row.workflowId} ${row.name} [${row.state}] — hidden-on ${parts}`);
    // Per hit, what a re-save would do and why (review round 1): nobody re-saves blindly.
    for (const [which, hits] of [['published', row.published], ['draft', row.draft]]) {
      for (const hit of hits) log(`      ${which}: ${describeHit(hit)}`);
    }
  }
  return found;
}

/** One hit in words: the template, its sends, the risk flags, and what a save does. */
export function describeHit(hit) {
  const links = hit.keys.map((key) => LINK_FLAG_LABELS[key] || key).join(', ');
  const multi = hit.multiParentSendIds.length
    ? `send(s) with more than one parent: ${hit.multiParentSendIds.join(', ')}`
    : 'every send has one parent';
  const staged = hit.stagedReaderIds.length
    ? `staged readers (propose_reply / gated send): ${hit.stagedReaderIds.join(', ')}`
    : 'no staged readers';
  const onSave = hit.onSave === 'fold'
    ? 'a save moves it onto the send step (same mail)'
    : 'a save keeps the template copy (not provably the same mail) — switch it off by hand if unwanted';
  return `template "${hit.templateLabel}" → ${hit.sendNodeIds.join(', ')} · ${links} · ${multi} · ${staged} · ${onSave}`;
}

function readEnvValue(file, key) {
  if (!fs.existsSync(file)) return null;
  const m = fs.readFileSync(file, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return m ? m[1].trim().replace(/^"|"$/g, '') : null;
}

function describeTarget(url, source, prodUrl) {
  if (!url) return `no database configured (${source})`;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { host = ''; }
  const strip = (u) => String(u || '').replace(/[?&]connection_limit=\d+/, '');
  if (prodUrl && strip(url) === strip(prodUrl)) return `PRODUCTION database (${source})`;
  return `${/^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/.test(host) ? 'a local database' : 'a remote database'} (${source})`;
}

const redact = (message) => String(message || '')
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, '<database address>')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<host>')
  .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:com|net|org|io|ca)(?::\d+)?\b/gi, '<host>');

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const prodUrl = readEnvValue(path.join(here, '.env.prod'), 'PROD_DATABASE_URL');
    let source;
    if (PROD) {
      if (!prodUrl) throw new Error('PROD_DATABASE_URL missing from scripts/.env.prod');
      process.env.DATABASE_URL = prodUrl;
      source = 'scripts/.env.prod';
    } else if (process.env.DATABASE_URL) {
      source = 'DATABASE_URL from the environment';
    } else {
      const local = readEnvValue(path.join(here, '..', '.env'), 'DATABASE_URL');
      if (local) process.env.DATABASE_URL = local;
      source = 'backend/.env';
    }
    // Local scripts never take more than one connection.
    if (process.env.DATABASE_URL && !/connection_limit=/.test(process.env.DATABASE_URL)) {
      process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
    }
    console.log(`TARGET: ${describeTarget(process.env.DATABASE_URL, source, prodUrl)} — read-only`);
    const { PrismaClient } = await import('@prisma/client');
    const prisma = new PrismaClient({ errorFormat: 'minimal' });
    try {
      await scanHiddenLinkFlags({ prisma });
    } finally {
      await prisma.$disconnect();
    }
  } catch (err) {
    console.error(`Failed: ${redact(err?.message || err)}`);
    process.exitCode = 1;
  }
}
