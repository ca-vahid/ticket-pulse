import { useEffect, useState } from 'react';
import { FileUp, Lock } from 'lucide-react';
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui';
import { ispInfoAPI } from '../../../services/ispInfoApi';

/**
 * "Import from Confluence export" (admins). The file is read in the browser
 * and sent as text. First a preview (nothing written): sites, sections and
 * rows found, and the names of the fields left out because they hold
 * credentials (never their values). Then the import itself, which replaces
 * each site's sheet by the file's; the previous version stays in its history.
 */
export default function IspImportSheet({ open, onClose, onImported }) {
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  useEffect(() => {
    if (!open) return;
    setFileName(''); setText(''); setPreview(null); setError(null); setBusy(false); setDone(null);
  }, [open]);

  const pick = async (file) => {
    setPreview(null); setError(null); setDone(null);
    if (!file) return;
    setFileName(file.name);
    setBusy(true);
    try {
      const body = await file.text();
      setText(body);
      const res = await ispInfoAPI.importText(body, { dryRun: true });
      setPreview(res?.data || null);
    } catch (err) {
      setError(err?.message || 'Could not read that file.');
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await ispInfoAPI.importText(text, { dryRun: false });
      setDone(res?.data || {});
      onImported?.();
    } catch (err) {
      setError(err?.message || 'The import did not finish. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const dropped = preview?.dropped || { count: 0, fieldNames: [] };

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Import from Confluence export</SheetTitle>
          <SheetDescription>
            The Markdown export of the ISP pages. You see what it holds before anything is saved. Each site in the file replaces that site&apos;s sheet here; the previous version stays in its history. Sites not in the file are left alone.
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
            <div className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2.5 text-sm text-violet-900 dark:border-violet-400/25 dark:bg-violet-500/10 dark:text-violet-100">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {dropped.count
                  ? <>Left out, they hold credentials: {dropped.count} {dropped.count === 1 ? 'value' : 'values'} in <span className="font-medium">{dropped.fieldNames.join(', ')}</span>. Only the vault entry name is kept where the file gives one.</>
                  : 'No credentials found in the file.'}
              </span>
            </div>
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
                    <td className="py-1.5 text-xs text-muted-foreground">{s.existing ? 'replaces' : 'new'}</td>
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
          <p role="status" className="mt-4 flex items-start gap-2 text-sm text-foreground" data-testid="isp-import-done">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400" aria-hidden="true" />
            <span>Imported {done.sites} {done.sites === 1 ? 'site' : 'sites'}.</span>
          </p>
        )}

        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-foreground">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <div className="sticky bottom-0 -mx-6 mt-auto flex justify-end gap-2 border-t border-border bg-background px-6 py-3">
          <Button variant="ghost" onClick={onClose} disabled={busy}>{done ? 'Close' : 'Cancel'}</Button>
          {!done && (
            <Button onClick={runImport} disabled={busy || !preview}>
              {busy && preview ? 'Importing…' : `Import ${preview ? `${preview.sites} ${preview.sites === 1 ? 'site' : 'sites'}` : ''}`.trim()}
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
