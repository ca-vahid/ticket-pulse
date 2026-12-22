import { matchPath } from 'react-router-dom';
import { lazyRoute } from '../utils/lazyRoute';

/*
 * Every routed page, each in its own chunk (perf plan Phase 2C, Dec 2026).
 * The shell (providers, auth, route guards, banners, command palette) stays in
 * the entry chunk; a page and the libraries only it uses (Highcharts, leaflet,
 * React Flow, Monaco, react-markdown...) load when the route is first opened,
 * or earlier when the nav rail is hovered (prefetchRoute) or the app boots on
 * that address (preloadCurrentRoute).
 */
export const Login = lazyRoute(() => import('../pages/Login'));
export const WorkspacePicker = lazyRoute(() => import('../pages/WorkspacePicker'));
export const Dashboard = lazyRoute(() => import('../pages/Dashboard'));
export const TechnicianDetailNew = lazyRoute(() => import('../pages/TechnicianDetailNew'));
export const Settings = lazyRoute(() => import('../pages/Settings'));
export const Visuals = lazyRoute(() => import('../pages/Visuals'));
export const TimelineExplorer = lazyRoute(() => import('../pages/TimelineExplorer'));
export const AssignmentReview = lazyRoute(() => import('../pages/AssignmentReview'));
export const Analytics = lazyRoute(() => import('../pages/Analytics'));
export const WorkflowsPage = lazyRoute(() => import('../pages/WorkflowsPage'));
export const SummitTaxonomyWorkshop = lazyRoute(() => import('../pages/SummitTaxonomyWorkshop'));
export const SummitVote = lazyRoute(() => import('../pages/SummitVote'));
export const SummitReport = lazyRoute(() => import('../pages/SummitReport'));
export const PublicTicketStatus = lazyRoute(() => import('../pages/PublicTicketStatus'));
export const PublicTicketEscalation = lazyRoute(() => import('../pages/PublicTicketEscalation'));
export const PublicTicketUrgency = lazyRoute(() => import('../pages/PublicTicketUrgency'));
// QA 12-21: the "I'm on it" link of an urgent alert.
export const PublicUrgentAck = lazyRoute(() => import('../pages/PublicUrgentAck'));
export const PublicTicketFeedback = lazyRoute(() => import('../pages/PublicTicketFeedback'));
export const PublicApprovalDecision = lazyRoute(() => import('../pages/PublicApprovalDecision'));
export const PublicApprovalReply = lazyRoute(() => import('../pages/PublicApprovalReply'));
export const MyCompetencies = lazyRoute(() => import('../pages/MyCompetencies'));
export const Notifications = lazyRoute(() => import('../pages/Notifications'));
export const ProfilePage = lazyRoute(() => import('../pages/ProfilePage'));
export const Tickets = lazyRoute(() => import('../pages/Tickets'));
export const TicketCreate = lazyRoute(() => import('../pages/TicketCreate'));
export const MailReview = lazyRoute(() => import('../pages/MailReview'));
export const TicketDetail = lazyRoute(() => import('../pages/TicketDetail'));
// QA 12-08 #5: the read-only AI run view for people who are not workspace admins.
export const TicketAiRunView = lazyRoute(() => import('../pages/TicketAiRunView'));
export const TicketShortLink = lazyRoute(() => import('../pages/TicketShortLink'));
export const ApprovalsInbox = lazyRoute(() => import('../pages/ApprovalsInbox'));
export const Knowledge = lazyRoute(() => import('../pages/Knowledge'));
export const Onboarding = lazyRoute(() => import('../pages/Onboarding'));
export const Availability = lazyRoute(() => import('../pages/Availability'));
export const OnCall = lazyRoute(() => import('../pages/OnCall'));
export const RequesterDetail = lazyRoute(() => import('../pages/RequesterDetail'));
export const SearchResults = lazyRoute(() => import('../pages/SearchResults'));

/*
 * Address → page, most specific first (matchPath, end: true). Mirrors the
 * <Routes> table in App.jsx closely enough for prefetching; an address that
 * matches nothing simply prefetches nothing.
 */
const ROUTE_PAGES = [
  ['/login', Login],
  ['/workspace', WorkspacePicker],
  ['/dashboard', Dashboard],
  ['/technician/:id', TechnicianDetailNew],
  ['/requesters/:id', RequesterDetail],
  ['/search', SearchResults],
  ['/settings', Settings],
  ['/visuals', Visuals],
  ['/timeline', TimelineExplorer],
  ['/analytics/*', Analytics],
  ['/workflows/*', WorkflowsPage],
  ['/summit-taxonomy', SummitTaxonomyWorkshop],
  ['/summit/vote/:token', SummitVote],
  ['/summit/report/:token', SummitReport],
  ['/ticket-status/:token', PublicTicketStatus],
  ['/ticket-escalation/:token', PublicTicketEscalation],
  ['/ticket-urgency/:token', PublicTicketUrgency],
  ['/ack/:token', PublicUrgentAck],
  ['/feedback/:token', PublicTicketFeedback],
  ['/approval/:token', PublicApprovalDecision],
  ['/approval-reply/:token', PublicApprovalReply],
  ['/my-competencies', MyCompetencies],
  ['/mail-alerts', Notifications],
  ['/profile', ProfilePage],
  ['/tickets/new', TicketCreate],
  ['/tickets/mail-review', MailReview],
  ['/tickets/:id/ai-run/:runId', TicketAiRunView],
  ['/tickets/:id', TicketDetail],
  ['/tickets', Tickets],
  ['/approvals/*', ApprovalsInbox],
  ['/knowledge/*', Knowledge],
  ['/onboarding/*', Onboarding],
  ['/availability/*', Availability],
  ['/vacation-pulse/*', Availability],
  ['/on-call', OnCall],
  ['/assignments/*', AssignmentReview],
];

/** The lazy page an address opens, or null. Exported for tests. */
export function pageForPath(pathname) {
  const path = String(pathname || '').split(/[?#]/)[0] || '/';
  const hit = ROUTE_PAGES.find(([pattern]) => matchPath({ path: pattern, end: true }, path));
  return hit ? hit[1] : null;
}

const prefetched = new Set();
// Unit tests render the nav without wanting whole pages imported behind their
// back on a hover; the prefetch tests switch it back on.
let prefetchEnabled = import.meta.env?.MODE !== 'test';

/**
 * Prefetch on intent (hover / focus / touch on a nav item): start loading the
 * page's chunk. Once per page per tab — repeated hovers cost nothing and never
 * become a request storm.
 */
export function prefetchRoute(pathname) {
  if (!prefetchEnabled) return;
  const page = pageForPath(pathname);
  if (!page || prefetched.has(page)) return;
  prefetched.add(page);
  page.preload();
}

/** At boot: fetch the opened address's page in parallel with sign-in. */
export function preloadCurrentRoute() {
  if (typeof window === 'undefined') return;
  prefetchRoute(window.location.pathname);
}

/** Tests only. */
export function resetPrefetchedForTests({ enabled = true } = {}) {
  prefetched.clear();
  prefetchEnabled = enabled;
}
