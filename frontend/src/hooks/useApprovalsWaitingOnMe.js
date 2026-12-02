import { useEffect, useSyncExternalStore } from 'react';
import * as api from '../services/api';

/**
 * QA 12-01 add-on (approval requesters miss the approvers' questions):
 * the approval questions waiting for MY answer, across tickets.
 *
 * GET /approvals/waiting-on-me → items [{ ticketId, ticketRef, subject,
 * approvalId, questionId, excerpt, askedByName, askedAt }].
 *
 * One shared store for the whole tab: the rail badge, the Approvals page and
 * the ticket page read the same list, so the API is asked once. It polls
 * every 2 minutes while anything is subscribed and again when the window
 * gets focus. Failures are silent (no access, older backend): the list stays
 * as it was.
 */
export const WAITING_ON_ME_POLL_MS = 2 * 60 * 1000;

const EMPTY = { items: [], loaded: false };
let snapshot = EMPTY;
const listeners = new Set();
let timer = null;
let inflight = null;

const emit = () => { for (const fn of listeners) fn(); };

/** Ask the API again now (after answering a question, on focus, on the timer). */
export function refreshWaitingOnMe() {
  if (inflight) return inflight;
  let fetcher = null;
  // A test's module mock may not define ticketsAPI or this function — never throw.
  try { fetcher = api.ticketsAPI?.approvalsWaitingOnMe; } catch { fetcher = null; }
  if (typeof fetcher !== 'function') return Promise.resolve(snapshot.items);
  inflight = Promise.resolve()
    .then(() => fetcher())
    .then((items) => {
      snapshot = { items: Array.isArray(items) ? items.filter(Boolean) : [], loaded: true };
      emit();
      return snapshot.items;
    })
    .catch(() => snapshot.items)
    .finally(() => { inflight = null; });
  return inflight;
}

const onFocus = () => { refreshWaitingOnMe(); };

function start() {
  refreshWaitingOnMe();
  if (typeof window !== 'undefined') {
    timer = window.setInterval(refreshWaitingOnMe, WAITING_ON_ME_POLL_MS);
    window.addEventListener('focus', onFocus);
  }
}

function stop() {
  if (typeof window !== 'undefined') {
    if (timer) window.clearInterval(timer);
    window.removeEventListener('focus', onFocus);
  }
  timer = null;
}

function subscribe(fn) {
  listeners.add(fn);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) stop();
  };
}

const getSnapshot = () => snapshot;

/** Test hook: forget the list and stop polling. */
export function resetWaitingOnMeStore() {
  stop();
  listeners.clear();
  snapshot = EMPTY;
  inflight = null;
}

/**
 * { items, count, loaded, refresh } — `enabled: false` reads the list without
 * starting the poller (e.g. before a workspace is chosen).
 */
export function useApprovalsWaitingOnMe({ enabled = true, workspaceId = null } = {}) {
  const state = useSyncExternalStore(enabled ? subscribe : noopSubscribe, getSnapshot, getSnapshot);
  // A workspace switch changes whose questions these are: ask again.
  useEffect(() => { if (enabled && snapshot.loaded) refreshWaitingOnMe(); }, [enabled, workspaceId]);
  return { items: state.items, count: state.items.length, loaded: state.loaded, refresh: refreshWaitingOnMe };
}

function noopSubscribe() { return () => {}; }

export default useApprovalsWaitingOnMe;
