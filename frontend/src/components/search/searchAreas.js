import {
  Ticket, MessageSquare, Copy, BookOpen, UserRound, Users, ListChecks, Building2, Compass,
} from 'lucide-react';

/**
 * The search areas in display order. `source` says where the rows come from:
 * 'search' = GET /api/search?types=<apiType>, 'knowledge' = GET
 * /api/knowledge/search, 'local' = computed in the browser (no request).
 */
export const SEARCH_AREAS_UI = [
  { id: 'tickets', label: 'Tickets', icon: Ticket, source: 'search', apiType: 'tickets' },
  { id: 'conversations', label: 'Conversations', icon: MessageSquare, source: 'search', apiType: 'conversations' },
  { id: 'similar', label: 'Similar tickets', icon: Copy, source: 'search', apiType: 'similar' },
  { id: 'knowledge', label: 'Knowledge', icon: BookOpen, source: 'knowledge', apiType: null },
  { id: 'requesters', label: 'Requesters', icon: UserRound, source: 'search', apiType: 'requesters' },
  { id: 'agents', label: 'Agents', icon: Users, source: 'search', apiType: 'agents' },
  { id: 'tasks', label: 'Tasks', icon: ListChecks, source: 'search', apiType: 'tasks' },
  { id: 'departments', label: 'Departments', icon: Building2, source: 'search', apiType: 'departments' },
  { id: 'pages', label: 'Pages', icon: Compass, source: 'local', apiType: null },
];

export function getSearchArea(id) {
  return SEARCH_AREAS_UI.find((a) => a.id === id) || null;
}
