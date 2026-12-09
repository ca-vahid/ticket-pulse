import {
  Ticket, MessageSquare, Copy, BookOpen, UserRound, Users, ListChecks, Building2, Compass,
} from 'lucide-react';

/**
 * The search areas in display order. `source` says where the rows come from:
 * 'search' = GET /api/search?types=<apiType>, 'knowledge' = GET
 * /api/knowledge/search, 'local' = computed in the browser (no request).
 * `title` names the area on the results page (list + block heading), `short`
 * is the phone tab, `hint` the one quiet line beside a block's count.
 */
export const SEARCH_AREAS_UI = [
  { id: 'tickets', label: 'Tickets', title: 'Tickets', short: 'Tickets', hint: 'every word in the subject', icon: Ticket, source: 'search', apiType: 'tickets' },
  { id: 'conversations', label: 'Conversations', title: 'In conversations', short: 'Conversations', hint: 'replies, notes and descriptions', icon: MessageSquare, source: 'search', apiType: 'conversations' },
  { id: 'similar', label: 'Similar tickets', title: 'Similar meaning', short: 'Similar', hint: 'matched by meaning, not by the words typed', icon: Copy, source: 'search', apiType: 'similar' },
  { id: 'knowledge', label: 'Knowledge', title: 'Knowledge', short: 'Knowledge', hint: 'published articles', icon: BookOpen, source: 'knowledge', apiType: null },
  { id: 'requesters', label: 'Requesters', title: 'Requesters', short: 'Requesters', hint: '', icon: UserRound, source: 'search', apiType: 'requesters' },
  { id: 'agents', label: 'Agents', title: 'Agents', short: 'Agents', hint: 'by name', icon: Users, source: 'search', apiType: 'agents' },
  { id: 'tasks', label: 'Tasks', title: 'Tasks', short: 'Tasks', hint: '', icon: ListChecks, source: 'search', apiType: 'tasks' },
  { id: 'departments', label: 'Departments', title: 'Departments', short: 'Departments', hint: '', icon: Building2, source: 'search', apiType: 'departments' },
  { id: 'pages', label: 'Pages', title: 'Pages & settings', short: 'Pages', hint: '', icon: Compass, source: 'local', apiType: null },
];

export function getSearchArea(id) {
  return SEARCH_AREAS_UI.find((a) => a.id === id) || null;
}
