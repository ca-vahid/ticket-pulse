import { Fragment, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motionReduced } from '../utils/motionPreference';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BatteryMedium,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Filter,
  Clock3, Gauge,
  Info,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  SkipBack,
  SkipForward,
  Sparkles,
  Tags,
  Users,
  XCircle,
  FileText,
} from 'lucide-react';
import UrgentResponseOps from '../components/analytics/UrgentResponseOps';
import AiPickAccuracy from '../components/analytics/AiPickAccuracy';
import TicketsByDepartment from '../components/analytics/TicketsByDepartment';
import MetricHint from '../components/analytics/MetricHint';
import NoiseRepeatsLine from '../components/analytics/NoiseRepeatsLine';
import { Switch } from '../components/ui/switch';
import { metricHintText } from '../utils/metricsGlossary';
import { feedbackPanelRows, feedbackPanelSummary } from '../utils/feedbackPanelRows';
import { Link, useLocation } from 'react-router-dom';
import Highcharts from 'highcharts';
import 'highcharts/highcharts-more';
import 'highcharts/modules/treemap';
import 'highcharts/modules/heatmap';
import 'highcharts/modules/sankey';
import 'highcharts/modules/accessibility';
import HighchartsReact from 'highcharts-react-official';
import { chartPalette, useChartPalette, useHighchartsTheme } from '../utils/highchartsTheme';
import AppShell from '../components/AppShell';
import CategoryFilter from '../components/CategoryFilter';
import CanonicalCategoryFilter from '../components/CanonicalCategoryFilter';
import { analyticsAPI, getGlobalExcludeNoise, setGlobalExcludeNoise } from '../services/api';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { useTechnicianPhotos } from '../hooks/useTechnicianPhotos';
import ErrorBoundary from '../components/ErrorBoundary';
import { lazyRoute } from '../utils/lazyRoute';

// Reports is the only tab drawn with recharts (~350 KB): load it with the tab
// (perf plan Phase 2C).
const AnalyticsReports = lazyRoute(() => import('../components/analytics/AnalyticsReports'));

const RANGE_OPTIONS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '12m', label: 'Last 12 months' },
  { value: 'custom', label: 'Date range' },
];

const GROUP_OPTIONS = [
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
];

const TABS = [
  { id: 'overview', label: 'Overview', Icon: Gauge },
  { id: 'demand', label: 'Demand', Icon: BarChart3 },
  { id: 'categories', label: 'Categories', Icon: Tags },
  { id: 'team', label: 'Team Balance', Icon: Users },
  { id: 'capacity', label: 'Capacity', Icon: BatteryMedium },
  { id: 'quality', label: 'Quality', Icon: CheckCircle2 },
  { id: 'ops', label: 'Automation Ops', Icon: RefreshCw },
  { id: 'insights', label: 'Insights', Icon: Sparkles },
  { id: 'reports', label: 'Reports', Icon: FileText },
];

// The dataset(s) each tab shows — the page fetches ONLY these for the open
// tab (Dec 2026 perf work). Capacity is a second view over Team Balance;
// Reports has its own surface and fetches nothing here.
export const TAB_DATASETS = {
  overview: ['overview'],
  demand: ['demand'],
  categories: ['categories'],
  team: ['team'],
  capacity: ['team'],
  quality: ['quality'],
  ops: ['ops'],
  insights: ['insights'],
  reports: [],
};

const DATASET_REQUESTS = {
  overview: (params, config) => analyticsAPI.getOverview(params, config),
  demand: (params, config) => analyticsAPI.getDemandFlow(params, config),
  categories: (params, config) => analyticsAPI.getCategoryIntelligence(params, config),
  team: (params, config) => analyticsAPI.getTeamBalance(params, config),
  quality: (params, config) => analyticsAPI.getQuality(params, config),
  ops: (params, config) => analyticsAPI.getAutomationOps(params, config),
  insights: (params, config) => analyticsAPI.getInsights(params, config),
};

// A tab revisited within this window paints from the page cache without a
// request (matches the server's 60 s fresh window).
const PAGE_CACHE_FRESH_MS = 60_000;
// Each entry is one whole tab payload: keep the page cache small (LRU).
export const PAGE_CACHE_MAX_ENTRIES = 20;
// The workbook covers every dataset, as it always has.
const EXPORT_DATASETS = ['overview', 'demand', 'categories', 'team', 'quality', 'ops', 'insights'];

/** LRU read: a hit becomes the most recently used entry. */
export function pageCacheGet(cache, key) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

/** LRU write: evicts the least recently used entries past the cap. */
export function pageCacheSet(cache, key, data, max = PAGE_CACHE_MAX_ENTRIES) {
  cache.delete(key);
  cache.set(key, { data, at: Date.now() });
  while (cache.size > max) cache.delete(cache.keys().next().value);
}

const HEADER_CONTROL_LABEL_CLASS = 'mb-1.5 block text-[10px] font-bold uppercase tracking-normal text-muted-foreground';
const HEADER_SELECT_CLASS = 'h-10 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-sm text-foreground shadow-sm outline-none transition-colors hover:border-blue-300 dark:hover:border-blue-500/40 focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30 sm:w-auto';
const HEADER_FILTER_CONTROL_CLASS = '[&>button]:h-10 [&>button]:rounded-xl [&>button]:px-3 [&>button]:shadow-sm';
const HEADER_LEGACY_FILTER_CONTROL_CLASS = '[&>div>button]:h-10 [&>div>button]:rounded-xl [&>div>button]:px-3 [&>div>button]:text-sm [&>div>button]:shadow-sm';

// One palette for every assignment-source surface (Overview mix, Team Balance
// stacked bars, table legend). The two actor-less buckets stay muted — they
// are unattributed volume, never a person metric (QA 08-25 #2).
export const ASSIGNMENT_SOURCE_COLORS = {
  selfPicked: '#f59e0b',
  selfLogged: '#0f766e',
  coordinatorAssigned: '#059669',
  appAssigned: '#2563eb',
  workflowAssigned: '#7c93c4',
  unknown: '#94a3b8',
};

const ASSIGNMENT_MIX_LABELS = {
  appAssigned: {
    label: 'Assigned by Ticket Pulse',
    shortLabel: 'Ticket Pulse',
    description: 'Assigned by the app service account.',
    color: ASSIGNMENT_SOURCE_COLORS.appAssigned,
  },
  coordinatorAssigned: {
    label: 'Assigned by coordinator',
    shortLabel: 'Coordinator',
    description: 'Assigned by a person other than the technician.',
    color: ASSIGNMENT_SOURCE_COLORS.coordinatorAssigned,
  },
  selfPicked: {
    label: 'Self-picked by technician',
    shortLabel: 'Self-picked',
    description: 'Picked up by the technician assigned to the ticket, including tickets they wrote themselves (+ New ticket) and took.',
    color: ASSIGNMENT_SOURCE_COLORS.selfPicked,
  },
  workflowAssigned: {
    label: 'Rule, integration or workflow',
    shortLabel: 'Workflow',
    description: 'Routed by a rule, not picked: a Ticket Pulse rule (alert bundling, onboarding), an integration such as ContinuIT, or FreshService setting the owner at creation — no person or AI picked.',
    color: ASSIGNMENT_SOURCE_COLORS.workflowAssigned,
  },
  unknown: {
    label: 'Source unavailable',
    shortLabel: 'Unavailable',
    description: 'Assigned, but the ticket’s activity history has not been synced yet (or the sync failed), so the assigner is not known.',
    color: ASSIGNMENT_SOURCE_COLORS.unknown,
  },
};

const TEAM_TIMELINE_METRICS = [
  { key: 'assigned', label: 'Assigned tickets' },
  { key: 'closed', label: 'Closed / resolved' },
  { key: 'selfPicked', label: 'Self-picked' },
  { key: 'selfLogged', label: 'Logged themselves' },
  { key: 'coordinatorAssigned', label: 'Coordinator-assigned' },
  { key: 'appAssigned', label: 'Ticket Pulse-assigned' },
  { key: 'workflowAssigned', label: 'Rule, integration or workflow' },
  { key: 'unknown', label: 'Source unavailable' },
  { key: 'rejected', label: 'Rejected assignments' },
  { key: 'leaveDays', label: 'Leave days' },
  { key: 'wfhDays', label: 'WFH days' },
];

// Cell text for a Team-Safe Distribution column (the desktop table renders
// one cell per TEAM_TABLE_COLUMNS entry, so header and cell cannot drift).
function aiShareText(row) {
  return row.aiSharePct === null || row.aiSharePct === undefined ? '—' : `${row.aiSharePct}%`;
}
function teamCell(row, key) {
  switch (key) {
  case 'pendingNow': return row.pendingNow || 0;
  case 'parkedNow': return row.parkedNow || 0;
  case 'wfhDays': return row.wfhDays || 0;
  case 'closeRatePct': return `${row.closeRatePct}%`;
  case 'avgResolutionHours': return row.avgResolutionHours === null ? '—' : `${row.avgResolutionHours}h`;
  case 'csatAverage': return row.csatAverage === null ? '—' : `${row.csatAverage} (${row.csatCount})`;
  case 'assignedPerAvailableDay': return row.assignedPerAvailableDay ?? '—';
  case 'aiSharePct':
    return (
      <span title={row.aiPickable ? `${row.appAssigned} of ${row.aiPickable} tickets that needed an owner picked` : ''}>
        {aiShareText(row)}
      </span>
    );
  case 'leaveDays':
    return (
      <span title={row.leaveTypes?.map((leave) => `${leave.name}: ${leave.days}`).join('\n') || ''}>
        {row.leaveDays}
      </span>
    );
  default: return row[key] ?? 0;
  }
}

// Team-Safe Distribution columns: [sortKey, header label, metricsGlossary key].
// The glossary key drives the header's ⓘ hint (QA 08-17 #5).
const TEAM_TABLE_COLUMNS = [
  ['name', 'Technician', null],
  ['assigned', 'Assigned', 'agentAssigned'],
  ['openNow', 'Open Now', 'agentOpenNow'],
  ['pendingNow', 'Pending Now', 'agentPendingNow'],
  ['parkedNow', 'Parked Now', null],
  ['selfPicked', 'Self', 'agentSelfPicked'],
  ['selfLogged', 'Logged', 'agentSelfLogged'],
  ['coordinatorAssigned', 'Coordinator', 'agentCoordinatorAssigned'],
  ['appAssigned', 'App', 'agentAppAssigned'],
  ['aiSharePct', 'AI share', 'agentAiShare'],
  ['workflowAssigned', 'Workflow', 'agentWorkflowAssigned'],
  ['unknown', 'Unattrib.', 'agentSourceUnavailable'],
  ['closed', 'Closed', 'agentClosed'],
  ['closeRatePct', 'Close %', 'agentCloseRate'],
  ['avgResolutionHours', 'Avg Res.', 'agentAvgResolution'],
  ['csatAverage', 'CSAT', 'agentCsat'],
  ['rejected', 'Rejected', 'agentRejected'],
  ['availableDays', 'Available Days', 'agentAvailableDays'],
  ['assignedPerAvailableDay', 'Assigned / Avail. Day', 'agentAssignedPerAvailableDay'],
  ['leaveDays', 'Leave Days', 'agentLeaveDays'],
  ['wfhDays', 'WFH Days', 'agentWfhDays'],
];

const RESOLUTION_BUCKET_LABELS = {
  under4h: '< 4h',
  h4to8: '4-8h',
  h8to24: '8-24h',
  d1to3: '1-3d',
  over3d: '> 3d',
};

const OPEN_AGING_LABELS = {
  under1d: '< 1d',
  d1to3: '1-3d',
  d3to7: '3-7d',
  over7d: '> 7d',
  under4h: '< 4h',
  h4to8: '4-8h',
  h8to24: '8-24h',
  over24h: '> 24h',
};

const OPS_LABELS = {
  auto_assigned: 'Auto-assigned',
  approved: 'Approved',
  modified: 'Modified',
  pending: 'Pending',
  rejected: 'Rejected',
  failed: 'Failed',
  completed: 'Completed',
  started: 'Started',
  unknown: 'Unknown',
  ai_suggested: 'AI suggested',
  manual: 'Manual',
  rebound: 'Rebound',
  rebound_exhausted: 'Rebound exhausted',
  requester_reopen: 'Reopened by a reply',
};

const INSIGHT_SEVERITY = {
  critical: { label: 'Critical', color: '#dc2626', badge: 'border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200' },
  warning: { label: 'Warning', color: '#f59e0b', badge: 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200' },
  info: { label: 'Info', color: '#2563eb', badge: 'border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200' },
};

function formatNumber(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toLocaleString();
}

function formatPct(value) {
  if (value === null || value === undefined) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value}%`;
}

function formatSharePct(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

function escapeChartText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function categoryFocusFromPoint(point) {
  if (!point?.custom?.key) return null;
  return {
    ...point.custom,
    name: point.name || point.custom.name,
  };
}

function findTopCategoryPoint(point) {
  const series = point?.series;
  if (!series || series.rootNode) return null;

  if (point.node?.children?.length > 0 && !point.parent) return point;

  const parentId = point.parent || point.node?.parent;
  const parentPoint = series.points?.find((candidate) => candidate.id === parentId);
  return parentPoint?.node?.children?.length > 0 ? parentPoint : null;
}

function resetTreemapCategoryHover(chart) {
  const hover = chart?.customCategoryHover;
  const point = hover?.point;
  if (!point?.graphic || point.graphic.destroyed) {
    if (chart) chart.customCategoryHover = null;
    return;
  }

  point.graphic.animate(
    {
      stroke: hover.borderColor,
      'stroke-width': hover.borderWidth,
    },
    { duration: 220, easing: 'easeInOutSine' },
  );
  chart.customCategoryHover = null;
}

function applyTreemapCategoryHover(point, enabled) {
  if (!enabled) return;

  const target = findTopCategoryPoint(point);
  const chart = target?.series?.chart;
  if (!target?.graphic || !chart || chart.destroyed) return;
  if (chart.customCategoryHover?.point === target) return;

  resetTreemapCategoryHover(chart);

  chart.customCategoryHover = {
    point: target,
    borderColor: target.options?.borderColor || chartPalette().treemap.parentBorder,
    borderWidth: target.options?.borderWidth ?? 3,
  };
  target.graphic.animate(
    {
      stroke: chartPalette().blue,
      'stroke-width': 5,
    },
    { duration: 220, easing: 'easeInOutSine' },
  );
}

function formatHours(value) {
  if (value === null || value === undefined) return '—';
  return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })}h`;
}

function parseCsvParam(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function validOptionValue(value, options, fallback) {
  return options.some((option) => (option.value ?? option.id) === value) ? value : fallback;
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mediaQuery = window.matchMedia(query);
    setMatches(mediaQuery.matches);
    const handleChange = (event) => setMatches(event.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [query]);

  return matches;
}

function useBrowserZoomCompensation(enabled = true) {
  const getZoomSignals = useCallback(() => {
    if (typeof window === 'undefined') return { dpr: 1, viewportRatio: 1 };
    const dpr = window.devicePixelRatio || 1;
    const viewportRatio = window.outerWidth && window.innerWidth
      ? window.outerWidth / window.innerWidth
      : 1;
    return { dpr, viewportRatio };
  }, []);
  const baselineRef = useRef(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setScale(1);
      return undefined;
    }

    if (!baselineRef.current) baselineRef.current = getZoomSignals();

    const updateScale = () => {
      const current = getZoomSignals();
      const baseline = baselineRef.current || current;
      const dprScale = current.dpr > 0 ? baseline.dpr / current.dpr : 1;
      const viewportScale = current.viewportRatio > 0 ? baseline.viewportRatio / current.viewportRatio : 1;
      const nextScale = Math.max(1, Math.min(1.75, Math.max(dprScale, viewportScale)));
      setScale((previous) => (Math.abs(previous - nextScale) > 0.03 ? nextScale : previous));
    };

    updateScale();
    window.addEventListener('resize', updateScale);
    window.visualViewport?.addEventListener('resize', updateScale);
    return () => {
      window.removeEventListener('resize', updateScale);
      window.visualViewport?.removeEventListener('resize', updateScale);
    };
  }, [enabled, getZoomSignals]);

  return scale;
}

