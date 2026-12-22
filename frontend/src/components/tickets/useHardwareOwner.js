import { useEffect, useRef, useState } from 'react';
import { ticketsAPI } from '../../services/api';

/**
 * Who a hardware request is for (22 Dec 2026). HR's notice opens a new hire's
 * ticket, so starting from the requester offered an HR address. The ticket is
 * read for the person's name: one exact person in the directory is filled in,
 * anything less asks. A choice the agent makes always wins over a late answer.
 */
const HINT = { new_hire: 'From the new-hire ticket' };
const WHAT = { hr: 'an HR address', automated: 'an automated sender', shared: 'a shared mailbox' };
const lower = (v) => String(v || '').trim().toLowerCase();

export function useHardwareOwner({ ticketId, requester, enabled }) {
  const requesterEmail = lower(requester?.email);
  const requesterName = requester?.name || null;
  const [picked, setPicked] = useState(null);
  const [owner, setOwner] = useState(null);
  const [checking, setChecking] = useState(false);
  const asked = useRef(null);

  useEffect(() => {
    if (!enabled || !ticketId || typeof ticketsAPI.hardwareOwner !== 'function' || asked.current === ticketId) return undefined;
    asked.current = ticketId;
    let alive = true;
    setChecking(true);
    Promise.resolve()
      .then(() => ticketsAPI.hardwareOwner(ticketId))
      .then((res) => { if (alive) setOwner(res?.data || null); })
      .catch(() => { /* the requester stays, and the server still refuses an address that is not a person */ })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; asked.current = null; };
  }, [enabled, ticketId]);

  const fromRequester = requesterEmail ? { email: requesterEmail, name: requesterName } : null;
  const found = owner?.person ? { email: owner.person.email, name: owner.person.name } : null;
  const unsure = Boolean(owner) && !found && (Boolean(owner.requesterReason) || ['choose', 'no_account', 'unavailable'].includes(owner.status));
  const recipient = picked || found || (checking || unsure ? null : fromRequester);

  let warning = null;
  if (!recipient && unsure) {
    const who = requesterName || requesterEmail;
    const opener = owner.requesterReason ? `This ticket came from ${who}, ${WHAT[owner.requesterReason]}.` : null;
    let detail = 'Search for the person below.';
    if (owner.status === 'no_account') detail = `The ticket names ${owner.name}, but no account with that name was found. A laptop can be reserved once they have one.`;
    else if (owner.status === 'unavailable') detail = `The ticket names ${owner.name}, but the company directory did not answer. Search for them below, or try again in a few minutes.`;
    else if (owner.status === 'choose') detail = `The ticket names ${owner.name}. Check that this is the right person:`;
    warning = { title: 'Choose who this is for', detail: [opener, detail].filter(Boolean).join(' ') };
  }
  return {
    recipient,
    setRecipient: setPicked,
    // Hand-entered hardware can go to someone who has no account yet: their name is enough.
    requestedFor: recipient || (owner?.source === 'new_hire' && owner.name?.includes(' ') && unsure ? { email: null, name: owner.name } : null),
    field: {
      warning,
      suggestions: warning ? (owner.candidates || []) : [],
      hint: !picked && found ? HINT[owner.source] || null : null,
      checking,
    },
  };
}
