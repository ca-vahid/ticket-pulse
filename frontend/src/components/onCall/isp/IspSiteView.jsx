import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, ExternalLink, History, Lock, Pencil, Phone, UserRound } from 'lucide-react';
import { Button } from '../../ui';
import { IspBlock, IspValue, VaultMark } from './IspBlocks';
import { PHONE_FIELD_RE, formatIspDate, quickLook } from '../../../utils/ispFormat';

/**
 * One office on the Emergency ISP information tab: who owns the sheet and
 * when it was last checked, the outage quick look (both providers with a
 * call button, portal and vault entry; failover, STS, known issues, demarc),
 * then every section of the imported page, verbatim.
 */

function scrollToSection(id) {
  const el = typeof document !== 'undefined' ? document.getElementById(`isp-section-${id}`) : null;
  if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * Does the sheet's support line say more than the call button, portal link and
 * vault name already show ("option 2", hours, an e-mail)? Then it is shown as
 * written underneath, so nothing on the sheet is lost.
 */
function supportHasMore(data) {
  let rest = String(data.supportText || '');
  for (const part of [data.phone, data.portal]) if (part) rest = rest.split(part).join(' ');
  rest = rest.replace(/vault:\s*(?:<[^>]*>|[^·|—–]*)/i, ' ').replace(/[📞🔐·|—–\s]+/gu, ' ').trim();
  return /[\p{L}\p{N}]/u.test(rest);
}

/** Copies a support number as written; falls back to a hidden textarea when the clipboard API is missing or refused. */
function CopyNumberButton({ number }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(number);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = number;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { ok = false; }
    }
    if (ok) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <>
      <Button type="button" variant="outline" size="icon" className="tp-focus-ring shrink-0" onClick={copy} aria-label={`Copy ${number}`} title="Copy number">
        {copied ? <Check aria-hidden="true" className="text-emerald-600 dark:text-emerald-400" /> : <Copy aria-hidden="true" />}
      </Button>
      <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
    </>
  );
}