function labelFromKey(value, labelMap = {}) {
  if (value === null || value === undefined || value === '') return 'Unknown';
  const raw = String(value);
  if (labelMap[raw]) return labelMap[raw];
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function chartBase(type = 'column') {
  const reducedMotion = motionReduced(); // app preference (On by default), not the raw OS flag
  return {
    chart: { type, backgroundColor: 'transparent', spacing: [8, 8, 8, 8], animation: !reducedMotion },
    title: { text: null },
    credits: { enabled: false },
    accessibility: { enabled: true },
    plotOptions: {
      series: {
        animation: !reducedMotion,
      },
    },
  };
}

// Team Balance → "Assignment Source by Agent" stacked bars. Exported so the
// series contract (6 buckets, muted actor-less pair last) is unit-testable.
export const ASSIGNMENT_SOURCE_SERIES = [
  { key: 'selfPicked', name: 'Self-picked' },
  { key: 'selfLogged', name: 'Logged themselves' },
  { key: 'coordinatorAssigned', name: 'Coordinator' },
  { key: 'appAssigned', name: 'Ticket Pulse' },
  { key: 'workflowAssigned', name: 'Assigned at creation / workflow' },
  { key: 'unknown', name: 'Source unavailable' },
];

export function buildAssignmentSourceSeries(teamRows = [], colors = ASSIGNMENT_SOURCE_COLORS) {
  return ASSIGNMENT_SOURCE_SERIES.map(({ key, name }) => ({
    name,
    color: colors[key] || ASSIGNMENT_SOURCE_COLORS[key],
    data: teamRows.map((row) => ({ y: row[key] || 0, technicianId: row.technicianId })),
  }));
}

/**
 * Shared-tooltip HTML for the source chart: header, one line per series,
 * total, plus a footnote whenever the "Source unavailable" point is > 0 so
 * the grey band is explained where the question gets asked (QA 08-25 #2).
 */
export function assignmentSourceTooltipHtml(points = [], key = '') {
  const escape = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const lines = points.map((pt) => `<span style="color:${pt.color || pt.series?.color}">●</span> ${escape(pt.series?.name)}: <b>${pt.y}</b><br/>`);
  const total = points.reduce((sum, pt) => sum + (Number(pt.y) || 0), 0);
  const unknown = points.find((pt) => pt.series?.name === 'Source unavailable');
  const workflow = points.find((pt) => pt.series?.name === 'Assigned at creation / workflow');
  const notes = [];
  if (workflow && workflow.y > 0) notes.push('Assigned at creation / workflow: FreshService set the owner on creation — no person assigned it.');
  if (unknown && unknown.y > 0) notes.push('Source unavailable: activity history not synced yet (or failed) — assigner unknown. Not a technician metric.');
  return [
    `<span style="font-size:12px;font-weight:700">${escape(key)}</span><br/>`,
    ...lines,
    `<span style="color:hsl(var(--muted-foreground))">Total: <b>${total}</b> tickets</span>`,
    ...notes.map((note) => `<br/><span style="display:inline-block;max-width:260px;white-space:normal;color:hsl(var(--muted-foreground));font-size:10px;line-height:1.3">${note}</span>`),
  ].join('');
}

export function StatCard({ title, value, subtitle, icon: Icon = Info, tone = 'blue', delta, info, metric }) {
  const toneClass = {
    blue: 'border-blue-100 dark:border-blue-500/20 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200',
    green: 'border-emerald-100 dark:border-emerald-500/20 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200',
    amber: 'border-amber-100 dark:border-amber-500/20 bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200',
    red: 'border-red-100 dark:border-red-500/20 bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200',
    slate: 'border-border/60 bg-muted/50 text-foreground/85',
    purple: 'border-purple-100 dark:border-purple-500/20 bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-200',
  }[tone] || 'border-blue-100 dark:border-blue-500/20 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200';

  return (
    <div className="rounded-lg border border-border bg-card p-3 shadow-sm sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-normal text-muted-foreground">
            <span className="truncate">{title}</span>
          </p>
          <p className="mt-1 text-xl font-bold text-foreground sm:text-2xl">{value}</p>
          {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        <div className="flex shrink-0 items-start gap-1.5">
          {(info || metric) && <MetricHint metric={metric} title={title} info={info} />}
          <div className={`rounded-lg border p-2 ${toneClass}`}>
            <Icon className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>
      </div>
      {delta !== undefined && delta !== null && (
        <p className={`mt-3 text-xs font-semibold ${delta > 0 ? 'text-amber-700 dark:text-amber-200' : delta < 0 ? 'text-emerald-700 dark:text-emerald-200' : 'text-muted-foreground'}`}>
          {formatPct(delta)} vs previous period
        </p>
      )}
    </div>
  );
}

function Panel({ title, subtitle, children, actions }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-border bg-card p-3 shadow-sm sm:p-4">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function buildAssignmentMixRows(mix = {}, colors = ASSIGNMENT_SOURCE_COLORS) {
  const orderedKeys = ['appAssigned', 'coordinatorAssigned', 'selfPicked', 'workflowAssigned', 'unknown'];
  const total = orderedKeys.reduce((sum, key) => sum + (mix[key] || 0), 0);
  return orderedKeys
    .map((key) => {
      const config = ASSIGNMENT_MIX_LABELS[key];
      const value = mix[key] || 0;
      return {
        key,
        ...config,
        color: colors[key] || config.color,
        value,
        pct: total ? Number(((value / total) * 100).toFixed(1)) : 0,
      };
    })
    .filter((row) => row.value > 0);
}

function categoryAgentKey(agent) {
  if (!agent) return 'all';
  return agent.technicianId ? String(agent.technicianId) : 'unassigned';
}

function firstName(name) {
  return String(name || 'Agent').trim().split(/\s+/)[0] || 'Agent';
}

function initials(name) {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?';
}

const AGENT_AVATAR_SIZES = {
  sm: 'h-6 w-6 text-[9px]',
  md: 'h-8 w-8 text-[10px]',
};

// Photo over initials: the initials show while the photo loads, when there is
// none, and if it fails (the image hides itself). Decorative — the name is
// always printed beside it.
export function AgentAvatar({ name, photoUrl, size = 'md' }) {
  return (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-bold text-muted-foreground ring-1 ring-border ${AGENT_AVATAR_SIZES[size] || AGENT_AVATAR_SIZES.md}`}
      aria-hidden="true"
      data-testid="agent-avatar"
    >
      {/* Drawn by CSS, so the initials never leak into a copied table row or a
          cell's text (the name sits right beside the avatar). */}
      <span data-initials={initials(name)} className="before:content-[attr(data-initials)]" />
      {photoUrl ? (
        <img
          src={photoUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          onError={(event) => { event.currentTarget.style.display = 'none'; }}
        />
      ) : null}
    </span>
  );
}

function EmptyState({ text = 'No data for this range.' }) {
  return <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{text}</div>;
}

/** The sticky header of the Analytics tables: opaque, above the rows. */
const STICKY_THEAD = 'sticky top-0 z-10 bg-muted shadow-[inset_0_-1px_0_hsl(var(--border))]';

function SimpleTable({ columns, rows, maxHeight = 'max-h-80' }) {
  if (!rows?.length) return <EmptyState />;
  return (
    <>
      <div className={`space-y-2 overflow-auto sm:hidden ${maxHeight}`}>
        {rows.map((row, idx) => (
          <div key={row.id || row.freshserviceTicketId || row.name || idx} className="rounded-lg border border-border bg-card p-3">
            <div className="space-y-2">
              {columns.map((col) => (
                <div key={col.key} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2 text-sm">
                  <span className="text-xs font-semibold uppercase tracking-normal text-muted-foreground">{col.label}</span>
                  <span className="min-w-0 break-words text-foreground/85">
                    {col.render ? col.render(row) : row[col.key]}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className={`hidden overflow-auto rounded-lg border border-border sm:block ${maxHeight}`}>
        <table className="min-w-full divide-y divide-border text-sm">
          {/* QA 10-26 #6: an opaque header above the rows — a translucent one
              let the rows show through it when the table scrolls. The inset
              shadow keeps the rule under the header (borders do not stick). */}
          <thead className={STICKY_THEAD}>
            <tr>
              {columns.map((col) => (
                <th key={col.key} className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-normal text-muted-foreground">
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60 bg-card">
            {rows.map((row, idx) => (
              <tr key={row.id || row.freshserviceTicketId || row.name || idx} className="hover:bg-muted/50">
                {columns.map((col) => (
                  <td key={col.key} className="px-3 py-2 text-foreground/85">
                    {col.render ? col.render(row) : row[col.key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function normalizeInsightDrilldown(insight) {
  const drilldown = insight?.drilldown;
  if (Array.isArray(drilldown)) return drilldown;
  if (drilldown && typeof drilldown === 'object') {
    return Object.entries(drilldown).map(([key, count]) => ({
      key,
      name: labelFromKey(key, { ...RESOLUTION_BUCKET_LABELS, ...OPEN_AGING_LABELS }),
      count,
    }));
  }
  return [];
}

function insightDrilldownColumns(insight) {
  switch (insight?.id) {
  case 'backlog-growth':
    return [
      { key: 'date', label: 'Date' },
      { key: 'created', label: 'Created', render: (row) => formatNumber(row.created || 0) },
      { key: 'resolved', label: 'Closed / Resolved', render: (row) => formatNumber(row.resolved || 0) },
      { key: 'net', label: 'Net Growth', render: (row) => `+${formatNumber(row.net || 0)}` },
    ];
  case 'load-imbalance':
    return [
      { key: 'name', label: 'Technician' },
      { key: 'assigned', label: 'Assigned', render: (row) => formatNumber(row.assigned || 0) },
      { key: 'openNow', label: 'Open Now', render: (row) => formatNumber(row.openNow || 0) },
      { key: 'pendingNow', label: 'Pending Now', render: (row) => formatNumber(row.pendingNow || 0) },
      { key: 'parkedNow', label: 'Parked Now', render: (row) => formatNumber(row.parkedNow || 0) },
      { key: 'closed', label: 'Closed', render: (row) => formatNumber(row.closed || 0) },
      { key: 'rejected', label: 'Rejected', render: (row) => formatNumber(row.rejected || 0) },
      { key: 'availableDays', label: 'Available', render: (row) => formatNumber(row.availableDays || 0) },
      { key: 'assignedPerAvailableDay', label: 'Per Avail. Day', render: (row) => row.assignedPerAvailableDay ?? '—' },
      { key: 'leaveDays', label: 'Leave', render: (row) => formatNumber(row.leaveDays || 0) },
      { key: 'wfhDays', label: 'WFH', render: (row) => formatNumber(row.wfhDays || 0) },
    ];
  case 'stale-open-tickets':
    return [
      { key: 'name', label: 'Age Bucket' },
      { key: 'count', label: 'Open Tickets', render: (row) => formatNumber(row.count || 0) },
    ];
  case 'sync-degradation':
    return [
      { key: 'startedAt', label: 'Started', render: (row) => formatDateTime(row.startedAt) },
      { key: 'syncType', label: 'Sync Type', render: (row) => labelFromKey(row.syncType) },
      { key: 'status', label: 'Status', render: (row) => labelFromKey(row.status) },
      { key: 'recordsProcessed', label: 'Records', render: (row) => formatNumber(row.recordsProcessed || 0) },
      { key: 'errorMessage', label: 'Error', render: (row) => row.errorMessage || '—' },
    ];
  case 'csat-warning':
    return [
      { key: 'freshserviceTicketId', label: 'Ticket' },
      {
        key: 'csatScore',
        label: 'Score',
        render: (row) => row.csatScore === null || row.csatScore === undefined ? '—' : `${row.csatScore}/${row.csatTotalScore || 4}`,
      },
      { key: 'csatRatingText', label: 'Rating', render: (row) => row.csatRatingText || '—' },
      { key: 'subject', label: 'Subject' },
      { key: 'assignedTechName', label: 'Tech', render: (row) => row.assignedTechName || 'Unassigned' },
    ];
  case 'category-concentration':
  case 'category-slow-resolution':
  case 'category-review-needed':
  case 'category-unmapped-drift':
  case 'category-automation-mismatch':
    return [
      { key: 'name', label: 'Category' },
      { key: 'created', label: 'Created', render: (row) => formatNumber(row.created ?? row.count ?? 0) },
      { key: 'open', label: 'Open', render: (row) => formatNumber(row.open || 0) },
      { key: 'p90ResolutionHours', label: 'P90 Res.', render: (row) => row.p90ResolutionHours === null || row.p90ResolutionHours === undefined ? '—' : `${row.p90ResolutionHours}h` },
      { key: 'automationFailureRatePct', label: 'Auto Fail', render: (row) => row.automationFailureRatePct === undefined ? '—' : `${row.automationFailureRatePct}%` },
      { key: 'reviewNeeded', label: 'Review', render: (row) => formatNumber(row.reviewNeeded || 0) },
    ];
  case 'category-rising':
    return [
      { key: 'freshserviceTicketId', label: 'Ticket' },
      { key: 'subject', label: 'Subject' },
      { key: 'status', label: 'Status', render: (row) => row.status || '—' },
      { key: 'assignedTechName', label: 'Owner', render: (row) => row.assignedTechName || 'Unassigned' },
    ];
  case 'demand-spike':
  case 'overdue-risk':
  default:
    return [
      { key: 'freshserviceTicketId', label: 'Ticket', render: (row) => row.freshserviceTicketId || row.id || '—' },
      { key: 'subject', label: 'Subject', render: (row) => row.subject || row.title || row.name || '—' },
      { key: 'status', label: 'Status', render: (row) => row.status || '—' },
      { key: 'assignedTechName', label: 'Owner', render: (row) => row.assignedTechName || row.requesterName || row.technicianName || row.name || '—' },
    ];
  }
}

/** Intake method (QA 09-18 #2): buckets + what agents pick as the source when they log by hand. */
function IntakeBreakdown({ intake }) {
  if (!intake?.rows?.length) return <EmptyState />;
  const coverage = intake.coverage?.total ? Math.round((intake.coverage.withCreationActivity / intake.coverage.total) * 100) : 0;
  return (
    <div className="space-y-3" data-testid="intake-breakdown">
      <CategoricalBars data={intake.rows} height={Math.max(150, 40 + intake.rows.length * 34)} />
      {intake.agentSourcePicks?.length > 0 && (
        <p className="text-xs text-muted-foreground">
          When agents log a ticket themselves they set the source to{' '}
          {intake.agentSourcePicks.map((r, i) => (
            <span key={r.name}>{i > 0 ? ', ' : ''}<span className="font-medium text-foreground/85">{r.name}</span> ({formatNumber(r.count)})</span>
          ))}.
        </p>
      )}
      <p className="text-[11px] text-muted-foreground/75">
        Read from FreshService’s creation activity (who created the ticket) for {coverage}% of these tickets; the rest use the mail headers FreshService fills only for e-mail it received. Ticket Pulse–born tickets carry their own lane.
      </p>
    </div>
  );
}

function CategoricalBars({ data, nameKey = 'name', valueKey = 'count', height = 260 }) {
  const palette = useChartPalette();
  if (!data?.length) return <EmptyState />;
  const options = {
    ...chartBase('bar'),
    colors: [palette.blue],
    xAxis: {
      categories: data.map((row) => row[nameKey]),
      labels: { style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: null },
      gridLineDashStyle: 'Dash',
    },
    legend: { enabled: false },
    tooltip: { pointFormat: '<b>{point.y}</b>' },
    plotOptions: {
      ...chartBase('bar').plotOptions,
      bar: { borderRadius: 5 },
    },
    series: [{ name: 'Count', data: data.map((row) => row[valueKey] || 0) }],
  };
  return (
    <HighchartsBlock options={options} height={`${height}px`} />
  );
}

function HotspotRankedBars({ data, totalLabel = 'tickets', compact = false }) {
  if (!data?.length) return <EmptyState />;
  const max = Math.max(...data.map((row) => row.count || 0), 1);
  const total = data.reduce((sum, row) => sum + (row.count || 0), 0);

  return (
    <div className={`${compact ? 'max-h-[18rem] overflow-y-auto pr-1' : ''} space-y-1`}>
      {data.map((row, index) => {
        const count = row.count || 0;
        const pct = total ? Number(((count / total) * 100).toFixed(1)) : 0;
        const width = Math.max(5, (count / max) * 100);
        const rowHint = `${row.name}: ${formatNumber(count)} ${totalLabel} — ${pct}% of the ${formatNumber(total)} listed`;
        return (
          <div
            key={`${row.name}-${index}`}
            className="rounded-md border border-border bg-card px-2 py-1.5"
            title={rowHint}
            aria-label={rowHint}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded bg-muted px-1 text-[9px] font-bold leading-none text-muted-foreground">
                  {index + 1}
                </span>
                <p className="min-w-0 truncate text-[11px] font-semibold leading-3 text-foreground" title={row.name}>
                  {row.name}
                </p>
                {row.source === 'legacyFallback' && (
                  <span className="shrink-0 rounded bg-amber-50 dark:bg-amber-500/15 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-200">
                    Legacy
                  </span>
                )}
                {row.reviewNeededCount > 0 && (
                  <span className="shrink-0 rounded bg-orange-50 dark:bg-orange-500/15 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-orange-700 dark:text-orange-200">
                    Review
                  </span>
                )}
                {row.source === 'unmapped' && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-muted-foreground">
                    Unmapped
                  </span>
                )}
              </div>
              <div className="flex flex-none items-baseline gap-1.5">
                <span className="text-[11px] font-bold leading-none text-foreground">{formatNumber(count)}</span>
                <span className="text-[9px] font-semibold leading-none text-muted-foreground">{pct}%</span>
              </div>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-600 to-emerald-500"
                style={{ width: `${width}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Exported for tests: Analytics.teamBalance.test.jsx pins the chart-type-key
// remount defence against cross-surface chart.update() reuse.
export function HighchartsBlock({ options, height = '24rem', stabilizeLayout = false }) {
  const chartRef = useRef(null);
  const containerProps = useMemo(() => ({ style: { height: '100%', width: '100%' } }), []);
  // Dark mode (DM8): the theme is applied via Highcharts.setOptions, which
  // only reaches charts created afterwards — so the chart is keyed on the
  // theme counter and remounts (fresh options merge) on every toggle.
  const themeKey = useHighchartsTheme(Highcharts);

  useLayoutEffect(() => {
    if (!stabilizeLayout || typeof window === 'undefined') return undefined;

    const chart = chartRef.current?.chart;
    if (!chart) return undefined;

    let disposed = false;
    const frameIds = [];
    const timerIds = [];

    const settleChartLayout = () => {
      if (disposed || chart.destroyed) return;
      chart.reflow();
      chart.redraw(false);
    };

    const scheduleFrame = () => {
      if (disposed) return;
      const frameId = window.requestAnimationFrame(settleChartLayout);
      frameIds.push(frameId);
    };

    const scheduleTimer = (delay) => {
      const timerId = window.setTimeout(scheduleFrame, delay);
      timerIds.push(timerId);
    };

    scheduleFrame();
    scheduleTimer(90);
    scheduleTimer(240);

    if (document.fonts?.ready) {
      document.fonts.ready.then(scheduleFrame).catch(() => {});
    }

    return () => {
      disposed = true;
      frameIds.forEach((frameId) => window.cancelAnimationFrame(frameId));
      timerIds.forEach((timerId) => window.clearTimeout(timerId));
    };
    // Intentionally NOT keyed on `options`: this settles layout on mount / resize
    // / font-load, but must NOT re-fire on every options change (drill, lens),
    // or its redraw(false) snaps the treemap and kills the morph animation.
  }, [height, stabilizeLayout, themeKey]);

  return (
    <div className="min-w-0" style={{ height }}>
      {/* Keyed by chart type: if React ever reuses this block across surfaces,
          a type change (e.g. treemap → bar) destroys and recreates the chart
          instead of morphing the old instance via chart.update() — Chart.update
          cannot remove collections (colorAxis!) the new options simply omit.
          Deliberately NOT `immutable`: that recreates on EVERY options change,
          which would kill the treemap drill/lens morph animation and void the
          stabilizeLayout settle timers above. */}
      <HighchartsReact
        key={`${options?.chart?.type || 'chart'}-${themeKey}`}
        ref={chartRef}
        highcharts={Highcharts}
        options={options}
        containerProps={containerProps}
      />
    </div>
  );
}

/**
 * Per-agent Capacity sheet rows for the workbook export. Exported so the
 * builder can be unit-tested; keeps the server's alphabetical technician
 * order (team-safe: no ranked re-sort). CSAT ships with its response count.
 */
export function buildCapacityExportRows(team) {
  const technicians = team?.technicians || [];
  if (!technicians.length) return [];
  const totalAssigned = technicians.reduce((sum, row) => sum + (row.assigned || 0), 0);
  const rangeBusinessDays = team?.summary?.rangeBusinessDays ?? null;
  return technicians.map((row) => ({
    technician: row.name,
    assigned: row.assigned || 0,
    shareOfTeamPct: totalAssigned ? Number((((row.assigned || 0) / totalAssigned) * 100).toFixed(1)) : 0,
    closed: row.closed || 0,
    closeRatePct: row.closeRatePct ?? null,
    availableDays: row.availableDays ?? null,
    rangeBusinessDays,
    assignedPerAvailableDay: row.assignedPerAvailableDay ?? null,
    leaveDays: row.leaveDays ?? 0,
    wfhDays: row.wfhDays ?? 0,
    csatAverage: row.csatAverage ?? null,
    csatResponses: row.csatCount ?? 0,
  }));
}

// xlsx (~430 KB) loads only when Export is clicked (perf plan Phase 2C).
async function exportAnalyticsWorkbook(payload, activeTab) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const addSheet = (name, rows) => {
    if (!rows?.length) return;
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name.slice(0, 31));
  };

  addSheet('Overview Cards', Object.entries(payload.overview?.cards || {}).map(([key, value]) => ({
    metric: key,
    value: JSON.stringify(value),
  })));
  addSheet('Demand Trend', payload.demand?.trend || []);
  addSheet('Category Summary', payload.categories?.rows || []);
  addSheet('Category Trend', payload.categories?.trend || []);
  addSheet('Category Flow', payload.categories?.assignmentFlow || []);
  addSheet('Category Pressure', payload.categories?.pressure || []);
  addSheet('Team Balance', payload.team?.technicians || []);
  addSheet('Team Timeline', payload.team?.timeline || []);
  addSheet('Capacity', buildCapacityExportRows(payload.team));
  addSheet('CSAT Trend', payload.quality?.csat?.trend || []);
  addSheet('CSAT Responses', payload.quality?.csat?.recentResponses || []);
  addSheet('Low CSAT', payload.quality?.csat?.lowScoreTickets || []);
  addSheet('Insights', payload.insights?.insights || []);
  addSheet('Pipeline Steps', payload.ops?.steps || []);

  XLSX.writeFile(wb, `ticket-pulse-analytics-${activeTab}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export default function Analytics({ view = 'standard' }) {
  const location = useLocation();
  // Dark mode (DM8): theme-resolved series palette; every chart-options memo
  // that names a colour depends on it so a toggle rebuilds the options.
  const palette = useChartPalette();
  const initialParams = new URLSearchParams(location.search);
  const isCategoryMapPage = view === 'category-map';
  const { currentWorkspace } = useWorkspace();
  // Photos for Team Balance, Capacity and the Agent Lens come from the shared,
  // cached photo map (perf Phase 2C) — the analytics rows carry ids only.
  const technicianPhotos = useTechnicianPhotos(currentWorkspace?.id);
  const photoOf = (technicianId) => (technicianId ? technicianPhotos.get(Number(technicianId)) || null : null);
  const isMobile = useMediaQuery('(max-width: 767px)');
  const categoryMapZoomScale = useBrowserZoomCompensation(isCategoryMapPage);
  const [activeTab, setActiveTab] = useState(() => {
    if (isCategoryMapPage) return 'categories';
    return validOptionValue(initialParams.get('tab'), TABS, 'overview');
  });
  const [range, setRange] = useState(() => validOptionValue(initialParams.get('range'), RANGE_OPTIONS, '30d'));
  const [groupBy, setGroupBy] = useState(() => validOptionValue(initialParams.get('groupBy'), GROUP_OPTIONS, 'day'));
  const [excludeNoise, setExcludeNoise] = useState(() => (
    initialParams.has('excludeNoise') ? initialParams.get('excludeNoise') === 'true' : getGlobalExcludeNoise()
  ));
  const [customStart, setCustomStart] = useState(() => initialParams.get('start') || '');
  const [customEnd, setCustomEnd] = useState(() => initialParams.get('end') || '');
  const [teamSearch, setTeamSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState('all');
  // Team-safe default: alphabetical, never a ranked most-to-least leaderboard
  // (see buildCapacityExportRows note — the alphabetical rule is binding).
  // The table headers still let a coordinator re-sort deliberately.
  const [teamSort, setTeamSort] = useState({ key: 'name', direction: 'asc' });
  const [selectedTeamIds, setSelectedTeamIds] = useState([]);
  const [teamTimelineMetric, setTeamTimelineMetric] = useState('assigned');
  const [showTeamPicker, setShowTeamPicker] = useState(false);
  const [showAgentDetails, setShowAgentDetails] = useState(false);
  // Capacity tab's per-agent coaching context — hidden by default (team-safe),
  // mirroring Team Balance's "Focused Agent Detail" pattern but independently
  // toggled so opening one tab's detail never opens the other's.
  const [showCapacityCoaching, setShowCapacityCoaching] = useState(false);
  const [selectedInsightId, setSelectedInsightId] = useState(null);
  const [selectedCategoryKey, setSelectedCategoryKey] = useState(() => initialParams.get('focus') || null);
  const [hoveredCategory, setHoveredCategory] = useState(null);
  const [mapEffectsEnabled, setMapEffectsEnabled] = useState(true);
  const [selectedCategoryAgentId, setSelectedCategoryAgentId] = useState(() => initialParams.get('agent') || 'all');
  const [agentLensQuery, setAgentLensQuery] = useState('');
  const [categoryAgentLensMode, setCategoryAgentLensMode] = useState(() => (
    initialParams.get('lens') === 'portfolio' ? 'portfolio' : 'teamShare'
  ));
  const [categoryMapTemporalMode, setCategoryMapTemporalMode] = useState('range');
  const [categoryMapFrameIndex, setCategoryMapFrameIndex] = useState(null);
  const [categoryMapPlaying, setCategoryMapPlaying] = useState(false);
  const [categoryMapColorMode, setCategoryMapColorMode] = useState('pressure');
  const [categoryMetadata, setCategoryMetadata] = useState(null);
  const [selectedLegacyCategories, setSelectedLegacyCategories] = useState(() => parseCsvParam(initialParams.get('legacyCategories')));
  const [selectedCanonicalCategories, setSelectedCanonicalCategories] = useState(() => ({
    categoryIds: parseCsvParam(initialParams.get('categoryIds')),
    subcategoryIds: parseCsvParam(initialParams.get('subcategoryIds')),
  }));
  const [selectedReportId, setSelectedReportId] = useState(() => initialParams.get('report') || null);
  const [payload, setPayload] = useState({});

  // Keep the URL in lockstep with the current tab + selections so F5 and
  // shared links land exactly here (feedback 07-14). replaceState avoids
  // history spam and router remounts; init above already reads every key.
  useEffect(() => {
    if (isCategoryMapPage) return; // the map page manages its own deep links
    const p = new URLSearchParams(window.location.search);
    const put = (k, v, def = null) => {
      if (v === undefined || v === null || v === '' || v === def) p.delete(k);
      else p.set(k, String(v));
    };
    put('tab', activeTab, 'overview');
    put('range', range, '30d');
    put('groupBy', groupBy, 'day');
    p.set('excludeNoise', excludeNoise ? 'true' : 'false');
    put('start', range === 'custom' ? customStart : '', '');
    put('end', range === 'custom' ? customEnd : '', '');
    put('legacyCategories', selectedLegacyCategories.join(','), '');
    put('categoryIds', selectedCanonicalCategories.categoryIds.join(','), '');
    put('subcategoryIds', selectedCanonicalCategories.subcategoryIds.join(','), '');
    put('report', activeTab === 'reports' ? selectedReportId : '', '');
    const qs = p.toString();
    window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  }, [isCategoryMapPage, activeTab, range, groupBy, excludeNoise, customStart, customEnd,
    selectedLegacyCategories, selectedCanonicalCategories, selectedReportId]);
  const [loading, setLoading] = useState(true);
  // Failures are scoped to one dataset under one set of filters
  // (`${workspace}|${dataset}|${paramsKey}` → message), so a banner never
  // shows on a tab whose own data loaded, and Retry refetches the right tab.
  const [failures, setFailures] = useState({});
  const [exporting, setExporting] = useState(false);

  const params = useMemo(() => {
    const p = {
      range,
      groupBy,
      compare: 'none',
      excludeNoise: excludeNoise ? 'true' : 'false',
      timezone: currentWorkspace?.defaultTimezone || 'America/Vancouver',
    };
    if (range === 'custom' && customStart && customEnd) {
      p.start = customStart;
      p.end = customEnd;
    }
    const categoryMode = categoryMetadata?.categoryMode || (Number(currentWorkspace?.id) === 1 || currentWorkspace?.slug === 'it' ? 'canonical' : 'legacy');
    if (categoryMode === 'canonical') {
      if (selectedCanonicalCategories.categoryIds?.length) p.categoryIds = selectedCanonicalCategories.categoryIds.join(',');
      if (selectedCanonicalCategories.subcategoryIds?.length) p.subcategoryIds = selectedCanonicalCategories.subcategoryIds.join(',');
    } else if (selectedLegacyCategories.length) {
      p.legacyCategories = selectedLegacyCategories.join(',');
    }
    return p;
  }, [categoryMetadata?.categoryMode, currentWorkspace?.defaultTimezone, currentWorkspace?.id, currentWorkspace?.slug, customEnd, customStart, excludeNoise, groupBy, range, selectedCanonicalCategories.categoryIds, selectedCanonicalCategories.subcategoryIds, selectedLegacyCategories]);

  // A workspace switch must not show the previous workspace's numbers while
  // the new ones stream in; range/filter flips keep stale data visible under
  // the refresh indicator instead (better perceived speed, same workspace).
  // Declared BEFORE the fetch effect so, on a switch, the clear runs first and
  // the fetch can then paint the new workspace's cached datasets.
  useEffect(() => {
    setPayload({});
    setFailures({});
  }, [currentWorkspace?.id]);

  // Fetch only what the open tab shows (Dec 2026 perf work). Each tab's
  // dataset is fetched when the tab opens and kept per tab + filters in a
  // page cache, so flipping back is instant; leaving the page, switching tab
  // or changing a filter aborts the requests in flight (the server stops
  // computing them too). There is no background warm-up of other ranges any
  // more: it ran a 12-month compute on every visit and kept the database busy
  // after people had left the page.
  // Page cache: `${workspace}|${dataset}|${paramsKey}` → { data, at }, LRU,
  // at most PAGE_CACHE_MAX_ENTRIES (each entry is a whole tab payload).
  const pageCacheRef = useRef(new Map());
  const forceNextFetchRef = useRef(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const paramsKey = useMemo(() => JSON.stringify(params), [params]);
  // Effects key on paramsKey (a string) and read the object through a ref,
  // so a new params object with the same values never restarts a request.
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const activeDatasets = useMemo(() => TAB_DATASETS[activeTab] || [], [activeTab]);
  // Team Balance and Capacity share 'team': switching between them keeps the
  // same key, so the effect does not re-run and nothing is aborted.
  const activeDatasetsKey = activeDatasets.join('|');
  const workspaceKey = currentWorkspace?.id ?? 'none';
  const cacheKeyOf = useCallback((dataset) => `${workspaceKey}|${dataset}|${paramsKey}`, [workspaceKey, paramsKey]);
  const fetchAnalytics = useCallback(() => {
    forceNextFetchRef.current = true;
    setRefreshNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const currentParams = paramsRef.current;
    if (currentParams.range === 'custom' && (!currentParams.start || !currentParams.end)) return undefined;
    const force = forceNextFetchRef.current;
    forceNextFetchRef.current = false;
    const datasets = activeDatasetsKey ? activeDatasetsKey.split('|') : [];
    const now = Date.now();
    const toFetch = [];
    const fromCache = {};
    for (const dataset of datasets) {
      const hit = pageCacheGet(pageCacheRef.current, cacheKeyOf(dataset));
      if (hit) fromCache[dataset] = hit.data;
      if (force || !hit || now - hit.at > PAGE_CACHE_FRESH_MS) toFetch.push(dataset);
    }
    if (Object.keys(fromCache).length) setPayload((prev) => ({ ...prev, ...fromCache }));
    if (!toFetch.length) {
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    Promise.allSettled(toFetch.map(async (dataset) => {
      const key = cacheKeyOf(dataset);
      try {
        const res = await DATASET_REQUESTS[dataset](currentParams, { signal: controller.signal });
        pageCacheSet(pageCacheRef.current, key, res.data);
        if (controller.signal.aborted) return;
        setPayload((prev) => ({ ...prev, [dataset]: res.data }));
        setFailures((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        setFailures((prev) => ({ ...prev, [key]: err?.message || 'This section failed to load.' }));
      }
    })).then(() => {
      if (!controller.signal.aborted) setLoading(false); // else: tab/filter changed or page left
    });
    return () => controller.abort();
  }, [activeDatasetsKey, cacheKeyOf, refreshNonce]);

  // Export (all seven datasets, as before) for the CURRENT filters only: what
  // the page cache holds for this paramsKey is reused, the rest is fetched
  // now. A filter change or leaving the page cancels a pending export.
  const exportControllerRef = useRef(null);
  useEffect(() => () => exportControllerRef.current?.abort(), [cacheKeyOf]);
  const handleExport = useCallback(async () => {
    if (exportControllerRef.current) return;
    const controller = new AbortController();
    exportControllerRef.current = controller;
    const exportParams = paramsRef.current;
    const keyOf = cacheKeyOf;
    setExporting(true);
    try {
      const data = {};
      const missing = [];
      for (const dataset of EXPORT_DATASETS) {
        const hit = pageCacheGet(pageCacheRef.current, keyOf(dataset));
        if (hit) data[dataset] = hit.data;
        else missing.push(dataset);
      }
      // Stop waiting the moment the export is cancelled.
      const cancelled = new Promise((resolve) => controller.signal.addEventListener('abort', resolve, { once: true }));
      await Promise.race([cancelled, Promise.allSettled(missing.map(async (dataset) => {
        const res = await DATASET_REQUESTS[dataset](exportParams, { signal: controller.signal });
        pageCacheSet(pageCacheRef.current, keyOf(dataset), res.data);
        data[dataset] = res.data;
      }))]);
      if (controller.signal.aborted) return;
      await exportAnalyticsWorkbook(data, activeTab);
    } finally {
      if (exportControllerRef.current === controller) exportControllerRef.current = null;
      setExporting(false);
    }
  }, [activeTab, cacheKeyOf]);

  useEffect(() => {
    let cancelled = false;
    analyticsAPI.getCategories()
      .then((res) => {
        if (!cancelled) setCategoryMetadata(res?.data || res || null);
      })
      .catch(() => {
        if (!cancelled) setCategoryMetadata(null);
      });
    return () => { cancelled = true; };
  }, [currentWorkspace?.id]);

  useEffect(() => {
    const categoryRows = payload.categories?.rows || [];
    if (!categoryRows.length) {
      setSelectedCategoryKey(null);
      return;
    }
    if (!selectedCategoryKey || !categoryRows.some((row) => row.key === selectedCategoryKey || row.categoryKey === selectedCategoryKey)) {
      setSelectedCategoryKey(categoryRows[0].key);
    }
  }, [payload.categories?.rows, selectedCategoryKey]);

  // Header range + caveats come from whichever dataset the open tab shows.
  const meta = activeDatasets.map((key) => payload[key]?.metadata).find(Boolean)
    || payload.overview?.metadata || payload.demand?.metadata;
  const overview = payload.overview;
  const demand = payload.demand;
  const categories = payload.categories;
  const categoryMode = categories?.metadata?.categoryMode || categoryMetadata?.categoryMode;
  const legacyMode = categoryMode === 'legacy';
  const team = payload.team;
  const quality = payload.quality;
  const ops = payload.ops;
  const insights = payload.insights;

  const categoryMapSearch = useMemo(() => {
    const query = new URLSearchParams();
    query.set('tab', 'categories');
    query.set('range', range);
    query.set('groupBy', groupBy);
    query.set('excludeNoise', excludeNoise ? 'true' : 'false');
    if (range === 'custom') {
      if (customStart) query.set('start', customStart);
      if (customEnd) query.set('end', customEnd);
    }
    if (selectedCanonicalCategories.categoryIds?.length) {
      query.set('categoryIds', selectedCanonicalCategories.categoryIds.join(','));
    }
    if (selectedCanonicalCategories.subcategoryIds?.length) {
      query.set('subcategoryIds', selectedCanonicalCategories.subcategoryIds.join(','));
    }
    if (selectedLegacyCategories.length) query.set('legacyCategories', selectedLegacyCategories.join(','));
    if (selectedCategoryKey) query.set('focus', selectedCategoryKey);
    if (selectedCategoryAgentId !== 'all') {
      query.set('agent', selectedCategoryAgentId);
      query.set('lens', categoryAgentLensMode);
    }
    return query.toString();
  }, [
    categoryAgentLensMode,
    customEnd,
    customStart,
    excludeNoise,
    groupBy,
    range,
    selectedCanonicalCategories.categoryIds,
    selectedCanonicalCategories.subcategoryIds,
    selectedCategoryAgentId,
    selectedCategoryKey,
    selectedLegacyCategories,
  ]);

  const categoryMapRoute = `/analytics/category-map?${categoryMapSearch}`;

  const categoryTimelinePeriods = useMemo(() => (
    Array.from(new Set((categories?.trend || []).map((row) => row.period))).sort((a, b) => a.localeCompare(b))
  ), [categories?.trend]);

  const categoryTimelineStats = useMemo(() => {
    const leafToCategory = new Map((categories?.rows || []).map((row) => [row.key, row.categoryKey]));
    const leafByPeriod = new Map();
    const topByPeriod = new Map();
    const totalByPeriod = new Map();
    let maxLeafCount = 0;
    let maxTopCount = 0;

    for (const row of categories?.trend || []) {
      const period = row.period;
      const count = Number(row.count || 0);
      if (!leafByPeriod.has(period)) leafByPeriod.set(period, new Map());
      if (!topByPeriod.has(period)) topByPeriod.set(period, new Map());
      const periodLeaf = leafByPeriod.get(period);
      const periodTop = topByPeriod.get(period);
      periodLeaf.set(row.key, (periodLeaf.get(row.key) || 0) + count);
      const categoryKey = leafToCategory.get(row.key) || row.key;
      periodTop.set(categoryKey, (periodTop.get(categoryKey) || 0) + count);
      totalByPeriod.set(period, (totalByPeriod.get(period) || 0) + count);
      maxLeafCount = Math.max(maxLeafCount, periodLeaf.get(row.key) || 0);
      maxTopCount = Math.max(maxTopCount, periodTop.get(categoryKey) || 0);
    }

    return { leafByPeriod, topByPeriod, totalByPeriod, maxLeafCount, maxTopCount };
  }, [categories?.rows, categories?.trend]);

  const activeCategoryFrameIndex = categoryTimelinePeriods.length
    ? Math.min(categoryMapFrameIndex ?? categoryTimelinePeriods.length - 1, categoryTimelinePeriods.length - 1)
    : 0;
  const activeCategoryPeriod = categoryTimelinePeriods[activeCategoryFrameIndex] || null;
  const categoryTimelineEnabled = isCategoryMapPage
    && categoryMapTemporalMode === 'period'
    && Boolean(activeCategoryPeriod);

  const getCategoryTimelineCount = useCallback((node) => {
    if (!node || !activeCategoryPeriod) return 0;
    const leafCounts = categoryTimelineStats.leafByPeriod.get(activeCategoryPeriod) || new Map();
    const topCounts = categoryTimelineStats.topByPeriod.get(activeCategoryPeriod) || new Map();
    if (node.nodeType === 'category' || (!node.subcategoryId && node.categoryKey === node.key)) {
      return topCounts.get(node.categoryKey || node.key) || 0;
    }
    if (Array.isArray(node.agentLeafKeys) && node.agentLeafKeys.length) {
      return node.agentLeafKeys.reduce((sum, key) => sum + (leafCounts.get(key) || 0), 0);
    }
    return leafCounts.get(node.key) || 0;
  }, [activeCategoryPeriod, categoryTimelineStats.leafByPeriod, categoryTimelineStats.topByPeriod]);

  useEffect(() => {
    if (!categoryTimelinePeriods.length) {
      setCategoryMapFrameIndex(null);
      setCategoryMapPlaying(false);
      return;
    }
    setCategoryMapFrameIndex((current) => (
      current === null ? categoryTimelinePeriods.length - 1 : Math.min(current, categoryTimelinePeriods.length - 1)
    ));
  }, [categoryTimelinePeriods.length]);

  useEffect(() => {
    if (!isCategoryMapPage || !categoryMapPlaying || categoryTimelinePeriods.length <= 1) return undefined;
    const intervalId = window.setInterval(() => {
      setCategoryMapTemporalMode('period');
      setCategoryMapFrameIndex((current) => {
        const currentIndex = current ?? 0;
        return currentIndex >= categoryTimelinePeriods.length - 1 ? 0 : currentIndex + 1;
      });
    }, 1400);
    return () => window.clearInterval(intervalId);
  }, [categoryMapPlaying, categoryTimelinePeriods.length, isCategoryMapPage]);

  const teamRows = useMemo(() => {
    let rows = [...(team?.technicians || [])];
    const q = teamSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter((row) => row.name?.toLowerCase().includes(q) || row.email?.toLowerCase().includes(q));
    }
    if (selectedTeamIds.length) {
      const selected = new Set(selectedTeamIds);
      rows = rows.filter((row) => selected.has(row.technicianId));
    }
    if (teamFilter === 'onLeave') rows = rows.filter((row) => (row.leaveDays || 0) > 0);
    if (teamFilter === 'highOpen') rows = rows.filter((row) => ((row.openNow || 0) + (row.pendingNow || 0)) >= 20);
    if (teamFilter === 'highRejected') rows = rows.filter((row) => (row.rejected || 0) > 0);
    rows.sort((a, b) => {
      const aValue = a[teamSort.key];
      const bValue = b[teamSort.key];
      const direction = teamSort.direction === 'asc' ? 1 : -1;
      if (typeof aValue === 'string' || typeof bValue === 'string') {
        return String(aValue || '').localeCompare(String(bValue || '')) * direction;
      }
      return ((Number(aValue) || 0) - (Number(bValue) || 0)) * direction;
    });
    return rows;
  }, [selectedTeamIds, team?.technicians, teamFilter, teamSearch, teamSort]);

  // Grow the per-agent bar charts with the roster so bars never clump into an
  // unreadable stack at a fixed height (QA 07-23 #5). ~34px per agent gives each
  // grouped/stacked row breathing room; floor keeps small teams from looking
  // sparse. The Panel scrolls if it gets tall.
  const teamBarChartHeight = useMemo(
    () => `${Math.min(1400, Math.max(isMobile ? 300 : 340, teamRows.length * (isMobile ? 30 : 36) + 96))}px`,
    [teamRows.length, isMobile],
  );

  const teamPickerRows = useMemo(() => {
    let rows = [...(team?.technicians || [])];
    const q = teamSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter((row) => row.name?.toLowerCase().includes(q) || row.email?.toLowerCase().includes(q));
    }
    if (teamFilter === 'onLeave') rows = rows.filter((row) => (row.leaveDays || 0) > 0);
    if (teamFilter === 'highOpen') rows = rows.filter((row) => ((row.openNow || 0) + (row.pendingNow || 0)) >= 20);
    if (teamFilter === 'highRejected') rows = rows.filter((row) => (row.rejected || 0) > 0);
    return rows.sort((a, b) => (b.openNow || 0) - (a.openNow || 0) || (b.assigned || 0) - (a.assigned || 0) || a.name.localeCompare(b.name));
  }, [team?.technicians, teamFilter, teamSearch]);

  const selectedTeamRows = useMemo(() => {
    const selected = new Set(selectedTeamIds);
    return (team?.technicians || [])
      .filter((row) => selected.has(row.technicianId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedTeamIds, team?.technicians]);

  const setTeamSortKey = (key) => {
    setTeamSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }));
  };

  const focusTopAgents = useCallback((key) => {
    const ids = [...(team?.technicians || [])]
      .sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0) || a.name.localeCompare(b.name))
      .slice(0, 5)
      .map((row) => row.technicianId);
    setSelectedTeamIds(ids);
  }, [team?.technicians]);

  const toggleTeamSelection = useCallback((technicianId) => {
    setSelectedTeamIds((current) => (
      current.includes(technicianId)
        ? current.filter((id) => id !== technicianId)
        : [...current, technicianId]
    ));
  }, []);

  const selectedCategory = useMemo(() => (
    categories?.rows?.find((row) => row.key === selectedCategoryKey)
    || categories?.rows?.find((row) => row.categoryKey === selectedCategoryKey)
    || categories?.rows?.[0]
    || null
  ), [categories?.rows, selectedCategoryKey]);

  const selectedHierarchyCategory = useMemo(() => (
    categories?.hierarchy?.find((node) => node.custom?.key === selectedCategoryKey)?.custom || null
  ), [categories?.hierarchy, selectedCategoryKey]);

  const mapFocusCategory = hoveredCategory || selectedHierarchyCategory || selectedCategory;

  const categoryAgentRows = useMemo(() => categories?.agentLens || [], [categories?.agentLens]);
  const filteredAgentRows = useMemo(() => {
    const q = agentLensQuery.trim().toLowerCase();
    if (!q) return categoryAgentRows;
    return categoryAgentRows.filter((a) => (a.name || '').toLowerCase().includes(q));
  }, [categoryAgentRows, agentLensQuery]);

  const selectedCategoryAgent = useMemo(() => (
    categoryAgentRows.find((agent) => categoryAgentKey(agent) === selectedCategoryAgentId) || null
  ), [categoryAgentRows, selectedCategoryAgentId]);
  const agentPortfolioLensEnabled = Boolean(selectedCategoryAgent && categoryAgentLensMode === 'portfolio');
  const mapTimelineEnabled = categoryTimelineEnabled && !agentPortfolioLensEnabled;

  const selectedAgentCategoryCounts = useMemo(() => {
    if (!selectedCategoryAgent) return { leaf: new Map(), top: new Map() };
    return {
      leaf: new Map((selectedCategoryAgent.categories || []).map((row) => [row.key, row])),
      top: new Map((selectedCategoryAgent.topCategories || []).map((row) => [row.key, row])),
    };
  }, [selectedCategoryAgent]);

  const selectedAgentTopCategories = useMemo(() => (
    selectedCategoryAgent
      ? (selectedCategoryAgent.topCategories || []).slice(0, 6)
      : []
  ), [selectedCategoryAgent]);

  const supplementalCategoryRows = useMemo(() => {
    const rows = categories?.rows || [];
    const focusTopKey = mapFocusCategory?.nodeType === 'category'
      ? mapFocusCategory.categoryKey
      : mapFocusCategory?.categoryKey;
    const scopedRows = focusTopKey
      ? rows.filter((row) => row.categoryKey === focusTopKey && row.key !== focusTopKey)
      : rows.filter((row) => (row.createdPct || 0) <= 1.2 || (row.created || 0) <= 8);

    return scopedRows
      .filter((row) => (row.created || 0) > 0)
      .sort((a, b) => (b.created || 0) - (a.created || 0) || String(a.name).localeCompare(String(b.name)))
      .slice(0, 12)
      .map((row) => {
        const agentRow = selectedAgentCategoryCounts.leaf.get(row.key);
        const agentCount = agentRow?.count || 0;
        return {
          ...row,
          agentCount,
          agentSharePct: selectedCategoryAgent && row.created
            ? Number(((agentCount / row.created) * 100).toFixed(1))
            : null,
          agentPortfolioPct: selectedCategoryAgent?.totalCreated
            ? Number(((agentCount / selectedCategoryAgent.totalCreated) * 100).toFixed(1))
            : null,
        };
      });
  }, [categories?.rows, mapFocusCategory, selectedAgentCategoryCounts.leaf, selectedCategoryAgent]);

  const categoryHierarchyOptions = useMemo(() => {
    // Flat taxonomies (e.g. Accounting: top categories with zero subcategories)
    // arrive as parent + a lone synthetic "No subcategory" child that fills the
    // whole tile with a meaningless label. Collapse those pairs: drop the only
    // child and let the parent render as a leaf carrying the child's leaf keys.
    const rawRows = categories?.hierarchy || [];
    const childrenByParent = new Map();
    for (const row of rawRows) {
      if (!row.parent) continue;
      if (!childrenByParent.has(row.parent)) childrenByParent.set(row.parent, []);
      childrenByParent.get(row.parent).push(row);
    }
    const collapseByParent = new Map();
    for (const [parentId, children] of childrenByParent) {
      if (children.length === 1 && children[0].custom?.nodeType === 'categoryOnly') {
        collapseByParent.set(parentId, children[0]);
      }
    }
    const rows = collapseByParent.size === 0 ? rawRows : rawRows
      .filter((row) => !(row.parent && collapseByParent.get(row.parent)?.id === row.id))
      .map((row) => {
        const onlyChild = collapseByParent.get(row.id);
        if (!onlyChild) return row;
        return {
          ...row,
          value: onlyChild.value,
          colorValue: onlyChild.colorValue,
          custom: {
            ...row.custom,
            agentLeafKeys: onlyChild.custom?.agentLeafKeys,
            agentLeafKey: onlyChild.custom?.agentLeafKey,
          },
        };
      });
    const rangeTotalCreated = Number(categories?.summary?.totalCreated)
      || rows
        .filter((row) => !row.parent)
        .reduce((sum, row) => sum + Number(row.custom?.created ?? row.value ?? 0), 0);
    const totalCreated = agentPortfolioLensEnabled
      ? (selectedCategoryAgent?.totalCreated || 0)
      : (mapTimelineEnabled
        ? (categoryTimelineStats.totalByPeriod.get(activeCategoryPeriod) || 0)
        : rangeTotalCreated);
    const agentPortfolioColorMax = agentPortfolioLensEnabled
      ? Math.max(20, Math.ceil(Math.max(
        ...((selectedCategoryAgent?.topCategories || []).map((row) => (
          selectedCategoryAgent.totalCreated ? (row.count / selectedCategoryAgent.totalCreated) * 100 : 0
        ))),
        0,
      ) / 5) * 5)
      : 100;
    const lensEnabled = Boolean(selectedCategoryAgent);
    const labelScale = isCategoryMapPage ? categoryMapZoomScale : 1;
    const leafFontSize = Math.round(9 * labelScale);
    const leafLineHeight = Math.round(11 * labelScale);
    const leafMetricFontSize = Math.round(8 * labelScale);
    const headerFontSize = Math.round(10 * labelScale);
    const headerLineHeight = Math.round(12 * labelScale);
    // Smooth ease-out cubic so cells glide into their new size/position on drill.
    // Function easing is guaranteed regardless of which easing strings HC ships.
    const treemapAnimation = mapEffectsEnabled
      ? { duration: 850, easing: (pos) => 1 - ((1 - pos) ** 3) }
      : false;
    const parentIdsWithChildren = new Set(rows.filter((row) => row.parent).map((row) => row.parent));
    // "Live effects": gently pulse the hottest LEAF cells (top pressure) so the
    // eye lands on trouble spots. The explicit toggle is authoritative — it IS
    // the motion control, so it overrides the OS prefers-reduced-motion default
    // (a reduced-motion user simply leaves the toggle off).
    const pulseEligible = mapEffectsEnabled && !lensEnabled && categoryMapColorMode === 'pressure';
    const leafPressures = rows
      .filter((row) => row.parent && !parentIdsWithChildren.has(row.id))
      .map((row) => Number(row.colorValue) || 0);
    const maxLeafPressure = leafPressures.length ? Math.max(...leafPressures) : 0;
    const hotThreshold = maxLeafPressure * 0.7;
    const chartRows = rows.map((row) => {
      const rangeCreated = Number(row.custom?.created ?? row.value ?? 0);
      const timelineCreated = mapTimelineEnabled
        ? getCategoryTimelineCount({
          ...(row.custom || {}),
          key: row.custom?.key || row.id,
          categoryKey: row.custom?.categoryKey || row.id,
          nodeType: row.custom?.nodeType,
        })
        : null;
      const teamCreated = mapTimelineEnabled ? timelineCreated : rangeCreated;
      const parentHasChildren = parentIdsWithChildren.has(row.id);
      const agentLeafKeys = Array.isArray(row.custom?.agentLeafKeys) && row.custom.agentLeafKeys.length > 0
        ? row.custom.agentLeafKeys
        : [row.custom?.agentLeafKey || row.id];
      const agentCreated = row.parent
        ? agentLeafKeys.reduce((sum, key) => sum + (selectedAgentCategoryCounts.leaf.get(key)?.count || 0), 0)
        : (selectedAgentCategoryCounts.top.get(row.id)?.count || 0);
      const agentShareDenominator = rangeCreated > 0 ? rangeCreated : teamCreated;
      const agentShareOfNodePct = agentShareDenominator > 0 ? Number(((agentCreated / agentShareDenominator) * 100).toFixed(1)) : 0;
      const agentPortfolioPct = selectedCategoryAgent?.totalCreated
        ? Number(((agentCreated / selectedCategoryAgent.totalCreated) * 100).toFixed(1))
        : 0;
      const displayCreated = agentPortfolioLensEnabled ? agentCreated : teamCreated;
      const colorValue = lensEnabled
        ? (agentPortfolioLensEnabled ? agentPortfolioPct : agentShareOfNodePct)
        : categoryMapColorMode === 'demand'
          ? teamCreated
          : row.colorValue;
      const parentBorderColor = selectedCategoryKey === row.custom?.key ? palette.blue : palette.treemap.parentBorder;
      const isHotLeaf = pulseEligible && !parentHasChildren && Number(colorValue) > 0 && Number(colorValue) >= hotThreshold && maxLeafPressure > 0;
      return {
        ...row,
        value: parentHasChildren ? undefined : displayCreated,
        colorValue: parentHasChildren ? undefined : colorValue,
        color: parentHasChildren ? palette.treemap.parentFill : row.color,
        className: isHotLeaf ? 'cat-cell-hot' : undefined,
        borderColor: parentHasChildren ? parentBorderColor : (isHotLeaf ? palette.treemap.hotBorder : row.borderColor),
        borderWidth: parentHasChildren ? 3 : (isHotLeaf ? 2 : (row.parent && displayCreated <= 4 ? 0.75 : row.borderWidth)),
        custom: {
          ...row.custom,
          created: displayCreated,
          teamCreated,
          rangeCreated,
          periodCreated: mapTimelineEnabled ? teamCreated : null,
          activePeriod: mapTimelineEnabled ? activeCategoryPeriod : null,
          agentCreated,
          agentShareOfNodePct,
          agentPortfolioPct,
          agentLensMode: agentPortfolioLensEnabled ? 'portfolio' : 'teamShare',
          selectedAgentName: selectedCategoryAgent?.name || null,
        },
      };
    });
    const visibleChartRows = agentPortfolioLensEnabled
      ? chartRows.filter((row) => {
        const agentCreated = Number(row.custom?.agentCreated || 0);
        if (row.parent) return agentCreated > 0;
        return agentCreated > 0 || chartRows.some((child) => child.parent === row.id && Number(child.custom?.agentCreated || 0) > 0);
      })
      : chartRows;
    return {
      ...chartBase('treemap'),
      chart: {
        ...chartBase('treemap').chart,
        animation: treemapAnimation,
      },
      colorAxis: {
        min: 0,
        max: lensEnabled ? (agentPortfolioLensEnabled ? agentPortfolioColorMax : 100) : undefined,
        // Ramps live in utils/highchartsTheme (light pastels / dark deeps,
        // same stops + semantics either way).
        stops: lensEnabled
          ? agentPortfolioLensEnabled
            ? palette.treemap.agentPortfolio
            : palette.treemap.agentShare
          : palette.treemap.pressure,
        labels: { style: { color: palette.dark ? '#9ca9bd' : '#64748b' } },
      },
      accessibility: {
        enabled: true,
        description: lensEnabled
          ? agentPortfolioLensEnabled
            ? 'Category hierarchy treemap with personal agent heatmap enabled. Larger and warmer blocks mean a larger share of the selected agent portfolio.'
            : 'Category hierarchy treemap with team-share agent lens enabled. Larger blocks mean more team created tickets. Darker blue means the selected agent owns a larger share of that category.'
          : categoryMapColorMode === 'demand'
            ? 'Category hierarchy treemap. Larger blocks and stronger color mean more created tickets.'
            : 'Category hierarchy treemap. Larger blocks mean more created tickets. Warmer colors mean more open, overdue, review-needed, or automation-failure pressure.',
      },
      tooltip: { enabled: false },
      breadcrumbs: {
        showFullPath: true,
        format: '{level.name}',
        // Colours (primary text, tinted hover, foreground select, muted
        // separator) come from the theme's navigation.breadcrumbs defaults.
        buttonTheme: {
          fill: 'none',
          padding: 2,
          'stroke-width': 0,
          style: { fontSize: '12px', fontWeight: '700' },
        },
        separator: { text: '/', style: { fontSize: '13px' } },
      },
      plotOptions: {
        ...chartBase('treemap').plotOptions,
        treemap: {
          allowTraversingTree: true,
          interactByLeaf: false,
          levelIsConstant: true,
          nodeSizeBy: 'leaf',
          animation: treemapAnimation,
          animationLimit: mapEffectsEnabled ? Number.MAX_SAFE_INTEGER : 0,
          layoutAlgorithm: 'squarified',
          cluster: { enabled: false },
          borderRadius: 3,
          borderWidth: 1,
          borderColor: palette.treemap.cellBorder,
          cursor: 'pointer',
          states: {
            hover: {
              enabled: mapEffectsEnabled,
              brightness: 0.16,
              lineWidthPlus: 2,
              opacity: 1,
            },
            inactive: {
              enabled: mapEffectsEnabled,
              opacity: 1,
            },
          },
          events: {
            setRootNode() {
              const chart = this.chart;
              const settleAfterRootChange = () => {
                if (chart?.destroyed) return;
                chart.reflow();
                chart.redraw(false);
              };

              resetTreemapCategoryHover(chart);
              setHoveredCategory(null);

              if (typeof window !== 'undefined') {
                // When Live effects are on, let the drill MORPH play out before
                // the layout-stabilizing redraw — otherwise the redraw(false)
                // snaps the cells to their final position instantly. When off,
                // settle immediately (no animation to preserve).
                if (mapEffectsEnabled) {
                  window.setTimeout(settleAfterRootChange, 900);
                } else {
                  window.requestAnimationFrame(() => {
                    window.requestAnimationFrame(settleAfterRootChange);
                  });
                  window.setTimeout(settleAfterRootChange, 180);
                }
              }
            },
          },
          dataLabels: {
            enabled: true,
            useHTML: false,
            animation: treemapAnimation,
            allowOverlap: false,
            crop: true,
            overflow: 'none',
            formatter() {
              const shape = this.point.shapeArgs || {};
              const rootNode = this.series.rootNode || '';
              if (rootNode !== 'root' && this.point.id === rootNode) return '';
              const isParent = this.point.node?.children?.length > 0;
              if (isParent && rootNode !== '') return '';
              const minLeafLabelWidth = isCategoryMapPage ? 74 : 62;
              const minLeafLabelHeight = isCategoryMapPage ? 34 : 28;
              if (!isParent && (shape.width < minLeafLabelWidth || shape.height < minLeafLabelHeight)) return '';
              if (isParent && (shape.width < 42 || shape.height < 20)) return '';
              const rawName = this.point.name || '';
              const lineHeight = isParent ? 11 : 10;
              const maxChars = Math.max(8, Math.floor((shape.width || 80) / 5.2) * Math.max(1, Math.floor((shape.height || 24) / (lineHeight + 3))));
              const name = escapeChartText(rawName.length > maxChars ? `${rawName.slice(0, Math.max(5, maxChars - 1))}...` : rawName);
              const created = Number(this.point.custom?.created ?? this.point.value ?? 0);
              const shareValue = totalCreated > 0 && created > 0 ? (created / totalCreated) * 100 : 0;
              const sharePct = shareValue > 0 ? formatSharePct(shareValue) : null;
              const agentCreated = Number(this.point.custom?.agentCreated || 0);
              const agentShareOfNodePct = Number(this.point.custom?.agentShareOfNodePct || 0);
              const agentPortfolioPct = Number(this.point.custom?.agentPortfolioPct || 0);
              const agentMetricPct = agentPortfolioLensEnabled ? agentPortfolioPct : agentShareOfNodePct;
              const hasRoomForMetric = shape.width >= 96 && shape.height >= 54;
              const showAgentShare = Boolean(selectedCategoryAgent && (isParent || (shape.width >= 124 && shape.height >= 70)));
              const showShare = Boolean(sharePct && !showAgentShare && (isParent || (shape.width >= 118 && shape.height >= 64)));
              const metricStyle = showShare
                ? `font-size:${leafMetricFontSize}px;font-weight:700;color:${palette.treemap.labelMuted}`
                : `font-size:${leafMetricFontSize}px;font-weight:600`;
              const metric = showAgentShare
                ? agentPortfolioLensEnabled
                  ? `${formatNumber(agentCreated)} created · ${formatSharePct(agentPortfolioPct)}`
                  : `${formatNumber(agentCreated)} by ${selectedCategoryAgent.name.split(' ')[0]} · ${formatSharePct(agentShareOfNodePct)}`
                : `${formatNumber(created)} created${showShare ? ` · ${sharePct}` : ''}`;
              if (isParent) {
                const pctMetric = selectedCategoryAgent ? formatSharePct(agentMetricPct) : (sharePct || '0%');
                const compactMetric = shape.width < 96
                  ? pctMetric
                  : selectedCategoryAgent
                    ? `${formatNumber(agentCreated)} - ${pctMetric}`
                    : `${formatNumber(created)} - ${pctMetric}`;
                return `${name} <span style="font-size:${Math.max(8, Math.round(headerFontSize * 0.82))}px;font-weight:800;color:${palette.treemap.labelMuted}">(${escapeChartText(compactMetric)})</span>`;
              }
              return hasRoomForMetric && created
                ? `<span>${name}</span><br/><span style="${metricStyle}">${escapeChartText(metric)}</span>`
                : `<span>${name}</span>`;
            },
            style: {
              color: palette.treemap.label,
              fontSize: `${leafFontSize}px`,
              fontWeight: '700',
              lineHeight: `${leafLineHeight}px`,
              textOutline: 'none',
              textOverflow: 'ellipsis',
            },
          },
          levels: [{
            level: 1,
            borderWidth: 3,
            borderColor: palette.treemap.parentBorder,
            groupPadding: 2,
            dataLabels: {
              enabled: true,
              headers: true,
              align: 'left',
              verticalAlign: 'top',
              padding: 5,
              style: {
                fontSize: `${headerFontSize}px`,
                fontWeight: '800',
                color: palette.treemap.label,
                lineHeight: `${headerLineHeight}px`,
                textOutline: 'none',
              },
            },
          }, {
            level: 2,
            borderWidth: 1.5,
            borderColor: palette.treemap.leafBorder,
            groupPadding: 1,
          }],
          point: {
            events: {
              mouseOver() {
                const focus = categoryFocusFromPoint(this);
                if (!focus) return;
                applyTreemapCategoryHover(this, mapEffectsEnabled);
                setHoveredCategory((current) => (current?.key === focus.key ? current : focus));
              },
              mouseOut() {
                resetTreemapCategoryHover(this.series?.chart);
                const key = this.custom?.key;
                setHoveredCategory((current) => (current?.key === key ? null : current));
              },
              click() {
                resetTreemapCategoryHover(this.series?.chart);
                setHoveredCategory(null);
                if (this.custom?.key) setSelectedCategoryKey(this.custom.key);
                const isParent = this.node?.children?.length > 0;
                if (isParent && this.series?.setRootNode && this.id && this.series.rootNode !== this.id) {
                  this.series.setRootNode(this.id, true, { trigger: 'category-click' });
                }
              },
            },
          },
        },
      },
      series: [{
        type: 'treemap',
        name: selectedCategoryAgent
          ? agentPortfolioLensEnabled
            ? `${selectedCategoryAgent.name} personal heatmap`
            : `${selectedCategoryAgent.name} team share`
          : mapTimelineEnabled
            ? `${activeCategoryPeriod} created demand`
            : (legacyMode ? 'Legacy categories' : 'All categories'),
        data: visibleChartRows,
      }],
    };
  }, [
    activeCategoryPeriod,
    agentPortfolioLensEnabled,
    categories?.hierarchy,
    categories?.summary?.totalCreated,
    categoryMapColorMode,
    categoryMapZoomScale,
    categoryTimelineStats.totalByPeriod,
    palette,
    getCategoryTimelineCount,
    isCategoryMapPage,
    legacyMode,
    mapEffectsEnabled,
    mapTimelineEnabled,
    selectedAgentCategoryCounts.leaf,
    selectedAgentCategoryCounts.top,
    selectedCategoryAgent,
    selectedCategoryKey,
  ]);

  const categoryTrendOptions = useMemo(() => {
    const rows = categories?.trend || [];
    const periods = Array.from(new Set(rows.map((row) => row.period))).sort((a, b) => a.localeCompare(b));
    const names = Array.from(new Set(rows.map((row) => row.name))).slice(0, 8);
    const data = rows
      .filter((row) => names.includes(row.name))
      .map((row) => [periods.indexOf(row.period), names.indexOf(row.name), row.count || 0]);
    return {
      ...chartBase('heatmap'),
      accessibility: {
        enabled: true,
        description: 'Category demand heatmap. Darker cells show more created tickets for a category during a period.',
      },
      colorAxis: {
        min: 0,
        minColor: palette.treemap.heatMin,
        maxColor: palette.treemap.heatMax,
        labels: { style: { color: palette.dark ? '#9ca9bd' : '#64748b' } },
      },
      xAxis: {
        categories: periods,
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        categories: names,
        title: { text: null },
        reversed: true,
        labels: { style: { fontSize: '11px' } },
      },
      legend: { align: 'right', layout: 'vertical', verticalAlign: 'middle' },
      tooltip: {
        formatter() {
          return `<b>${names[this.point.y]}</b><br/>${periods[this.point.x]}: <b>${formatNumber(this.point.value)}</b> created tickets`;
        },
      },
      series: [{
        type: 'heatmap',
        name: 'Created tickets',
        borderWidth: 1,
        data,
        dataLabels: { enabled: periods.length <= 12 && names.length <= 8, style: { fontSize: '10px' } },
      }],
    };
  }, [categories?.trend, palette]);

  const categoryPressureOptions = useMemo(() => ({
    ...chartBase('bubble'),
    accessibility: {
      enabled: true,
      description: 'Category pressure bubble chart. X axis is created tickets, Y axis is p90 resolution hours, and bubble size is current open backlog.',
    },
    xAxis: {
      min: 0,
      title: { text: 'Created tickets' },
      gridLineDashStyle: 'Dash',
    },
    yAxis: {
      min: 0,
      title: { text: 'P90 resolution hours' },
      gridLineDashStyle: 'Dash',
    },
    legend: { enabled: false },
    tooltip: {
      useHTML: true,
      pointFormatter() {
        return `<b>${this.name}</b><br/>${formatNumber(this.x)} created<br/>${this.y || 0}h p90 resolution<br/>${formatNumber(this.z)} open tickets<br/>${formatNumber(this.reviewNeeded || 0)} review-needed`;
      },
    },
    plotOptions: {
      ...chartBase('bubble').plotOptions,
      bubble: {
        minSize: 10,
        maxSize: 56,
        color: palette.blue,
        marker: { fillOpacity: 0.55, lineColor: palette.blueDeep, lineWidth: 1 },
        point: {
          events: {
            click() {
              if (this.key) setSelectedCategoryKey(this.key);
            },
          },
        },
      },
    },
    series: [{
      name: 'Category pressure',
      data: (categories?.pressure || []).map((row) => ({
        ...row,
        color: row.overdue > 0 || row.automationFailureRatePct >= 20 ? palette.red : row.reviewNeeded > 0 ? palette.amber : palette.blue,
      })),
    }],
  }), [categories?.pressure, palette]);

  const categorySankeyOptions = useMemo(() => {
    const flowRows = categories?.assignmentFlow || [];
    const categoryNames = new Set((categories?.rows || []).map((row) => row.categoryName || row.name));
    const sourceNames = new Set(['Ticket Pulse assigned', 'Coordinator assigned', 'Self-picked', 'Source unavailable']);
    const outcomeNames = new Set(['Automation succeeded', 'Automation failed', 'Rebound', 'No linked automation run']);
    const nodeIds = Array.from(new Set(flowRows.flatMap((row) => [row.from, row.to])));
    const nodes = nodeIds.map((id) => {
      const soft = palette.soft;
      if (sourceNames.has(id)) return { id, color: soft.blue };
      if (outcomeNames.has(id)) {
        const color = id === 'Automation failed' ? soft.red : id === 'Rebound' ? soft.orange : id === 'Automation succeeded' ? soft.green : soft.slate;
        return { id, color };
      }
      return { id, color: categoryNames.has(id) ? soft.sky : soft.slate };
    });

    return {
      ...chartBase('sankey'),
      chart: {
        ...chartBase('sankey').chart,
        spacing: [8, 20, 8, 20],
        animation: { duration: 180 },
      },
      accessibility: {
        enabled: true,
        description: 'Assignment path flow from assignment source, through top category, to automation outcome.',
      },
      tooltip: {
        pointFormat: '<b>{point.fromNode.name}</b> → <b>{point.toNode.name}</b>: {point.weight}',
      },
      plotOptions: {
        ...chartBase('sankey').plotOptions,
        sankey: {
          animation: { duration: 180 },
          curveFactor: 0.42,
          linkOpacity: 0.32,
          minLinkWidth: 1,
          nodeWidth: 14,
          nodePadding: 18,
          dataLabels: {
            crop: false,
            overflow: 'allow',
            style: {
              fontSize: '10px',
              fontWeight: '700',
              lineHeight: '12px',
            },
          },
        },
      },
      series: [{
        type: 'sankey',
        name: 'Assignment path',
        nodes,
        data: flowRows.map((row) => [row.from, row.to, row.weight]),
      }],
    };
  }, [categories?.assignmentFlow, categories?.rows, palette]);

  const assignmentMixOptions = useMemo(() => {
    const rows = buildAssignmentMixRows(overview?.assignmentMix, palette.assignmentSource);
    return {
      ...chartBase('pie'),
      chart: {
        ...chartBase('pie').chart,
        spacing: [0, 0, 0, 0],
        margin: [0, 0, 0, 0],
      },
      colors: rows.map((row) => row.color),
      accessibility: {
        enabled: true,
        description: 'Assignment source mix for tickets assigned in the selected range.',
      },
      tooltip: {
        useHTML: true,
        pointFormatter() {
          return `<b>${this.name}</b><br/>${formatNumber(this.y)} tickets · ${this.percentage.toFixed(1)}%`;
        },
      },
      plotOptions: {
        ...chartBase('pie').plotOptions,
        pie: {
          size: '86%',
          innerSize: '58%',
          center: ['50%', '50%'],
          borderWidth: 2,
          dataLabels: {
            enabled: false,
          },
        },
      },
      series: [{
        name: 'Assignment mix',
        data: rows.map((row) => ({ name: row.label, y: row.value, custom: row })),
      }],
    };
  }, [overview?.assignmentMix, palette]);

  const demandTrendOptions = useMemo(() => {
    const rows = demand?.trend || [];
    return {
      ...chartBase('area'),
      accessibility: {
        enabled: true,
        description: 'Created, closed or resolved, and net ticket flow over the selected range.',
      },
      xAxis: {
        categories: rows.map((row) => row.date),
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        allowDecimals: false,
        title: { text: null },
        gridLineDashStyle: 'Dash',
      },
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: { shared: true },
      plotOptions: {
        ...chartBase('area').plotOptions,
        area: { fillOpacity: 0.18, marker: { enabled: rows.length <= 45, radius: 3 } },
        line: { marker: { enabled: rows.length <= 45, radius: 3 }, lineWidth: 2 },
      },
      series: [
        { type: 'area', name: 'Created', data: rows.map((row) => row.created || 0), color: palette.blue },
        { type: 'area', name: 'Closed / Resolved', data: rows.map((row) => row.resolved || 0), color: palette.green },
        { type: 'line', name: 'Net', data: rows.map((row) => row.net || 0), color: palette.amber },
      ],
    };
  }, [demand?.trend, palette]);

  const teamTimelineMetricLabel = TEAM_TIMELINE_METRICS.find((metric) => metric.key === teamTimelineMetric)?.label || 'Tickets';

  const workloadChartOptions = useMemo(() => ({
    chart: { type: 'bar', backgroundColor: 'transparent', spacing: [8, 8, 8, 8] },
    title: { text: null },
    credits: { enabled: false },
    accessibility: { enabled: true },
    // Explicit empty colorAxis: if this config ever reaches an existing chart
    // via chart.update() (instance reuse), an empty ARRAY actively removes any
    // stale colorAxis left by a treemap/heatmap. `undefined` would NOT — the
    // `if (options[coll])` guard in Chart.update skips falsy collections, so a
    // config that merely omits the key can never clear one (QA 08-17 #4).
    colorAxis: [],
    colors: [palette.blue, palette.amber, palette.purple, palette.green],
    xAxis: {
      // Explicit category axis with every agent label shown. `type: 'category'`
      // guarantees agent names (never a numeric fallback axis) and `step: 1`
      // stops Highcharts thinning labels when the roster is long (QA 07-23 #5).
      type: 'category',
      categories: teamRows.map((row) => row.name || 'Unknown agent'),
      labels: { step: 1, autoRotation: undefined, style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: 'Tickets', style: { fontSize: '11px' } },
      gridLineDashStyle: 'Dash',
      labels: { style: { fontSize: '11px' } },
    },
    legend: { itemStyle: { fontSize: '12px' } },
    tooltip: {
      shared: true,
      useHTML: true,
      headerFormat: '<span style="font-size:12px;font-weight:700">{point.key}</span><br/>',
      pointFormat: '<span style="color:{series.color}">●</span> {series.name}: <b>{point.y}</b> tickets<br/>',
    },
    plotOptions: {
      series: {
        borderRadius: 4,
        cursor: 'pointer',
        point: {
          events: {
            click() {
              const technicianId = this.options.technicianId;
              if (technicianId) toggleTeamSelection(technicianId);
            },
          },
        },
      },
    },
    series: [
      { name: 'Assigned', data: teamRows.map((row) => ({ y: row.assigned || 0, technicianId: row.technicianId })) },
      // Open and Pending are separate series — Pending used to be silently
      // folded into "Open now", which badly misread for techs with large
      // pending queues (QA 07-27 #1).
      { name: 'Open now', data: teamRows.map((row) => ({ y: row.openNow || 0, technicianId: row.technicianId })) },
      { name: 'Pending now', data: teamRows.map((row) => ({ y: row.pendingNow || 0, technicianId: row.technicianId })) },
      // Parked (plans/PARKED_BUILD_PLAN.md): waiting on purpose until a date — its own band.
      { name: 'Parked', data: teamRows.map((row) => ({ y: row.parkedNow || 0, technicianId: row.technicianId })) },
      { name: 'Closed / resolved', data: teamRows.map((row) => ({ y: row.closed || 0, technicianId: row.technicianId })) },
    ],
  }), [teamRows, toggleTeamSelection, palette]);

  const sourceChartOptions = useMemo(() => ({
    chart: { type: 'bar', backgroundColor: 'transparent', spacing: [8, 8, 8, 8] },
    title: { text: null },
    credits: { enabled: false },
    accessibility: { enabled: true },
    // See workloadChartOptions: empty array (not undefined) so chart.update()
    // actively clears any stale colorAxis from a reused chart instance.
    colorAxis: [],
    colors: ASSIGNMENT_SOURCE_SERIES.map(({ key }) => ASSIGNMENT_SOURCE_COLORS[key]),
    xAxis: {
      type: 'category',
      categories: teamRows.map((row) => row.name || 'Unknown agent'),
      labels: { step: 1, autoRotation: undefined, style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: 'Tickets', style: { fontSize: '11px' } },
      stackLabels: {
        enabled: true,
        style: { fontSize: '10px' },
      },
      gridLineDashStyle: 'Dash',
      labels: { style: { fontSize: '11px' } },
    },
    legend: { itemStyle: { fontSize: '12px' } },
    tooltip: {
      shared: true,
      useHTML: true,
      formatter() {
        // Category axis: the agent name rides on the points' `key`; `this.x`
        // is the numeric index.
        const label = this.points?.[0]?.key ?? this.key ?? this.x;
        return assignmentSourceTooltipHtml(this.points || [], label);
      },
    },
    plotOptions: {
      series: {
        stacking: 'normal',
        borderRadius: 4,
        cursor: 'pointer',
        point: {
          events: {
            click() {
              const technicianId = this.options.technicianId;
              if (technicianId) toggleTeamSelection(technicianId);
            },
          },
        },
      },
    },
    series: buildAssignmentSourceSeries(teamRows, palette.assignmentSource),
  }), [teamRows, toggleTeamSelection, palette]);

  const timelineChartOptions = useMemo(() => {
    const visibleIds = new Set(teamRows.map((row) => row.technicianId));
    const timelineRows = (team?.timeline || []).filter((row) => visibleIds.has(row.technicianId));
    const periods = Array.from(new Set(timelineRows.map((row) => row.period))).sort((a, b) => a.localeCompare(b));
    const rowsByTech = new Map();
    for (const row of timelineRows) {
      if (!rowsByTech.has(row.technicianId)) rowsByTech.set(row.technicianId, { name: row.name, byPeriod: new Map() });
      rowsByTech.get(row.technicianId).byPeriod.set(row.period, row);
    }
    const series = Array.from(rowsByTech.entries()).map(([technicianId, row], index) => ({
      name: row.name,
      color: palette.order[index % palette.order.length],
      data: periods.map((period) => ({
        y: Number(row.byPeriod.get(period)?.[teamTimelineMetric] || 0),
        period,
        technicianId,
      })),
    }));

    return {
      chart: { type: 'line', backgroundColor: 'transparent', spacing: [8, 8, 8, 8], zoomType: 'x' },
      title: { text: null },
      credits: { enabled: false },
      accessibility: { enabled: true },
      xAxis: {
        categories: periods,
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        allowDecimals: teamTimelineMetric === 'leaveDays' || teamTimelineMetric === 'wfhDays',
        title: { text: null },
        gridLineDashStyle: 'Dash',
        labels: { style: { fontSize: '11px' } },
      },
      legend: {
        align: 'center',
        itemStyle: { fontSize: '12px' },
      },
      tooltip: {
        shared: true,
        valueDecimals: teamTimelineMetric === 'leaveDays' || teamTimelineMetric === 'wfhDays' ? 1 : 0,
        valueSuffix: teamTimelineMetric === 'leaveDays' || teamTimelineMetric === 'wfhDays' ? ' days' : ' tickets',
      },
      plotOptions: {
        series: {
          marker: { enabled: periods.length <= 45, radius: 3 },
          lineWidth: 2,
          cursor: 'pointer',
          point: {
            events: {
              click() {
                const technicianId = this.options.technicianId;
                if (technicianId) toggleTeamSelection(technicianId);
              },
            },
          },
        },
      },
      series,
    };
  }, [team?.timeline, teamRows, teamTimelineMetric, toggleTeamSelection, palette]);

  // ---- Capacity tab derivations -------------------------------------------
  // Deliberately based on the RAW server payload: team?.technicians arrives
  // alphabetically sorted and Capacity keeps that order everywhere (binding
  // team-safe rule — no ranked default). It also ignores Team Balance's
  // search/focus/sort state so the tab reads as a stable team surface.
  const capacityRows = useMemo(() => team?.technicians || [], [team?.technicians]);

  const capacityTotals = useMemo(() => {
    const assigned = capacityRows.reduce((sum, row) => sum + (row.assigned || 0), 0);
    const closed = capacityRows.reduce((sum, row) => sum + (row.closed || 0), 0);
    return {
      assigned,
      closed,
      closeRatePct: assigned ? Number(((closed / assigned) * 100).toFixed(1)) : null,
      maxAssigned: capacityRows.reduce((max, row) => Math.max(max, row.assigned || 0), 0),
    };
  }, [capacityRows]);

  const capacityNotes = useMemo(() => {
    const notes = team?.notes;
    if (!notes) return [];
    return Array.isArray(notes) ? notes.filter(Boolean) : [String(notes)];
  }, [team?.notes]);

  const capacityTimelineOptions = useMemo(() => {
    const base = chartBase('column');
    const timelineRows = team?.timeline || [];
    const periods = Array.from(new Set(timelineRows.map((row) => row.period))).sort((a, b) => a.localeCompare(b));
    const byTech = new Map();
    for (const row of timelineRows) {
      if (!byTech.has(row.technicianId)) byTech.set(row.technicianId, new Map());
      byTech.get(row.technicianId).set(row.period, Number(row.assigned) || 0);
    }
    // One series per technician in the server's alphabetical roster order —
    // fixed color assignment (never re-ranked), same palette as the page's
    // other per-agent charts so an agent keeps one hue across tabs.
    const series = capacityRows.map((row, index) => ({
      name: row.name || 'Unknown agent',
      color: palette.order[index % palette.order.length],
      data: periods.map((period) => byTech.get(row.technicianId)?.get(period) || 0),
    }));
    return {
      ...base,
      xAxis: {
        categories: periods,
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        allowDecimals: false,
        title: { text: 'Assigned tickets', style: { fontSize: '11px' } },
        gridLineDashStyle: 'Dash',
        labels: { style: { fontSize: '11px' } },
        stackLabels: {
          enabled: periods.length <= 26,
          style: { fontSize: '10px' },
        },
      },
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: {
        shared: true,
        useHTML: true,
        headerFormat: '<span style="font-size:12px;font-weight:700">{point.key}</span><br/>',
        pointFormat: '<span style="color:{series.color}">●</span> {series.name}: <b>{point.y}</b><br/>',
        footerFormat: '<span style="color:hsl(var(--muted-foreground))">Team total: <b>{point.total}</b> tickets</span>',
      },
      plotOptions: {
        ...base.plotOptions,
        series: {
          ...base.plotOptions.series,
          stacking: 'normal',
          borderWidth: 0,
          borderRadius: 2,
        },
      },
      series,
    };
  }, [capacityRows, team?.timeline, palette]);
  // ---- end Capacity tab derivations ---------------------------------------

  const resolutionBucketRows = useMemo(() => (
    Object.entries(quality?.resolution?.buckets || {}).map(([key, count]) => ({
      key,
      name: labelFromKey(key, RESOLUTION_BUCKET_LABELS),
      count,
    }))
  ), [quality?.resolution?.buckets]);

  const openAgingRows = useMemo(() => (
    Object.entries(quality?.openAging || {}).map(([key, count]) => ({
      key,
      name: labelFromKey(key, OPEN_AGING_LABELS),
      count,
    }))
  ), [quality?.openAging]);

  const qualityDistributionOptions = useMemo(() => ({
    ...chartBase('column'),
    colors: [palette.blue, palette.amber],
    xAxis: {
      categories: resolutionBucketRows.map((row) => row.name),
      labels: { style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: null },
      gridLineDashStyle: 'Dash',
    },
    legend: { enabled: false },
    tooltip: { pointFormat: '<b>{point.y}</b> resolved tickets' },
    plotOptions: {
      column: {
        borderRadius: 5,
        colorByPoint: true,
        colors: [palette.green, palette.emerald, palette.blue, palette.amber, palette.red],
      },
    },
    series: [{ name: 'Resolved tickets', data: resolutionBucketRows.map((row) => row.count || 0) }],
  }), [resolutionBucketRows, palette]);

  const openAgingOptions = useMemo(() => ({
    ...chartBase('bar'),
    colors: [palette.amber],
    xAxis: {
      categories: openAgingRows.map((row) => row.name),
      labels: { style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: null },
      gridLineDashStyle: 'Dash',
    },
    legend: { enabled: false },
    tooltip: { pointFormat: '<b>{point.y}</b> open tickets' },
    plotOptions: {
      bar: {
        borderRadius: 5,
        colorByPoint: true,
        colors: [palette.emerald, palette.blue, palette.amber, palette.red],
      },
    },
    series: [{ name: 'Open tickets', data: openAgingRows.map((row) => row.count || 0) }],
  }), [openAgingRows, palette]);

  const csatTrendOptions = useMemo(() => {
    const rows = quality?.csat?.trend || [];
    return {
      ...chartBase('line'),
      chart: { ...chartBase('line').chart, zoomType: 'x' },
      xAxis: {
        categories: rows.map((row) => row.date),
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: [{
        min: 0,
        max: 4,
        title: { text: null },
        gridLineDashStyle: 'Dash',
      }, {
        min: 0,
        allowDecimals: false,
        title: { text: null },
        opposite: true,
        gridLineWidth: 0,
      }],
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: { shared: true },
      plotOptions: {
        column: { borderRadius: 4 },
        line: { marker: { enabled: rows.length <= 45, radius: 3 }, lineWidth: 2 },
      },
      series: [
        { type: 'line', name: 'Average CSAT', data: rows.map((row) => row.average), color: palette.violet, tooltip: { valueDecimals: 2 } },
        { type: 'column', name: 'Responses', data: rows.map((row) => row.responses || 0), color: palette.blueSoft, yAxis: 1 },
      ],
    };
  }, [quality?.csat?.trend, palette]);

  const lowCsatCount = quality?.csat?.lowScoreCount ?? quality?.csat?.lowScoreTickets?.length ?? 0;
  // 4.4.36: low scores first, then the rest; one low survey no longer hides the others.
  const csatDrilldownRows = feedbackPanelRows(quality?.csat);
  const showingRecentCsatFallback = lowCsatCount === 0 && (quality?.csat?.responses || 0) > 0;

  const opsFunnelRows = useMemo(() => (
    Object.entries(ops?.pipeline?.funnel || {})
      .map(([key, count]) => ({ key, name: labelFromKey(key, OPS_LABELS), count }))
      .sort((a, b) => b.count - a.count)
  ), [ops?.pipeline?.funnel]);

  const opsTriggerRows = useMemo(() => (
    Object.entries(ops?.pipeline?.triggerSources || {})
      .map(([key, count]) => ({ key, name: labelFromKey(key, OPS_LABELS), count }))
      .sort((a, b) => b.count - a.count)
  ), [ops?.pipeline?.triggerSources]);

  const opsFunnelOptions = useMemo(() => ({
    ...chartBase('pie'),
    colors: palette.order,
    tooltip: { pointFormat: '<b>{point.y}</b> runs ({point.percentage:.1f}%)' },
    plotOptions: {
      pie: {
        innerSize: '58%',
        borderWidth: 2,
        dataLabels: {
          enabled: true,
          distance: 12,
          style: { fontSize: '11px' },
          format: '{point.name}: {point.y}',
        },
      },
    },
    series: [{
      name: 'Pipeline outcomes',
      data: opsFunnelRows.map((row) => ({ name: row.name, y: row.count || 0 })),
    }],
  }), [opsFunnelRows, palette]);

  const opsTriggerOptions = useMemo(() => ({
    ...chartBase('bar'),
    colors: [palette.blue],
    xAxis: {
      categories: opsTriggerRows.map((row) => row.name),
      labels: { style: { fontSize: '12px' } },
    },
    yAxis: {
      min: 0,
      allowDecimals: false,
      title: { text: null },
      gridLineDashStyle: 'Dash',
    },
    legend: { enabled: false },
    tooltip: { pointFormat: '<b>{point.y}</b> runs' },
    plotOptions: { bar: { borderRadius: 5 } },
    series: [{ name: 'Runs', data: opsTriggerRows.map((row) => row.count || 0) }],
  }), [opsTriggerRows, palette]);

  const opsStepHealthOptions = useMemo(() => {
    const rows = ops?.steps || [];
    return {
      ...chartBase('bar'),
      colors: [palette.green, palette.red, palette.slate],
      xAxis: {
        categories: rows.map((row) => labelFromKey(row.stepName)),
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        allowDecimals: false,
        title: { text: null },
        gridLineDashStyle: 'Dash',
      },
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: { shared: true, valueSuffix: ' steps' },
      plotOptions: { series: { stacking: 'normal', borderRadius: 4 } },
      series: [
        { name: 'Completed', data: rows.map((row) => row.completed || 0) },
        { name: 'Failed', data: rows.map((row) => row.failed || 0) },
        { name: 'Skipped', data: rows.map((row) => row.skipped || 0) },
      ],
    };
  }, [ops?.steps, palette]);

  const opsStepDurationOptions = useMemo(() => {
    const rows = ops?.steps || [];
    return {
      ...chartBase('column'),
      colors: [palette.blue, palette.amber],
      xAxis: {
        categories: rows.map((row) => labelFromKey(row.stepName)),
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        title: { text: 'ms' },
        gridLineDashStyle: 'Dash',
      },
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: { shared: true, valueSuffix: ' ms' },
      plotOptions: { column: { borderRadius: 4 } },
      series: [
        { name: 'Average', data: rows.map((row) => row.avgDurationMs || 0) },
        { name: 'P90', data: rows.map((row) => row.p90DurationMs || 0) },
      ],
    };
  }, [ops?.steps, palette]);

  const opsTrendOptions = useMemo(() => {
    const pipelineRows = ops?.pipeline?.trend || [];
    const syncRows = ops?.sync?.trend || [];
    const periods = Array.from(new Set([...pipelineRows.map((row) => row.period), ...syncRows.map((row) => row.period)])).sort((a, b) => a.localeCompare(b));
    const pipelineByPeriod = new Map(pipelineRows.map((row) => [row.period, row]));
    const syncByPeriod = new Map(syncRows.map((row) => [row.period, row]));
    return {
      ...chartBase('line'),
      chart: { ...chartBase('line').chart, zoomType: 'x' },
      xAxis: {
        categories: periods,
        labels: { style: { fontSize: '11px' } },
      },
      yAxis: {
        min: 0,
        allowDecimals: false,
        title: { text: null },
        gridLineDashStyle: 'Dash',
      },
      legend: { itemStyle: { fontSize: '12px' } },
      tooltip: { shared: true },
      plotOptions: {
        line: { marker: { enabled: periods.length <= 45, radius: 3 }, lineWidth: 2 },
        column: { borderRadius: 4 },
      },
      series: [
        { type: 'line', name: 'Pipeline runs', data: periods.map((period) => pipelineByPeriod.get(period)?.runs || 0), color: palette.violet },
        { type: 'line', name: 'Pipeline errors', data: periods.map((period) => pipelineByPeriod.get(period)?.errors || 0), color: palette.red },
        { type: 'column', name: 'Sync failures', data: periods.map((period) => syncByPeriod.get(period)?.failed || 0), color: palette.amber },
      ],
    };
  }, [ops?.pipeline?.trend, ops?.sync?.trend, palette]);

  const insightRows = useMemo(() => insights?.insights || [], [insights?.insights]);
  const selectedInsight = useMemo(() => (
    insightRows.find((item) => item.id === selectedInsightId) || insightRows[0] || null
  ), [insightRows, selectedInsightId]);
  const selectedInsightDrilldownRows = useMemo(() => (
    normalizeInsightDrilldown(selectedInsight).slice(0, 15)
  ), [selectedInsight]);
  const selectedInsightDrilldownColumns = useMemo(() => (
    insightDrilldownColumns(selectedInsight)
  ), [selectedInsight]);

  const insightSeverityRows = useMemo(() => {
    const counts = { critical: 0, warning: 0, info: 0 };
    for (const item of insightRows) counts[item.severity || 'info'] = (counts[item.severity || 'info'] || 0) + 1;
    return Object.entries(counts).map(([key, count]) => ({ key, ...INSIGHT_SEVERITY[key], count }));
  }, [insightRows]);

  const insightSeverityOptions = useMemo(() => ({
    ...chartBase('pie'),
    colors: insightSeverityRows.map((row) => palette.severity[row.key] || row.color),
    tooltip: { pointFormat: '<b>{point.y}</b> insights' },
    plotOptions: {
      pie: {
        innerSize: '62%',
        dataLabels: {
          enabled: true,
          distance: 10,
          style: { fontSize: '11px' },
          format: '{point.name}: {point.y}',
        },
      },
    },
    series: [{
      name: 'Insights',
      data: insightSeverityRows.filter((row) => row.count > 0).map((row) => ({ name: row.label, y: row.count })),
    }],
  }), [insightSeverityRows, palette]);

  const renderOverview = () => (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Created" value={formatNumber(overview?.cards?.created?.current)} subtitle="Tickets created" icon={Calendar} delta={overview?.cards?.created?.pct} metric="created" />
        <StatCard title="Closed / Resolved" value={formatNumber(overview?.cards?.resolved?.current)} subtitle="Assigned in selected range" icon={CheckCircle2} tone="green" delta={overview?.cards?.resolved?.pct} metric="resolvedClosed" />
        <StatCard title="Open Backlog" value={formatNumber(overview?.cards?.openBacklog?.current)} subtitle="Current open and pending" icon={Clock} tone="amber" metric="openBacklog" />
        <StatCard title="Overdue Risk" value={formatNumber(overview?.cards?.overdue?.current)} subtitle="Open tickets past dueBy" icon={ShieldAlert} tone={overview?.cards?.overdue?.current > 0 ? 'red' : 'green'} metric="overdueRisk" />
        <StatCard title="Net Change" value={formatNumber(overview?.cards?.netChange?.current)} subtitle="Created minus closed/resolved" icon={RefreshCw} tone="slate" delta={overview?.cards?.netChange?.pct} metric="netChange" />
        <StatCard title="Avg Resolution" value={formatHours(overview?.cards?.avgResolutionHours?.current)} subtitle={`${formatNumber(overview?.cards?.avgResolutionHours?.sampleSize)} sampled tickets`} icon={Gauge} tone="purple" metric="avgResolution" />
        <StatCard title="CSAT" value={overview?.cards?.csat?.average ?? '—'} subtitle={`${formatNumber(overview?.cards?.csat?.responses)} responses`} icon={CheckCircle2} tone="green" metric="csat" />
        <StatCard title="First Response Risk" value={formatNumber(overview?.cards?.firstResponseRisk?.current)} subtitle="Open tickets past frDueBy" icon={AlertTriangle} tone="amber" metric="firstResponseRisk" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Assignment Mix" subtitle="How assigned tickets entered a technician's queue in the selected range.">
          <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]">
            <div className="relative h-72 min-w-0 sm:h-80">
              <HighchartsBlock options={assignmentMixOptions} height="100%" />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="text-center">
                  <p className="text-xl font-bold text-foreground sm:text-2xl">
                    {formatNumber(buildAssignmentMixRows(overview?.assignmentMix).reduce((sum, row) => sum + row.value, 0))}
                  </p>
                  <p className="text-xs font-semibold uppercase tracking-normal text-muted-foreground">assigned tickets</p>
                </div>
              </div>
            </div>
            <div className="min-w-0 space-y-2">
              {buildAssignmentMixRows(overview?.assignmentMix).map((row) => (
                <div key={row.key} className="min-w-0 rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: row.color }} />
                      <p className="truncate text-sm font-semibold text-foreground">{row.label}</p>
                    </div>
                    <p className="shrink-0 text-sm font-bold text-foreground">{formatNumber(row.value)}</p>
                  </div>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{row.pct}% · {row.description}</p>
                </div>
              ))}
              {((overview?.assignmentMix?.unknown || 0) > 0 || (overview?.assignmentMix?.workflowAssigned || 0) > 0) && (
                <div className="min-w-0 rounded-lg border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
                  <p>
                    <span className="font-semibold text-foreground">Assigned at creation / workflow</span> — FreshService put the ticket on its owner when it was created (workflow, automator, email rule or API), so there is no “assigned by” person to credit.
                  </p>
                  <p className="mt-1">
                    <span className="font-semibold text-foreground">Source unavailable</span> — the ticket’s activity history has not been synced yet, or the sync failed, so the assigner is not known. Neither band is a technician metric; both are excluded from self-pick and coordinator reads.
                    <MetricHint metric="assignmentMixUnknown" title="Unattributed assignments" className="ml-1 align-middle" />
                  </p>
                </div>
              )}
            </div>
          </div>
        </Panel>
        {(overview?.tagBreakdown?.rows?.length || 0) > 0 && (
          <Panel title="Tag Demand" subtitle={`Created in range per tag - ${overview.tagBreakdown.taggedPct}% of range tickets carry at least one tag.`}>
            <div className="space-y-1.5">
              {overview.tagBreakdown.rows.map((row) => (
                <div key={row.id} className="flex items-center gap-2 text-sm">
                  <span className="truncate font-medium text-foreground/85">{row.name}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{formatNumber(row.created)} created</span>
                  <span className="shrink-0 tabular-nums text-xs text-amber-600 dark:text-amber-300">{row.open} open</span>
                </div>
              ))}
              {overview.tagBreakdown.untagged > 0 && (
                <div className="flex items-center gap-2 border-t border-border/60 pt-1.5 text-xs text-muted-foreground/75">
                  <span>Untagged</span>
                  <span className="ml-auto tabular-nums">{formatNumber(overview.tagBreakdown.untagged)}</span>
                </div>
              )}
            </div>
          </Panel>
        )}
        <Panel title="Data Quality" subtitle="Coverage labels prevent sparse fields from looking more precise than they are.">
          <div className="grid gap-3 sm:grid-cols-2">
            <StatCard title="Range Tickets" value={formatNumber(overview?.dataQuality?.rangeTicketCount)} icon={Info} tone="slate" metric="rangeTickets" />
            <StatCard title="Resolution Coverage" value={`${overview?.dataQuality?.resolutionTimeCoverage ?? 0}%`} icon={Gauge} tone="green" metric="resolutionCoverage" />
            <StatCard title="CSAT Samples" value={formatNumber(overview?.dataQuality?.csatSampleCount)} icon={CheckCircle2} tone="purple" metric="csatSamples" />
            <StatCard title="Classified" value={formatNumber(overview?.dataQuality?.canonicalClassifiedCount || 0)} subtitle="Canonical category/subcategory" icon={CheckCircle2} tone="green" metric="classifiedCanonical" />
            <StatCard title="Legacy Fallback" value={formatNumber(overview?.dataQuality?.legacyFallbackCount || 0)} subtitle="Using mirrored or legacy fields" icon={Info} tone="amber" metric="legacyFallback" />
            <StatCard title="Review Needed" value={formatNumber(overview?.dataQuality?.categoryReviewNeededCount || 0)} subtitle="Weak or flagged category fit" icon={AlertTriangle} tone="amber" metric="categoryReviewNeeded" />
            <StatCard title="Unclassified" value={formatNumber(overview?.dataQuality?.unclassifiedCount || 0)} subtitle="No usable category value" icon={XCircle} tone="red" metric="unclassified" />
          </div>
          {(overview?.firstResponse?.coveragePct ?? 0) >= 30 ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <StatCard
                title="Median First Response"
                value={overview.firstResponse.medianHours === null ? '—' : `${overview.firstResponse.medianHours}h`}
                subtitle={`n=${overview.firstResponse.sampleSize} (${overview.firstResponse.coveragePct}% coverage)`}
                icon={Gauge}
                tone="green"
                metric="medianFirstResponse"
              />
              <StatCard
                title="P90 First Response"
                value={overview.firstResponse.p90Hours === null ? '—' : `${overview.firstResponse.p90Hours}h`}
                subtitle="90% of first replies were faster"
                icon={Gauge}
                tone="amber"
                metric="p90FirstResponse"
              />
              <StatCard
                title="Origin Split"
                value={`${formatNumber(overview?.originMix?.ticketpulse || 0)} / ${formatNumber(overview?.originMix?.freshservice || 0)}`}
                subtitle="TP-born / FreshService-born (created in range)"
                icon={Info}
                tone="slate"
                metric="originSplit"
              />
            </div>
          ) : (
            <p className="mt-3 rounded-lg border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
              First-response analytics unlock at 30% coverage — currently {overview?.firstResponse?.coveragePct ?? 0}% of range tickets carry a first-response timestamp
              (populates from FreshService stats on sync; run a backfill under Settings → Backfill to fill history).
              Origin split: {formatNumber(overview?.originMix?.ticketpulse || 0)} TP-born / {formatNumber(overview?.originMix?.freshservice || 0)} FS-born.
            </p>
          )}
        </Panel>
      </div>
    </div>
  );

  const renderDemand = () => (
    <div className="space-y-4">
      <Panel title="Created vs Closed / Resolved" subtitle="Resolved count uses tickets assigned in the same period because historical closedAt/resolvedAt coverage is sparse.">
        <div className="h-64 sm:h-80">
          <HighchartsBlock options={demandTrendOptions} height="100%" />
        </div>
        <NoiseRepeatsLine breakdowns={demand?.breakdowns} excludeNoise={excludeNoise} />
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={<span className="inline-flex items-center gap-1.5">Requester Hotspots <MetricHint metric="requesterHotspots" /></span>}>
          <HotspotRankedBars data={demand?.breakdowns?.requester || []} compact />
        </Panel>
        <Panel title="Source Mix">
          <CategoricalBars data={demand?.breakdowns?.source || []} />
        </Panel>
        <Panel title="Priority Mix">
          <CategoricalBars data={demand?.breakdowns?.priority || []} />
        </Panel>
        {/* QA 09-18 #2: how tickets actually arrived — not the source an agent
            picked. Field Equipment's "Email 341" was mostly agents logging
            tickets by hand with Source = Email. */}
        <Panel
          title="Intake method"
          subtitle={demand?.breakdowns?.intake?.total
            ? `${demand.breakdowns.intake.emailedPct}% e-mailed in by requesters · ${demand.breakdowns.intake.agentLoggedPct}% logged by agents (${formatNumber(demand.breakdowns.intake.total)} created in range)`
            : 'Who created each ticket and how it arrived'}
        >
          <IntakeBreakdown intake={demand?.breakdowns?.intake} />
        </Panel>
      </div>
      {/* QA 11-24 #2: where demand comes from, by the requester's department or city. */}
      <TicketsByDepartment params={params} ChartBlock={HighchartsBlock} isMobile={isMobile} palette={palette} />
    </div>
  );

  const renderCategoryMapControls = () => {
    if (!isCategoryMapPage) return null;
    const hasFrames = categoryTimelinePeriods.length > 0;
    const periodTotal = mapTimelineEnabled && activeCategoryPeriod
      ? (categoryTimelineStats.totalByPeriod.get(activeCategoryPeriod) || 0)
      : 0;
    const goToFrame = (nextIndex) => {
      if (!hasFrames || agentPortfolioLensEnabled) return;
      setCategoryMapTemporalMode('period');
      setCategoryMapPlaying(false);
      setCategoryMapFrameIndex(Math.max(0, Math.min(nextIndex, categoryTimelinePeriods.length - 1)));
    };

    return (
      <Panel
        title="Map Timeline"
        subtitle={mapTimelineEnabled && activeCategoryPeriod
          ? `${formatNumber(periodTotal)} tickets created in ${activeCategoryPeriod}.`
          : agentPortfolioLensEnabled
            ? `${selectedCategoryAgent.name} personal heatmap uses the selected range.`
            : 'Full selected range view.'}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/50 p-1">
              {[
                ['range', 'Range'],
                ['period', 'Timeline'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  disabled={value === 'period' && agentPortfolioLensEnabled}
                  onClick={() => {
                    if (value === 'period' && agentPortfolioLensEnabled) return;
                    setCategoryMapTemporalMode(value);
                    if (value === 'range') setCategoryMapPlaying(false);
                  }}
                  className={`h-8 rounded-md px-3 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    categoryMapTemporalMode === value
                      ? 'bg-foreground text-background shadow-sm'
                      : 'text-muted-foreground hover:bg-card'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-border bg-muted/50 p-1">
              {[
                ['pressure', 'Pressure'],
                ['demand', 'Demand'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setCategoryMapColorMode(value)}
                  className={`h-8 rounded-md px-3 text-xs font-bold transition ${
                    categoryMapColorMode === value
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-muted-foreground hover:bg-card'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      >
        <div className="grid gap-3 lg:grid-cols-[auto_minmax(0,1fr)_auto] lg:items-center">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => goToFrame(activeCategoryFrameIndex - 1)}
              disabled={!hasFrames || agentPortfolioLensEnabled}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-foreground/85 hover:bg-muted/50 disabled:opacity-40"
              title="Previous period"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!hasFrames) return;
                setCategoryMapTemporalMode('period');
                setCategoryMapFrameIndex((current) => current ?? 0);
                setCategoryMapPlaying((playing) => !playing);
              }}
              disabled={!hasFrames || agentPortfolioLensEnabled}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-500/20 disabled:opacity-40"
              title={categoryMapPlaying ? 'Pause timeline' : 'Play timeline'}
            >
              {categoryMapPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => goToFrame(activeCategoryFrameIndex + 1)}
              disabled={!hasFrames || agentPortfolioLensEnabled}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-foreground/85 hover:bg-muted/50 disabled:opacity-40"
              title="Next period"
            >
              <SkipForward className="h-4 w-4" />
            </button>
          </div>

          <label className="min-w-0">
            <span className="mb-1 flex items-center justify-between gap-3 text-xs font-semibold text-muted-foreground">
              <span>{activeCategoryPeriod || 'No period data'}</span>
              <span>{hasFrames ? `${activeCategoryFrameIndex + 1} / ${categoryTimelinePeriods.length}` : '0 / 0'}</span>
            </span>
            <input
              type="range"
              min="0"
              max={Math.max(0, categoryTimelinePeriods.length - 1)}
              value={activeCategoryFrameIndex}
              disabled={!hasFrames || agentPortfolioLensEnabled}
              onChange={(event) => goToFrame(Number(event.target.value))}
              className="w-full accent-blue-600"
            />
          </label>

          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:w-80">
            <div className="rounded-lg border border-border bg-muted/50 px-3 py-2">
              <p className="font-bold text-foreground">{formatNumber(categories?.summary?.totalCreated || 0)}</p>
              <p className="font-semibold uppercase tracking-normal text-muted-foreground">Range</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/50 px-3 py-2">
              <p className="font-bold text-foreground">{agentPortfolioLensEnabled ? '—' : formatNumber(periodTotal)}</p>
              <p className="font-semibold uppercase tracking-normal text-muted-foreground">Frame</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/50 px-3 py-2">
              <p className="font-bold text-foreground">{categoryMapColorMode === 'pressure' ? 'Pressure' : 'Demand'}</p>
              <p className="font-semibold uppercase tracking-normal text-muted-foreground">Color</p>
            </div>
          </div>
        </div>
        {agentPortfolioLensEnabled && (
          <p className="mt-2 rounded-lg border border-blue-100 dark:border-blue-500/20 bg-blue-50 dark:bg-blue-500/15 px-3 py-2 text-xs text-blue-700 dark:text-blue-200">
            The timeline pauses while the personal-heatmap lens is active (the two would tell conflicting stories).
            Switch the agent lens to <span className="font-semibold">Team share</span> — or clear it — to animate the map again.
          </p>
        )}
      </Panel>
    );
  };

  const renderCategories = () => {
    const selectedRows = selectedCategory?.recentTickets || [];
    const mapFocusType = mapFocusCategory?.nodeType === 'category'
      ? 'Top category'
      : mapFocusCategory?.nodeType === 'subcategoryGroup'
        ? 'Small subcategory group'
        : mapFocusCategory?.subcategoryName
          ? 'Subcategory'
          : 'Category';
    const mapFocusAutoFailureRate = mapFocusCategory?.automationRuns
      ? (mapFocusCategory.automationFailureRatePct ?? Math.round(((mapFocusCategory.automationFailures || 0) / mapFocusCategory.automationRuns) * 100))
      : 0;
    const mapFocusCreated = agentPortfolioLensEnabled
      ? (mapFocusCategory?.agentCreated ?? mapFocusCategory?.created)
      : (mapTimelineEnabled
        ? getCategoryTimelineCount(mapFocusCategory)
        : mapFocusCategory?.created);
    const mapFocusCreatedLabel = agentPortfolioLensEnabled
      ? `${firstName(selectedCategoryAgent.name)} created`
      : (mapTimelineEnabled && activeCategoryPeriod
        ? `Created (${activeCategoryPeriod})`
        : 'Created');

    return (
      <div className="space-y-4">
        {legacyMode && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
            This workspace is still using legacy Freshservice category values. Subcategory hierarchy and canonical coverage metrics stay hidden until this workspace is migrated.
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard title="Created Demand" value={formatNumber(categories?.summary?.totalCreated)} subtitle="Tickets created in range" icon={Tags} metric="categoriesCreatedDemand" />
          <StatCard title="Open in Categories" value={formatNumber(categories?.summary?.open)} subtitle={`${formatNumber(categories?.summary?.overdue || 0)} overdue`} icon={Clock} tone={(categories?.summary?.overdue || 0) > 0 ? 'amber' : 'green'} metric="categoriesOpen" />
          <StatCard title="Review Needed" value={formatNumber(categories?.summary?.reviewNeeded)} subtitle="Taxonomy fit or migration review" icon={AlertTriangle} tone={(categories?.summary?.reviewNeeded || 0) > 0 ? 'amber' : 'green'} metric="categoriesReviewNeeded" />
          <StatCard title="Automation Failures" value={formatNumber(categories?.summary?.automationFailures)} subtitle={`${formatNumber(categories?.summary?.automationRuns || 0)} category-linked runs`} icon={RefreshCw} tone={(categories?.summary?.automationFailures || 0) > 0 ? 'red' : 'green'} metric="categoriesAutomationFailures" />
        </div>

        {renderCategoryMapControls()}

        <Panel
          title={isCategoryMapPage ? 'Category Map Explorer' : (legacyMode ? 'Legacy Category Map' : 'Category / Subcategory Map')}
          subtitle={agentPortfolioLensEnabled
            ? `Size and color show ${selectedCategoryAgent.name}'s own category mix in the selected range.`
            : (mapTimelineEnabled && activeCategoryPeriod
              ? `Size shows created demand in ${activeCategoryPeriod}. Color follows the selected map mode.`
              : 'Size shows created demand. Color shows pressure from open backlog, overdue tickets, review-needed flags, and automation failures.')}
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              {isCategoryMapPage ? (
                <Link
                  to="/analytics?tab=categories"
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-bold text-foreground/85 hover:bg-muted/50"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Analytics
                </Link>
              ) : (
                <>
                  <Link
                    to={categoryMapRoute}
                    className="inline-flex h-9 items-center gap-2 rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 px-3 text-xs font-bold text-blue-700 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-500/20"
                  >
                    <Maximize2 className="h-4 w-4" />
                    Expand
                  </Link>
                  <a
                    href={categoryMapRoute}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-foreground/85 hover:bg-muted/50"
                    title="Open category map in a new tab"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </>
              )}
              <div className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground/85 shadow-sm">
                <label htmlFor="analytics-map-effects" className="cursor-pointer">Live effects</label>
                <Switch
                  id="analytics-map-effects"
                  checked={mapEffectsEnabled === true}
                  onCheckedChange={() => setMapEffectsEnabled((enabled) => !enabled)}
                />
              </div>
            </div>
          )}
        >
          <div className="mb-3 grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="rounded-lg border border-border bg-muted/50 p-3">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="text-sm font-bold text-foreground">Agent Lens</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {selectedCategoryAgent
                      ? agentPortfolioLensEnabled
                        ? `Showing ${firstName(selectedCategoryAgent.name)}'s personal category heatmap.`
                        : `Showing ${firstName(selectedCategoryAgent.name)}'s share of team category volume.`
                      : 'Select an agent to recolor the map by that agent\'s share of each category.'}
                  </p>
                </div>
                {selectedCategoryAgent && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-border bg-card p-1">
                      {[
                        ['teamShare', 'Team share'],
                        ['portfolio', 'Personal heatmap'],
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => {
                            setCategoryAgentLensMode(value);
                            if (value === 'portfolio') {
                              setCategoryMapTemporalMode('range');
                              setCategoryMapPlaying(false);
                            }
                          }}
                          className={`h-8 rounded-md px-3 text-xs font-bold transition ${
                            categoryAgentLensMode === value
                              ? 'bg-blue-600 text-white shadow-sm'
                              : 'text-muted-foreground hover:bg-muted/50'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCategoryAgentId('all')}
                      className="h-8 rounded-md bg-card px-2.5 text-xs font-semibold text-foreground/85 ring-1 ring-border hover:bg-muted"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>
              <div className="relative mt-3">
                <svg className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/75" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <input
                  type="search"
                  value={agentLensQuery}
                  onChange={(e) => setAgentLensQuery(e.target.value)}
                  placeholder="Filter members by name…"
                  aria-label="Filter members"
                  className="tp-focus-ring w-full rounded-lg border border-border bg-card py-1.5 pl-8 pr-3 text-xs placeholder:text-muted-foreground/75"
                />
              </div>
              <div className={`mt-2 grid grid-cols-2 gap-2 overflow-y-auto pr-1 [scrollbar-width:thin] sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 ${
                isCategoryMapPage ? 'max-h-[30rem]' : 'max-h-[19rem]'
              }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedCategoryAgentId('all')}
                  className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-2 text-left transition ${
                    selectedCategoryAgentId === 'all'
                      ? 'border-foreground bg-foreground text-background shadow-sm'
                      : 'border-border bg-card text-foreground/85 hover:border-blue-200 dark:hover:border-blue-500/30 hover:bg-blue-50/50 dark:hover:bg-blue-500/10'
                  }`}
                >
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                    selectedCategoryAgentId === 'all'
                      ? 'bg-background/15 text-background ring-1 ring-background/25'
                      : 'bg-muted text-muted-foreground ring-1 ring-border'
                  }`}
                  >
                    ALL
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-bold">Team</span>
                    <span className={`block truncate text-[10px] font-semibold ${
                      selectedCategoryAgentId === 'all' ? 'text-background/80' : 'text-muted-foreground'
                    }`}
                    >
                      Full map
                    </span>
                  </span>
                </button>
                {filteredAgentRows.map((agent) => {
                  const key = categoryAgentKey(agent);
                  const selected = selectedCategoryAgentId === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedCategoryAgentId(key)}
                      title={`${agent.name}: ${formatNumber(agent.totalCreated)} created, ${formatSharePct(agent.teamSharePct)}`}
                      className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-2 text-left transition ${
                        selected
                          ? 'border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/15 shadow-sm'
                          : 'border-border bg-card hover:border-blue-200 dark:hover:border-blue-500/30 hover:bg-blue-50/50 dark:hover:bg-blue-500/10'
                      }`}
                    >
                      <AgentAvatar name={agent.name} photoUrl={agent.photoUrl || photoOf(agent.technicianId)} />
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-bold text-foreground">{firstName(agent.name)}</span>
                        <span className="block truncate text-[10px] font-semibold text-muted-foreground">
                          {formatNumber(agent.totalCreated)} · {formatSharePct(agent.teamSharePct)}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {agentLensQuery.trim() && filteredAgentRows.length === 0 && (
                  <p className="col-span-full px-1 py-2 text-xs text-muted-foreground/75">No member matches “{agentLensQuery.trim()}”.</p>
                )}
              </div>
            </div>
            <div className="self-start overflow-hidden rounded-lg border border-border bg-card p-3 xl:max-h-[16.5rem]">
              <p className="text-sm font-bold text-foreground">
                {selectedCategoryAgent
                  ? agentPortfolioLensEnabled
                    ? `${selectedCategoryAgent.name} heatmap mix`
                    : `${selectedCategoryAgent.name} team share`
                  : 'Team category mix'}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {selectedCategoryAgent
                  ? `${formatNumber(selectedCategoryAgent.totalCreated)} created tickets in this range.`
                  : 'Choose an agent to see their strongest top categories.'}
              </p>
              <div className="mt-3 max-h-[12.25rem] space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin]">
                {(selectedCategoryAgent ? selectedAgentTopCategories : (categories?.hierarchy || []).filter((row) => !row.parent).slice(0, 5)).map((row) => {
                  const count = selectedCategoryAgent ? row.count : (row.custom?.created ?? row.value ?? 0);
                  const pct = selectedCategoryAgent
                    ? (selectedCategoryAgent.totalCreated ? (count / selectedCategoryAgent.totalCreated) * 100 : 0)
                    : (categories?.summary?.totalCreated ? (count / categories.summary.totalCreated) * 100 : 0);
                  return (
                    <button
                      key={row.key || row.id}
                      type="button"
                      onClick={() => setSelectedCategoryKey(row.key || row.id)}
                      className="w-full rounded-md bg-muted/50 px-2 py-1.5 text-left ring-1 ring-border hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:ring-blue-200 dark:hover:ring-blue-500/30"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold text-foreground">{row.name}</span>
                        <span className="shrink-0 font-bold text-foreground">{formatSharePct(pct)}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                        <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {mapFocusCategory && (
            <div className="mb-3 rounded-lg border border-border bg-card px-3 py-2 shadow-sm">
              <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-foreground">{mapFocusCategory.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {hoveredCategory ? 'Map focus' : 'Selected focus'} · {mapFocusType}
                  </p>
                </div>
                <div className="grid grid-cols-4 gap-2 text-center text-xs sm:grid-cols-6 lg:min-w-[32rem]">
                  {[
                    [mapFocusCreatedLabel, formatNumber(mapFocusCreated)],
                    ['Open', formatNumber(mapFocusCategory.open || 0)],
                    ['Overdue', formatNumber(mapFocusCategory.overdue || 0)],
                    ['Review', formatNumber(mapFocusCategory.reviewNeeded || 0)],
                    ['Auto fail', `${mapFocusAutoFailureRate}%`],
                    ['Rebounds', formatNumber(mapFocusCategory.automationRebounds || 0)],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-md bg-muted/50 px-2 py-1 ring-1 ring-border">
                      <p className="font-bold text-foreground">{value}</p>
                      <p className="text-[10px] font-semibold uppercase tracking-normal text-muted-foreground">{label}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          {(categories?.hierarchy || []).length > 0
            ? <HighchartsBlock options={categoryHierarchyOptions} height={isCategoryMapPage ? (isMobile ? '34rem' : '78vh') : (isMobile ? '24rem' : '38rem')} stabilizeLayout />
            : <EmptyState />}
          {supplementalCategoryRows.length > 0 && (
            <div className="mt-3 rounded-lg border border-border bg-muted/50 p-3">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="text-sm font-bold text-foreground">Small Subcategories</p>
                  <p className="text-xs text-muted-foreground">
                    Supplemental list for boxes that are too small or too crowded to read cleanly on the map.
                  </p>
                </div>
              </div>
              <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {supplementalCategoryRows.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => setSelectedCategoryKey(row.key)}
                    className={`rounded-lg border px-3 py-2 text-left transition ${
                      selectedCategory?.key === row.key
                        ? 'border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/15'
                        : 'border-border bg-card hover:border-blue-200 dark:hover:border-blue-500/30 hover:bg-blue-50/50 dark:hover:bg-blue-500/10'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">{row.subcategoryName || row.name}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.categoryName}</p>
                      </div>
                      <div className="shrink-0 text-right text-xs">
                        <p className="font-bold text-foreground">{formatNumber(row.created)}</p>
                        <p className="font-semibold text-muted-foreground">{formatSharePct(row.createdPct || 0)}</p>
                      </div>
                    </div>
                    {selectedCategoryAgent && (
                      <p className="mt-2 rounded-md bg-muted/50 px-2 py-1 text-xs font-semibold text-blue-700 dark:text-blue-200 ring-1 ring-border">
                        {selectedCategoryAgent.name.split(' ')[0]}: {formatNumber(row.agentCount)} · {agentPortfolioLensEnabled
                          ? `${formatSharePct(row.agentPortfolioPct || 0)} of their tickets`
                          : `${formatSharePct(row.agentSharePct || 0)} of this subcategory`}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          {selectedCategory && (
            <div className="mt-3 rounded-lg border border-border bg-muted/50 p-3">
              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-foreground">{selectedCategory.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Selected category from the map or pressure chart</p>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 xl:grid-cols-8">
                  {[
                    ['Created', formatNumber(selectedCategory.created)],
                    ['Open', formatNumber(selectedCategory.open)],
                    ['Overdue', formatNumber(selectedCategory.overdue)],
                    ['P90', selectedCategory.p90ResolutionHours === null ? '—' : `${selectedCategory.p90ResolutionHours}h`],
                    ['CSAT', selectedCategory.csatAverage === null ? '—' : `${selectedCategory.csatAverage} (${selectedCategory.csatResponses})`],
                    ['Review', formatNumber(selectedCategory.reviewNeeded)],
                    ['Auto fail', `${selectedCategory.automationFailureRatePct}%`],
                    ['Rebounds', formatNumber(selectedCategory.automationRebounds)],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-md bg-card px-2 py-1.5 text-center shadow-sm ring-1 ring-border">
                      <p className="font-bold text-foreground">{value}</p>
                      <p className="text-[10px] font-semibold uppercase tracking-normal text-muted-foreground">{label}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </Panel>

        <div className="grid gap-4 xl:grid-cols-2">
          <Panel title="Demand Heatmap" subtitle="Top category/subcategory paths by selected time resolution.">
            {(categories?.trend || []).length ? <HighchartsBlock options={categoryTrendOptions} height={isMobile ? '20rem' : '24rem'} /> : <EmptyState />}
          </Panel>
          <Panel title="Pressure Map" subtitle="Created demand vs. resolution tail; bubble size is current open backlog.">
            {(categories?.pressure || []).length ? <HighchartsBlock options={categoryPressureOptions} height={isMobile ? '20rem' : '24rem'} /> : <EmptyState />}
          </Panel>
        </div>

        <Panel title="Assignment Path" subtitle="Flow from assignment source through category into automation outcome. Technician names are intentionally omitted.">
          {(categories?.assignmentFlow || []).length ? <HighchartsBlock options={categorySankeyOptions} height={isMobile ? '20rem' : '26rem'} /> : <EmptyState />}
        </Panel>

        <Panel title="Category Drilldown" subtitle="Click a row to focus the charts and selected-category panel.">
          <SimpleTable
            rows={categories?.rows || []}
            maxHeight="max-h-[30rem]"
            columns={[
              {
                key: 'name',
                label: 'Category',
                render: (row) => (
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryKey(row.key)}
                    className={`text-left font-semibold ${selectedCategory?.key === row.key ? 'text-blue-700 dark:text-blue-200' : 'text-foreground hover:text-blue-700 dark:hover:text-blue-200'}`}
                  >
                    {row.name}
                  </button>
                ),
              },
              { key: 'created', label: 'Created', render: (row) => formatNumber(row.created) },
              { key: 'open', label: 'Open', render: (row) => formatNumber(row.open) },
              { key: 'overdue', label: 'Overdue', render: (row) => formatNumber(row.overdue) },
              { key: 'p90ResolutionHours', label: 'P90 Res.', render: (row) => row.p90ResolutionHours === null ? '—' : `${row.p90ResolutionHours}h (${row.resolutionSample})` },
              { key: 'csatAverage', label: 'CSAT', render: (row) => row.csatAverage === null ? '—' : `${row.csatAverage} (${row.csatResponses})` },
              { key: 'automationFailureRatePct', label: 'Auto Fail', render: (row) => `${row.automationFailureRatePct}%` },
              { key: 'reviewNeeded', label: 'Review', render: (row) => formatNumber(row.reviewNeeded) },
            ]}
          />
        </Panel>

        <Panel title="Recent Tickets in Selected Category">
          <SimpleTable
            rows={selectedRows}
            columns={[
              {
                key: 'freshserviceTicketId',
                label: 'Ticket',
                render: (row) => (row.id ? (
                  <a href={`/tickets/${row.id}`} target="_blank" rel="noopener noreferrer" className="tp-focus-ring rounded text-blue-600 dark:text-blue-300 hover:underline">
                    {row.displayRef || row.freshserviceTicketId || '—'}
                  </a>
                ) : (row.freshserviceTicketId || '—')),
              },
              {
                key: 'subject',
                label: 'Subject',
                render: (row) => (row.id ? (
                  <a href={`/tickets/${row.id}`} target="_blank" rel="noopener noreferrer" className="tp-focus-ring rounded hover:text-blue-700 dark:hover:text-blue-200 hover:underline">
                    {row.subject}
                  </a>
                ) : row.subject),
              },
              { key: 'status', label: 'Status' },
              { key: 'assignedTechName', label: 'Owner', render: (row) => row.assignedTechName || 'Unassigned' },
              { key: 'requesterName', label: 'Requester', render: (row) => row.requesterName || row.requesterEmail || 'Unknown' },
              { key: 'createdAt', label: 'Created', render: (row) => formatDateTime(row.createdAt) },
            ]}
          />
        </Panel>
      </div>
    );
  };

  const renderTeam = () => (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Balance Score" value={formatNumber(team?.summary?.balanceScore)} subtitle="Adjusted for leave days" icon={Gauge} tone="green" metric="balanceScore" />
        <StatCard title="Avg Assigned" value={formatNumber(team?.summary?.avgAssignedPerTech)} subtitle="Per active technician" icon={Users} metric="avgAssignedPerTech" />
        <StatCard title="Avg / Available Day" value={formatNumber(team?.summary?.avgAssignedPerAvailableDay)} subtitle={`${formatNumber(team?.summary?.rangeBusinessDays || 0)} weekdays in range`} icon={BarChart3} tone="amber" metric="avgPerAvailableDay" />
        <StatCard title="Open > 24h" value={formatNumber((team?.summary?.openAgeBuckets?.over24h || 0))} subtitle="Current open queue" icon={Clock} tone="red" metric="openOver24h" />
      </div>
      {(team?.summary?.excludedFromDistribution || 0) > 0 && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
          {formatNumber(team.summary.excludedFromDistribution)} range ticket{team.summary.excludedFromDistribution === 1 ? '' : 's'} are excluded from the active-team distribution because they are unassigned or assigned outside the visible active team.
        </div>
      )}
      <Panel
        title="Manager Filters"
        subtitle="Filter the agent-level analytics before reviewing the table and visuals."
      >
        <div className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="search"
              value={teamSearch}
              onChange={(e) => setTeamSearch(e.target.value)}
              placeholder="Search agent..."
              className="h-9 min-w-0 flex-1 rounded-lg border border-input px-3 text-sm"
            />
            <select
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-3 text-sm"
            >
              <option value="all">All agents</option>
              <option value="onLeave">Has leave in range</option>
              <option value="highOpen">20+ in queue (open + pending)</option>
              <option value="highRejected">Has rejected tickets</option>
            </select>
            <select
              value={teamTimelineMetric}
              onChange={(e) => setTeamTimelineMetric(e.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-3 text-sm"
              title="Timeline metric"
            >
              {TEAM_TIMELINE_METRICS.map((metric) => (
                <option key={metric.key} value={metric.key}>{metric.label}</option>
              ))}
            </select>
            {selectedTeamIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedTeamIds([])}
                className="h-9 rounded-lg border border-input px-3 text-sm font-semibold text-foreground/85 hover:bg-muted/50"
              >
                Clear selected
              </button>
            )}
          </div>
          <div className="rounded-lg border border-border bg-muted/50 p-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground">Agent focus</p>
                <p className="text-xs text-muted-foreground">
                  {selectedTeamIds.length
                    ? `${selectedTeamIds.length} focused agent${selectedTeamIds.length === 1 ? '' : 's'} driving the charts and table.`
                    : `${formatNumber(teamPickerRows.length)} matching active agents included.`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => focusTopAgents('openNow')}
                  className="rounded-lg border border-input bg-card px-3 py-1.5 text-xs font-semibold text-foreground/85 hover:bg-muted"
                >
                  Top open
                </button>
                <button
                  type="button"
                  onClick={() => focusTopAgents('assignedPerAvailableDay')}
                  className="rounded-lg border border-input bg-card px-3 py-1.5 text-xs font-semibold text-foreground/85 hover:bg-muted"
                >
                  Top load rate
                </button>
                <button
                  type="button"
                  onClick={() => setShowTeamPicker((value) => !value)}
                  className="rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 px-3 py-1.5 text-xs font-bold text-blue-700 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-500/20"
                >
                  {showTeamPicker ? 'Hide selector' : 'Choose agents'}
                </button>
              </div>
            </div>

            {selectedTeamRows.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {selectedTeamRows.map((row) => (
                  <button
                    key={row.technicianId}
                    type="button"
                    onClick={() => toggleTeamSelection(row.technicianId)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 dark:border-blue-500/30 bg-card px-2.5 py-1 text-xs font-semibold text-blue-700 dark:text-blue-200 shadow-sm hover:bg-blue-50 dark:hover:bg-blue-500/15"
                    title={`Remove ${row.name} from focused agents`}
                  >
                    {row.name}
                    <span className="text-blue-400">x</span>
                  </button>
                ))}
              </div>
            )}

            {showTeamPicker && (
              <div className="mt-3 grid max-h-72 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {teamPickerRows.map((row) => {
                  const selected = selectedTeamIds.includes(row.technicianId);
                  return (
                    <button
                      key={row.technicianId}
                      type="button"
                      onClick={() => toggleTeamSelection(row.technicianId)}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        selected
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-500/15 ring-2 ring-blue-100 dark:ring-blue-500/30'
                          : 'border-border bg-card hover:border-blue-200 dark:hover:border-blue-500/30 hover:bg-card'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-2">
                          <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-bold text-foreground">{row.name}</p>
                            <p className="mt-0.5 text-xs text-muted-foreground">{row.assigned} assigned · {row.openNow} open · {row.pendingNow || 0} pending</p>
                          </div>
                        </div>
                        {(() => {
                          const active = (row.openNow || 0) + (row.pendingNow || 0);
                          return (
                            <span
                              title={metricHintText('agentLoadStatus')}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                active >= 30 ? 'bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200'
                                  : active >= 15 ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200'
                                    : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                              }`}
                            >
                              {active >= 30 ? 'High' : active >= 15 ? 'Watch' : 'OK'}
                            </span>
                          );
                        })()}
                      </div>
                      {/* Picker chips sit inside a <button>, so the metric
                          hints ride as title/aria text rather than nested
                          popover buttons (QA 08-17 #5). */}
                      <div className="mt-3 grid grid-cols-3 gap-1 text-center text-[11px]">
                        {[
                          [row.assignedPerAvailableDay ?? '—', 'rate', 'agentAssignedPerAvailableDay'],
                          [row.rejected, 'reject', 'agentRejected'],
                          [row.leaveDays, 'leave', 'agentLeaveDays'],
                        ].map(([value, label, metricKey]) => (
                          <div key={label} className="rounded bg-muted px-1.5 py-1" title={metricHintText(metricKey)}>
                            <p className="font-bold text-foreground">{value}</p>
                            <p className="text-muted-foreground" aria-label={`${label}: ${metricHintText(metricKey)}`}>{label}</p>
                          </div>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Agent focus changes every chart and table below. Chart bars and lines can still be clicked to add or remove a technician.
          </p>
        </div>
      </Panel>

      <Panel
        title="Timeline by Agent"
        subtitle={`${teamTimelineMetricLabel} over the selected date range. Use Agent focus above to compare specific technicians.`}
      >
        {teamRows.length ? <HighchartsBlock options={timelineChartOptions} height={isMobile ? '20rem' : '26rem'} /> : <EmptyState text="No agents match the current filters." />}
      </Panel>

      {/* Large rosters (40+ agents) grow teamBarChartHeight up to 1400px; the
          scroll container keeps the page calm while every agent row stays at a
          readable bar height instead of compressing (QA 08-17 #4). */}
      <div className="max-h-[40rem] overflow-y-auto settings-scrollbar">
        <div className="grid gap-4 xl:grid-cols-2">
          <Panel title="Workload by Agent" subtitle="Assigned tickets, current open queue, and closed count by agent.">
            {teamRows.length ? <HighchartsBlock options={workloadChartOptions} height={teamBarChartHeight} /> : <EmptyState text="No agents match the current filters." />}
          </Panel>
          <Panel
            title="Assignment Source by Agent"
            subtitle="Self-picked, coordinator-assigned and Ticket Pulse-assigned volume, plus two unattributed bands: assigned at creation / workflow (slate-blue) and source unavailable (grey)."
            actions={<MetricHint metric="assignmentMixUnknown" title="Unattributed assignments" />}
          >
            {teamRows.length ? <HighchartsBlock options={sourceChartOptions} height={teamBarChartHeight} /> : <EmptyState text="No agents match the current filters." />}
          </Panel>
        </div>
      </div>

      <Panel title="Team-Safe Distribution" subtitle="Sortable agent table with context metrics, not public winner/loser framing.">
        <div className="max-h-[31rem] space-y-2 overflow-auto sm:hidden">
          {teamRows.map((row) => (
            <div key={row.technicianId} className="rounded-lg border border-border bg-card p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2">
                  <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-foreground">{row.name}</p>
                    <p className="text-xs text-muted-foreground">{row.assigned} assigned · {row.openNow} open · {row.pendingNow || 0} pending · {row.closed} closed</p>
                    <p className="text-xs text-muted-foreground">{row.availableDays} available days · {row.assignedPerAvailableDay ?? '—'} / available day</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleTeamSelection(row.technicianId)}
                  className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
                    selectedTeamIds.includes(row.technicianId)
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200'
                      : 'border-border bg-muted/50 text-muted-foreground'
                  }`}
                >
                  {selectedTeamIds.includes(row.technicianId) ? 'Selected' : 'Focus'}
                </button>
              </div>
              {/* Mobile mini-stats: a full popover per cell would be per-row
                  noise, so each label carries the glossary text as a plain
                  title/aria hint instead (QA 08-17 #5). */}
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                {[
                  ['Self', row.selfPicked, 'agentSelfPicked'],
                  ['Logged', row.selfLogged || 0, 'agentSelfLogged'],
                  ['Coord.', row.coordinatorAssigned, 'agentCoordinatorAssigned'],
                  ['App', row.appAssigned, 'agentAppAssigned'],
                  ['AI share', aiShareText(row), 'agentAiShare'],
                  ['CSAT', row.csatAverage === null ? '—' : row.csatAverage, 'agentCsat'],
                  ['Leave', row.leaveDays, 'agentLeaveDays'],
                  ['WFH', row.wfhDays || 0, 'agentWfhDays'],
                  ['Avail.', row.availableDays, 'agentAvailableDays'],
                  ['Rate', row.assignedPerAvailableDay ?? '—', 'agentAssignedPerAvailableDay'],
                ].map(([label, value, metricKey]) => (
                  <div key={label} className="rounded bg-muted/50 p-2" title={metricHintText(metricKey)}>
                    <p className="text-muted-foreground" aria-label={`${label}: ${metricHintText(metricKey)}`}>{label}</p>
                    <p className="font-bold text-foreground">{value}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="hidden max-h-[31rem] overflow-auto rounded-lg border border-border sm:block">
          <table className="min-w-full divide-y divide-border text-sm">
            <thead className={STICKY_THEAD}>
              <tr>
                {TEAM_TABLE_COLUMNS.map(([key, label, metricKey]) => (
                  /* Numbers sit flush under their titles: name stays left,
                     every metric column right-aligns header + cells and the
                     long trailing labels stop wrapping (QA 07-30 #3). */
                  <th key={key} className={`px-3 py-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground whitespace-nowrap ${key === 'name' ? 'text-left' : 'text-right'}`}>
                    <span className={`inline-flex items-center gap-1 ${key === 'name' ? '' : 'flex-row-reverse'}`}>
                      <button
                        type="button"
                        onClick={() => setTeamSortKey(key)}
                        className={`inline-flex items-center gap-1 hover:text-foreground ${key === 'name' ? '' : 'flex-row-reverse'}`}
                      >
                        {label}
                        {teamSort.key === key && <span>{teamSort.direction === 'desc' ? '↓' : '↑'}</span>}
                      </button>
                      {metricKey && <MetricHint metric={metricKey} title={label} />}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60 bg-card">
              {teamRows.map((row) => (
                <tr key={row.technicianId} className="hover:bg-muted/50">
                  {TEAM_TABLE_COLUMNS.map(([key]) => (
                    key === 'name'
                      ? (
                        <td key={key} className="px-3 py-2 font-semibold text-foreground">
                          <span className="flex items-center gap-2">
                            <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} size="sm" />
                            <span className="min-w-0 truncate">{row.name}</span>
                          </span>
                        </td>
                      )
                      : <td key={key} className="px-3 py-2 text-right tabular-nums text-foreground/85">{teamCell(row, key)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title="Focused Agent Detail"
        subtitle="Optional coaching context. Hidden by default so Team Balance stays a comparison surface, not a leaderboard."
        actions={(
          <button
            type="button"
            onClick={() => setShowAgentDetails((value) => !value)}
            className="rounded-lg border border-input px-3 py-1.5 text-sm font-semibold text-foreground/85 hover:bg-muted/50"
          >
            {showAgentDetails ? 'Hide details' : 'Show details'}
          </button>
        )}
      >
        {showAgentDetails ? (
          <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {teamRows.map((row) => (
              <div key={row.technicianId} className="rounded-lg border border-border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
                      <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} size="sm" />
                      <span className="min-w-0 truncate">{row.name}</span>
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {row.assigned} assigned · {row.openNow} open · {row.pendingNow || 0} pending · {row.closed} closed
                    </p>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                    row.openNow >= 30 ? 'bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200'
                      : row.openNow >= 15 ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200'
                        : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                  }`}>
                    {row.openNow >= 30 ? 'High load' : row.openNow >= 15 ? 'Watch' : 'Normal'}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded bg-muted/50 p-2">
                    <p className="text-xs text-muted-foreground">Self</p>
                    <p className="text-sm font-bold text-foreground">{row.selfPickRatePct}%</p>
                  </div>
                  <div className="rounded bg-muted/50 p-2">
                    <p className="text-xs text-muted-foreground">Close</p>
                    <p className="text-sm font-bold text-foreground">{row.closeRatePct}%</p>
                  </div>
                  <div className="rounded bg-muted/50 p-2">
                    <p className="text-xs text-muted-foreground">Avg Res.</p>
                    <p className="text-sm font-bold text-foreground">{row.avgResolutionHours === null ? '—' : `${row.avgResolutionHours}h`}</p>
                  </div>
                </div>

                <div className="mt-3 space-y-2 text-xs text-muted-foreground">
                  <p><span className="font-semibold text-foreground">Sources:</span> {row.selfPicked} self, {row.coordinatorAssigned} coordinator, {row.appAssigned} app</p>
                  <p><span className="font-semibold text-foreground">Rejected:</span> {row.rejected} ({row.rejectionRatePct}%)</p>
                  <p><span className="font-semibold text-foreground">Available:</span> {row.availableDays} days, {row.assignedPerAvailableDay ?? '—'} assigned / available day</p>
                  <p><span className="font-semibold text-foreground">Leave:</span> {row.leaveDays} days{row.leaveHalfDays ? ` (${row.leaveHalfDays} half-day records)` : ''}</p>
                  <p><span className="font-semibold text-foreground">WFH:</span> {row.wfhDays || 0} days</p>
                  <p>
                    <span className="font-semibold text-foreground">Top categories:</span>{' '}
                    {row.topCategories?.length ? row.topCategories.map((cat) => `${cat.name} (${cat.count})`).join(', ') : 'None in range'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState text="Open focused detail only when coaching context is needed." />
        )}
      </Panel>
    </div>
  );

  const renderCapacity = () => {
    const summary = team?.summary || {};
    const rangeBusinessDays = summary.rangeBusinessDays || 0;
    const groupLabel = groupBy === 'month' ? 'month' : groupBy === 'week' ? 'week' : 'day';
    const shareOf = (row) => (capacityTotals.assigned
      ? Number((((row.assigned || 0) / capacityTotals.assigned) * 100).toFixed(1))
      : 0);
    const closeRateCell = (row) => (row.assigned
      ? `${row.closeRatePct ?? 0}% (${row.closed || 0}/${row.assigned})`
      : '—');
    const availableCell = (row) => `${row.availableDays ?? '—'} of ${formatNumber(rangeBusinessDays)}`;

    if (!capacityRows.length) {
      return <EmptyState text="No active technicians in this range." />;
    }

    return (
      <div className="space-y-4">
        {/* Team-level headline: dispersion + completion + leave-adjusted rate.
            Framed as team headroom — never a ranked individual metric. */}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            title="Balance Score"
            value={formatNumber(summary.balanceScore)}
            subtitle="Team dispersion, leave-adjusted — 100 is perfectly even"
            icon={Gauge}
            tone="green"
            metric="balanceScore"
          />
          <StatCard
            title="Assignment Spread"
            value={formatNumber(summary.spread)}
            subtitle="Tickets between the most and least assigned"
            icon={Users}
            metric="assignmentSpread"
          />
          <StatCard
            title="Team Close Rate"
            value={capacityTotals.closeRatePct === null ? '—' : `${capacityTotals.closeRatePct}%`}
            subtitle={`${formatNumber(capacityTotals.closed)} of ${formatNumber(capacityTotals.assigned)} assigned tickets closed`}
            icon={CheckCircle2}
            tone="purple"
            metric="teamCloseRate"
          />
          <StatCard
            title="Avg / Available Day"
            value={formatNumber(summary.avgAssignedPerAvailableDay)}
            subtitle={`${formatNumber(rangeBusinessDays)} weekdays in range`}
            icon={BarChart3}
            tone="amber"
            metric="avgPerAvailableDay"
          />
        </div>

        <Panel
          title="Assigned Over Time"
          subtitle={`Assigned tickets per ${groupLabel}, stacked by technician. Change the grouping with the "Trend by" control above.`}
        >
          {(team?.timeline || []).length
            ? <HighchartsBlock options={capacityTimelineOptions} height={isMobile ? '20rem' : '26rem'} />
            : <EmptyState text="No assignment timeline for this range." />}
        </Panel>

        <Panel
          title="Distribution, Completion and Leave-Adjusted Capacity"
          subtitle="Alphabetical by design — team headroom context, not a ranking."
        >
          <div className="max-h-[31rem] space-y-2 overflow-auto sm:hidden">
            {capacityRows.map((row) => (
              <div key={row.technicianId} className="rounded-lg border border-border bg-card p-3">
                <p className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} size="sm" />
                  <span className="min-w-0 truncate">{row.name}</span>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {row.assigned || 0} assigned · {formatSharePct(shareOf(row))} of team · close {closeRateCell(row)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {availableCell(row)} available days · {row.assignedPerAvailableDay ?? '—'} / available day
                </p>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-blue-500"
                    style={{ width: `${row.assigned && capacityTotals.maxAssigned ? Math.max(2, (row.assigned / capacityTotals.maxAssigned) * 100) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="hidden overflow-auto rounded-lg border border-border sm:block">
            <table className="min-w-full divide-y divide-border text-sm">
              <thead className={STICKY_THEAD}>
                <tr>
                  {[
                    ['name', 'Technician', 'text-left', null],
                    ['assigned', 'Assigned', 'text-right', 'agentAssigned'],
                    ['share', 'Share of Team', 'text-right', 'shareOfTeam'],
                    ['shareBar', '', 'text-left', null],
                    ['closeRate', 'Close Rate (N)', 'text-right', 'agentCloseRate'],
                    ['availableDays', 'Available Days', 'text-right', 'agentAvailableDays'],
                    ['assignedPerAvailableDay', 'Assigned / Avail. Day', 'text-right', 'agentAssignedPerAvailableDay'],
                  ].map(([key, label, align, metricKey]) => (
                    <th key={key} className={`whitespace-nowrap px-3 py-2 text-xs font-semibold uppercase tracking-normal text-muted-foreground ${align}`}>
                      <span className={`inline-flex items-center gap-1 ${align === 'text-right' ? 'flex-row-reverse' : ''}`}>
                        {label}
                        {metricKey && <MetricHint metric={metricKey} title={label} />}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 bg-card">
                {capacityRows.map((row) => (
                  <tr key={row.technicianId} className="hover:bg-muted/50">
                    <td className="px-3 py-2 font-semibold text-foreground">
                      <span className="flex items-center gap-2">
                        <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} size="sm" />
                        <span className="min-w-0 truncate">{row.name}</span>
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-foreground/85">{row.assigned || 0}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-foreground/85">{formatSharePct(shareOf(row))}</td>
                    <td className="w-32 px-3 py-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                        <div
                          className="h-full rounded-full bg-blue-500"
                          style={{ width: `${row.assigned && capacityTotals.maxAssigned ? Math.max(2, (row.assigned / capacityTotals.maxAssigned) * 100) : 0}%` }}
                        />
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-foreground/85">{closeRateCell(row)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-foreground/85">
                      <span title={row.leaveTypes?.length ? row.leaveTypes.map((leave) => `${leave.name}: ${leave.days}`).join('\n') : undefined}>
                        {availableCell(row)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-foreground/85">{row.assignedPerAvailableDay ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Leave adjustment: available days = the {formatNumber(rangeBusinessDays)} weekdays in this range minus each
            technician&apos;s approved leave days, so Assigned / Avail. Day compares load fairly for people who were away.
          </p>
        </Panel>

        <Panel
          title="Optional Coaching Context"
          subtitle="Hidden by default so Capacity stays a team-headroom surface, not a leaderboard."
          actions={(
            <button
              type="button"
              onClick={() => setShowCapacityCoaching((value) => !value)}
              className="rounded-lg border border-input px-3 py-1.5 text-sm font-semibold text-foreground/85 hover:bg-muted/50"
            >
              {showCapacityCoaching ? 'Hide coaching context' : 'Show coaching context'}
            </button>
          )}
        >
          {showCapacityCoaching ? (
            <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {capacityRows.map((row) => (
                <div key={row.technicianId} className="rounded-lg border border-border bg-card p-4">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
                    <AgentAvatar name={row.name} photoUrl={photoOf(row.technicianId)} size="sm" />
                    <span className="min-w-0 truncate">{row.name}</span>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {row.assigned || 0} assigned · {row.closed || 0} closed · {row.openNow || 0} open · {row.pendingNow || 0} pending
                  </p>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded bg-muted/50 p-2">
                      <p className="text-xs text-muted-foreground">Close</p>
                      <p className="text-sm font-bold text-foreground">{row.assigned ? `${row.closeRatePct ?? 0}%` : '—'}</p>
                    </div>
                    <div className="rounded bg-muted/50 p-2">
                      <p className="text-xs text-muted-foreground">Rate</p>
                      <p className="text-sm font-bold text-foreground">{row.assignedPerAvailableDay ?? '—'}</p>
                    </div>
                    <div className="rounded bg-muted/50 p-2">
                      <p className="text-xs text-muted-foreground">CSAT</p>
                      <p className="text-sm font-bold text-foreground">
                        {row.csatAverage === null || row.csatAverage === undefined ? '—' : row.csatAverage}
                      </p>
                      <p className="text-[10px] text-muted-foreground">{formatNumber(row.csatCount || 0)} responses</p>
                    </div>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                    <p><span className="font-semibold text-foreground">Available:</span> {availableCell(row)} days</p>
                    <p><span className="font-semibold text-foreground">Leave:</span> {row.leaveDays || 0} days · <span className="font-semibold text-foreground">WFH:</span> {row.wfhDays || 0} days</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="Open coaching context only when a 1:1 needs it." />
          )}
        </Panel>

        {capacityNotes.length > 0 && (
          <div className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground shadow-sm">
            {capacityNotes.map((note) => <p key={note}>• {note}</p>)}
          </div>
        )}
      </div>
    );
  };

  const renderQuality = () => (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Avg Resolution" value={formatHours(quality?.resolution?.hours?.avg)} subtitle={`${formatNumber(quality?.resolution?.seconds?.count)} sampled tickets`} icon={Gauge} metric="qualityAvgResolution" />
        <StatCard title="Median Resolution" value={formatHours(quality?.resolution?.hours?.median)} icon={Clock} tone="green" metric="qualityMedianResolution" />
        <StatCard title="P90 Resolution" value={formatHours(quality?.resolution?.hours?.p90)} icon={AlertTriangle} tone="amber" metric="qualityP90Resolution" />
        <StatCard title="CSAT Average" value={quality?.csat?.average ?? '—'} subtitle={`${formatNumber(quality?.csat?.responses)} responses`} icon={CheckCircle2} tone="purple" metric="csat" />
      </div>

      <Panel
        title="Satisfaction"
        subtitle="Two views, both 0–100%. Satisfied (top-2-box) is the share of ratings that are Good/Great (CSAT 3–4) — the satisfaction rate. Average score is the mean normalized score, which only reaches 100% when every rating is the maximum. First-party feedback wins when a ticket has both. Counts (N) always shown."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard title="Satisfied (top-2-box)" value={quality?.satisfaction?.topTwoBoxPct != null ? `${quality.satisfaction.topTwoBoxPct}%` : '—'} subtitle={`${formatNumber(quality?.satisfaction?.responses)} rated tickets`} icon={CheckCircle2} tone="green" metric="satisfiedTopTwoBox" />
          <StatCard title="First-party feedback" value={quality?.feedback?.averageScore != null ? `${quality.feedback.averageScore} / 5` : '—'} subtitle={`${formatNumber(quality?.feedback?.responses)} responses`} icon={Sparkles} tone="blue" metric="firstPartyFeedback" />
          <StatCard title="Average score" value={quality?.satisfaction?.average != null ? `${quality.satisfaction.average}%` : '—'} subtitle={`mean · ${formatNumber(quality?.satisfaction?.bySource?.feedback)} first-party · ${formatNumber(quality?.satisfaction?.bySource?.csat)} CSAT`} icon={Gauge} tone="purple" metric="satisfactionAverage" />
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(20rem,0.8fr)]">
        <Panel
          title="Resolution Distribution"
          subtitle="Resolved tickets grouped by populated resolutionTimeSeconds. Wider right-side bars indicate slower outcomes."
        >
          {resolutionBucketRows.length ? <HighchartsBlock options={qualityDistributionOptions} height={isMobile ? '18rem' : '22rem'} /> : <EmptyState />}
        </Panel>
        <Panel
          title="Open Ticket Aging"
          subtitle="Current open queue age, not historical SLA breach rate."
        >
          {openAgingRows.length ? <HighchartsBlock options={openAgingOptions} height={isMobile ? '18rem' : '22rem'} /> : <EmptyState />}
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel
          title="CSAT Trend"
          subtitle="Average score with response count, so sparse survey coverage is visible."
        >
          {(quality?.csat?.trend || []).length ? <HighchartsBlock options={csatTrendOptions} height={isMobile ? '18rem' : '22rem'} /> : <EmptyState text="No CSAT responses in this range." />}
        </Panel>
        <Panel title="Quality Watchlist" subtitle="Useful checks for managers before opening tickets.">
          <div className="space-y-2">
            {[
              {
                label: 'Older than 7 days',
                value: quality?.openAging?.over7d || 0,
                tone: (quality?.openAging?.over7d || 0) > 0 ? 'text-red-700 dark:text-red-200 bg-red-50 dark:bg-red-500/15 border-red-100 dark:border-red-500/20' : 'text-emerald-700 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/15 border-emerald-100 dark:border-emerald-500/20',
              },
              {
                label: 'Resolution sample',
                value: quality?.resolution?.seconds?.count || 0,
                tone: 'text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-500/15 border-blue-100 dark:border-blue-500/20',
              },
              {
                label: 'Low CSAT tickets',
                value: lowCsatCount,
                tone: lowCsatCount > 0 ? 'text-amber-700 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/15 border-amber-100 dark:border-amber-500/20' : 'text-emerald-700 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/15 border-emerald-100 dark:border-emerald-500/20',
              },
            ].map((item) => (
              <div key={item.label} className={`flex items-center justify-between rounded-lg border px-3 py-2 ${item.tone}`}>
                <span className="text-sm font-semibold">{item.label}</span>
                <span className="text-lg font-bold">{formatNumber(item.value)}</span>
              </div>
            ))}
            <p className="rounded-lg border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
              First-response analytics are intentionally omitted because firstPublicAgentReplyAt is not populated.
            </p>
          </div>
        </Panel>
      </div>

      <Panel
        title="CSAT Response Drilldown"
        subtitle={
          lowCsatCount > 0
            ? `${lowCsatCount} low-score response${lowCsatCount === 1 ? '' : 's'} first, then the newest.`
            : showingRecentCsatFallback
              ? 'No low-score responses in this range; showing the latest CSAT responses instead.'
              : 'No CSAT responses in this range.'
        }
      >
        <div className="space-y-3">
          {showingRecentCsatFallback && (
            <div className="rounded-lg border border-emerald-100 dark:border-emerald-500/20 bg-emerald-50 dark:bg-emerald-500/15 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">
              No low-CSAT tickets found. Showing recent survey responses so this section still validates the source data.
            </div>
          )}
          <SimpleTable
            rows={csatDrilldownRows}
            columns={[
              {
                key: 'freshserviceTicketId',
                label: 'Ticket',
                render: (row) => (row.id ? (
                  <a href={`/tickets/${row.id}`} target="_blank" rel="noopener noreferrer" className="tp-focus-ring rounded text-primary hover:underline">
                    {row.displayRef || row.freshserviceTicketId || '—'}
                  </a>
                ) : (row.freshserviceTicketId || '—')),
              },
              {
                key: 'csatScore',
                label: 'Score',
                render: (row) => row.csatScore === null || row.csatScore === undefined
                  ? '—'
                  : `${row.csatScore}/${row.csatTotalScore || 4}`,
              },
              { key: 'csatRatingText', label: 'Rating', render: (row) => row.csatRatingText || '—' },
              { key: 'subject', label: 'Subject' },
              { key: 'assignedTechName', label: 'Tech', render: (row) => row.assignedTechName || 'Unassigned' },
              { key: 'requesterName', label: 'Requester', render: (row) => row.requesterName || row.requesterEmail || 'Unknown' },
              { key: 'csatSubmittedAt', label: 'Submitted', render: (row) => formatDateTime(row.csatSubmittedAt) },
            ]}
          />
        </div>
      </Panel>

      <Panel
        title="First-Party Feedback"
        subtitle={
          (quality?.feedback?.responses || 0) > 0
            ? `${feedbackPanelSummary(quality.feedback, feedbackPanelRows(quality.feedback).length)}. Low scores first, then the newest. Coaching signal — frame as team balance, not a leaderboard.`
            : 'No first-party feedback in this range yet. Enable the “Give feedback” link on your resolved-ticket workflow to start collecting it.'
        }
      >
        {(quality?.feedback?.responses || 0) > 0 ? (
          <SimpleTable
            rows={feedbackPanelRows(quality?.feedback)}
            columns={[
              {
                key: 'freshserviceTicketId',
                label: 'Ticket',
                render: (row) => (row.id ? (
                  <a href={`/tickets/${row.id}`} target="_blank" rel="noopener noreferrer" className="tp-focus-ring rounded text-primary hover:underline">
                    {row.displayRef || row.freshserviceTicketId || '—'}
                  </a>
                ) : (row.freshserviceTicketId || '—')),
              },
              { key: 'feedbackScore', label: 'Score', render: (row) => (row.feedbackScore != null ? `${row.feedbackScore}/5` : '—') },
              { key: 'feedbackComment', label: 'Comment', render: (row) => row.feedbackComment || '—' },
              { key: 'subject', label: 'Subject' },
              { key: 'assignedTechName', label: 'Tech', render: (row) => row.assignedTechName || 'Unassigned' },
              { key: 'feedbackSubmittedAt', label: 'Submitted', render: (row) => formatDateTime(row.feedbackSubmittedAt) },
            ]}
          />
        ) : (
          <EmptyState text="No first-party feedback yet." />
        )}
      </Panel>
    </div>
  );

  const renderOps = () => (
    <div className="space-y-4">
      {/* QA 10-13 #16: the question people open this tab with comes first.
          It loads on its own (own endpoint); pipeline and sync health follow. */}
      <AiPickAccuracy params={params} ChartBlock={HighchartsBlock} isMobile={isMobile} palette={palette} />

      <h2 className="pt-2 text-sm font-semibold text-muted-foreground">Pipeline and sync health</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <StatCard
          title="Pipeline Runs"
          value={formatNumber(ops?.pipeline?.totalRuns)}
          icon={Sparkles}
          tone="purple"
          metric="pipelineRuns"
        />
        {ops?.parks && (
          <StatCard
            title="Parked"
            value={formatNumber(ops.parks.created)}
            subtitle={`${formatNumber(ops.parks.woke)} woke · ${formatNumber(ops.parks.endedEarly)} ended early${ops.parks.parkedThreePlusTickets ? ` · ${ops.parks.parkedThreePlusTickets} parked 3+ times` : ''}`}
            icon={Clock3}
            tone="blue"
            metric="parks"
          />
        )}
        <StatCard
          title="Rebounds"
          value={formatNumber(ops?.pipeline?.rebounds)}
          subtitle="unique tickets"
          icon={RefreshCw}
          tone="amber"
          metric="rebounds"
        />
        <StatCard
          title="Sync Failure Rate"
          value={`${ops?.sync?.failureRatePct ?? 0}%`}
          subtitle={`${formatNumber(ops?.sync?.failed)} failed logs`}
          icon={AlertTriangle}
          tone={ops?.sync?.failureRatePct > 5 ? 'red' : 'green'}
          metric="syncFailureRate"
        />
        <StatCard
          title="Stale Started Syncs"
          value={formatNumber(ops?.sync?.staleStarted)}
          icon={Clock}
          tone={ops?.sync?.staleStarted > 0 ? 'red' : 'green'}
          metric="staleStartedSyncs"
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel
          title="Operations Timeline"
          subtitle="Pipeline volume, pipeline errors, and sync failures over the selected range."
        >
          {((ops?.pipeline?.trend || []).length || (ops?.sync?.trend || []).length)
            ? <HighchartsBlock options={opsTrendOptions} height={isMobile ? '18rem' : '22rem'} />
            : <EmptyState />}
        </Panel>
        <Panel title="Pipeline Outcomes" subtitle="Outcome mix for assignment pipeline runs.">
          {opsFunnelRows.length ? <HighchartsBlock options={opsFunnelOptions} height={isMobile ? '18rem' : '22rem'} /> : <EmptyState />}
        </Panel>
      </div>

      {ops?.urgentResponse && (
        <Panel title="Urgent response" subtitle="What the Urgent rule did in the selected range, by layer. Counts only.">
          <UrgentResponseOps data={ops.urgentResponse} />
        </Panel>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Step Health" subtitle="Completed, failed, and skipped step counts by pipeline stage.">
          {(ops?.steps || []).length ? <HighchartsBlock options={opsStepHealthOptions} height={isMobile ? '20rem' : '26rem'} /> : <EmptyState />}
        </Panel>
        <Panel title="Step Duration Hotspots" subtitle="Average and p90 duration by step, in milliseconds.">
          {(ops?.steps || []).length ? <HighchartsBlock options={opsStepDurationOptions} height={isMobile ? '20rem' : '26rem'} /> : <EmptyState />}
        </Panel>
        <Panel title="Trigger Sources" subtitle="What started pipeline runs in this range.">
          {opsTriggerRows.length ? <HighchartsBlock options={opsTriggerOptions} height={isMobile ? '18rem' : '22rem'} /> : <EmptyState />}
        </Panel>
        <Panel title="Backfill Runs">
          <SimpleTable
            rows={ops?.backfills || []}
            columns={[
              { key: 'id', label: 'ID' },
              { key: 'status', label: 'Status' },
              { key: 'startDate', label: 'Start' },
              { key: 'endDate', label: 'End' },
              { key: 'progressPct', label: 'Progress' },
              { key: 'ticketsProcessed', label: 'Processed' },
            ]}
          />
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Daily Review Recommendations">
          <SimpleTable
            rows={ops?.dailyReviews?.recommendations || []}
            columns={[
              { key: 'kind', label: 'Kind' },
              { key: 'status', label: 'Status' },
              { key: 'severity', label: 'Severity' },
              { key: 'count', label: 'Count' },
            ]}
          />
        </Panel>
        <Panel title="Recent Sync Failures" subtitle="Most recent failed sync logs in this range.">
          <SimpleTable
            rows={ops?.sync?.recentFailures || []}
            columns={[
              { key: 'syncType', label: 'Type' },
              { key: 'startedAt', label: 'Started' },
              { key: 'recordsProcessed', label: 'Records' },
              { key: 'errorMessage', label: 'Error' },
            ]}
          />
        </Panel>
      </div>
    </div>
  );

  const renderInsights = () => {
    const rows = insightRows;
    if (!rows.length) {
      return (
        <div className="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
          <Panel title="Insight Coverage" subtitle="No deterministic rule crossed its threshold in this range.">
            <EmptyState text={insights?.emptyState || 'No insights crossed thresholds for this range.'} />
          </Panel>
          <Panel title="Rules Checked" subtitle="Rules still evaluated; they simply did not meet alert thresholds.">
            <div className="grid gap-2 sm:grid-cols-2">
              {['Demand spike', 'Backlog growth', 'Overdue risk', 'Load imbalance', 'Stale open tickets', 'Sync degradation', 'Resolution coverage', 'CSAT warning'].map((rule) => (
                <div key={rule} className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm font-semibold text-foreground/85">
                  {rule}
                </div>
              ))}
            </div>
          </Panel>
        </div>
      );
    }
    return (
      <div className="space-y-4">
        <div className="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
          <Panel title="Insight Priority" subtitle="Rule-based alerts grouped by urgency.">
            <HighchartsBlock options={insightSeverityOptions} height={isMobile ? '15rem' : '18rem'} />
            <div className="mt-3 grid grid-cols-3 gap-2">
              {insightSeverityRows.map((row) => (
                <div key={row.key} className={`rounded-lg border px-2 py-1.5 text-center ${row.badge}`}>
                  <p className="text-xs font-semibold">{row.label}</p>
                  <p className="text-lg font-bold">{row.count}</p>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Selected Insight" subtitle="Rule, evidence, affected objects, and drilldown source data.">
            {selectedInsight && (
              <div className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${INSIGHT_SEVERITY[selectedInsight.severity || 'info']?.badge}`}>
                        {INSIGHT_SEVERITY[selectedInsight.severity || 'info']?.label}
                      </span>
                      <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                        {formatNumber(selectedInsight.evidenceCount)} evidence
                      </span>
                    </div>
                    <h2 className="mt-2 text-lg font-bold text-foreground">{selectedInsight.title}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{selectedInsight.rule}</p>
                  </div>
                  {selectedInsight.severity === 'critical' ? <ShieldAlert className="h-6 w-6 text-red-600 dark:text-red-300" /> : <Info className="h-6 w-6 text-blue-600 dark:text-blue-300" />}
                </div>
                {selectedInsight.affected?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedInsight.affected.map((label) => (
                      <span key={label} className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                    ))}
                  </div>
                )}
                <SimpleTable
                  rows={selectedInsightDrilldownRows}
                  maxHeight="max-h-72"
                  columns={selectedInsightDrilldownColumns}
                />
              </div>
            )}
          </Panel>
        </div>

        <div className="grid gap-3 xl:grid-cols-2">
          {rows.map((item) => {
            const selected = selectedInsight?.id === item.id;
            const severity = INSIGHT_SEVERITY[item.severity || 'info'] || INSIGHT_SEVERITY.info;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedInsightId(item.id)}
                className={`rounded-lg border bg-card p-4 text-left shadow-sm transition-colors ${
                  selected ? 'border-blue-500 ring-2 ring-blue-100 dark:ring-blue-500/30' : 'border-border hover:bg-muted/50'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className={`rounded-lg border p-2 ${severity.badge}`}>
                    {item.severity === 'critical' ? <ShieldAlert className="h-5 w-5" /> : <Info className="h-5 w-5" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
                      <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs font-semibold text-muted-foreground">{formatNumber(item.evidenceCount)}</span>
                    </div>
                    <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{item.rule}</p>
                    {item.affected?.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {item.affected.slice(0, 4).map((label) => (
                          <span key={label} className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const TAB_PAYLOAD_KEY = {
    overview: 'overview',
    demand: 'demand',
    categories: 'categories',
    team: 'team',
    // Capacity is a second view over the SAME Team Balance payload — no extra
    // fetch: TAB_DATASETS maps both tabs to 'team', so it is requested once
    // and both tabs read payload.team.
    capacity: 'team',
    quality: 'quality',
    ops: 'ops',
    insights: 'insights',
  };

  const renderActiveTab = () => {
    // Reports is its own surface (saved snapshots + AI narrative) — it does
    // not ride the deterministic analytics payload machinery.
    if (activeTab === 'reports') {
      return (
        <ErrorBoundary variant="inline" label="Reports tab">
          <Suspense fallback={<div className="flex justify-center py-16" role="status" aria-label="Loading reports"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" /></div>}>
            <AnalyticsReports initialReportId={selectedReportId} onReportSelected={setSelectedReportId} />
          </Suspense>
        </ErrorBoundary>
      );
    }
    const tabKey = TAB_PAYLOAD_KEY[activeTab] || 'overview';
    // Each tab renders as soon as ITS data lands — no waiting on siblings.
    // This tab's own failure under the current filters (never a sibling's).
    const tabFailure = failures[cacheKeyOf(tabKey)];
    if (!payload[tabKey]) {
      if (!loading && tabFailure) {
        return (
          <div className="space-y-3 rounded-lg border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/15 p-4 text-sm text-red-700 dark:text-red-200">
            <p>{tabFailure}</p>
            <button
              type="button"
              onClick={fetchAnalytics}
              className="inline-flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-500/40 bg-card px-3 py-1.5 font-semibold text-red-700 dark:text-red-200 hover:bg-red-100 dark:hover:bg-red-500/20"
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
          </div>
        );
      }
      return (
        <div className="flex min-h-[28rem] items-center justify-center rounded-lg border border-border bg-card">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600 dark:text-blue-300" />
        </div>
      );
    }
    const tabContent = (() => {
      switch (activeTab) {
      case 'demand': return renderDemand();
      case 'categories': return renderCategories();
      case 'team': return renderTeam();
      case 'capacity': return renderCapacity();
      case 'quality': return renderQuality();
      case 'ops': return renderOps();
      case 'insights': return renderInsights();
      default: return renderOverview();
      }
    })();
    return (
      <>
        {tabFailure && !loading && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
            <span>This tab didn’t refresh — showing the last numbers that loaded.</span>
            <button
              type="button"
              onClick={fetchAnalytics}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 dark:border-amber-500/40 bg-card px-2 py-1 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        )}
        {tabContent}
      </>
    );
  };

  return (
    <AppShell
      activePage="analytics"
      contentClassName={isCategoryMapPage
        ? 'w-full max-w-none px-2 py-3 sm:px-4 sm:py-4'
        : 'max-w-7xl mx-auto w-full px-2 py-3 sm:px-4 sm:py-4'}
      extraActions={
        <button
          type="button"
          onClick={fetchAnalytics}
          className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground/85 hover:bg-muted/50 sm:h-9 sm:w-9"
          title="Refresh analytics"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-blue-600 dark:text-blue-300' : ''}`} />
        </button>
      }
    >
      <div className="mb-4 rounded-lg border border-border bg-card p-3 shadow-sm sm:p-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-foreground sm:text-xl">
              {isCategoryMapPage ? 'Category Map Explorer' : 'Analytics and Insights'}
            </h1>
            <p className="mt-1 break-words text-xs text-muted-foreground sm:text-sm">
              {meta ? `${meta.range.start} to ${meta.range.end} ${meta.range.timezone}` : 'Deterministic analytics from local Ticket Pulse data'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
            <span className="hidden h-10 w-10 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground/75 shadow-sm sm:inline-flex">
              <Filter className="h-4 w-4" />
            </span>
            <label className="min-w-0">
              <span className={HEADER_CONTROL_LABEL_CLASS}>Range</span>
              <select value={range} onChange={(e) => setRange(e.target.value)} className={HEADER_SELECT_CLASS}>
                {RANGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {range === 'custom' && (
              <>
                <label className="min-w-0">
                  <span className={HEADER_CONTROL_LABEL_CLASS}>From</span>
                  <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className={HEADER_SELECT_CLASS} />
                </label>
                <label className="min-w-0">
                  <span className={HEADER_CONTROL_LABEL_CLASS}>To</span>
                  <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className={HEADER_SELECT_CLASS} />
                </label>
              </>
            )}
            <label className="min-w-0">
              <span className={HEADER_CONTROL_LABEL_CLASS}>Trend by</span>
              <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className={HEADER_SELECT_CLASS}>
                {GROUP_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {(categoryMetadata?.categoryMode || (Number(currentWorkspace?.id) === 1 || currentWorkspace?.slug === 'it' ? 'canonical' : 'legacy')) === 'canonical' ? (
              <div className="col-span-2 sm:col-span-1">
                <CanonicalCategoryFilter
                  categoryTree={categoryMetadata?.categoryTree || []}
                  selectedCategoryIds={selectedCanonicalCategories.categoryIds || []}
                  selectedSubcategoryIds={selectedCanonicalCategories.subcategoryIds || []}
                  onChange={setSelectedCanonicalCategories}
                  className={HEADER_FILTER_CONTROL_CLASS}
                />
              </div>
            ) : (
              <div className="col-span-2 sm:col-span-1">
                <CategoryFilter
                  categories={categoryMetadata?.legacyCategories || []}
                  selected={selectedLegacyCategories}
                  onChange={setSelectedLegacyCategories}
                  placeholder="Category"
                  className={`w-full ${HEADER_LEGACY_FILTER_CONTROL_CLASS}`}
                />
              </div>
            )}
            <label className="inline-flex h-10 min-w-0 items-center justify-center gap-2 rounded-xl border border-input bg-card px-3 text-sm text-foreground/85 shadow-sm transition-colors hover:border-blue-300 dark:hover:border-blue-500/40 hover:bg-muted/50 sm:justify-start">
              <input
                type="checkbox"
                checked={excludeNoise}
                onChange={(e) => {
                  setExcludeNoise(e.target.checked);
                  setGlobalExcludeNoise(e.target.checked);
                }}
                className="h-4 w-4 rounded border-input text-blue-600 dark:text-blue-300 focus:ring-blue-500"
              />
              Exclude noise
            </label>
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting || (range === 'custom' && (!customStart || !customEnd))}
              aria-busy={exporting}
              className="col-span-2 inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 px-3 text-sm font-semibold text-blue-700 dark:text-blue-200 shadow-sm transition-colors hover:bg-blue-100 dark:hover:bg-blue-500/20 disabled:opacity-50 sm:col-span-1"
            >
              {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {exporting ? 'Preparing export…' : 'Export'}
            </button>
          </div>
        </div>

        {!isCategoryMapPage && (
          <div className="-mx-3 mt-4 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 [&::-webkit-scrollbar]:hidden">
            {TABS.map(({ id, label, Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`inline-flex h-9 flex-none items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                    isActive
                      ? 'border-foreground bg-foreground text-background'
                      : 'border-border bg-card text-foreground/85 hover:bg-muted/50'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Keyed per tab so switching tabs REMOUNTS the tree instead of letting
          React positionally reuse subtrees across same-shaped tab roots. Without
          this, Highcharts instances survive a tab switch and receive the next
          tab's options via chart.update() — and Chart.update's `if (options[coll])`
          guard means a Categories colorAxis can never be removed by a Team bar
          config that simply omits the key (QA 08-17 #4: garbled Team Balance). */}
      <Fragment key={activeTab}>{renderActiveTab()}</Fragment>

      {meta?.caveats?.length > 0 && (
        <div className="mt-4 rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground shadow-sm">
          <p className="mb-2 font-semibold text-foreground/85">Data caveats</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {meta.caveats.map((caveat) => <li key={caveat}>• {caveat}</li>)}
          </ul>
        </div>
      )}
    </AppShell>
  );
}
