import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ticketsAPI } from '../../services/api';
import { assetTitle } from './LaptopPicker';

/** "BGC1042 · S/N 5CG4 · Toronto HQ": tag and place can be missing, the serial number is the fallback. */
export function laptopFacts(a) {
  return [a?.assetTag, a?.serialNumber ? `S/N ${a.serialNumber}` : null, a?.location].filter(Boolean).join(' · ');
}

/**
 * The laptops a person has now, to tick the ones coming back (22 Dec 2026).
 * Shows nothing while Assetron has no returns for them, or they have none.
 * The ticks carry the person's address, so another person starts with none
 * (tickedFor). `hideIds` = already on this return.
 */
export const tickedFor = (pick, person) => (pick?.email && pick.email === String(person?.email || '').toLowerCase() ? pick.ids : []);

export default function OldLaptops({ person, pick, onPick, hideIds = [], title = 'Which laptop comes back?', hint = 'Optional. Once this is approved, a ticket opens to collect it.', emptyText = null }) {
  const email = String(person?.email || '').toLowerCase();
  const [state, setState] = useState({ email: null, laptops: [], available: false, error: false });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!email) return undefined;
    let alive = true;
    Promise.resolve()
      .then(() => ticketsAPI.currentLaptops(email))
      .then((res) => { if (alive) setState({ email, laptops: res?.data?.laptops || [], available: res?.data?.available === true, error: false }); })
      .catch(() => { if (alive) setState({ email, laptops: [], available: false, error: true }); });
    return () => { alive = false; };
  }, [email, tries]);

  if (!email) return null;
  if (state.email !== email) return emptyText ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Reading their laptops" /> : null;
  if (state.error) {
    return (
      <p className="text-xs text-muted-foreground">
        Their current laptops could not be read. <button type="button" onClick={() => setTries((n) => n + 1)} className="tp-focus-ring font-semibold text-primary hover:underline">Try again</button>
      </p>
    );
  }
  const shown = state.laptops.filter((l) => !hideIds.includes(l.id));
  if (!state.available || !shown.length) return emptyText ? <p className="text-sm text-muted-foreground">{emptyText}</p> : null;
  const value = tickedFor(pick, person);
  const toggle = (id) => onPick({ email, ids: value.includes(id) ? value.filter((x) => x !== id) : [...value, id] });
  return (
    <fieldset className="rounded-lg bg-muted/40 px-3 py-2.5" data-testid="old-laptops">
      <legend className="sr-only">{title}</legend>
      <p className="text-sm font-semibold text-foreground" aria-hidden="true">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <ul className="mt-1.5">
        {shown.map((l) => (
          <li key={l.id}>
            <label className={`flex items-start gap-2.5 rounded-md px-1 py-1.5 text-sm ${l.waitingIn ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/60'}`}>
              <input type="checkbox" checked={value.includes(l.id)} disabled={Boolean(l.waitingIn)} onChange={() => toggle(l.id)} className="tp-focus-ring mt-0.5 h-4 w-4 rounded border-input accent-blue-600" />
              <span className="min-w-0">
                <span className={l.waitingIn ? 'text-muted-foreground' : 'font-medium text-foreground'}>{assetTitle(l)}</span>
                <span className="text-muted-foreground"> · {l.waitingIn ? `already coming back in ${l.waitingIn}` : laptopFacts(l)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}