function ProviderCard({ label, data, primary }) {
  const empty = !data.provider && !data.supportText && !data.circuit;
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-4" data-testid={`isp-provider-${primary ? 'primary' : 'secondary'}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      {empty ? (
        <p className="mt-2 text-sm text-muted-foreground">Not recorded on this sheet.</p>
      ) : (
        <>
          <p className="mt-1.5 break-words text-lg font-semibold leading-snug text-foreground">{data.provider || 'Provider not named'}</p>
          {data.circuit && <p className="mt-0.5 break-words font-mono text-xs text-muted-foreground">{data.circuit}</p>}
          {data.phoneHref ? (
            <div className="mt-3 flex items-center gap-2">
              <Button asChild variant={primary ? 'default' : 'outline'} className="min-w-0 flex-1">
                <a href={data.phoneHref} aria-label={`Call ${data.provider || label} support: ${data.phone}`}>
                  <Phone aria-hidden="true" />
                  <span className="truncate">Call support · {data.phone}</span>
                </a>
              </Button>
              <CopyNumberButton number={data.phone} />
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">No support number on the sheet.</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
            {data.portal && (
              <a href={data.portal} target="_blank" rel="noreferrer noopener" className="tp-focus-ring inline-flex items-center gap-1 rounded-sm font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
                Support portal
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
            {data.vault && <VaultMark vault={data.vault} />}
          </div>
          {data.supportText && supportHasMore(data) && (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              <IspValue value={data.supportText} phones />
            </p>
          )}
          {data.sectionId && (
            <button type="button" onClick={() => scrollToSection(data.sectionId)} className="tp-focus-ring mt-2 rounded-sm text-xs font-medium text-primary hover:underline">
              Circuit, account and IP details
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Fact({ label, value, wide = false }) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm text-foreground"><IspValue value={value} /></dd>
    </div>
  );
}

function SectionCard({ section, canEdit, onEdit }) {
  return (
    <section id={`isp-section-${section.id}`} aria-labelledby={`isp-section-title-${section.id}`} className="scroll-mt-24 overflow-hidden rounded-xl border border-border bg-card shadow-subtle">
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
        <h3 id={`isp-section-title-${section.id}`} className="min-w-0 break-words text-sm font-semibold text-foreground">{section.title}</h3>
        {canEdit && (
          <Button variant="ghost" size="sm" onClick={() => onEdit(section)} className="-my-1 h-8 shrink-0 px-2" aria-label={`Edit ${section.title}`}>
            <Pencil aria-hidden="true" />
            Edit
          </Button>
        )}
      </div>
      <div className="pb-1">
        {(section.blocks || []).length === 0
          ? <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">Nothing under this heading yet.</p>
          : section.blocks.map((block) => <IspBlock key={block.id} block={block} />)}
      </div>
    </section>
  );
}

export default function IspSiteView({ site, canEdit, busy = false, onEditSection, onVerify, onEditDetails, onHistory, onAddSection }) {
  const q = useMemo(() => quickLook(site), [site]);
  const sections = site.sections || [];
  const quickSection = sections.find((s) => s.id === q.sectionId) || null;
  const others = sections.filter((s) => s.id !== q.sectionId);
  const info = site.pageInfo || {};
  const verified = site.lastVerifiedAt
    ? `${formatIspDate(site.lastVerifiedAt)}${site.lastVerifiedBy ? ` by ${site.lastVerifiedBy}` : ''}`
    : (info.lastVerified || 'Not recorded');
  const nextReview = site.nextReviewAt ? formatIspDate(site.nextReviewAt) : 'Not set';
  const place = site.group === 'international' ? `International${site.region ? ` · ${site.region}` : ''}` : (site.country || site.region || '');

  return (
    <article aria-labelledby="isp-site-name" className="min-w-0 space-y-5" data-testid="isp-site">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id="isp-site-name" className="break-words text-xl font-semibold text-foreground">
            {site.name}
            {site.region && site.group !== 'international' && <span className="ml-2 text-base font-normal text-muted-foreground">{site.region}</span>}
          </h2>
          {place && <p className="mt-0.5 text-xs text-muted-foreground">{place}</p>}
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><UserRound className="h-3.5 w-3.5" aria-hidden="true" />Owner {site.owner || 'not named'}</span>
            <span>Last verified {verified}</span>
            <span>Next review {nextReview}</span>
          </p>
          {(info.notes || []).length > 0 && (
            <div className="mt-1.5 space-y-0.5 text-xs text-muted-foreground" data-testid="isp-page-notes">
              {info.notes.map((n, i) => <p key={i} className="break-words"><IspValue value={n} /></p>)}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onHistory}>
            <History aria-hidden="true" />
            History
          </Button>
          {canEdit && (
            <>
              <Button variant="outline" size="sm" onClick={onEditDetails} disabled={busy}>
                <Pencil aria-hidden="true" />
                Owner and review
              </Button>
              <Button variant="outline" size="sm" onClick={onVerify} disabled={busy}>
                <CheckCircle2 aria-hidden="true" />
                Mark as verified
              </Button>
            </>
          )}
        </div>
      </header>

      <section aria-labelledby="isp-quick-look" className="rounded-2xl border border-border bg-muted/50 p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 id="isp-quick-look" className="text-[13px] font-semibold text-foreground">Outage quick look</h3>
          {canEdit && quickSection && (
            <Button variant="ghost" size="sm" onClick={() => onEditSection(quickSection)} className="h-8 px-2" aria-label="Edit the outage quick look">
              <Pencil aria-hidden="true" />
              Edit
            </Button>
          )}
        </div>
        {!quickSection && <p className="mb-3 text-sm text-muted-foreground">This sheet has no quick look section; the providers below come from its ISP sections.</p>}
        <div className={`grid gap-3 ${q.hasSecondary ? 'md:grid-cols-2' : ''}`}>
          <ProviderCard label="Primary" data={q.primary} primary />
          {q.hasSecondary && <ProviderCard label="Secondary · backup" data={q.secondary} primary={false} />}
        </div>
        <dl className="mt-4 grid gap-x-6 gap-y-4 border-t border-border pt-4 sm:grid-cols-2">
          <Fact label="Failover internet (SD-WAN)" value={q.sdwan} />
          <Fact label="Failover STS" value={q.sts} />
          <Fact label="Known issues · historical flakiness" value={q.knownIssues} />
          <Fact label="Demarc location" value={q.demarc} />
          {q.extra.map((f, i) => (
            <div key={`${f.key}-${i}`} className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{f.key}</dt>
              <dd className="mt-1 text-sm text-foreground">{f.redacted ? <VaultMark vault={f.vault} /> : <IspValue value={f.value} phones={PHONE_FIELD_RE.test(f.key || '')} />}</dd>
            </div>
          ))}
        </dl>
      </section>

      <p className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900 dark:border-violet-400/25 dark:bg-violet-500/10 dark:text-violet-100" data-testid="isp-no-secrets">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span><span className="font-semibold">No secrets on this page.</span> Passwords, PINs and keys stay in the vault; this sheet only names the vault entry.</span>
      </p>

      {others.length > 0 && (
        <nav aria-label="Sections of this sheet" className="flex flex-wrap gap-x-4 gap-y-1.5 border-b border-border pb-3 text-sm">
          {others.map((s) => (
            <button key={s.id} type="button" onClick={() => scrollToSection(s.id)} className="tp-focus-ring rounded-sm font-medium text-muted-foreground hover:text-foreground">
              {s.title}
            </button>
          ))}
        </nav>
      )}

      <div className="space-y-4">
        {others.map((s) => <SectionCard key={s.id} section={s} canEdit={canEdit} onEdit={onEditSection} />)}
      </div>
      {canEdit && onAddSection && (
        <Button variant="outline" size="sm" onClick={onAddSection}>Add a section</Button>
      )}
    </article>
  );
}
