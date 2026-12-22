import { useState } from 'react';
import { Laptop, Loader2 } from 'lucide-react';
import { ticketsAPI } from '../../services/api';
import { assetTitle, RecipientField } from './LaptopPicker';
import OldLaptops, { laptopFacts, tickedFor } from './OldLaptops';

const LINK = 'tp-focus-ring text-sm font-medium text-primary hover:underline disabled:opacity-50';
const BUTTON = 'tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-blue-700 disabled:opacity-50';
const statusText = (i) => ({
  PENDING: 'To collect',
  SPARE: `Spare${i.location ? `, ${i.location}` : ''}`,
  RETIRED: `Retired${i.note ? `: ${i.note}` : ''}`,
  CANCELLED: 'Stays with them',
}[i.status] || i.status);

function headline(r, who) {
  const open = r.items.filter((i) => i.status === 'PENDING').length;
  if (r.state === 'needs_person') return 'Whose laptop comes back?';
  if (r.state === 'starting') return 'Sending this return to Assetron';
  if (r.state === 'skipped') return 'Finished without a return in Assetron';
  if (r.state === 'not_started') return open ? `${who} has ${open === 1 ? 'a laptop' : `${open} laptops`} to hand back` : `Assetron lists no laptop for ${who}`;
  if (open) return `${open === 1 ? 'Laptop' : 'Laptops'} to collect from ${who}`;
  return r.items.length ? `Every laptop from ${who} is recorded` : `Assetron lists no laptop to collect from ${who}`;
}

/**
 * The laptops this ticket collects (22 Dec 2026). Renders nothing on any other
 * ticket, and nothing at all while Assetron has not opened returns.
 */
