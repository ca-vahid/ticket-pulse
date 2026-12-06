import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, AlertTriangle, ArrowRightLeft, Check, Info, Paperclip, X } from 'lucide-react';
import { ticketsAPI } from '../../services/api';
import useDialogFocus from '../../hooks/useDialogFocus';
import { teamOnConversation, teamOnConversationLine } from '../../utils/handOver';
import { fitsInMail, groupForwardAttachments, includesInternal } from './forwardAttachments';

/**
 * "Hand over to <team>" (DS hand-over, Nov 2026). One confirmation, one call:
 * POST /tickets/:id/hand-over forwards the request to the team's inbox with
 * the ticked files, tells the requester it's now with that team (unless the
 * team row says not to), and closes the ticket here.
 *
 * Opened from the ticket page's More menu and from the assignee pickers (the
 * queue row, the peek, the detail sidebar, the phone sheet). `ticket` is what
 * the caller already has; when it carries no files list (a queue row), the
 * dialog reads the ticket once to list them.
 *
 * States: ready → busy ("Handing over…") → done (onDone, the caller closes)
 * or partial (the forward went, a later step did not: the message stays on
 * screen until Done) or error (nothing happened; try again).
 */

const formatSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};
const shownName = (a) => a?.displayName || a?.fileName || 'File';

