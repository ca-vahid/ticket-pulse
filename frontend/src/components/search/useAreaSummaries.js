import { useSearchArea } from '../../hooks/useSearchArea';

/** Rows per block in the All results view. */
export const BLOCK_ROWS = 5;
/** Message text and meaning are searched from 3 characters (as in the dropdown). */
export const TEXT_MIN_QUERY = 3;

/**
 * The All-results data: one request per area, all in the same tick, each
 * painting when it lands (the hook caches and aborts). Explicit calls, one per
 * area, so the hook order never changes.
 *
 * Similar meaning and Knowledge ask for their whole list (25 / 20 rows) once,
 * so the block, its count and the one-area view share the same request.
 * Knowledge does not depend on scope or history, so it keeps one cache entry
 * across them. It never carries `commit`: the page sends the Knowledge gap
 * signal itself, once per committed query (cached rows would swallow it).
 *
 * on: { [areaId]: boolean } — areas to query (role, settings, query length).
 */
export default function useAreaSummaries({ q, scope, history, on }) {
  const base = { q, scope, history };
  const long = String(q || '').trim().length >= TEXT_MIN_QUERY;
  const tickets = useSearchArea({ ...base, area: 'tickets', limit: BLOCK_ROWS, enabled: !!on.tickets });
  const conversations = useSearchArea({ ...base, area: 'conversations', limit: BLOCK_ROWS, enabled: !!on.conversations && long });
  const similar = useSearchArea({ ...base, area: 'similar', limit: 25, enabled: !!on.similar && long });
  const knowledge = useSearchArea({ q, area: 'knowledge', limit: 20, enabled: !!on.knowledge });
  const requesters = useSearchArea({ ...base, area: 'requesters', limit: BLOCK_ROWS, enabled: !!on.requesters });
  const agents = useSearchArea({ ...base, area: 'agents', limit: BLOCK_ROWS, enabled: !!on.agents });
  const tasks = useSearchArea({ ...base, area: 'tasks', limit: BLOCK_ROWS, enabled: !!on.tasks });
  const departments = useSearchArea({ ...base, area: 'departments', limit: BLOCK_ROWS, enabled: !!on.departments });
  return { tickets, conversations, similar, knowledge, requesters, agents, tasks, departments };
}
