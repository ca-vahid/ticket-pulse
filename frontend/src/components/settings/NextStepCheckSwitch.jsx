import { useId } from 'react';
import { UserCheck } from 'lucide-react';

/**
 * "Check who owes the next step" on a "Requester silent for N hours" trigger
 * (`nextStepCheck`, 10 Dec 2026). Off / Shadow / Live, the same segmented
 * control as the condition step's "Resolve when the requester confirms it's
 * done"; a trigger saved before it existed reads Off.
 */
export const NEXT_STEP_CHECK_LABEL = 'Check who owes the next step';

const CHOICES = Object.freeze([
  { value: 'off', label: 'Off', dot: 'bg-muted-foreground/40', help: 'Every silent ticket gets the reminder, as before.' },
  { value: 'shadow', label: 'Shadow', dot: 'bg-amber-500', help: 'The reminder still goes out. An AI check asks whether we owe the requester the next step, and the ticket history records each reminder it would have held back.' },
  { value: 'live', label: 'Live', dot: 'bg-emerald-500', help: 'When our last message promised an update, or a note says the work is done, the requester is not reminded: the run stops, the ticket gets a private note, the assignee gets an alert, and a drafted reply waits when the work is done. When the check is unsure or fails, the reminder goes out.' },
]);

export function nextStepCheckMode(data) {
  const mode = data?.nextStepCheck;
  return mode === 'shadow' || mode === 'live' ? mode : 'off';
}

export default function NextStepCheckSwitch({ data, onPatch, disabled = false }) {
  const mode = nextStepCheckMode(data);
  const labelId = useId();
  const shown = CHOICES.find((c) => c.value === mode) || CHOICES[0];
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5 normal-case" data-testid="next-step-check-switch" data-mode={mode}>
      <UserCheck className={`mt-0.5 h-4 w-4 flex-shrink-0 ${mode === 'off' ? 'text-muted-foreground/60' : 'text-primary'}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-foreground" id={labelId}>{NEXT_STEP_CHECK_LABEL}</div>
        <p className="text-xs text-muted-foreground">{shown.help}</p>
        <div role="radiogroup" aria-labelledby={labelId} className="mt-2 grid w-full max-w-[16rem] grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
          {CHOICES.map((c) => {
            const active = c.value === mode;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() => { if (!active) onPatch?.({ nextStepCheck: c.value }); }}
                className={`tp-focus-ring inline-flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-semibold disabled:opacity-60 ${active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                data-testid={`next-step-check-${c.value}`}
              >
                <span className={`h-2 w-2 rounded-full ${c.dot}`} aria-hidden="true" />
                {c.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