export default function HandOverDialog({ ticketId, ticket = null, team, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [partial, setPartial] = useState(null); // { message, result }
  const [loaded, setLoaded] = useState(() => (Array.isArray(ticket?.attachments) ? ticket : null));
  const [loadFailed, setLoadFailed] = useState(false);
  const [picked, setPicked] = useState(null); // Set of ids, once the files are known
  const noteRef = useRef(null);
  const panelRef = useRef(null);
  const trapTab = useDialogFocus(Boolean(team), panelRef);

  // A queue row has no files list: read the ticket once.
  useEffect(() => {
    if (loaded || !ticketId) return undefined;
    let alive = true;
    Promise.resolve()
      .then(() => ticketsAPI.get(ticketId))
      .then((res) => { if (alive) setLoaded(res?.data || { attachments: [], thread: [] }); })
      .catch(() => { if (alive) { setLoadFailed(true); setLoaded({ ...(ticket || {}), attachments: [], thread: [] }); } });
    return () => { alive = false; };
  }, [loaded, ticketId, ticket]);

  useEffect(() => { setTimeout(() => noteRef.current?.focus(), 0); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose?.(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  const source = loaded || ticket || {};
  const groups = useMemo(() => {
    // Signature logos seen on many tickets are not the request's files.
    const files = (Array.isArray(source.attachments) ? source.attachments : []).filter((a) => a && !a.recurring);
    // No thread at hand: a message's file counts as internal (fail safe, as the server does).
    return groupForwardAttachments(files, null, Array.isArray(source.thread) ? source.thread : []);
  }, [source.attachments, source.thread]);
  const shared = useMemo(() => [...groups.files, ...groups.pictures], [groups]);
  // DS hand-over relay: the team (or one of its people) is already on the
  // conversation. Said calmly; the forward still goes to the team inbox.
  const alreadyOnLine = useMemo(
    () => (team ? teamOnConversationLine(teamOnConversation(loaded || ticket || {}, team), team.label) : ''),
    [loaded, ticket, team],
  );
  // Ticked by default: every shared file that fits in an e-mail. Internal-note files never.
  useEffect(() => {
    if (picked || !loaded) return;
    setPicked(new Set(shared.filter(fitsInMail).map((a) => a.id)));
  }, [loaded, picked, shared]);

  if (!team) return null;

  const requesterName = source.requester?.name || source.requester?.email || ticket?.requester?.name || 'the requester';
  // A hand-over tells the requester only when the team row says to AND a
  // "Handed over to another team" workflow is on (meta: notifiesRequester).
  const tellsRequester = typeof team.notifiesRequester === 'boolean' ? team.notifiesRequester : team.notifyRequester !== false;
  const ref = source.displayRef || ticket?.displayRef || null;
  const ready = Boolean(loaded) && Boolean(picked);
  const chosen = picked ? [...picked] : [];
  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev || []);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async () => {
    if (busy || !ready || partial) return;
    setBusy(true); setError(null);
    try {
      const res = await ticketsAPI.handOver(ticketId, {
        teamForwardId: team.id,
        note: note.trim(),
        includeAttachmentIds: chosen,
        includePrivateAttachments: includesInternal(chosen, groups.internal),
      });
      const result = res?.data || null;
      if (result?.partial) {
        setPartial({ message: result.message || `Forwarded to ${team.label}, but not every step worked. Check the ticket.`, result });
        setBusy(false);
        return;
      }
      setBusy(false);
      onDone?.(result);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'The hand-over did not go through. Nothing was sent.');
      setBusy(false);
    }
  };

  const fileRow = (a, { internal = false } = {}) => {
    const tooBig = !fitsInMail(a);
    const id = `hand-over-file-${a.id}`;
    return (
      <li key={a.id} className="flex items-center gap-2 py-1">
        <input
          id={id}
          type="checkbox"
          checked={!tooBig && Boolean(picked?.has(a.id))}
          disabled={tooBig || busy || Boolean(partial)}
          onChange={() => toggle(a.id)}
          className="tp-focus-ring h-3.5 w-3.5 accent-primary"
        />
        <label htmlFor={id} className={`flex min-w-0 flex-1 items-center gap-1.5 text-sm ${tooBig ? 'text-muted-foreground/75' : 'text-foreground'}`}>
          <Paperclip className="h-3.5 w-3.5 flex-none text-muted-foreground/75" aria-hidden="true" />
          <span className="truncate">{shownName(a)}</span>
          <span className="flex-none text-xs text-muted-foreground/75">{formatSize(a.sizeBytes)}</span>
          {tooBig && <span className="flex-none text-xs text-muted-foreground">too big to e-mail</span>}
          {internal && !tooBig && <span className="sr-only">(from an internal note)</span>}
        </label>
      </li>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px] animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hand-over-title"
      aria-describedby="hand-over-what"
      data-testid="hand-over-dialog"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}
      onKeyDown={trapTab}
    >
      <div ref={panelRef} className="tp-card w-full max-w-lg rounded-2xl p-5 shadow-soft animate-scaleIn max-h-[calc(100vh-2rem)] overflow-y-auto settings-scrollbar">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="hand-over-title" className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ArrowRightLeft className="h-4 w-4 text-primary" aria-hidden="true" /> Hand over to {team.label}
            </h2>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{ref ? `${ref} · ` : ''}{team.email}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="tp-focus-ring rounded-md p-1 text-muted-foreground hover:bg-muted disabled:opacity-50">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p id="hand-over-what" className="text-sm text-foreground/85">
          {tellsRequester
            ? `This forwards the request to ${team.email} with its attachments, tells ${requesterName} it's now with ${team.label}, and closes the ticket here.`
            : `This forwards the request to ${team.email} with its attachments and closes the ticket here. No notice will be sent to the requester.`}
        </p>
        {alreadyOnLine && (
          <p data-testid="hand-over-already-on" className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 flex-none" aria-hidden="true" /> {alreadyOnLine}
          </p>
        )}

        <label htmlFor="hand-over-note" className="mt-4 block text-xs font-medium text-muted-foreground">Note to {team.label} (optional)</label>
        <textarea
          id="hand-over-note"
          ref={noteRef}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent?.isComposing) { e.preventDefault(); submit(); }
          }}
          disabled={busy || Boolean(partial)}
          rows={3}
          maxLength={4000}
          placeholder="What they need to know"
          className="tp-focus-ring mt-1 w-full rounded-lg border border-input bg-card px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground/75 disabled:opacity-60"
        />

        <fieldset className="mt-3" aria-describedby={loadFailed ? 'hand-over-files-failed' : undefined}>
          <legend className="text-xs font-medium text-muted-foreground">Files to send</legend>
          {!loaded ? (
            <p className="mt-1 text-xs text-muted-foreground"><Activity className="inline h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading the ticket&rsquo;s files…</p>
          ) : (
            <>
              {shared.length === 0 && groups.internal.length === 0 && (
                <p className="mt-1 text-xs text-muted-foreground/75">This ticket has no files.</p>
              )}
              {loadFailed && <p id="hand-over-files-failed" className="mt-1 text-xs text-muted-foreground">The files could not be listed. The request goes without them.</p>}
              {shared.length > 0 && <ul className="mt-1" data-testid="hand-over-files">{shared.map((a) => fileRow(a))}</ul>}
              {groups.internal.length > 0 && (
                <>
                  <p className="mt-2 text-xs text-muted-foreground">From internal notes (only your team saw these)</p>
                  <ul data-testid="hand-over-internal-files">{groups.internal.map((a) => fileRow(a, { internal: true }))}</ul>
                </>
              )}
            </>
          )}
        </fieldset>

        {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
        {partial && (
          <p role="status" data-testid="hand-over-partial" className="mt-3 flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" /> {partial.message}
          </p>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          {partial ? (
            <button
              type="button"
              onClick={() => onDone?.(partial.result)}
              className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> Done
            </button>
          ) : (
            <>
              <button type="button" onClick={onClose} disabled={busy} className="tp-focus-ring rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted disabled:opacity-50">
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={busy || !ready}
                data-testid="hand-over-submit"
                className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {busy && <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {busy ? 'Handing over…' : 'Hand over and close'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
