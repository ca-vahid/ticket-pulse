import { useEffect, useId, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { workspaceAPI } from '../../services/api';

/**
 * QA 12-01 #1: which category system a workspace runs — "Multi-level"
 * (category analytics, subcategory reporting, reclassification) or "Legacy".
 *
 * Contract: GET /assignment/config → categorySystem { mode, source, canChange };
 * PUT /workspaces/:id/category-system { mode }.
 *   - source 'env'  → read-only, "Fixed for this workspace. Ask an admin to change it."
 *   - canChange     → workspace admins switch; Legacy asks first.
 * Renders nothing when the backend does not send categorySystem.
 */
export const CATEGORY_SYSTEM_HELP = 'Multi-level turns on category analytics, subcategory reporting and reclassification for this workspace.';
export const CATEGORY_SYSTEM_ENV = 'Fixed for this workspace. Ask an admin to change it.';

const CHOICES = [
  { mode: 'modern', label: 'Multi-level (recommended)' },
  { mode: 'legacy', label: 'Legacy' },
];

export default function CategorySystemControl({ categorySystem, workspaceId, onChanged }) {
  const headingId = useId();
  const [mode, setMode] = useState(categorySystem?.mode || 'modern');
  const [confirmLegacy, setConfirmLegacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // 409 category_system_locked: the server set it after the page loaded.
  const [lockedNow, setLockedNow] = useState(false);

  useEffect(() => { setMode(categorySystem?.mode || 'modern'); setLockedNow(false); }, [categorySystem?.mode, categorySystem?.source]);

  if (!categorySystem || !categorySystem.mode) return null;
  const fromEnv = categorySystem.source === 'env' || lockedNow;
  const canChange = categorySystem.canChange === true && !fromEnv;

  const save = async (next) => {
    setBusy(true);
    setError(null);
    try {
      await workspaceAPI.setCategorySystem(workspaceId, next);
      setMode(next);
      setConfirmLegacy(false);
      onChanged?.(next);
    } catch (err) {
      const code = err?.code || err?.data?.code || err?.response?.data?.code;
      if (code === 'category_system_locked' || err?.status === 409) {
        setLockedNow(true);
        setConfirmLegacy(false);
        return;
      }
      setError(err?.response?.data?.message || err?.message || 'Could not change the category system');
    } finally {
      setBusy(false);
    }
  };

  const choose = (next) => {
    if (!canChange || busy || next === mode) return;
    if (next === 'legacy') { setConfirmLegacy(true); return; }
    save(next);
  };

  return (
    <section className="mb-4 border-b border-border pb-3" aria-labelledby={headingId} data-testid="category-system">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        <h3 id={headingId} className="text-sm font-semibold text-foreground">Category system</h3>
        <div role="radiogroup" aria-labelledby={headingId} className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {CHOICES.map((c) => (
            <label
              key={c.mode}
              className={`inline-flex items-center gap-1.5 text-sm ${canChange && !busy ? 'cursor-pointer text-foreground' : 'cursor-not-allowed text-muted-foreground'}`}
            >
              <input
                type="radio"
                name={`${headingId}-mode`}
                value={c.mode}
                checked={mode === c.mode}
                disabled={!canChange || busy}
                onChange={() => choose(c.mode)}
                className="tp-focus-ring h-3.5 w-3.5 accent-primary"
              />
              {c.label}
            </label>
          ))}
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Saving" />}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{CATEGORY_SYSTEM_HELP}</p>
      {fromEnv && <p className="mt-0.5 text-xs text-muted-foreground" data-testid="category-system-env">{CATEGORY_SYSTEM_ENV}</p>}
      {!fromEnv && !canChange && <p className="mt-0.5 text-xs text-muted-foreground">Only workspace admins can change this.</p>}

      {confirmLegacy && (
        <div role="alertdialog" aria-label="Switch to Legacy?" className="mt-2 border-l-2 border-amber-400 pl-3 text-xs text-foreground/85">
          <p>
            <span className="font-semibold text-foreground">Switch to Legacy?</span>{' '}
            Category analytics, subcategory reporting and reclassification turn off for this workspace.
          </p>
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => save('legacy')}
              disabled={busy}
              className="tp-focus-ring rounded-md bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
            >
              Switch to Legacy
            </button>
            <button
              type="button"
              onClick={() => setConfirmLegacy(false)}
              disabled={busy}
              className="tp-focus-ring rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-xs font-medium text-red-600 dark:text-red-300">{error}</p>}
    </section>
  );
}
