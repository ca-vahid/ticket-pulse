import { useEffect, useMemo, useState } from 'react';
import { peopleAPI } from '../services/api';

/**
 * Names for e-mail addresses (QA 12-18 Q1), through POST /people/resolve.
 *
 * Every RecipientsLine / CcChips on a page asks for its own addresses. One
 * address is asked for once per ticket (review rounds 1-2): an address already
 * queued or in flight for the same ticket joins that request, so the
 * description and the thread share it. Asks made in the same moment go out as
 * ONE request (split at 50). Answers are kept for the session (10 minutes);
 * a failed request is not kept, so the next view simply asks again.
 */
const MAX_BATCH = 50;
const TTL_MS = 10 * 60 * 1000;
// Review round 2: everything is keyed by ticket AND address ("42|a@x", or "-|a@x"
// with no ticket). A name taken from the sender's own e-mail on ticket A must
// never show on ticket B, and a ticket-less ask (Cc chips) must never answer a
// ticket-scoped one with "unknown". Answers that do not depend on the ticket
// (mailbox, agent, requester, directory) are also kept under the shared "-|".
const cache = new Map(); // key -> { at, person }
const pending = new Map(); // ticketKey -> Set(email), not yet sent
const inflight = new Set(); // keys queued or sent, not yet answered
const waiters = new Map(); // key -> [resolve]
let timer = null;

const ticketKeyOf = (ticketId) => (ticketId ? String(ticketId) : '-');
const keyOf = (email, ticketId) => `${ticketKeyOf(ticketId)}|${email}`;
const fresh = (hit) => (hit && Date.now() - hit.at < TTL_MS ? hit : null);
const sharedAnswer = (person) => Boolean(person?.name) && person.source !== 'email';

function cached(email, ticketId) {
  const own = fresh(cache.get(keyOf(email, ticketId)));
  if (own) return own;
  // A ticket-free answer that names the person serves every ticket too.
  const shared = ticketId ? fresh(cache.get(keyOf(email, null))) : null;
  return shared && sharedAnswer(shared.person) ? shared : null;
}

function settle(email, ticketId, person, { keep }) {
  const key = keyOf(email, ticketId);
  if (keep) {
    cache.set(key, { at: Date.now(), person });
    if (ticketId && sharedAnswer(person)) cache.set(keyOf(email, null), { at: Date.now(), person });
  }
  inflight.delete(key);
  for (const done of waiters.get(key) || []) done(person);
  waiters.delete(key);
}

async function flush() {
  timer = null;
  const jobs = [...pending.entries()];
  pending.clear();
  await Promise.all(jobs.map(async ([ticketKey, set]) => {
    const ticketId = ticketKey === '-' ? null : (Number(ticketKey) || null);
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
      for (const email of chunk) settle(email, ticketId, byEmail.get(email) || null, { keep: people !== null });
    }
  }));
}

/** One address -> its person (or null). Shares any request already on its way for it. */
export function resolvePerson(email, ticketId = null) {
  const e = String(email || '').trim().toLowerCase();
  if (!e.includes('@')) return Promise.resolve(null);
  const hit = cached(e, ticketId);
  if (hit) return Promise.resolve(hit.person);
  const key = keyOf(e, ticketId);
  return new Promise((resolve) => {
    waiters.set(key, [...(waiters.get(key) || []), resolve]);
    if (inflight.has(key)) return;
    inflight.add(key);
    const tk = ticketKeyOf(ticketId);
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
    for (const e of list) { const hit = cached(e, ticketId); if (hit?.person) out[e] = hit.person; }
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
