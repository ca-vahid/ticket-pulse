import {
  Bell,
  Radar,
  BarChart3,
  BookUser,
  Bot,
  Brain,
  Camera,
  CalendarDays,
  Clock,
  DatabaseBackup,
  Download,
  ExternalLink,
  LineChart,
  EyeOff,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  MessageSquareQuote,
  MessagesSquare,
  PenLine,
  Plug,
  RefreshCw,
  Search,
  Shield,
  Siren,
  Stamp,
  Users,
  Users2,
  VolumeX,
  Wand2,
  Zap,
} from 'lucide-react';

/**
 * Settings navigation model (Phase A1): the section list, its role gates, and
 * the role-aware resolution logic — extracted from Settings.jsx so the role
 * flows are unit-testable without rendering the whole page.
 *
 * minRole: 'global' = global admin only, 'admin' = workspace admin+,
 * 'reviewer' = reviewer+, 'viewer' = anyone with workspace access.
 * Grouped by area, alphabetical within each group, so a long list stays
 * scannable (QA 07-20 #9). The `group` label renders as a section header.
 */
export const ALL_SETTINGS_NAV_ITEMS = [
  // Integrations
  { id: 'api-keys', label: 'API Keys', Icon: KeyRound, minRole: 'admin', group: 'Integrations' },
  { id: 'freshservice', label: 'FreshService', Icon: Plug, minRole: 'global', group: 'Integrations' },
  { id: 'ticket-mailboxes', label: 'Ticket Mailboxes', Icon: Inbox, minRole: 'admin', group: 'Integrations' },
  { id: 'webhooks', label: 'Webhooks', Icon: KeyRound, minRole: 'admin', group: 'Integrations' },
  // Tickets & AI
  { id: 'ai-routing', label: 'AI & Routing', Icon: Brain, minRole: 'admin', group: 'Tickets & AI' },
  { id: 'ai-providers', label: 'AI Providers', Icon: Bot, minRole: 'admin', group: 'Tickets & AI' },
  // Reviewers manage approval categories from Approvals → Categories (v3.7.02);
  // this Settings mount is the admin's second door to the same panel.
  { id: 'approval-categories', label: 'Approval Categories', Icon: Stamp, minRole: 'admin', group: 'Tickets & AI' },
  // QA 11-26 item 2: this workspace's people outside the directory.
  { id: 'contacts', label: 'Workspace contacts', Icon: BookUser, minRole: 'admin', group: 'Tickets & AI', keywords: ['contacts', 'requesters', 'recipients', 'external people', 'vendors', 'customers'] },
  // QA 11-05 #2: Macros left Ticket Ops for their own tab. `keywords` feed the
  // section filter ("scenario" is what FreshService calls them).
  { id: 'macros', label: 'Macros', Icon: Zap, minRole: 'admin', group: 'Tickets & AI', keywords: ['scenario automations', 'quick actions', 'canned replies', 'one click'] },
  { id: 'noise-rules', label: 'Noise Rules', Icon: VolumeX, minRole: 'admin', group: 'Tickets & AI' },
  { id: 'search', label: 'Search', Icon: Search, minRole: 'admin', group: 'Tickets & AI', keywords: ['search', 'results', 'knowledge', 'quick links', 'pages'] },
  { id: 'alert-correlation', label: 'Alert correlation', Icon: Radar, minRole: 'admin', group: 'Tickets & AI' },
  { id: 'ticket-ops', label: 'Ticket Ops', Icon: Wand2, minRole: 'admin', group: 'Tickets & AI', keywords: ['sla', 'statuses', 'tags', 'custom fields', 'reply greeting'] },
  { id: 'tone-of-voice', label: 'Tone of Voice', Icon: MessageSquareQuote, minRole: 'admin', group: 'Tickets & AI' },
  // Urgent Response (Oct 2026) took over the old Urgent Escalation section:
  // requester escalation is its fourth tab; #urgent-escalation aliases below.
  { id: 'urgent-response', label: 'Urgent Response', Icon: Siren, minRole: 'admin', group: 'Tickets & AI' },
  // Notifications & Public
  { id: 'feedback-page', label: 'Feedback', Icon: MessageSquare, minRole: 'admin', group: 'Notifications & Public' },
  // Workspace admins can reach this to see Email delivery health (QA 07-23 #3);
  // the global provider secrets inside are still gated to global admins below.
  { id: 'notification-providers', label: 'Notifications', Icon: Bell, minRole: 'admin', group: 'Notifications & Public' },
  { id: 'public-ticket-status', label: 'Public Status', Icon: ExternalLink, minRole: 'admin', group: 'Notifications & Public' },
  { id: 'teams', label: 'Teams', Icon: MessagesSquare, minRole: 'admin', group: 'Notifications & Public' },
  // Team & Scheduling
  { id: 'business-hours', label: 'Business Hours', Icon: Clock, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'groups', label: 'Groups', Icon: Users2, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'agents', label: 'Members', Icon: Users, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'photos', label: 'Photos & Locations', Icon: Camera, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'calendar-leave', label: 'Shared Calendar', Icon: CalendarDays, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'signatures', label: 'Signatures', Icon: PenLine, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'tech-schedules', label: 'Tech Schedules', Icon: CalendarDays, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'tech-visibility', label: 'Tech Visibility', Icon: EyeOff, minRole: 'admin', group: 'Team & Scheduling' },
  { id: 'vacation-tracker', label: 'Vacation Tracker', Icon: CalendarDays, minRole: 'admin', group: 'Team & Scheduling' },
  // Sync & Data
  { id: 'backfill', label: 'Backfill', Icon: Download, minRole: 'admin', group: 'Sync & Data' },
  { id: 'backup-restore', label: 'Backup & Restore', Icon: DatabaseBackup, minRole: 'admin', group: 'Sync & Data' },
  { id: 'sync-ops', label: 'Sync Operations', Icon: BarChart3, minRole: 'admin', group: 'Sync & Data' },
  { id: 'sync', label: 'Sync Settings', Icon: RefreshCw, minRole: 'admin', group: 'Sync & Data' },
  // Workspace
  { id: 'admins', label: 'Super admins', Icon: Shield, minRole: 'global', group: 'Workspace' },
  { id: 'ai-usage', label: 'AI Usage & Cost', Icon: BarChart3, minRole: 'global', group: 'Workspace' },
  { id: 'site-stats', label: 'Site stats', Icon: LineChart, minRole: 'global', group: 'Workspace' },
  // Was viewer-tier: a dead form for non-admins (PUT /settings is admin-only).
  { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard, minRole: 'admin', group: 'Workspace' },
  // 'workspace-access' retired (Sep 2026): merged into Members — app-only
  // people and grants live there now; the old #workspace-access hash aliases.
  { id: 'workspaces', label: 'Workspaces', Icon: Globe, minRole: 'global', group: 'Workspace' },
];

