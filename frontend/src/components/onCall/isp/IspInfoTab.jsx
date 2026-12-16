import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, FileUp, Globe2, Search } from 'lucide-react';
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui';
import { EmptyState } from '../../knowledge/knowledgeUi';
import { ispInfoAPI } from '../../../services/ispInfoApi';
import { groupSites } from '../../../utils/ispFormat';
import IspSiteView from './IspSiteView';
import IspSectionEditor from './IspSectionEditor';
import IspImportSheet from './IspImportSheet';

/**
 * Emergency ISP information (QA 12-15 item 3): the On-call page's second tab.
 * Every office's ISP sheet, so whoever has the phone can call the provider
 * when an office loses internet. Offices on the left (grouped Canada /
 * International, searchable; a picker on phones), the chosen sheet on the
 * right. Admins import the Confluence export and edit section by section.
 *
 * Read: the on-call rotation, whoever is on call now, admins (the server
 * decides; this tab is only mounted for readers).
 */

const inputCls = 'tp-focus-ring w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground/75';

function formatWhen(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
}

const ACTION_WORDS = { import: 'Imported from Confluence', edit: 'Edited', verify: 'Marked as verified', details: 'Changed owner or review date', scrub: 'Removed a value from the sheet and its history' };

/**
 * Admins: remove every value of one field from this site and from all of its
 * history — for a secret the rule missed. The field then reads "In the vault".
 */