export default function LaptopReturnCard({ ticketId, laptopReturn: r, closed = false, canWrite = true, onChanged, onRecord }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState(null); // 'person' | 'add'
  const [person, setPerson] = useState(null);
  const [pick, setPick] = useState(null);
  if (!r) return null;

  const who = r.person?.name || r.person?.email || r.askedName || 'this person';
  const open = r.items.filter((i) => i.status === 'PENDING');
  const act = canWrite && !closed;
  const upgrade = r.reason === 'UPGRADE';
  // Every laptop cancelled, or none found: nothing is recorded, so the ticket can still move to the right
  // person or start again. With one still pending or recorded, Assetron never takes a cancelled one back.
  const blank = r.items.every((i) => i.status === 'CANCELLED');
  const canMove = ['open', 'not_started'].includes(r.state) || (r.state === 'completed' && blank);
  const reset = () => { setMode(null); setPerson(null); setPick(null); };
  const run = async (fn) => {
    setBusy(true); setError(null);
    try { const res = await fn(); reset(); onChanged(res?.data || null); } catch (err) {
      setError(err.response?.data?.message || 'That did not work. Try again in a minute.');
    } finally { setBusy(false); }
  };
  const start = (p, assetIds = null) => run(() => ticketsAPI.startLaptopReturn(ticketId, { email: p?.email || null, name: p?.name || null, assetIds }));
  const choosing = act && (r.state === 'needs_person' || mode === 'person');
  const target = person || null;
  const ticked = tickedFor(pick, mode === 'add' ? r.person : target);

  return (
    <section className="tp-card mb-3 rounded-xl px-4 py-3.5" aria-label="Laptop return" data-testid="laptop-return-card">
      <div className="flex items-start gap-3">
        <Laptop className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-foreground">{headline(r, who)}</h2>
          {r.state === 'starting' && <p className="mt-0.5 text-sm text-muted-foreground">{r.error ? 'Assetron did not answer. Ticket Pulse keeps trying by itself.' : 'This takes a moment.'}</p>}
          {r.state === 'open' && r.error && <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-200">The last request to Assetron did not go through: {r.error}</p>}
          {r.state === 'needs_person' && r.error && <p className="mt-0.5 text-sm text-red-700 dark:text-red-200">Assetron: {r.error}</p>}
          {r.state === 'not_started' && <p className="mt-0.5 text-sm text-muted-foreground">Check that this is the right person, then start the return. {r.items.length ? 'Assetron locks the laptops until you say what happened to them.' : ''}</p>}

          {!choosing && r.items.length > 0 && (
            <ul className="mt-2 divide-y divide-border/70">
              {r.items.map((i) => (
                <li key={i.asset.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5 text-sm">
                  <span className="min-w-0"><span className="font-medium text-foreground">{assetTitle(i.asset)}</span><span className="text-muted-foreground"> · {laptopFacts(i.asset)}</span></span>
                  {r.state !== 'not_started' && <span className={i.status === 'PENDING' ? 'font-medium text-amber-700 dark:text-amber-200' : 'text-muted-foreground'}>{statusText(i)}</span>}
                </li>
              ))}
            </ul>
          )}
          {!choosing && r.others.length > 0 && (
            <p className="mt-1.5 text-sm text-muted-foreground">Coming back on another ticket: {r.others.map((o) => `${o.label}${o.ticketRef ? ` (${o.ticketRef})` : ''}`).join('; ')}</p>
          )}

          {choosing && (
            <div className="mt-2 space-y-2.5">
              <RecipientField
                recipient={target} onRecipient={(p) => { setPerson(p); setError(null); }}
                warning={target ? null : {
                  title: r.candidates.length ? (r.candidates.length === 1 ? `Is this ${r.askedName || 'the right person'}?` : `${r.candidates.length} people could be ${r.askedName || 'the right one'}`) : (r.askedName ? `No account is called ${r.askedName}` : 'Search for the right person'),
                  detail: mode === 'person' && open.length ? `The laptops from ${who} go back to normal first.` : null,
                }}
                suggestions={target ? [] : r.candidates}
              />
              {target && upgrade && <OldLaptops person={target} pick={pick} onPick={setPick} hint={null} emptyText="Assetron lists no laptop for them." />}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <button type="button" className={BUTTON} disabled={busy || !target || (upgrade && !ticked.length)} onClick={() => start(target, upgrade ? ticked : null)}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Start the return
                </button>
                {mode === 'person' && <button type="button" className={LINK} onClick={reset}>Keep {who}</button>}
                {r.state === 'needs_person' && <button type="button" className={LINK} disabled={busy} onClick={() => run(() => ticketsAPI.skipLaptopReturn(ticketId))}>Finish without Assetron</button>}
              </div>
            </div>
          )}

          {mode === 'add' && (
            <div className="mt-2 space-y-2.5">
              <OldLaptops person={r.person} pick={pick} onPick={setPick} hideIds={blank ? [] : r.items.map((i) => i.asset.id)} title="Which other laptop comes back?" hint={null} emptyText="Assetron lists no other laptop for them. If one is missing, assign it to them in Assetron first." />
              <div className="flex items-center gap-4">
                <button type="button" className={BUTTON} disabled={busy || !ticked.length} onClick={() => start(r.person, ticked)}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Add to this return</button>
                <button type="button" className={LINK} onClick={reset}>Cancel</button>
              </div>
            </div>
          )}

          {act && !choosing && mode !== 'add' && (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
              {r.state === 'not_started' && <button type="button" className={BUTTON} disabled={busy} onClick={() => start(r.person)}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Start the return</button>}
              {r.state === 'open' && open.length > 0 && <button type="button" className={BUTTON} onClick={onRecord}>Record what happened</button>}
              {['open', 'completed', 'skipped'].includes(r.state) && (
                <button type="button" className={LINK} disabled={busy} onClick={() => (upgrade ? setMode('add') : start(r.person))} title="After a missing laptop was assigned to them in Assetron">
                  {busy ? 'Asking Assetron…' : (r.state === 'skipped' ? 'Start the return after all' : 'Check for a missing laptop')}
                </button>
              )}
              {canMove && <button type="button" className={LINK} onClick={() => { setMode('person'); setError(null); }}>Wrong person?</button>}
              {r.state === 'starting' && <button type="button" className={LINK} disabled={busy} onClick={() => run(() => ticketsAPI.skipLaptopReturn(ticketId))}>Finish without Assetron</button>}
            </div>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-200">{error}</p>}
        </div>
      </div>
    </section>
  );
}