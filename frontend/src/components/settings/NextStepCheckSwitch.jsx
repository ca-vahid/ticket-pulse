import { useEffect, useId, useMemo, useState } from 'react';
import { UserCheck } from 'lucide-react';
import { settingsAPI } from '../../services/api';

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

const CLOSING_BASES = new Set(['resolved', 'closed']);

/**
 * The workspace's status names whose base is Resolved or Closed (custom ones
 * included), lower-cased, from the status registry rows. Pure.
 */
export function closingStatusNames(statusRows = []) {
  const names = new Set(['resolved', 'closed']);
  for (const row of Array.isArray(statusRows) ? statusRows : []) {
    if (row?.name && CLOSING_BASES.has(String(row.baseStatus || '').toLowerCase())) names.add(String(row.name).trim().toLowerCase());
  }
  return names;
}

/**
 * Review C1 (10 Dec 2026): the other switched-on "Requester silent"
 * workflows that close or resolve the ticket (the 96 h close template, or a
 * custom status whose base is Resolved / Closed) — named in a warning when
 * this one is Live. Pure. `closingNames` from closingStatusNames; without it
 * only "Resolved" and "Closed" themselves count.
 */
export function silentCloseWorkflows(workflows = [], currentId = null, closingNames = null) {
  const closing = closingNames instanceof Set ? closingNames : closingStatusNames([]);
  return (Array.isArray(workflows) ? workflows : []).filter((w) => {
    if (!w || w.triggerType !== 'ticket.requester_silent_for' || w.archivedAt || w.isEnabled === false) return false;
    if (currentId !== null && currentId !== undefined && String(w.id) === String(currentId)) return false;
    const nodes = (w.publishedDefinition || w.draftDefinition)?.nodes || [];
    return nodes.some((n) => n?.type === 'update_ticket' && closing.has(String(n.data?.setStatus || '').trim().toLowerCase()));
  });
}

/**
 * The status registry, read once and only while it matters (Live, with a
 * sibling requester-silent workflow that sets some status). A refused or
 * failed read falls back to "Resolved" / "Closed" by name.
 */
function useClosingStatusNames(active, loadStatuses) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    if (!active || rows) return undefined;
    let cancelled = false;
    Promise.resolve()
      .then(() => loadStatuses())
      .then((res) => { if (!cancelled) setRows(res?.data?.data || res?.data || []); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [active, rows, loadStatuses]);
  return useMemo(() => closingStatusNames(rows || []), [rows]);
}

const setsAStatus = (w) => ((w?.publishedDefinition || w?.draftDefinition)?.nodes || [])
  .some((n) => n?.type === 'update_ticket' && String(n.data?.setStatus || '').trim());

export default function NextStepCheckSwitch({
  data, onPatch, disabled = false, workflows = [], currentId = null, loadStatuses = settingsAPI.getTicketStatuses,
}) {
  const mode = nextStepCheckMode(data);
  const labelId = useId();
  const shown = CHOICES.find((c) => c.value === mode) || CHOICES[0];
  const anySetter = (Array.isArray(workflows) ? workflows : []).some((w) => w?.triggerType === 'ticket.requester_silent_for' && String(w.id) !== String(currentId) && setsAStatus(w));
  // Until the registry is read (or when it cannot be), "Resolved" / "Closed" by name.
  const closingNames = useClosingStatusNames(mode === 'live' && anySetter, loadStatuses);
  const closers = silentCloseWorkflows(workflows, currentId, closingNames);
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
        {mode === 'live' && closers.length > 0 && (
          <p
            role="note"
            data-testid="next-step-check-close-warning"
            className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
          >
            {closers.map((w) => `“${w.name || `Workflow ${w.id}`}”`).join(' and ')} also close{closers.length === 1 ? 's' : ''} silent tickets.
            A ticket whose reminder this check holds back is never closed by {closers.length === 1 ? 'it' : 'them'}, so it stays open until someone answers the requester.
          </p>
        )}
      </div>
    </div>
  );
}
