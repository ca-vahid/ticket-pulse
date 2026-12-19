import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Users } from 'lucide-react';

/**
 * Family parent tickets stay with the Comings & Goings owner (QA 12-18 #4).
 *
 * Moving an onboarding / offboarding family's parent ticket to anyone but the
 * owner asks first: "This is the Onboarding family ticket for Alex Doe. Family
 * tickets stay with Rowan Tate. Assign anyway?". The picker asks before it writes
 * when the row says it is a family parent (`ticket.familyParent`); when it
 * does not know, the server refuses with code `family_parent_owner` and the
 * same question is asked then (`guard`). Confirmed, the write carries
 * `confirmFamilyParent: true` and the activity records the override.
 */

const KIND_WORD = { onboarding: 'Onboarding', offboarding: 'Offboarding' };
export const FAMILY_PARENT_CODE = 'family_parent_owner';

/** The question, in the server's words. */
export function familyConfirmText({ kind, personName, ownerName } = {}) {
  const word = KIND_WORD[kind] || 'family';
  return `This is the ${word} family ticket for ${personName || 'this person'}. Family tickets stay with ${ownerName || 'the Comings & Goings owner'}. Assign anyway?`;
}

export const FAMILY_LOCKED_CODE = 'family_parent_locked';
/** The plain sentence where a surface cannot ask (phone quick action, command palette, macros…). */
export const FAMILY_OPEN_TO_REASSIGN = 'This is a family ticket: open it to reassign.';

/** True for the server's family refusal (either code). */
export function isFamilyRefusal(err) {
  const code = err?.response?.data?.code || err?.code;
  return code === FAMILY_PARENT_CODE || code === FAMILY_LOCKED_CODE;
}

/** The message to show for a failed write: the family sentence instead of an "Assign anyway?" nobody can answer. */
export function familyErrorMessage(err, fallback = null) {
  if (isFamilyRefusal(err)) {
    const code = err?.response?.data?.code || err?.code;
    // The locked refusal already says it plainly; the confirmable one asks a question.
    return code === FAMILY_LOCKED_CODE ? (err?.response?.data?.message || err?.message || FAMILY_OPEN_TO_REASSIGN) : FAMILY_OPEN_TO_REASSIGN;
  }
  return err?.response?.data?.message || err?.message || fallback;
}

/** Does moving this ticket from `currentId` to `targetId` need the question? */
export function needsFamilyConfirm(familyParent, currentId, targetId) {
  if (!familyParent?.ownerTechId) return false;
  const to = targetId === undefined || targetId === null ? null : Number(targetId);
  const from = currentId === undefined || currentId === null ? null : Number(currentId);
  if (to === from) return false;
  return to !== Number(familyParent.ownerTechId);
}

export function FamilyParentConfirm({ open, message, onConfirm, onCancel }) {
  const confirmRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => confirmRef.current?.focus(), 0);
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel?.(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey, true); };
  }, [open, onCancel]);
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/40 p-4 animate-fadeIn motion-off:animate-none"
      onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onCancel?.(); }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="family-parent-title"
        aria-describedby="family-parent-body"
        className="tp-card w-full max-w-sm rounded-xl p-5 shadow-soft animate-scaleIn motion-off:animate-none"
        data-testid="family-parent-confirm"
      >
        <h3 id="family-parent-title" className="flex items-center gap-2 text-base font-semibold text-foreground">
          <Users className="h-5 w-5 text-primary" aria-hidden="true" />
          Family ticket
        </h3>
        <p id="family-parent-body" className="mt-2 text-sm text-muted-foreground">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="tp-focus-ring rounded-md border border-input bg-card px-3 py-1.5 text-sm font-medium text-foreground/85 hover:bg-muted"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className="tp-focus-ring rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Assign anyway
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The question as a promise, plus `guard(run, extra)`: runs a write and, when
 * the server says the ticket is a family parent, asks and retries once with
 * `confirmFamilyParent: true` (a "no" rejects with Error('cancelled')).
 */
export function useFamilyParentConfirm() {
  const [ask, setAsk] = useState(null); // { message, resolve }
  const confirm = useCallback((message) => new Promise((resolve) => setAsk({ message, resolve })), []);
  const guard = useCallback(async (run, extra) => {
    try {
      return await run(extra);
    } catch (err) {
      const code = err?.response?.data?.code || err?.code;
      if (code !== FAMILY_PARENT_CODE || extra?.confirmFamilyParent) throw err;
      const ok = await confirm(err?.response?.data?.message || err?.message || familyConfirmText());
      if (!ok) throw new Error('cancelled');
      return run({ ...(extra || {}), confirmFamilyParent: true });
    }
  }, [confirm]);
  const close = (answer) => { ask?.resolve(answer); setAsk(null); };
  const dialog = (
    <FamilyParentConfirm open={Boolean(ask)} message={ask?.message} onConfirm={() => close(true)} onCancel={() => close(false)} />
  );
  return { confirm, guard, dialog };
}

export default FamilyParentConfirm;
