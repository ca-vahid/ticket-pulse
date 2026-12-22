import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { ticketsAPI } from '../../services/api';
import { assetTitle } from './LaptopPicker';
import { laptopFacts } from './OldLaptops';

const CHOICES = [
  ['SPARE', 'Spare', 'Collected, can be used again'],
  ['RETIRE', 'Retire', 'Broken, too old, lost or stolen'],
  ['CANCEL', 'Not coming back', 'It stays with them'],
];
const isDone = (c) => Boolean(c?.outcome) && (c.outcome === 'CANCEL' || (Boolean(c.location) && (c.outcome !== 'RETIRE' || Boolean(c.note?.trim()))));

/**
 * What happened to each laptop (22 Dec 2026). `closing` = the ticket closes
 * after it, so every laptop needs an answer; otherwise some can wait.
 */
export default function LaptopReturnDialog({ ticketId, laptopReturn, closing = false, onSaved, onClose: onCancel }) {
  const [current, setCurrent] = useState(laptopReturn);
  const [locations, setLocations] = useState(null);
  const [choices, setChoices] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  // Not while saving: the answer is on its way and the ticket would still close.
  const onClose = useCallback(() => { if (!saving) onCancel(); }, [saving, onCancel]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    ticketsAPI.laptopReturn(ticketId).then((res) => { if (alive && res?.data) setCurrent(res.data); }).catch(() => {});
    ticketsAPI.assetronLocations().then((res) => { if (alive) setLocations(res?.data || []); }).catch(() => { if (alive) setLocations([]); });
    return () => { alive = false; };
  }, [ticketId]);

  const open = (current?.items || []).filter((i) => i.status === 'PENDING');
  // The laptop's own office is filled in when Assetron still has it on its list.
  const ownPlace = (asset) => (locations || []).find((l) => l.toLowerCase() === String(asset.location || '').toLowerCase()) || '';
  const choiceOf = (item) => {
    const c = choices[item.asset.id];
    return c ? { ...c, location: c.location ?? ownPlace(item.asset) } : null;
  };
  const set = (id, patch) => { setError(null); setChoices((all) => ({ ...all, [id]: { ...all[id], ...patch } })); };
  const chosen = open.filter((i) => choiceOf(i));
  const ready = chosen.length > 0 && chosen.every((i) => isDone(choiceOf(i))) && (!closing || chosen.length === open.length);
  const who = current?.person?.name || current?.person?.email || 'them';

  const save = async (e) => {
    e.preventDefault();
    if (saving) return;
    if (!open.length) { onSaved(current); return; }
    if (!ready) return;
    setSaving(true); setError(null);
    try {
      const res = await ticketsAPI.decideLaptopReturn(ticketId, chosen.map((i) => {
        const c = choiceOf(i);
        return { assetId: i.asset.id, outcome: c.outcome, ...(c.outcome === 'CANCEL' ? {} : { location: c.location }), ...(c.outcome === 'RETIRE' ? { note: c.note.trim() } : {}) };
      }));
      onSaved(res?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Assetron did not answer, so nothing was recorded. Try again in a minute.');
      // Somebody else changed it: show what it looks like now.
      if (err.response?.status === 409) {
        setChoices({});
        ticketsAPI.laptopReturn(ticketId).then((res) => { if (res?.data) setCurrent(res.data); }).catch(() => {});
      }
    } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="laptop-return-title">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <form onSubmit={save} className="relative tp-card flex max-h-[92vh] w-full max-w-xl flex-col rounded-2xl shadow-soft animate-scaleIn" data-testid="laptop-return-dialog">
        <div className="flex items-start gap-3 px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 id="laptop-return-title" className="text-base font-bold text-foreground">What happened to {open.length > 1 ? 'each laptop' : 'the laptop'}?</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">From {who}. Your answer is recorded in Assetron{closing ? ', then the ticket closes' : ''}.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="tp-focus-ring rounded-lg p-1.5 text-muted-foreground hover:bg-muted"><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="settings-scrollbar flex-1 divide-y divide-border overflow-y-auto border-y border-border px-5">
          {open.map((item) => {
            const { asset } = item;
            const c = choiceOf(item);
            return (
              <div key={asset.id} className="py-4">
                <p className="text-sm font-semibold text-foreground">{assetTitle(asset)}</p>
                <p className="text-xs text-muted-foreground">{laptopFacts(asset)}</p>
                <div role="radiogroup" aria-label={`What happened to ${assetTitle(asset)}`} className="mt-2.5 grid gap-2 sm:grid-cols-3">
                  {CHOICES.map(([key, label, help]) => {
                    const on = c?.outcome === key;
                    return (
                      <label key={key} className={`cursor-pointer rounded-lg border px-3 py-2 transition-colors focus-within:ring-2 focus-within:ring-ring ${on ? 'border-primary bg-primary/5' : 'border-input hover:bg-muted/50'}`}>
                        <input type="radio" name={`outcome-${asset.id}`} checked={on} onChange={() => set(asset.id, { outcome: key })} className="sr-only" />
                        <span className={`block text-sm font-semibold ${on ? 'text-primary' : 'text-foreground'}`}>{label}</span>
                        <span className="block text-xs text-muted-foreground">{help}</span>
                      </label>
                    );
                  })}
                </div>
                {c && c.outcome !== 'CANCEL' && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-medium text-muted-foreground">
                      Where is it now?
                      <select value={c.location} onChange={(e) => set(asset.id, { location: e.target.value })} className="tp-focus-ring mt-1 block w-full rounded-lg border border-input bg-card px-2.5 py-1.5 text-sm text-foreground">
                        <option value="">{locations === null ? 'Reading the offices…' : 'Choose an office'}</option>
                        {(locations || []).map((l) => <option key={l} value={l}>{l}</option>)}
                      </select>
                    </label>
                    {c.outcome === 'RETIRE' && (
                      <label className="block text-xs font-medium text-muted-foreground">
                        Why is it retired?
                        <input value={c.note || ''} onChange={(e) => set(asset.id, { note: e.target.value })} maxLength={500} placeholder="Broken screen, stolen…" className="tp-focus-ring mt-1 block w-full rounded-lg border border-input bg-card px-2.5 py-1.5 text-sm text-foreground" />
                      </label>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!open.length && <p className="py-5 text-sm text-foreground">Every laptop is already recorded in Assetron. Nothing is left to answer.</p>}
        </div>
        {error && <p role="alert" className="px-5 pt-3 text-sm text-red-700 dark:text-red-200">{error}</p>}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5">
          <button type="button" onClick={onClose} disabled={saving} className="tp-focus-ring rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={saving || (open.length > 0 && !ready)} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-blue-700 disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {closing ? 'Record and close ticket' : 'Record in Assetron'}
          </button>
        </div>
      </form>
    </div>
  );
}