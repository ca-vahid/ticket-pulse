import {
  BarChart3,
  BookOpen,
  Bell,
  CalendarDays,
  Clock,
  Inbox,
  LayoutDashboard,
  Mail,
  Map as MapIcon,
  PhoneCall,
  Stamp,
  Ticket,
  UserCheck,
  UserCog,
  UserPlus,
  Settings as SettingsIcon,
} from 'lucide-react';
import { ALL_SETTINGS_NAV_ITEMS } from '../pages/settingsNav';

// Role registry for the search results page's "Pages & settings" area. Every
// rule mirrors the route guard of the page it lists (App.jsx TicketsRoute /
// AgentRoute, components/nav/AdminRoute.jsx ViewRoute / DashboardRoute /
// AdminRoute) so a person is never offered a page that would bounce them.
// Kept pure (no hooks): the page passes values from useAuth / useWorkspaceRole
// / useDashboardAccess.

const isAgent = (user) => user?.role === 'agent';
const isWsAdmin = (user, wsRole) => Boolean(user) && (user.role === 'admin' || wsRole === 'admin');
const canViewOps = (user, wsRole) => isWsAdmin(user, wsRole) || wsRole === 'readonly';

// gate: everyone = TicketsRoute / AgentRoute; view = ViewRoute (agents bounced);
// admin = AdminRoute (agents bounced); agent = agent landing page only.
const PAGES = [
  { id: 'tickets', label: 'Tickets', path: '/tickets', icon: Ticket, gate: 'everyone', keywords: ['queue', 'inbox', 'requests'] },
  { id: 'dashboard', label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, gate: 'dashboard', keywords: ['home', 'workload', 'technicians'] },
  { id: 'timeline', label: 'Timeline Explorer', path: '/timeline', icon: Clock, gate: 'view', keywords: ['ownership', 'coverage', 'history'] },
  { id: 'analytics', label: 'Analytics', path: '/analytics', icon: BarChart3, gate: 'view', keywords: ['reports', 'charts', 'demand', 'quality', 'insights'] },
  { id: 'assignments', label: 'Assignment', path: '/assignments', icon: UserCheck, gate: 'admin', keywords: ['assignment review', 'ai review', 'pipeline', 'competencies'] },
  { id: 'knowledge', label: 'Knowledge', path: '/knowledge', icon: BookOpen, gate: 'view', keywords: ['articles', 'playbooks', 'auto-help'] },
  { id: 'onboarding', label: 'On/Offboarding', path: '/onboarding', icon: UserPlus, gate: 'admin', keywords: ['onboarding', 'offboarding', 'new hire', 'leaver', 'hr'] },
  { id: 'workflows', label: 'Mail Workflows', path: '/workflows', icon: Mail, gate: 'admin', keywords: ['automation', 'rules', 'triggers', 'templates'] },
  { id: 'map', label: 'Agent Maps', path: '/visuals', icon: MapIcon, gate: 'admin', keywords: ['visuals', 'locations', 'schedule'] },
  { id: 'approvals', label: 'Approvals', path: '/approvals', icon: Stamp, gate: 'everyone', keywords: ['pending', 'decisions', 'requests'] },
  { id: 'mail-review', label: 'Mail review', path: '/tickets/mail-review', icon: Inbox, gate: 'everyone', keywords: ['held mail', 'held e-mail', 'triage'] },
  { id: 'availability', label: 'Vacation Pulse', path: '/availability', icon: CalendarDays, gate: 'everyone', keywords: ['availability', 'time away', 'vacation', 'wfh', 'leave'] },
  { id: 'oncall', label: 'On-call', path: '/on-call', icon: PhoneCall, gate: 'everyone', keywords: ['after-hours', 'urgent', 'rotation', 'cover'] },
  { id: 'mail-alerts', label: 'Mail & alerts', path: '/mail-alerts', icon: Bell, gate: 'everyone', keywords: ['notifications', 'alerts', 'subscriptions'] },
  { id: 'profile', label: 'Profile', path: '/profile', icon: UserCog, gate: 'everyone', keywords: ['account', 'me'] },
  { id: 'competencies', label: 'My Competencies', path: '/my-competencies', icon: UserCheck, gate: 'agent', keywords: ['skills', 'profile'] },
  { id: 'settings', label: 'Settings', path: '/settings', icon: SettingsIcon, gate: 'admin', keywords: ['config', 'admin', 'preferences'] },
];

function pageAllowed(gate, { user, wsRole, canSeeDashboard }) {
  const agent = isAgent(user);
  const rules = {
    everyone: true,
    agent,
    view: !agent && canViewOps(user, wsRole),
    admin: !agent && isWsAdmin(user, wsRole),
    dashboard: (!agent && canViewOps(user, wsRole)) || Boolean(canSeeDashboard),
  };
  return rules[gate] === true;
}

function sectionAllowed(minRole, user, wsRole) {
  if (isAgent(user) || !isWsAdmin(user, wsRole)) return false; // Settings is workspace-admin only
  if (minRole === 'global') return user.role === 'admin';
  return true; // admin / reviewer / viewer tiers all pass for an admin
}

export function buildSearchPages({ user, wsRole, canSeeDashboard }) {
  if (!user) return [];
  const ctx = { user, wsRole, canSeeDashboard };
  const pages = PAGES
    .filter((p) => pageAllowed(p.gate, ctx))
    .map((p) => ({ id: p.id, label: p.label, group: 'Pages', path: p.path, keywords: p.keywords, icon: p.icon }));
  const sections = ALL_SETTINGS_NAV_ITEMS
    .filter((item) => sectionAllowed(item.minRole, user, wsRole))
    .map((item) => ({
      id: `settings-${item.id}`,
      label: item.label,
      group: `Settings › ${item.group}`,
      path: `/settings#${item.id}`,
      keywords: item.keywords || [],
      icon: item.Icon,
    }));
  return [...pages, ...sections];
}

function scorePage(page, q) {
  const label = page.label.toLowerCase();
  if (label.startsWith(q)) return 100;
  if (label.split(/[^a-z0-9]+/).some((w) => w && w.startsWith(q))) return 80;
  if ((page.keywords || []).some((k) => String(k).toLowerCase().startsWith(q))) return 60;
  if (label.includes(q)) return 40;
  if ((page.group || '').toLowerCase().includes(q)) return 20;
  return 0;
}

export function matchSearchPages(pages, q, limit = 50) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return [];
  return pages
    .map((page) => ({ ...page, score: scorePage(page, needle) }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, limit);
}
