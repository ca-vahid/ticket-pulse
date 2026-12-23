import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Loader2 } from 'lucide-react';
import { andList } from './ApprovalThread';

/**
 * "Cancel this approval request?" (22 Dec 2026). Cancelling cannot be undone
 * and lets go of the held laptops, so one click never does it. "Keep it" has
 * the focus: a stray Enter keeps the request.
 */
export default function CancelApprovalDialog({ category = null, approvers = [], laptops = [], onKeep, onConfirm }) {
  const [busy, setBusy] = useState(false);
  const keepRef = useRef(null);
  const boxRef = useRef(null);
  useEffect(() => {
    const before = document.activeElement;
    keepRef.current?.focus();
    return () => { if (before?.isConnected) before.focus?.(); };
  }, []);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); if (!busy) onKeep(); return; }
    if (e.key !== 'Tab') return;
    const list = [...(boxRef.current?.querySelectorAll('button:not([disabled])') || [])];
    if (!list.length) return;
    const edge = e.shiftKey ? list[0] : list[list.length - 1];
    if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? list[list.length - 1] : list[0]).focus(); }
  };
  const confirm = async () => {
    setBusy(true);
    try { await onConfirm(); } finally { setBusy(false); }
  };
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="alertdialog" aria-modal="true" aria-labelledby="cancel-approval-title" aria-describedby="cancel-approval-text" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={() => { if (!busy) onKeep(); }} aria-hidden="true" />
      <div ref={boxRef} tabIndex={-1} className="outline-none relative tp-card rounded-2xl shadow-soft w-full max-w-md p-5 animate-scaleIn">
        <h2 id="cancel-approval-title" className="text-base font-bold text-foreground">Cancel this approval request?</h2>
        <div id="cancel-approval-text" className="mt-1 space-y-2 text-sm leading-relaxed text-muted-foreground">
          <p>
            {category ? <span className="font-semibold text-foreground">{category}</span> : 'The request'} will no longer wait for {approvers.length ? andList(approvers) : 'a decision'}.
            {' '}It stays on the ticket as cancelled, and approvers who got an e-mail about it are told. To ask again, you send a new request.
          </p>
          {laptops.length > 0 && <p><span className="font-semibold text-foreground">{andList(laptops)}</span> {laptops.length === 1 ? 'goes' : 'go'} back to Assetron’s stock, so others can reserve {laptops.length === 1 ? 'it' : 'them'}.</p>}
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button ref={keepRef} type="button" onClick={onKeep} disabled={busy} className="tp-focus-ring rounded-lg px-3.5 py-2 text-sm font-medium text-muted-foreground hover:bg-muted">Keep it</button>
          <button type="button" onClick={confirm} disabled={busy} className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Ban className="h-4 w-4" aria-hidden="true" />} Cancel request
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