/**
 * Role-filtered section list. Settings is workspace-admin only since v3.7.02
 * (QA 08-24 #3): viewers and reviewers — like global-'agent' users — get NO
 * sections. Every Settings entry point hides behind useCanAccessSettings()
 * (navDestinations.jsx) and /settings sits behind AdminRoute; this empty list
 * is the belt-and-braces guard for deep links, rendered as the
 * "No settings available for your role" card.
 */
export function filterSettingsNavItems({ isAgent = false, isGlobalAdmin = false, isWsAdmin = false, isWsReviewer = false } = {}) {
  if (isAgent) return [];
  return ALL_SETTINGS_NAV_ITEMS.filter((item) => {
    if (item.minRole === 'global') return isGlobalAdmin;
    if (item.minRole === 'admin') return isWsAdmin;
    if (item.minRole === 'reviewer') return isWsReviewer;
    return true; // viewer
  });
}

/**
 * Retired section ids that still arrive as deep-link hashes. `tab` opens a
 * tab inside the section that took the old one over.
 */
export const RETIRED_SETTINGS_SECTIONS = {
  // Sep 2026: Workspace Access merged into Members (nav id 'agents').
  'workspace-access': { id: 'agents' },
  // Oct 2026: Urgent Escalation is the "Requester escalation" tab of Urgent Response.
  'urgent-escalation': { id: 'urgent-response', tab: 'escalation' },
};

/** The live section (and tab, when there is one) behind a requested hash. */
export function resolveSettingsAlias(requestedId) {
  const retired = RETIRED_SETTINGS_SECTIONS[requestedId];
  return retired ? { id: retired.id, tab: retired.tab || null } : { id: requestedId ?? null, tab: null };
}

/**
 * Resolve which section actually renders: the requested one (hash/click) only
 * if it survived the role filter, else the first visible section, else null
 * (→ the friendly empty-state card). Never resolves to a hidden section.
 */
export function resolveActiveSettingsItem(navigationItems, requestedId) {
  return navigationItems.find((item) => item.id === requestedId) || navigationItems[0] || null;
}