function ScrubForm({ site, onScrubbed }) {
  const [field, setField] = useState('');
  const [section, setSection] = useState('');
  const [state, setState] = useState(null); // { tone, text }
  const [busy, setBusy] = useState(false);
  const run = async (e) => {
    e.preventDefault();
    if (!field.trim()) return;
    setBusy(true); setState(null);
    try {
      const res = await ispInfoAPI.scrub(site.id, { field: field.trim(), section: section || null });
      const d = res?.data || {};
      setState({ tone: 'ok', text: `Removed ${d.removed ?? 0} from the sheet and ${d.historyValues ?? 0} from ${d.historyRows ?? 0} history ${d.historyRows === 1 ? 'entry' : 'entries'}.` });
      setField('');
      onScrubbed?.(d.site);
    } catch (err) {
      setState({ tone: 'error', text: err?.message || 'Could not remove it.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={run} className="mt-6 space-y-2 border-t border-border pt-4" data-testid="isp-scrub">
      <p className="text-sm font-medium text-foreground">Remove a value everywhere</p>
      <p className="text-xs text-muted-foreground">For a secret that should not be here: every value of this field leaves the sheet and every entry of its history. Give the field&apos;s name, never its value.</p>
      <input aria-label="Field name to remove" className={inputCls} value={field} onChange={(e) => setField(e.target.value)} placeholder="Field name, e.g. Service ID" />
      <select aria-label="Only in this section" className={inputCls} value={section} onChange={(e) => setSection(e.target.value)}>
        <option value="">Every section</option>
        {(site?.sections || []).map((s) => <option key={s.id} value={s.title}>{s.title}</option>)}
      </select>
      <div className="flex justify-end">
        <Button type="submit" variant="destructive" size="sm" disabled={busy || !field.trim()}>{busy ? 'Removing…' : 'Remove everywhere'}</Button>
      </div>
      {state && <p role={state.tone === 'error' ? 'alert' : 'status'} className="text-xs text-foreground">{state.text}</p>}
    </form>
  );
}

function HistorySheet({ open, site, canEdit = false, onClose, onScrubbed }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open || !site) return;
    setRows(null); setError(null);
    ispInfoAPI.history(site.id)
      .then((res) => setRows(Array.isArray(res?.data) ? res.data : []))
      .catch((err) => setError(err?.message || 'Could not load the history.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, site?.id, reload]);
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>History</SheetTitle>
          <SheetDescription>{site?.heading || site?.name}: who changed this sheet, and when.</SheetDescription>
        </SheetHeader>
        {error && <p role="alert" className="mt-4 text-sm text-foreground">{error}</p>}
        {!rows && !error && <p role="status" className="mt-4 text-sm text-muted-foreground">Loading…</p>}
        {rows && rows.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No changes recorded yet.</p>}
        {rows && rows.length > 0 && (
          <ol className="mt-4 divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id} className="py-2.5">
                <p className="text-sm text-foreground">
                  {ACTION_WORDS[r.action] || r.action}
                  {r.field ? <span className="text-muted-foreground"> · {r.field}</span> : null}
                  {r.sectionTitle ? <span className="text-muted-foreground"> · {r.sectionTitle}</span> : null}
                </p>
                {r.extraSecrets?.length > 0 && (
                  <p className="text-xs text-foreground/85" data-testid="isp-history-extras">
                    Marked secret at import: {r.extraSecrets.map((x) => `${x.field} (${x.matched})`).join(', ')}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{r.actor || 'Someone'} · {formatWhen(r.at)}</p>
              </li>
            ))}
          </ol>
        )}
        {canEdit && site && <ScrubForm site={site} onScrubbed={(next) => { onScrubbed?.(next); setReload((n) => n + 1); }} />}
      </SheetContent>
    </Sheet>
  );
}

function DetailsSheet({ open, site, onClose, onSave }) {
  const [owner, setOwner] = useState('');
  const [nextReview, setNextReview] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open || !site) return;
    setOwner(site.owner || ''); setNextReview(site.nextReviewAt || ''); setError(null); setSaving(false);
  }, [open, site]);
  const save = async () => {
    setSaving(true); setError(null);
    try { await onSave({ owner, nextReviewAt: nextReview || null }); } catch (err) { setError(err?.message || 'Could not save.'); setSaving(false); }
  };
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Owner and review</SheetTitle>
          <SheetDescription>{site?.heading || site?.name}</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          <label className="block text-sm font-medium text-foreground">
            Owner
            <input className={`${inputCls} mt-1`} value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Who keeps this sheet right" />
          </label>
          <label className="block text-sm font-medium text-foreground">
            Next review
            <input type="date" className={`${inputCls} mt-1`} value={nextReview} onChange={(e) => setNextReview(e.target.value)} />
          </label>
          {site?.pageInfo?.ownerText && <p className="text-xs text-muted-foreground">The Confluence page said: owner {site.pageInfo.ownerText}, next review {site.pageInfo.nextReview || 'not set'}.</p>}
          {error && <p role="alert" className="text-sm text-foreground">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function SiteList({ groups, selectedSlug, onSelect }) {
  return (
    <nav aria-label="Office locations" className="space-y-4">
      {groups.map((g) => (
        <div key={g.id}>
          <h3 className="mb-1 px-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</h3>
          <ul className="space-y-0.5">
            {g.sites.map((s) => {
              const active = s.slug === selectedSlug;
              return (
                <li key={s.slug}>
                  <button
                    type="button"
                    onClick={() => onSelect(s.slug)}
                    aria-current={active ? 'true' : undefined}
                    className={`tp-focus-ring flex w-full items-center justify-between gap-2 rounded-md border-l-2 px-2 py-1.5 text-left text-sm transition-colors ${active ? 'border-primary bg-primary/10 font-medium text-foreground' : 'border-transparent text-foreground/85 hover:bg-muted'}`}
                  >
                    <span className="min-w-0 truncate">{s.name}</span>
                    {s.region && <span className="shrink-0 text-xs text-muted-foreground">{s.region}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export default function IspInfoTab({ selectedSlug, onSelect, onCount }) {
  const [sites, setSites] = useState(null);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);
  const [importing, setImporting] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  const load = useCallback(() => {
    ispInfoAPI.sites()
      .then((res) => {
        const list = Array.isArray(res?.data?.sites) ? res.data.sites : [];
        setSites(list);
        setCanEdit(res?.data?.canEdit === true);
        setError(null);
        onCount?.(list.length);
      })
      .catch((err) => setError(err?.message || 'Could not load the ISP information.'));
  }, [onCount]);

  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => groupSites(sites || [], query), [sites, query]);
  const allGroups = useMemo(() => groupSites(sites || [], ''), [sites]);
  const site = useMemo(() => {
    if (!sites?.length) return null;
    return sites.find((s) => s.slug === selectedSlug) || allGroups[0]?.sites[0] || sites[0];
  }, [sites, selectedSlug, allGroups]);

  const replaceSite = (next) => setSites((list) => (list || []).map((s) => (s.id === next.id ? next : s)));

  const saveSection = async (section) => {
    const res = await ispInfoAPI.saveSection(site.id, section.id, section);
    if (res?.data) replaceSite(res.data);
    setEditing(null);
    setNote(`Saved ${section.title}.`);
  };

  const verify = async () => {
    setBusy(true); setNote(null);
    try {
      const res = await ispInfoAPI.verify(site.id);
      if (res?.data) replaceSite(res.data);
      setNote('Marked as verified today.');
    } catch (err) {
      setNote(err?.message || 'Could not mark it as verified.');
    } finally {
      setBusy(false);
    }
  };

  const saveDetails = async (details) => {
    const res = await ispInfoAPI.saveDetails(site.id, details);
    if (res?.data) replaceSite(res.data);
    setDetailsOpen(false);
    setNote('Saved the owner and review date.');
  };

  if (error && !sites) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-foreground">
        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400" aria-hidden="true" />
        <span>{error}</span>
        <button type="button" onClick={load} className="tp-focus-ring rounded px-1 text-sm font-semibold text-primary hover:underline">Try again</button>
      </div>
    );
  }
  if (!sites) {
    return (
      <div role="status" aria-label="Loading the ISP information…" className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="isp-loading">
        <Activity className="h-4 w-4 animate-spin" aria-hidden="true" />
        Loading…
      </div>
    );
  }

  const importButton = canEdit ? (
    <Button variant="outline" size="sm" onClick={() => setImporting(true)} className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left">
      <FileUp aria-hidden="true" />
      Import from Confluence export
    </Button>
  ) : null;

  return (
    <div data-testid="isp-tab">
      {sites.length === 0 ? (
        <EmptyState icon={Globe2} title="No ISP information yet" action={importButton}>
          {canEdit ? 'Import the Confluence export of the ISP pages to fill this in.' : 'An admin has not imported the ISP sheets yet.'}
        </EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[13.5rem_minmax(0,1fr)]">
          <aside className="min-w-0">
            {/* Phones: one picker. */}
            <label className="block lg:hidden">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Office</span>
              <select className={`${inputCls} mt-1 h-10`} value={site?.slug || ''} onChange={(e) => onSelect(e.target.value)}>
                {allGroups.map((g) => (
                  <optgroup key={g.id} label={g.label}>
                    {g.sites.map((s) => <option key={s.slug} value={s.slug}>{s.name}{s.region ? ` (${s.region})` : ''}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="hidden lg:block lg:sticky lg:top-20">
              <label className="relative mb-3 block">
                <span className="sr-only">Find an office</span>
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <input type="search" className={`${inputCls} pl-8`} placeholder="Find an office or provider" value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
              {groups.length ? (
                <div className="settings-scrollbar max-h-[calc(100vh-12rem)] overflow-y-auto pr-1">
                  <SiteList groups={groups} selectedSlug={site?.slug} onSelect={onSelect} />
                </div>
              ) : <p className="px-2 text-sm text-muted-foreground">No office matches.</p>}
              {importButton && <div className="mt-4">{importButton}</div>}
            </div>
            {importButton && <div className="mt-3 lg:hidden">{importButton}</div>}
          </aside>

          <div className="min-w-0">
            {note && (
              <p role="status" className="mb-3 text-sm text-muted-foreground" data-testid="isp-note">{note}</p>
            )}
            {site && (
              <IspSiteView
                site={site}
                canEdit={canEdit}
                busy={busy}
                onEditSection={(s) => { setNote(null); setEditing(s); }}
                onAddSection={() => { setNote(null); setEditing({ id: 'new', title: '', blocks: [] }); }}
                onVerify={verify}
                onEditDetails={() => setDetailsOpen(true)}
                onHistory={() => setHistoryOpen(true)}
              />
            )}
          </div>
        </div>
      )}

      {canEdit && (
        <>
          <IspSectionEditor open={Boolean(editing)} siteName={site?.heading || site?.name} section={editing} onClose={() => setEditing(null)} onSave={saveSection} />
          <IspImportSheet open={importing} onClose={() => setImporting(false)} onImported={load} />
          <DetailsSheet open={detailsOpen} site={site} onClose={() => setDetailsOpen(false)} onSave={saveDetails} />
        </>
      )}
      <HistorySheet
        open={historyOpen}
        site={site}
        canEdit={canEdit}
        onClose={() => setHistoryOpen(false)}
        onScrubbed={(next) => { if (next) replaceSite(next); }}
      />
    </div>
  );
}
