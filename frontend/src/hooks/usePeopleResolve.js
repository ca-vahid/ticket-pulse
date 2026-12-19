import { useEffect, useMemo, useState } from 'react';
import { peopleAPI } from '../services/api';

/**
 * Names for e-mail addresses (QA 12-18 Q1), through POST /people/resolve.
 *
 * Every RecipientsLine / CcChips on a page asks for its own addresses. One
 * address is asked for once (review round 1): an address already queued or
 * in flight joins that request, whoever asked first, so the description, the
 * thread and the Cc chips share it. Asks made in the same moment go out as
 * ONE request (split at 50). Answers are kept for the session (10 minutes);
 * a failed request is not kept, so the next view simply asks again.
 */
const MAX_BATCH = 50;
const TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // email -> { at, person }
const pending = new Map(); // ticketKey -> Set(email), not yet sent
const inflight = new Set(); // emails queued or sent, not yet answered
const waiters = new Map(); // email -> [resolve]
let timer = null;

function cached(email) {
  const hit = cache.get(email);
  return hit && Date.now() - hit.at < TTL_MS ? hit : null;
}

function settle(email, person, { keep }) {
  if (keep) cache.set(email, { at: Date.now(), person });
  inflight.delete(email);
  for (const done of waiters.get(email) || []) done(person);
  waiters.delete(email);
}

async function flush() {
  timer = null;
  const jobs = [...pending.entries()];
  pending.clear();
  await Promise.all(jobs.map(async ([ticketKey, set]) => {
    const ticketId = Number(ticketKey) || null;
    const all = [...set];
    for (let i = 0; i < all.length; i += MAX_BATCH) {
      const chunk = all.slice(i, i + MAX_BATCH);
      let people = null;
      try {
        // Inside the try on purpose: a missing or failing API is just "no names".
        const res = await Promise.resolve().then(() => peopleAPI.resolve(chunk, ticketId));
        people = Array.isArray(res?.data?.people) ? res.data.people : [];
      } catch { people = null; }
      const byEmail = new Map((people || []).map((p) => [String(p?.email || '').toLowerCase(), p]));
      for (const email of chunk) settle(email, byEmail.get(email) || null, { keep: people !== null });
    }
  }));
}

/** One address -> its person (or null). Shares any request already on its way for it. */
export function resolvePerson(email, ticketId = null) {
  const e = String(email || '').trim().toLowerCase();
  if (!e.includes('@')) return Promise.resolve(null);
  const hit = cached(e);
  if (hit) return Promise.resolve(hit.person);
  return new Promise((resolve) => {
    waiters.set(e, [...(waiters.get(e) || []), resolve]);
    if (inflight.has(e)) return;
    inflight.add(e);
    const tk = String(ticketId || 0);
    if (!pending.has(tk)) pending.set(tk, new Set());
    pending.get(tk).add(e);
    if (!timer) timer = setTimeout(flush, 0);
  });
}

/** email (lowercase) -> person for a list of addresses; {} until the answers arrive. */
export function usePeopleResolve(emails, { ticketId = null, enabled = true } = {}) {
  const list = useMemo(
    () => [...new Set((Array.isArray(emails) ? emails : []).map((e) => String(e || '').trim().toLowerCase()).filter((e) => e.includes('@')))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(emails)],
  );
  const listKey = list.join(',');
  const [people, setPeople] = useState(() => {
    const out = {};
    for (const e of list) { const hit = cached(e); if (hit?.person) out[e] = hit.person; }
    return out;
  });
  useEffect(() => {
    if (!enabled || !list.length) return undefined;
    let alive = true;
    Promise.all(list.map((e) => resolvePerson(e, ticketId).then((p) => [e, p])))
      .then((pairs) => {
        if (!alive) return;
        const out = {};
        for (const [e, p] of pairs) if (p) out[e] = p;
        setPeople(out);
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, ticketId, enabled]);
  return people;
}

/** Tests: forget everything. */
export function _resetPeopleCache() {
  cache.clear();
  pending.clear();
  inflight.clear();
  waiters.clear();
  if (timer) { clearTimeout(timer); timer = null; }
}
