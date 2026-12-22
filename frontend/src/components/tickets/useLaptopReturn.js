import { useCallback, useEffect, useState } from 'react';
import { ticketsAPI } from '../../services/api';

/** The laptop return on a ticket born in Ticket Pulse, or null. Read again when the ticket changes. */
export function useLaptopReturn({ ticketId, enabled, refreshToken }) {
  const [value, setValue] = useState({ ticketId: null, data: null });
  useEffect(() => {
    if (!enabled || !ticketId || typeof ticketsAPI.laptopReturn !== 'function') return undefined;
    let alive = true;
    Promise.resolve()
      .then(() => ticketsAPI.laptopReturn(ticketId))
      .then((res) => { if (alive) setValue({ ticketId, data: res?.data || null }); })
      .catch(() => { /* the server still refuses to close a return that is not finished */ });
    return () => { alive = false; };
  }, [ticketId, enabled, refreshToken]);
  const set = useCallback((data) => setValue({ ticketId, data }), [ticketId]);
  return [value.ticketId === ticketId ? value.data : null, set];
}