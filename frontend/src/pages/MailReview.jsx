import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import AppHeader from '../components/AppHeader';
import MobileTabBar from '../components/nav/MobileTabBar';
import MailReviewView, { ReviewToast, TABS } from '../components/mailReview/MailReviewView';
import MailDetailsPanel from '../components/mailReview/MailDetailsPanel';
import { fmtRef, isAcceptable, isSureBulk, resultSentence } from '../components/mailReview/mailReviewText';
import { conversationResultSentence, displayOrder } from '../components/mailReview/conversationGroups';
import { ticketsAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { applyWidth, useLayoutWidth } from '../contexts/LayoutContext';
import { isWorkspaceAdmin, useWorkspaceRole } from '../components/nav/navDestinations';
import { useDelayedFlag } from '../hooks/useDelayedFlag';

/**
 * Tickets → Mail review (plans/MAIL_TRIAGE_PLAN.md, 11 Nov 2026): the held
 * e-mail queue as a page. Each mail carries the AI's suggestion; a person
 * accepts it, picks another ticket, makes a new ticket or says it needs none.
 *
 * Nothing asks "are you sure?": every action is applied at once, lands in
 * Done and shows a toast with Undo for 8 seconds. Updates are optimistic and
 * roll back with the server's message when they fail. A refetch never blanks
 * the list; it dims after 150 ms.
 */
const LOG_PAGE = 50;
const TOAST_MS = 8000;
const FILING_POLL_MS = 4000;
const FILING_POLL_MAX_MS = 120000;
const FILING_POLL_MAX_FAILURES = 3;
const JUNK_CHUNK = 50;
const EMPTY_LIST = { rows: null, error: null };
const message = (err) => err?.response?.data?.message || err?.message || 'That did not work. Try again.';
const typingTarget = (el) => Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"], [data-mr-popover]'));

export default function MailReview() {
  const { user } = useAuth();
  const { currentWorkspace } = useWorkspace();
  const { width: layoutWidth } = useLayoutWidth();
  const wsRole = useWorkspaceRole();
  const isAdmin = isWorkspaceAdmin(user, wsRole);
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam : 'waiting';

  const [lists, setLists] = useState({ waiting: EMPTY_LIST, done: EMPTY_LIST, log: EMPTY_LIST, skipped: EMPTY_LIST });
  // Skipped (28 Nov 2026): the open "Add to ticket…" row, the row being added, row errors, the switch.
  const [skippedOpenId, setSkippedOpenId] = useState(null);
  const [skippedBusyId, setSkippedBusyId] = useState(null);
  const [skippedErrors, setSkippedErrors] = useState({});
  const [filing, setFiling] = useState({ enabled: true, busy: false });
  const [meta, setMeta] = useState({});
  const [fetching, setFetching] = useState(0);
  const [logFilters, setLogFilters] = useState({});
  const [logInfo, setLogInfo] = useState({ stats: null, hasMore: false, nextBefore: null, loadingMore: false });
  const [focusedId, setFocusedId] = useState(null);
  const [openForm, setOpenForm] = useState(null); // { heldId, kind: 'pick' | 'new' }
  const [detailsItem, setDetailsItem] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailError, setDetailError] = useState(null);
  const [rejudging, setRejudging] = useState(false);
  const [rowErrors, setRowErrors] = useState({});
  const [doneErrors, setDoneErrors] = useState({});
  const [undoBusyId, setUndoBusyId] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [junkBusy, setJunkBusy] = useState(false);
  const [junkOpen, setJunkOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [showKeys, setShowKeys] = useState(false);
  // "Attach all N" on one conversation (mail thread gaps, Dec 2026).
  const [conversationBusyKey, setConversationBusyKey] = useState(null);
  const [conversationErrors, setConversationErrors] = useState({});
  const moveFocus = useRef(null);
  const live = useRef({});
  const busyRef = useRef(false);
  busyRef.current = bulkBusy || junkBusy || Boolean(conversationBusyKey);
  const dim = useDelayedFlag(fetching > 0 && lists[tab].rows !== null);

  const say = useCallback((text, extra = {}) => {
    setAnnounce(text);
    setToast({ text, ...extra, at: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);

  // Bumped by every local change to Waiting; a Waiting response that started before the latest one is dropped.
  const mutationSeq = useRef(0);
  const lastError = useRef(null);
  const load = useCallback(async (which, { filters = null, before = null, silent = false } = {}) => {
    const startedAt = mutationSeq.current;
    if (!silent) setFetching((n) => n + 1);
    let ok = true;
    try {
      const params = { tab: which };
      if (which === 'log') Object.assign(params, { limit: LOG_PAGE, ...(filters || {}), ...(before ? { before } : {}) });
      const res = await ticketsAPI.mailReviewList(params);
      if (which === 'waiting' && startedAt !== mutationSeq.current) return true;
      const rows = res?.data || [];
      const m = res?.meta || {};
      setLists((cur) => ({
        ...cur,
        [which]: { rows: before ? [...(cur[which].rows || []), ...rows] : rows, error: null },
      }));
      setMeta((cur) => {
        const next = { ...cur };
        for (const k of ['waiting', 'doneToday', 'mode', 'sureCount']) if (m[k] !== undefined) next[k] = m[k];
        return next;
      });
      if (which === 'skipped' && typeof m.selfSendFiling === 'boolean') setFiling({ enabled: m.selfSendFiling, busy: false });
      if (which === 'log') {
        setLogInfo((cur) => ({
          stats: m.stats?.last30 || m.last30 || (before ? cur.stats : null),
          // The server's cursor wins; without one, a full page means there may be more.
          hasMore: m.nextBefore !== undefined ? m.nextBefore !== null : m.hasMore ?? rows.length >= LOG_PAGE,
          nextBefore: m.nextBefore ?? null,
          loadingMore: false,
        }));
      }
    } catch (err) {
      ok = false;
      // Keep what is on screen; say what went wrong above it (a silent poll says nothing; its caller decides).
      if (!silent) setLists((cur) => ({ ...cur, [which]: { rows: cur[which].rows, error: message(err) } }));
      if (which === 'log') setLogInfo((cur) => ({ ...cur, loadingMore: false }));
      if (silent) lastError.current = message(err);
    } finally {
      if (!silent) setFetching((n) => n - 1);
    }
    return ok;
  }, []);

  // Waiting always loads (the header counts come with it); the other tabs load when opened.
  useEffect(() => { load('waiting'); }, [load, currentWorkspace?.id]);
  useEffect(() => {
    if (tab === 'done') load('done');
    if (tab === 'skipped') load('skipped');
    if (tab === 'log') load('log', { filters: logFilters });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, load, currentWorkspace?.id]);

  // "Being filed…" rows refresh themselves: every 4 s while one is on screen, for at most 2 minutes
  // (the Refresh button stays as the fallback), paused while the tab is hidden, never two requests at once.
  const hasFiling = tab === 'waiting' && Boolean(lists.waiting.rows?.some((r) => r.filing));
  useEffect(() => {
    if (!hasFiling) return undefined;
    const stopAt = Date.now() + FILING_POLL_MAX_MS;
    let inFlight = false;
    let failures = 0;
    const id = setInterval(async () => {
      if (Date.now() >= stopAt) { clearInterval(id); return; }
      if (inFlight || document.hidden || busyRef.current) return;
      inFlight = true;
      try {
        const ok = await load('waiting', { silent: true });
        failures = ok ? 0 : failures + 1;
        if (failures >= FILING_POLL_MAX_FAILURES) {
          clearInterval(id);
          setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, error: lastError.current || 'The list could not be refreshed. Use Refresh to try again.' } }));
        }
      } finally { inFlight = false; }
    }, FILING_POLL_MS);
    return () => clearInterval(id);
  }, [hasFiling, load, currentWorkspace?.id]);

  // The order the list is drawn in: one conversation's mail together (J/K follows it).
  const waitingRows = useMemo(() => displayOrder(lists.waiting.rows), [lists.waiting.rows]);
  useEffect(() => {
    if (!waitingRows?.length) { if (focusedId !== null) setFocusedId(null); return; }
    if (!waitingRows.some((r) => r.heldId === focusedId)) setFocusedId(waitingRows[0].heldId);
  }, [waitingRows, focusedId]);
  useEffect(() => {
    // The ref names the row to focus, so a late effect for another row cannot take it.
    if (focusedId === null || moveFocus.current !== focusedId) return;
    moveFocus.current = null;
    const el = document.querySelector(`[data-held-id="${focusedId}"]`);
    el?.focus?.({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [focusedId, waitingRows]);

  const setTab = (next) => {
    setOpenForm(null);
    setSkippedOpenId(null);
    setSearchParams(next === 'waiting' ? {} : { tab: next }, { replace: true });
  };

  const ensureDetail = useCallback((heldId) => {
    setDetailError(null);
    setDetail((cur) => (cur && cur.heldId === heldId ? cur : null));
    Promise.resolve()
      .then(() => ticketsAPI.mailReviewGet(heldId))
      .then((res) => { if (res?.data) setDetail(res.data); })
      .catch((err) => setDetailError(message(err)));
  }, []);

  const openDetails = useCallback((item) => {
    setOpenForm(null);
    setDetailsItem(item);
    ensureDetail(item.heldId);
  }, [ensureDetail]);

  const toggleForm = useCallback((item, kind) => {
    setRowErrors((cur) => ({ ...cur, [item.heldId]: undefined }));
    if (!kind) { setOpenForm(null); return; }
    setOpenForm({ heldId: item.heldId, kind });
    if (kind === 'pick') ensureDetail(item.heldId);
  }, [ensureDetail]);

  /** Apply one decision: the row leaves at once and comes back, with the reason, if the server refuses. */
  const resolve = useCallback(async (item, body, ticket = null) => {
    // A mail being filed right now takes no decision (the keys must not act on it either).
    if (item?.filing) return;
    const rows = live.current.waitingRows || [];
    const index = rows.findIndex((r) => r.heldId === item.heldId);
    if (index < 0) return;
    const next = rows[index + 1] || rows[index - 1] || null;
    const hadFocus = Boolean(document.activeElement?.closest?.(`[data-held-id="${item.heldId}"]`));
    setOpenForm(null);
    setRowErrors((cur) => ({ ...cur, [item.heldId]: undefined }));
    mutationSeq.current += 1;
    setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: (cur.waiting.rows || []).filter((r) => r.heldId !== item.heldId) } }));
    setMeta((cur) => ({ ...cur, waiting: Math.max(0, (cur.waiting ?? rows.length) - 1), doneToday: (cur.doneToday ?? 0) + 1 }));
    if (next) { moveFocus.current = hadFocus ? next.heldId : null; setFocusedId(next.heldId); }
    const payload = { ...body, ...(item.suggestion?.decisionId ? { decisionId: item.suggestion.decisionId } : {}) };
    try {
      const res = await ticketsAPI.mailReviewResolve(item.heldId, payload);
      const made = res?.data?.resolution?.ticket || ticket;
      say(resultSentence(body, made), { undoIds: [item.heldId] });
      setLists((cur) => ({ ...cur, done: EMPTY_LIST }));
    } catch (err) {
      setLists((cur) => {
        const now = cur.waiting.rows || [];
        if (now.some((r) => r.heldId === item.heldId)) return cur;
        const back = [...now];
        back.splice(Math.min(index, back.length), 0, item);
        return { ...cur, waiting: { ...cur.waiting, rows: back } };
      });
      setMeta((cur) => ({ ...cur, waiting: (cur.waiting ?? 0) + 1, doneToday: Math.max(0, (cur.doneToday ?? 1) - 1) }));
      setRowErrors((cur) => ({ ...cur, [item.heldId]: message(err) }));
      setFocusedId(item.heldId);
      setAnnounce(`Not done: ${message(err)}`);
    }
  }, [say]);

  const accept = useCallback((item) => {
    const s = item.suggestion;
    if (!isAcceptable(s)) return;
    if (s.action === 'attach') resolve(item, { action: 'attach', ticketId: s.ticket.id, reopen: Boolean(s.reopen) }, s.ticket);
    else if (s.action === 'create') resolve(item, { action: 'create', ...(s.requester?.email ? { requesterEmail: s.requester.email } : {}) });
    else resolve(item, { action: 'no_ticket' });
  }, [resolve]);
  const pick = useCallback((item, ticket, reopen) => resolve(item, { action: 'attach', ticketId: ticket.id, reopen: Boolean(reopen) }, ticket), [resolve]);
  const create = useCallback((item, requesterEmail) => resolve(item, { action: 'create', ...(requesterEmail ? { requesterEmail } : {}) }), [resolve]);
  const noTicket = useCallback((item) => resolve(item, { action: 'no_ticket' }), [resolve]);

  const sureRows = useMemo(() => (waitingRows || []).filter((r) => !r.filing && isSureBulk(r.suggestion)), [waitingRows]);
  const bulkAccept = async () => {
    const ids = sureRows.map((r) => r.heldId);
    if (!ids.length) return;
    const before = lists.waiting.rows;
    setBulkOpen(false);
    setBulkBusy(true);
    mutationSeq.current += 1;
    setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: (cur.waiting.rows || []).filter((r) => !ids.includes(r.heldId)) } }));
    try {
      const res = await ticketsAPI.mailReviewBulkAccept(ids);
      const accepted = res?.data?.accepted || [];
      const skipped = res?.data?.skipped || [];
      const text = `Accepted ${accepted.length} ${accepted.length === 1 ? 'suggestion' : 'suggestions'}.`
        + (skipped.length ? ` ${skipped.length} left waiting: ${skipped[0].reason || 'not applied'}.` : '');
      say(text, { undoIds: accepted });
      setLists((cur) => ({ ...cur, done: EMPTY_LIST }));
      await load('waiting');
    } catch (err) {
      setLists((cur) => ({ ...cur, waiting: { rows: before, error: message(err) } }));
    } finally {
      setBulkBusy(false);
    }
  };

  /**
   * "Discard N as junk": only the "Found in Junk" holds. They leave at once; the server discards
   * each through the ordinary path (its own decision, its own Undo) and names what it left alone.
   */
  const junkRows = useMemo(() => (waitingRows || []).filter((r) => !r.filing && r.holdReason === 'junk_folder'), [waitingRows]);
  const discardJunk = async () => {
    const ids = junkRows.map((r) => r.heldId);
    if (!ids.length) return;
    setJunkOpen(false);
    setJunkBusy(true);
    mutationSeq.current += 1;
    setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: (cur.waiting.rows || []).filter((r) => !ids.includes(r.heldId)) } }));
    const discarded = [];
    const skipped = [];
    let failure = null;
    try {
      // Batches of 50 so no single request runs long; Undo covers every id discarded so far.
      for (let i = 0; i < ids.length; i += JUNK_CHUNK) {
        const res = await ticketsAPI.mailReviewDiscardJunk(ids.slice(i, i + JUNK_CHUNK));
        discarded.push(...(res?.data?.discarded || []));
        skipped.push(...(res?.data?.skipped || []));
      }
    } catch (err) {
      failure = err;
    }
    try {
      if (discarded.length || skipped.length || !failure) {
        const text = `Discarded ${discarded.length} ${discarded.length === 1 ? 'e-mail' : 'e-mails'} as junk.`
          + (skipped.length ? ` ${skipped.length} left waiting: ${skipped[0].reason || 'not applied'}.` : '')
          + (failure ? ` It stopped early: ${message(failure)}` : '');
        say(text, { undoIds: discarded });
        setLists((cur) => ({ ...cur, done: EMPTY_LIST }));
      }
      // Reload, never restore a snapshot: what the server did is what shows.
      mutationSeq.current += 1;
      await load('waiting');
      if (failure) setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, error: message(failure) } }));
    } finally {
      setJunkBusy(false);
    }
  };

  /**
   * "Attach all N to TP-n": the conversation's rows leave at once; the server adds
   * them oldest first, each its own decision (the toast's Undo takes them all back).
   * On a refusal they come back with the reason over them.
   */
  const attachConversation = async (entry, reopen) => {
    if (!entry?.ticket || conversationBusyKey) return;
    const ids = entry.items.map((i) => i.heldId);
    const before = lists.waiting.rows;
    setConversationBusyKey(entry.key);
    setConversationErrors((cur) => ({ ...cur, [entry.key]: undefined }));
    setOpenForm(null);
    mutationSeq.current += 1;
    setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: (cur.waiting.rows || []).filter((r) => !ids.includes(r.heldId)) } }));
    try {
      // reopen is asked only for a closed ticket (true / false); otherwise it is left out.
      const res = await ticketsAPI.mailReviewAttachConversation(ids, entry.ticket.id, reopen);
      const data = res?.data || {};
      say(conversationResultSentence(data, fmtRef(entry.ticket)), { undoIds: data.attached || [] });
      setLists((cur) => ({ ...cur, done: EMPTY_LIST }));
      await load('waiting');
    } catch (err) {
      setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: before } }));
      setConversationErrors((cur) => ({ ...cur, [entry.key]: message(err) }));
      setAnnounce(`Not added: ${message(err)}`);
    } finally {
      setConversationBusyKey(null);
    }
  };

  /** Undo from the toast: put the mail back in Waiting. */
  const undoToast = async (t) => {
    setToast(null);
    // One at a time, newest decision first: an older mail's undo checks nothing was added after it
    // (and takes the mail it released with it).
    const results = [];
    for (const id of [...(t.undoIds || [])].reverse()) {
      try {
        results.push({ status: 'fulfilled', value: await ticketsAPI.mailReviewUndo(id) });
      } catch (reason) {
        results.push({ status: 'rejected', reason });
      }
    }
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) say(message(failed.reason), { error: true });
    else say(t.undoIds.length === 1 ? 'Undone. The e-mail is back in Waiting.' : `Undone. ${t.undoIds.length} e-mails are back in Waiting.`);
    setLists((cur) => ({ ...cur, done: EMPTY_LIST }));
    await load('waiting');
    if (live.current.tab === 'done') load('done');
  };

  /** Undo on a Done row. A 409 means it is no longer safe; the server says why in plain words. */
  const undoDone = async (item) => {
    setUndoBusyId(item.heldId);
    setDoneErrors((cur) => ({ ...cur, [item.heldId]: undefined }));
    try {
      await ticketsAPI.mailReviewUndo(item.heldId);
      setLists((cur) => ({ ...cur, done: { ...cur.done, rows: (cur.done.rows || []).filter((r) => r.heldId !== item.heldId) } }));
      say(`Undone. “${item.subject || 'The e-mail'}” is back in Waiting.`);
      load('waiting');
    } catch (err) {
      setDoneErrors((cur) => ({ ...cur, [item.heldId]: message(err) }));
      setAnnounce(`Not undone: ${message(err)}`);
    } finally {
      setUndoBusyId(null);
    }
  };

  /** Skipped → "Add to ticket…": the row leaves once the server added it; a refusal stays on the row. */
  const openSkipped = useCallback((item, open) => {
    setSkippedErrors((cur) => ({ ...cur, [item.heldId]: undefined }));
    setSkippedOpenId(open ? item.heldId : null);
  }, []);
  const attachSkipped = useCallback(async (item, ticket, reopen) => {
    setSkippedOpenId(null);
    setSkippedBusyId(item.heldId);
    setSkippedErrors((cur) => ({ ...cur, [item.heldId]: undefined }));
    try {
      // The team mailbox's own reply never reopens; other mail: reopen only when the person said so.
      const opts = item.skip?.ownSend ? {} : { reopen: Boolean(reopen) };
      const res = await ticketsAPI.attachHeldMessage(item.heldId, ticket.id, opts);
      const ref = res?.data?.ticket?.displayRef || ticket.ref || ticket.displayRef || `ticket ${ticket.id}`;
      setLists((cur) => ({ ...cur, skipped: { ...cur.skipped, rows: (cur.skipped.rows || []).filter((r) => r.heldId !== item.heldId) }, done: EMPTY_LIST }));
      say(item.skip?.ownSend ? `Added to ${ref} as the team’s reply.` : `Added to ${ref}.`);
    } catch (err) {
      setSkippedErrors((cur) => ({ ...cur, [item.heldId]: message(err) }));
      setAnnounce(`Not added: ${message(err)}`);
    } finally {
      setSkippedBusyId(null);
    }
  }, [say]);
  const changeFiling = async (enabled) => {
    const before = filing.enabled;
    setFiling({ enabled, busy: true });
    try {
      const res = await ticketsAPI.setSelfSendFiling(enabled);
      setFiling({ enabled: res?.data?.enabled ?? enabled, busy: false });
      say(enabled ? 'Replies sent from a team mailbox in Outlook are filed on their ticket.' : 'Replies sent from a team mailbox in Outlook are skipped.');
    } catch (err) {
      setFiling({ enabled: before, busy: false });
      say(message(err), { error: true });
    }
  };

  const rejudge = async (item) => {
    setRejudging(true);
    try {
      const res = await ticketsAPI.mailReviewRejudge(item.heldId);
      const fresh = res?.data;
      if (fresh) {
        setLists((cur) => ({ ...cur, waiting: { ...cur.waiting, rows: (cur.waiting.rows || []).map((r) => (r.heldId === fresh.heldId ? { ...r, ...fresh } : r)) } }));
        setDetailsItem((cur) => (cur && cur.heldId === fresh.heldId ? { ...cur, ...fresh } : cur));
      }
      ensureDetail(item.heldId);
      setAnnounce('Judged again.');
    } catch (err) {
      setDetailError(message(err));
    } finally {
      setRejudging(false);
    }
  };

  // The key handler reads the latest state through a ref, so it is bound once.
  live.current = { tab, waitingRows, focusedId, openForm, detailsItem, accept, noTicket, toggleForm, openDetails };
  useEffect(() => {
    const onKey = (e) => {
      const st = live.current;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        setBulkOpen(false);
        setJunkOpen(false);
        if (st.openForm) setOpenForm(null);
        else if (st.detailsItem) setDetailsItem(null);
        return;
      }
      // Never steal keys from a field, a menu, the ticket list or the details panel.
      if (typingTarget(e.target) || st.detailsItem || st.openForm) return;
      if (e.key === '?') { e.preventDefault(); setShowKeys((v) => !v); return; }
      if (st.tab !== 'waiting' || !st.waitingRows?.length) return;
      const rows = st.waitingRows;
      const at = Math.max(0, rows.findIndex((r) => r.heldId === st.focusedId));
      const row = rows[at];
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === 'j' || key === 'k') {
        e.preventDefault();
        const to = rows[Math.min(rows.length - 1, Math.max(0, at + (key === 'j' ? 1 : -1)))];
        if (to.heldId === st.focusedId) {
          const el = document.querySelector(`[data-held-id="${to.heldId}"]`);
          el?.focus?.({ preventScroll: true });
          el?.scrollIntoView?.({ block: 'nearest' });
        } else {
          moveFocus.current = to.heldId;
          setFocusedId(to.heldId);
        }
      } else if (key === 'a') { e.preventDefault(); st.accept(row); }
      else if (key === 'n') { e.preventDefault(); st.toggleForm(row, 'new'); }
      else if (key === 'd') { e.preventDefault(); st.noTicket(row); }
      else if (key === 'Enter' && !e.target?.closest?.('button, a')) { e.preventDefault(); st.openDetails(row); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const changeLogFilters = (next) => {
    setLogFilters(next);
    load('log', { filters: next });
  };
  const moreLog = () => {
    const rows = lists.log.rows || [];
    if (!rows.length) return;
    setLogInfo((cur) => ({ ...cur, loadingMore: true }));
    load('log', { filters: logFilters, before: logInfo.nextBefore ?? rows[rows.length - 1].id });
  };

  return (
    <div className="tp-tickets-backdrop min-h-screen md:pl-[58px]">
      <AppHeader activePage="tickets" />
      <main className={applyWidth('max-w-6xl mx-auto px-4 sm:px-6 py-5 pb-24 lg:pb-6', layoutWidth)}>
        <MailReviewView
          workspaceName={currentWorkspace?.name || ''}
          tab={tab}
          onTab={setTab}
          meta={meta}
          isAdmin={isAdmin}
          viewerEmail={user?.email || ''}
          waiting={lists.waiting}
          conversationBusyKey={conversationBusyKey}
          conversationErrors={conversationErrors}
          onAttachConversation={attachConversation}
          onRefreshWaiting={() => load('waiting')}
          done={lists.done}
          log={lists.log}
          dim={dim}
          focusedId={focusedId}
          openForm={openForm}
          detail={detail}
          detailError={detailError}
          rowErrors={rowErrors}
          sureRows={sureRows}
          bulkBusy={bulkBusy}
          bulkOpen={bulkOpen}
          onBulkToggle={() => setBulkOpen((v) => !v)}
          onBulkAccept={bulkAccept}
          junkRows={junkRows}
          junkBusy={junkBusy}
          junkOpen={junkOpen}
          onJunkToggle={() => setJunkOpen((v) => !v)}
          onJunkDiscard={discardJunk}
          onFocusRow={(item) => setFocusedId(item.heldId)}
          onAccept={accept}
          onOpenForm={toggleForm}
          onPick={pick}
          onCreate={create}
          onNoTicket={noTicket}
          onDetails={openDetails}
          doneErrors={doneErrors}
          undoBusyId={undoBusyId}
          onUndoDone={undoDone}
          logFilters={logFilters}
          onLogFilter={changeLogFilters}
          logStats={logInfo.stats}
          logHasMore={logInfo.hasMore}
          logLoadingMore={logInfo.loadingMore}
          onLogMore={moreLog}
          skipped={lists.skipped}
          skippedOpenId={skippedOpenId}
          skippedBusyId={skippedBusyId}
          skippedErrors={skippedErrors}
          onSkippedOpen={openSkipped}
          onSkippedAttach={attachSkipped}
          filingEnabled={filing.enabled}
          filingBusy={filing.busy}
          onFilingChange={changeFiling}
          showKeys={showKeys}
          onToggleKeys={() => setShowKeys((v) => !v)}
          announce={announce}
        />
      </main>
      {detailsItem && (
        <MailDetailsPanel
          item={detailsItem}
          detail={detail}
          error={detailError}
          mode={meta.mode || 'off'}
          isAdmin={isAdmin}
          rejudging={rejudging}
          onRejudge={rejudge}
          onClose={() => setDetailsItem(null)}
        />
      )}
      <ReviewToast toast={toast} onUndo={undoToast} onDismiss={() => setToast(null)} />
      <MobileTabBar />
    </div>
  );
}
