import { useEffect, useRef, useState } from 'react';
import { FileUp, Lock } from 'lucide-react';
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui';
import { ispInfoAPI } from '../../../services/ispInfoApi';

/**
 * "Import from Confluence export" (admins). The file is read in the browser
 * and sent as text. First a preview (nothing written): sites, sections and
 * rows found, the names of the fields left out because they hold credentials
 * (never their values), sites edited here since their last import (skipped
 * unless "overwrite" is ticked), and headings that look like a site page but
 * are missing from the file's Contents. "Also treat as secret" lists every
 * field name on the sheets, by site and section: a ticked name is left out
 * too, before anything is stored, and the preview says what it matched.
 */

const keyOf = (x) => [x.siteSlug || '', x.section || '', x.field || ''].map((s) => String(s).trim().toLowerCase()).join('\u0001');

function statusOf(s) {
  if (!s.existing) return 'new';
  if (s.willSkip) return 'edited here — skipped';
  if (s.editedSinceImport) return 'edited here — replaced';
  return 'replaces';
}

export default function IspImportSheet({ open, onClose, onImported }) {
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [extra, setExtra] = useState([]); // [{ siteSlug, section, field }] ticked for this import
  const [forget, setForget] = useState([]); // remembered (scrubbed) fields unticked for this import
  const [overwriteEdited, setOverwriteEdited] = useState(false);
  const asked = useRef(0);

  useEffect(() => {
    if (!open) return;
    setFileName(''); setText(''); setPreview(null); setError(null); setBusy(false); setDone(null); setExtra([]); setForget([]); setOverwriteEdited(false);
  }, [open]);

  const runPreview = async (body, nextExtra, nextForget, nextOverwrite) => {
    const ask = ++asked.current;
    setBusy(true);
    setError(null);
    try {
      const res = await ispInfoAPI.importText(body, { dryRun: true, extraSecrets: nextExtra, forgetSecrets: nextForget, overwriteEdited: nextOverwrite });
      if (ask === asked.current) setPreview(res?.data || null);
    } catch (err) {
      if (ask === asked.current) setError(err?.message || 'Could not read that file.');
    } finally {
      if (ask === asked.current) setBusy(false);
    }
  };

  const pick = async (file) => {
    setPreview(null); setError(null); setDone(null); setExtra([]); setForget([]); setOverwriteEdited(false);
    if (!file) return;
    setFileName(file.name);
    try {
      const body = await file.text();
      setText(body);
      await runPreview(body, [], [], false);
    } catch (err) {
      setError(err?.message || 'Could not read that file.');
    }
  };

  const remembered = preview?.rememberedSecrets || [];
  const isRemembered = (item) => remembered.some((x) => keyOf(x) === keyOf(item));
  const isTicked = (item) => extra.some((x) => keyOf(x) === keyOf(item)) || (isRemembered(item) && !forget.some((x) => keyOf(x) === keyOf(item)));
  const toggleExtra = (item) => {
    const k = keyOf(item);
    // A remembered (scrubbed) field is on unless unticked; anything else is off unless ticked.
    if (isRemembered(item)) {
      const next = forget.some((x) => keyOf(x) === k) ? forget.filter((x) => keyOf(x) !== k) : [...forget, item];
      setForget(next);
      runPreview(text, extra, next, overwriteEdited);
      return;
    }
    const next = extra.some((x) => keyOf(x) === k) ? extra.filter((x) => keyOf(x) !== k) : [...extra, item];
    setExtra(next);
    runPreview(text, next, forget, overwriteEdited);
  };

  const toggleOverwrite = () => {
    const next = !overwriteEdited;
    setOverwriteEdited(next);
    runPreview(text, extra, forget, next);
  };

  const runImport = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await ispInfoAPI.importText(text, { dryRun: false, extraSecrets: extra, forgetSecrets: forget, overwriteEdited });
      setDone(res?.data || {});
      onImported?.();
    } catch (err) {
      setError(err?.message || 'The import did not finish. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const dropped = preview?.dropped || { count: 0, fieldNames: [] };
  const edited = preview?.editedSinceImport || [];
  const warnings = preview?.headingWarnings || [];
  const toImport = preview ? (preview.perSite || []).filter((s) => !s.willSkip).length : 0;
  const applied = (preview?.extraSecrets || []);

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Import from Confluence export</SheetTitle>
          <SheetDescription>
            The Markdown export of the ISP pages. You see what it holds before anything is saved. Each site in the file replaces that site&apos;s sheet here, except sites edited here since their last import; the previous version stays in its history. Sites not in the file are left alone.
          </SheetDescription>
        </SheetHeader>

        <label className="tp-focus-ring mt-3 flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-input bg-muted/50 px-4 py-4 text-sm text-foreground hover:bg-muted">
          <FileUp className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block font-medium">{fileName || 'Choose the export file'}</span>
            <span className="block text-xs text-muted-foreground">.md or .txt</span>
          </span>
          <input type="file" accept=".md,.txt,.markdown,text/markdown,text/plain" className="sr-only" aria-label="Confluence export file" onChange={(e) => pick(e.target.files?.[0] || null)} />
        </label>

        {busy && !preview && <p role="status" className="mt-3 text-sm text-muted-foreground">Reading the file…</p>}

        {preview && !done && (
          <div className="mt-4 space-y-4" data-testid="isp-import-preview">
            <p className="text-sm text-foreground">
              <span className="font-semibold">{preview.sites} {preview.sites === 1 ? 'site' : 'sites'}</span>
              {preview.contents ? ` (the file lists ${preview.contents})` : ''}, {preview.sections} sections, {preview.rows} rows.
              {' '}{preview.creates} new, {preview.replaces} replacing what is here.
            </p>
            {preview.missingFromContents?.length > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-300">Listed in the file but not found: {preview.missingFromContents.join(', ')}.</p>
            )}
            {warnings.length > 0 && (
              <ul className="space-y-0.5 text-sm text-amber-700 dark:text-amber-300" data-testid="isp-import-heading-warnings">
                {warnings.map((w, i) => <li key={i}>&ldquo;{w.heading}&rdquo; looks like a site page but is not in the file&apos;s Contents; it is read as part of {w.mergedInto}.</li>)}
              </ul>
            )}
            <div className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2.5 text-sm text-violet-900 dark:border-violet-400/25 dark:bg-violet-500/10 dark:text-violet-100">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {dropped.count
                  ? <>Left out, they hold credentials: {dropped.count} {dropped.count === 1 ? 'value' : 'values'} in <span className="font-medium">{dropped.fieldNames.join(', ')}</span>. Only the vault entry name is kept where the file gives one.</>
                  : 'No credentials found in the file.'}
              </span>
            </div>

            {edited.length > 0 && (
              <div className="rounded-xl border border-border px-3 py-2.5 text-sm" data-testid="isp-import-edited">
                <p className="text-foreground">Edited here since their last import: {edited.join(', ')}.</p>
                <label className="mt-1.5 flex items-center gap-2 text-foreground">
                  <input type="checkbox" checked={overwriteEdited} onChange={toggleOverwrite} disabled={busy} className="tp-focus-ring h-4 w-4 rounded border-input" />
                  Overwrite edited sites too (their edits stay in history)
                </label>
              </div>
            )}

            <details className="rounded-xl border border-border px-3 py-2.5 text-sm" data-testid="isp-import-extra">
              <summary className="cursor-pointer font-medium text-foreground">
                Also treat as secret{extra.length + remembered.length - forget.length ? ` (${extra.length + remembered.length - forget.length} ticked)` : ''}
              </summary>
              <p className="mt-1.5 text-xs text-muted-foreground">Tick a field the rule does not know is a secret; its values are left out of this import, like a password.</p>
              {applied.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-foreground" data-testid="isp-import-extra-applied">
                  {applied.map((x, i) => (
                    <li key={i}>{x.field} · {x.siteSlug || 'every site'}{x.section ? ` · ${x.section}` : ''}: {x.matched ? `left out (${x.matched})` : 'not found'}</li>
                  ))}
                </ul>
              )}
              {remembered.length > 0 && (
                <fieldset className="mt-2" data-testid="isp-import-remembered">
                  <legend className="text-xs font-semibold text-muted-foreground">Removed before with &ldquo;Remove a value everywhere&rdquo; (kept out unless you untick)</legend>
                  {remembered.map((item) => (
                    <label key={keyOf(item)} className="flex items-center gap-2 py-0.5 text-xs text-foreground">
                      <input type="checkbox" checked={isTicked(item)} onChange={() => toggleExtra(item)} disabled={busy} className="tp-focus-ring h-3.5 w-3.5 rounded border-input" aria-label={`Keep ${item.field} out of ${item.siteSlug}${item.section ? `, ${item.section}` : ''}`} />
                      {item.field} · {item.siteSlug}{item.section ? ` · ${item.section}` : ''}
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="mt-2 max-h-80 space-y-1 overflow-y-auto pr-1 settings-scrollbar">
                {(preview.fieldsBySite || []).map((site) => (
                  <details key={site.slug} className="rounded-md px-1">
                    <summary className="cursor-pointer py-0.5 text-foreground">{site.name}</summary>
                    {site.sections.map((sec) => (
                      <fieldset key={sec.title} className="ml-3 mt-1">
                        <legend className="text-xs font-semibold text-muted-foreground">{sec.title}</legend>
                        {sec.fields.map((field) => {
                          const item = { siteSlug: site.slug, section: sec.title, field };
                          const on = isTicked(item);
                          return (
                            <label key={field} className="flex items-center gap-2 py-0.5 text-xs text-foreground">
                              <input type="checkbox" checked={on} onChange={() => toggleExtra(item)} disabled={busy} className="tp-focus-ring h-3.5 w-3.5 rounded border-input" aria-label={`Treat ${field} in ${site.name}, ${sec.title} as secret`} />
                              {field}
                            </label>
                          );
                        })}
                      </fieldset>
                    ))}
                  </details>
                ))}
              </div>
            </details>

            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th scope="col" className="py-1.5 pr-2 font-semibold">Site</th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">Sections</th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">Rows</th>
                  <th scope="col" className="py-1.5 font-semibold"><span className="sr-only">Status</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(preview.perSite || []).map((s) => (
                  <tr key={s.slug}>
                    <td className="py-1.5 pr-2 text-foreground">{s.name}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-foreground">{s.sections}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-foreground">{s.rows}</td>
                    <td className={`py-1.5 text-xs ${s.willSkip ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>{statusOf(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.notInFile?.length > 0 && (
              <p className="text-xs text-muted-foreground">Here but not in the file, left as they are: {preview.notInFile.join(', ')}.</p>
            )}
          </div>
        )}

        {done && (
          <div role="status" className="mt-4 space-y-1 text-sm text-foreground" data-testid="isp-import-done">
            <p className="flex items-start gap-2">
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400" aria-hidden="true" />
              <span>Imported {done.importedSites ?? done.sites} {(done.importedSites ?? done.sites) === 1 ? 'site' : 'sites'}.</span>
            </p>
            {done.skipped?.length > 0 && <p className="text-xs text-muted-foreground">Skipped, edited here: {done.skipped.join(', ')}.</p>}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-foreground">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <div className="sticky bottom-0 -mx-6 mt-auto flex justify-end gap-2 border-t border-border bg-background px-6 py-3">
          <Button variant="ghost" onClick={onClose} disabled={busy && !preview}>{done ? 'Close' : 'Cancel'}</Button>
          {!done && (
            <Button onClick={runImport} disabled={busy || !preview || toImport === 0}>
              {busy && preview ? 'Working…' : `Import ${preview ? `${toImport} ${toImport === 1 ? 'site' : 'sites'}` : ''}`.trim()}
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
