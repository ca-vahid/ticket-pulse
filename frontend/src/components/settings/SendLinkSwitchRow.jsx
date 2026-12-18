import { useEffect, useRef, useState } from 'react';
import { SwitchRow } from '../ui/switch';
import { applyLinkFlag, linkFlagState } from './workflowLinkFlags';

export const LINK_UNDO_MS = 10000;

const fingerprint = (definition) => {
  try { return JSON.stringify(definition); } catch { return ''; }
};

/**
 * One requester-link switch on the Send step (QA 12-17 Q-A).
 *
 * "On for some paths" shows an indeterminate switch (aria-checked="mixed"):
 * one click turns the link on for every path (the Send step's flag), and an
 * inline Undo restores the exact previous definition (the Send step AND the
 * template copies). One undo only; it goes after ~10 s or at the next edit.
 *
 * `onEdit(mutator)` edits the draft; `onRestore(definition)` puts a previous
 * definition back.
 */
export default function SendLinkSwitchRow({ definition, sendNodeId, option, onEdit, onRestore }) {
  const flag = linkFlagState(definition, sendNodeId, option.key);
  const mixed = flag.state === 'mixed';
  const enabled = flag.state !== 'off';
  const [undo, setUndo] = useState(null); // { before, after }
  const pending = useRef(null);
  // Visible only while the definition is exactly what our edit made it: any
  // other change (or another node's definition) hides it at once, in render.
  const undoShown = undo && fingerprint(definition) === undo.after;

  // Learn what the definition looks like right after our edit; any other
  // change to it afterwards is "the next edit" and retires the Undo.
  useEffect(() => {
    if (pending.current) {
      const now = fingerprint(definition);
      if (now !== fingerprint(pending.current)) {
        setUndo({ before: pending.current, after: now });
        pending.current = null;
      }
    } else if (undo && fingerprint(definition) !== undo.after) {
      setUndo(null);
    }
  }, [definition, undo]);

  useEffect(() => {
    if (!undo) return undefined;
    const timer = setTimeout(() => setUndo(null), LINK_UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  const change = (nextOn) => {
    // Only the mixed → on step is undoable here; off → on and on → off already
    // have the editor's own undo.
    // (and only when the edit really changes something).
    const probe = applyLinkFlag(JSON.parse(fingerprint(definition)), sendNodeId, option.key, nextOn);
    pending.current = mixed && fingerprint(probe) !== fingerprint(definition) ? definition : null;
    setUndo(null);
    onEdit((next) => applyLinkFlag(next, sendNodeId, option.key, nextOn));
  };

  return (
    <SwitchRow
      testId={`send-email-link-${option.key}`}
      className="rounded-lg border border-border bg-card px-3 py-3"
      label={option.title}
      description={option.description}
      checked={mixed ? 'mixed' : enabled}
      onCheckedChange={() => change(mixed ? true : !enabled)}
    >
      {mixed && (
        <span className="mt-1 block text-xs font-semibold leading-5 text-amber-700 dark:text-amber-300" data-testid={`send-email-link-mixed-${option.key}`}>
          On for some paths{flag.templates.length ? ` (set on ${flag.templates.join(', ')})` : ''}. Switch it on to add it to every path.
        </span>
      )}
      {undoShown && (
        <span className="mt-1 flex items-center gap-2 text-xs leading-5 text-muted-foreground" role="status">
          Now on for every path.
          <button
            type="button"
            data-testid={`send-email-link-undo-${option.key}`}
            onClick={() => { onRestore(undo.before); setUndo(null); }}
            className="tp-focus-ring rounded font-semibold text-primary underline-offset-2 hover:underline"
          >
            Undo
          </button>
        </span>
      )}
      {flag.suppressed && (
        <span className="mt-1 block text-xs font-semibold leading-5 text-amber-700 dark:text-amber-300" data-testid={`send-email-link-suppressed-${option.key}`}>
          On some paths an earlier step already marked this link as added, so this step does not add it again and the mail may go without it.
        </span>
      )}
      <span className="mt-1 block text-xs font-semibold leading-5 text-foreground/85">{option.liveRule}</span>
      <span className="block text-xs leading-5 text-muted-foreground">Preview/test can force selected blocks so admins can inspect the full email.</span>
      {enabled && (
        <span className="mt-2 block rounded-md border border-border bg-muted/50 px-3 py-2 text-xs leading-5 text-foreground/85">
          {option.activePreview}
        </span>
      )}
    </SwitchRow>
  );
}
