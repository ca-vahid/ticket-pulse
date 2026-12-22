import { useEffect, useState } from 'react';
import { Laptop, Loader2 } from 'lucide-react';
import { ticketsAPI } from '../../services/api';
import { assetTitle } from './LaptopPicker';

/** "BGC1042 · S/N 5CG4 · Toronto HQ": tag and place can be missing, the serial number is the fallback. */
export function laptopFacts(a) {
  return [a?.assetTag, a?.serialNumber ? `S/N ${a.serialNumber}` : null, a?.location].filter(Boolean).join(' · ');
}

/** Reads the laptops a person has now. `ready` = the answer is for this person. */
export function useOldLaptops(person, enabled = true) {
  const email = enabled ? String(person?.email || '').toLowerCase() : '';
  const [state, setState] = useState({ email: null, laptops: [], available: false, unknown: false, error: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!email) return undefined;
    let alive = true;
    const none = { email, laptops: [], available: false, unknown: false, error: false };
    setState((s) => (s.email === email ? { ...s, email: null } : s));
    Promise.resolve()
      .then(() => ticketsAPI.currentLaptops(email))
      .then((res) => { if (alive) setState({ ...none, laptops: res?.data?.laptops || [], available: res?.data?.available === true, unknown: res?.data?.unknown === true }); })
      .catch(() => { if (alive) setState({ ...none, error: true }); });
    return () => { alive = false; };
  }, [email, tries]);
  return { ...state, ready: Boolean(email) && state.email === email, retry: () => setTries((n) => n + 1) };
}

/** The ticked laptops that can still come back, as the latest answer lists them. */
export const comingBackFrom = (lookup, pick, person) => (lookup.ready ? lookup.laptops.filter((l) => !l.waitingIn && tickedFor(pick, person).includes(l.id)) : []);

/** Still to answer: being read, or there are laptops and neither one nor "Nothing comes back" is ticked. */
export function needsAnswer(lookup, pick, person) {
  if (!person?.email) return false;
  if (!lookup.ready) return true;
  if (!lookup.laptops.some((l) => !l.waitingIn)) return false;
  return !comingBackFrom(lookup, pick, person).length && !saidNone(pick, person);
}

/**
 * The laptops a person has now, to tick the ones coming back (22 Dec 2026).
 * `always` (requests): the section stays, also to say there is nothing to
 * collect (`bare` = one line in the request's own panel), and offers "Nothing comes back". Without it (the return card) it
 * shows nothing while Assetron has no returns for them, or they have none.
 * The ticks carry the person's address, so another person starts with none
 * (tickedFor). `hideIds` = already on this return.
 */
export const tickedFor = (pick, person) => (pick?.email && pick.email === String(person?.email || '').toLowerCase() ? pick.ids : []);
export const saidNone = (pick, person) => Boolean(pick?.none) && pick.email === String(person?.email || '').toLowerCase();

export default function OldLaptops({ person, pick, onPick, lookup = null, always = false, required = false, bare = false, hideIds = [], title = 'Which laptop comes back?', hint = 'Optional. Once this is approved, a ticket opens to collect it.', emptyText = null }) {
  const email = String(person?.email || '').toLowerCase();
  const own = useOldLaptops(person, !lookup);
  const state = lookup || own;

  if (!email) return null;
  const who = person?.name || person?.email;
  const retry = <button type="button" onClick={state.retry} className="tp-focus-ring font-semibold text-primary hover:underline">Try again</button>;
  if (always && (!state.ready || state.error || !state.laptops.length)) {
    const line = !state.ready ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Looking up the laptops {who} has now…</span>
      : state.error ? <>The laptops {who} has now could not be read. {retry} or go on without one.</>
        : state.unknown ? <>No laptops found. Assetron does not know {who}.</>
          : !state.available ? <>Assetron is not sharing the laptops {who} has now. You can go on without one. {retry}</>
            : <>No laptops found for {who} in Assetron. Nothing to collect.</>;
    if (bare) return <p className="text-sm text-muted-foreground" data-testid="old-laptops-status" role="status">{line}</p>;
    return (
      <div className="rounded-lg border border-border px-3 py-2.5" data-testid="old-laptops-status" role="status">
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground"><Laptop className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" /> Old laptop</p>
        <p className="mt-0.5 pl-6 text-sm text-muted-foreground">
          {line}
        </p>
      </div>
    );
  }
  if (!state.ready) return emptyText ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Reading their laptops" /> : null;
  if (state.error) return <p className="text-xs text-muted-foreground">Their current laptops could not be read. {retry}</p>;
  const shown = state.laptops.filter((l) => !hideIds.includes(l.id));
  if (!state.available || !shown.length) return emptyText ? <p className="text-sm text-muted-foreground">{emptyText}</p> : null;
  const value = tickedFor(pick, person);
  const none = saidNone(pick, person);
  const toggle = (id) => onPick({ email, ids: value.includes(id) ? value.filter((x) => x !== id) : [...value, id] });
  const open = required && needsAnswer(state, pick, person);
  return (
    <fieldset className={bare ? '' : `rounded-lg px-3 py-2.5 ${always ? `border ${open ? 'border-primary bg-blue-50/60 dark:bg-blue-500/10' : 'border-border'}` : 'bg-muted/40'}`} data-testid="old-laptops">
      <legend className="sr-only">{title}</legend>
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground" aria-hidden="true">{always && !bare && <Laptop className="h-4 w-4 flex-shrink-0 text-primary" />}{title}</p>
      {hint && <p className={`text-xs text-muted-foreground ${always && !bare ? 'pl-6' : ''}`}>{hint}</p>}
      <ul className={bare ? '-mx-1 mt-1' : `mt-1.5 ${always ? 'pl-5' : ''}`}>
        {shown.map((l) => (
          <li key={l.id}>
            <label className={`flex items-start gap-2.5 rounded-md px-1 py-1.5 text-sm ${l.waitingIn ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/60'}`}>
              <input type="checkbox" checked={!l.waitingIn && value.includes(l.id)} disabled={Boolean(l.waitingIn)} onChange={() => toggle(l.id)} className="tp-focus-ring mt-0.5 h-4 w-4 rounded border-input accent-blue-600" />
              <span className="min-w-0">
                <span className={l.waitingIn ? 'text-muted-foreground' : 'font-medium text-foreground'}>{assetTitle(l)}</span>
                <span className="text-muted-foreground"> · {l.waitingIn ? `already coming back in ${l.waitingIn}` : laptopFacts(l)}</span>
              </span>
            </label>
          </li>
        ))}
        {always && shown.some((l) => !l.waitingIn) && (
          <li>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-1 py-1.5 text-sm hover:bg-muted/60">
              <input type="checkbox" checked={none} onChange={() => onPick({ email, ids: [], none: !none })} className="tp-focus-ring mt-0.5 h-4 w-4 rounded border-input accent-blue-600" />
              <span className="text-foreground">Nothing comes back<span className="text-muted-foreground"> · {who} keeps what they have</span></span>
            </label>
          </li>
        )}
      </ul>
    </fieldset>
  );
}