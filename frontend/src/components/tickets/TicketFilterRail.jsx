import { createContext, Suspense, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Drawer } from 'vaul';
import {
  endOfMonth, endOfWeek, format, startOfMonth, startOfWeek, startOfYear, subMonths, subWeeks,
} from 'date-fns';
import {
  AtSign, BadgeCheck, CalendarClock, Layers, CalendarDays, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, ChevronsUp,
  GripVertical, Hourglass, LayoutList, ListFilter, PauseCircle, Pin, PinOff, Plus, RotateCcw, Search, SlidersHorizontal, Sparkles, Star, Trash2, Users, VolumeX, X,
} from 'lucide-react';
import { PersonAvatar, PRIORITY_LABELS, PRIORITY_STRIP_COLORS, TagChip, formatDay } from './ticketUi';
import { PARKED_STATUS, statusDefsFromMeta, statusDotClass, statusNamesForBase, withParkedDefault } from './statusDefs';
import { ticketsAPI } from '../../services/api';
import {
  WINDOW_CAPTION, WINDOW_CHOICES, createdRangeTitle, resolveCreatedWindow, windowChipTitle, windowChoice,
} from './createdWindow';
import { useTicketTypes } from '../../hooks/useTicketTypes';
import { rememberRequesterName, useRequesterNames } from './requesterNames';
import { listSearchText } from './listSearch';
import 'react-day-picker/style.css';
import ErrorBoundary from '../ErrorBoundary';
import { lazyRoute } from '../../utils/lazyRoute';

// The range calendar (react-day-picker + its date library, ~100 KB) loads when
// 'Between days...' is opened, not with the ticket list (perf plan Phase 2C).
const DayPicker = lazyRoute(() => import('react-day-picker'), { pick: 'DayPicker' });

// Approval facet (16 Sep 2026): one pick, mirrors the API's `approval` param.
const APPROVAL_FILTERS = [
  { v: 'any', label: 'Has an approval' },
  { v: 'pending', label: 'Waiting for approval' },
  { v: 'approved', label: 'Approved' },
  { v: 'rejected', label: 'Not approved' },
  { v: 'closed', label: 'Approval closed' },
  { v: 'none', label: 'No approval' },
];

const csvList = (s) => (s ? String(s).split(',').filter(Boolean) : []);
const day = (d) => format(d, 'yyyy-MM-dd');

const CREATED_PRESETS = [
  { key: 'today', label: 'Today', range: (now) => [now, now] },
  { key: 'week', label: 'This week', range: (now) => [startOfWeek(now, { weekStartsOn: 1 }), now] },
  { key: 'last-week', label: 'Last week', range: (now) => [startOfWeek(subWeeks(now, 1), { weekStartsOn: 1 }), endOfWeek(subWeeks(now, 1), { weekStartsOn: 1 })] },
  { key: 'month', label: 'This month', range: (now) => [startOfMonth(now), now] },
  { key: 'last-month', label: 'Last month', range: (now) => [startOfMonth(subMonths(now, 1)), endOfMonth(subMonths(now, 1))] },
  // "This year" (Mega 08-23 Phase FC): keeps the rail's presets in step with
  // the created_week/month/year quick cards.
  { key: 'year', label: 'This year', range: (now) => [startOfYear(now), now] },
  // "Last 7 / 30 / 90 days" and "All time" are the date window now (QA 10-16
  // #7): the same choice as the toolbar, rendered above these calendar presets.
];

const DUE_OPTIONS = [
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Due today' },
  { value: 'week', label: 'Due in 7 days' },
  { value: 'none', label: 'No due date' },
];

// Parked facet (plans/PARKED_BUILD_PLAN.md): one pick; counts follow the view.
const PARKED_FILTERS = [
  { value: 'none', label: 'Not parked' },
  { value: 'any', label: 'Parked (all)' },
  { value: 'until_date', label: 'Waiting until a date or an ETA' },
  { value: 'waiting_on', label: 'Waiting on someone' },
  // QA 10-01 #6: parks made before the two choices merged.
  { value: 'eta', label: 'With an ETA (older parks)' },
  { value: 'waking7', label: 'Waking in the next 7 days' },
];

const ORIGIN_FILTERS = [{ v: 'ticketpulse', label: 'Born in Ticket Pulse' }, { v: 'freshservice', label: 'From FreshService' }];

// Legacy fallback while the per-workspace type registry loads.
const TYPE_OPTIONS_FALLBACK = ['Incident', 'Service Request'];

// Scroll anchoring for the rail (16 Sep 2026): collapsing a tall section
// (Members) used to shorten the rail, the page/rail scroll clamped, and the
// section's own title jumped hundreds of pixels. The rail is now its own
// scroll container and, before a section closes, it pads its bottom by exactly
// the room the closing body will free — so the scroll offset stays valid and
// the header you clicked stays under your cursor (click again to reopen).
const RailScrollContext = createContext(null);
// "Find a filter" (16 Oct 2026): a section whose title does not contain the
// typed words hides; one that does opens. 5 Nov 2026 (QA): the words INSIDE a
// section count too — "overdue" opens Due and shows just Overdue (the rest is
// one click away), "high" finds the Priority option, "noise" the view.
const RailFindContext = createContext('');
// Per section: is it narrowing its rows to the typed words right now?
const SectionFindContext = createContext(null);

/** The rail's find text, normalised (lower case, single spaces). */
const normFind = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Does any of `text` (a string or a list) contain the normalised query? */
function findMatches(text, q) {
  if (!q) return true;
  const list = Array.isArray(text) ? text : [text];
  return list.some((t) => normFind(t).includes(q));
}

// Category type-to-filter, shared by the Category section's own box and the
// rail's find. Light stemming so "license" matches "Licensing", "licenses"…:
// strip a common trailing suffix from each word, both sides. A parent is kept
// if it or any child matches; only matching children unless the parent does.
function filterCategoryTree(tree, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return tree || [];
  const stem = (word) => word.replace(/(ing|ies|ed|es|s|e)$/, '') || word;
  const stemText = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem).join(' ');
  const qTokens = q.split(/[^a-z0-9]+/).filter(Boolean).map(stem);
  if (!qTokens.length) return [];
  const matches = (name) => {
    const hay = stemText(name);
    return qTokens.every((tok) => hay.includes(tok));
  };
  const out = [];
  for (const cat of tree || []) {
    const subs = (cat.subcategories || []).filter((s) => matches(s.name));
    if (matches(cat.name)) out.push({ ...cat }); // parent matches → keep with all its subs
    else if (subs.length) out.push({ ...cat, subcategories: subs });
  }
  return out;
}

/** A label with the rail's find text in bold where it occurs. */
function Hit({ text }) {
  const q = useContext(RailFindContext);
  const s = String(text ?? '');
  if (!q) return s;
  const i = normFind(s).indexOf(q);
  // normFind collapses runs of spaces; labels here have single spaces, so the
  // index maps back onto the original string.
  if (i < 0 || normFind(s) !== s.toLowerCase()) return s;
  return (
    <>
      {s.slice(0, i)}
      <strong className="font-semibold text-foreground" data-testid="find-hit">{s.slice(i, i + q.length)}</strong>
      {s.slice(i + q.length)}
    </>
  );
}

/**
 * Does a section show for the typed find text, and why? `titleHit` = its name
 * (or an alias) matches: every row shows. Otherwise `optionHit` = some row
 * inside matches: the section narrows to those rows.
 */
function sectionFind({ title, aliases = [], options = [], optionMatch = null }, q) {
  if (!q) return { hit: true, titleHit: true, optionHit: false };
  const titleHit = findMatches([title, ...aliases], q);
  const optionHit = !titleHit && (optionMatch ? Boolean(optionMatch(q)) : findMatches(options, q));
  return { hit: titleHit || optionHit, titleHit, optionHit };
}

/**
 * One collapsible facet group in the rail.
 * Find a filter: `options` are the words its rows carry, `aliases` extra names
 * for the section, `optionMatch(q)` replaces plain matching (the category
 * tree's stemming). `rowFilter={false}` keeps every row when an option hits
 * (compound controls such as Created). Children may be a function of the
 * section's find state ({ filtering, query, match }) for rows that aren't Facets.
 */
function Section({ title, icon: Icon, activeCount = 0, onClear, defaultOpen = false, options, aliases, optionMatch = null, rowFilter = true, onShowAll = null, children }) {
  const reserveRoom = useContext(RailScrollContext);
  const [open, setOpen] = useState(defaultOpen || activeCount > 0);
  // A filter applied from elsewhere (URL, views) pops its section open.
  useEffect(() => { if (activeCount > 0) setOpen(true); }, [activeCount]);
  const find = useContext(RailFindContext);
  const { hit: findHit, titleHit } = sectionFind({ title, aliases, options, optionMatch }, find);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setShowAll(false); }, [find]);
  const filtering = Boolean(find) && !titleHit && rowFilter && !showAll;
  // Opening on a find hit is temporary: clearing the box (or Escape) puts every
  // section back the way it was before the search, unless a filter set in the
  // meantime holds it open.
  const openRef = useRef(open);
  openRef.current = open;
  const activeRef = useRef(activeCount);
  activeRef.current = activeCount;
  const beforeFindRef = useRef(null);
  useEffect(() => {
    if (find) {
      if (beforeFindRef.current === null) beforeFindRef.current = openRef.current;
      if (findHit) setOpen(true);
    } else if (beforeFindRef.current !== null) {
      const was = beforeFindRef.current;
      beforeFindRef.current = null;
      if (!was && activeRef.current === 0) setOpen(false);
    }
  }, [find, findHit]);
  const findCtx = useMemo(() => ({
    filtering,
    query: find,
    match: (text) => !filtering || findMatches(text, find),
  }), [filtering, find]);
  const hiddenCount = filtering && !optionMatch && Array.isArray(options)
    ? options.filter((o) => !findMatches(o, find)).length
    : 0;
  // Smooth open/close (16 Sep 2026): the body stays mounted through a
  // grid-rows 0fr → 1fr transition and unmounts once the close has finished,
  // so a collapsed section still costs nothing and nothing snaps.
  const [rendered, setRendered] = useState(open);
  const [shown, setShown] = useState(open);
  const bodyRef = useRef(null);
  useEffect(() => {
    if (open) {
      setRendered(true);
      // Opening has to start from a PAINTED 0fr frame or the browser sees only
      // the final value and snaps: force a style flush on the freshly mounted
      // body, then flip on the next frame.
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        void bodyRef.current?.offsetHeight;
        raf2 = requestAnimationFrame(() => setShown(true));
      });
      return () => { cancelAnimationFrame(raf1); if (raf2) cancelAnimationFrame(raf2); };
    }
    setShown(false);
    const t = setTimeout(() => setRendered(false), 320);
    return () => clearTimeout(t);
  }, [open]);
  if (!findHit) return null;
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <div className="flex items-center gap-1 w-full px-3 py-2 group">
        <button
          onClick={() => {
            if (open) reserveRoom?.(bodyRef.current?.offsetHeight || 0);
            setOpen((v) => !v);
          }}
          aria-expanded={open}
          className="tp-focus-ring flex items-center gap-1.5 flex-1 min-w-0 text-left rounded"
        >
          <ChevronRight className={`w-3.5 h-3.5 text-muted-foreground/75 flex-shrink-0 transition-transform duration-300 ease-soft motion-off:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          {Icon && <Icon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" aria-hidden="true" />}
          <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground truncate">{title}</span>
          {activeCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold">
              {activeCount}
            </span>
          )}
        </button>
        {activeCount > 0 && onClear && (
          <button
            onClick={onClear}
            aria-label={`Clear ${title} filter`}
            className="tp-focus-ring p-0.5 rounded text-muted-foreground/50 hover:text-red-500 opacity-0 group-hover:opacity-100 focus:opacity-100"
          >
            <X className="w-3 h-3" aria-hidden="true" />
          </button>
        )}
      </div>
      {rendered && (
        <div
          ref={bodyRef}
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-soft motion-off:transition-none ${shown ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
          data-open={shown ? 'true' : 'false'}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="px-3 pb-2.5">
              <SectionFindContext.Provider value={findCtx}>
                {typeof children === 'function' ? children(findCtx) : children}
              </SectionFindContext.Provider>
              {filtering && (
                <button
                  type="button"
                  onClick={() => { setShowAll(true); onShowAll?.(); }}
                  data-testid="find-show-all"
                  className="tp-focus-ring w-full text-left px-1.5 py-1 mt-0.5 rounded-md text-[12px] font-medium text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15"
                >
                  Show all in {title}{hiddenCount > 0 ? ` · ${hiddenCount} more` : ''}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Checkbox facet row: label + optional adornment + optional count.
 * `findText`: the words this row answers to in Find a filter — while its
 * section narrows to the typed words, a row that doesn't match hides.
 */
function Facet({ checked, onToggle, children, count, onOnly = null, findText = null }) {
  const sf = useContext(SectionFindContext);
  if (findText != null && sf?.filtering && !findMatches(findText, sf.query)) return null;
  // A zero in the current view reads as "nothing here" without hiding the option (1 Oct 2026).
  const empty = count === 0 && !checked;
  return (
    <label className={`group/row flex items-center gap-2 px-1.5 py-[5px] rounded-md hover:bg-blue-50/70 dark:hover:bg-blue-500/10 cursor-pointer text-sm min-w-0 ${empty ? 'text-muted-foreground/55' : 'text-muted-foreground'}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="tp-focus-ring rounded border-input text-blue-600 dark:text-blue-300 flex-shrink-0"
      />
      <span className="flex items-center gap-1.5 min-w-0 flex-1 truncate">{children}</span>
      {onOnly && (
        <button
          type="button"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOnly(); }}
          className="tp-focus-ring hidden group-hover/row:inline-flex group-focus-within/row:inline-flex flex-shrink-0 rounded px-1 text-[11px] font-semibold text-primary hover:underline"
          title="Show only this"
        >
          only
        </button>
      )}
      {count != null && <span className={`text-xs tabular-nums flex-shrink-0 pl-1 ${count > 0 ? 'font-semibold text-foreground/80' : 'font-medium text-muted-foreground/60'}`}>{count}</span>}
    </label>
  );
}

/**
 * A small one-of choice (MEGA 11-14 Part H: the Mentions filter's "Show" and
 * "From"). A segmented control, not pills: radio semantics, arrow keys move
 * the pick, the label sits to the left.
 */
function ChoiceRow({ label, value, onChange, choices }) {
  const onKey = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = choices.findIndex((c) => c.value === value);
    const next = choices[(i + (e.key === 'ArrowRight' ? 1 : choices.length - 1)) % choices.length];
    onChange(next.value);
  };
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="w-8 flex-shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <div role="radiogroup" aria-label={label} onKeyDown={onKey} className="inline-flex min-w-0 rounded-md border border-border bg-muted/50 p-0.5">
        {choices.map((c) => {
          const on = c.value === value;
          return (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(c.value)}
              className={`tp-focus-ring rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap ${on ? 'bg-card font-semibold text-foreground shadow-subtle' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {c.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Text/number input that commits to the URL only after a typing pause. */
function DebouncedParamInput({ value, onCommit, type = 'text', placeholder, ariaLabel, className = '' }) {
  const [draft, setDraft] = useState(value);
  // External resets (clear all, applied views) snap the box to the URL truth.
  useEffect(() => { setDraft(value); }, [value]);
  useEffect(() => {
    if (draft === value) return undefined;
    const t = setTimeout(() => onCommit(draft), 350);
    return () => clearTimeout(t);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      type={type}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={`tp-focus-ring w-full px-2 py-1 text-xs bg-muted/50 border border-border rounded-md placeholder:text-muted-foreground/75 ${className}`}
    />
  );
}

/**
 * Min/max pair with ONE debounce committing both bounds in a single URL
 * update. Two independent inputs would fire two same-tick setSearchParams
 * calls, and react-router's functional updater works from the render-time
 * params — the second write would clobber the first bound.
 */
function DebouncedRangePair({ type, gte, lte, onCommit, label }) {
  const [draft, setDraft] = useState({ gte, lte });
  useEffect(() => { setDraft({ gte, lte }); }, [gte, lte]);
  useEffect(() => {
    if (draft.gte === gte && draft.lte === lte) return undefined;
    const t = setTimeout(() => onCommit(draft), 350);
    return () => clearTimeout(t);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  const box = 'tp-focus-ring w-full px-2 py-1 text-xs bg-muted/50 border border-border rounded-md placeholder:text-muted-foreground/75';
  return (
    <div className="flex items-center gap-1">
      <input
        type={type}
        value={draft.gte}
        onChange={(e) => setDraft((d) => ({ ...d, gte: e.target.value }))}
        placeholder="Min"
        aria-label={`${label} minimum`}
        className={box}
      />
      <span className="text-[10px] text-muted-foreground/50 flex-shrink-0" aria-hidden="true">–</span>
      <input
        type={type}
        value={draft.lte}
        onChange={(e) => setDraft((d) => ({ ...d, lte: e.target.value }))}
        placeholder="Max"
        aria-label={`${label} maximum`}
        className={box}
      />
    </div>
  );
}

/**
 * One typed input in the "Custom fields" facet (Phase 2), keyed to the
 * workspace definition's type: select → dropdown, boolean → any/yes/no
 * tri-state, text → debounced contains box, number/date → min/max pair.
 * Reads/writes the queue's `cf_<key>` / `cf_<key>_gte` / `cf_<key>_lte`
 * URL params — the same grammar the backend list filter speaks.
 */
function CustomFieldFacetInput({ def, get, setParams }) {
  const eqKey = `cf_${def.key}`;
  const eq = get(eqKey);
  const gte = get(`${eqKey}_gte`);
  const lte = get(`${eqKey}_lte`);

  let control;
  if (def.type === 'select') {
    control = (
      <select
        value={eq}
        onChange={(e) => setParams({ [eqKey]: e.target.value || null })}
        aria-label={`Filter by ${def.label}`}
        className="tp-focus-ring w-full px-1.5 py-1 text-xs bg-muted/50 border border-border rounded-md text-muted-foreground"
      >
        <option value="">Any</option>
        {(def.options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </select>
    );
  } else if (def.type === 'boolean') {
    control = (
      <div className="flex items-center gap-1" role="group" aria-label={`Filter by ${def.label}`}>
        {[['', 'Any'], ['true', 'Yes'], ['false', 'No']].map(([v, label]) => (
          <button
            key={label}
            onClick={() => setParams({ [eqKey]: v || null })}
            aria-pressed={eq === v}
            className={`tp-focus-ring px-1.5 py-0.5 rounded text-[11px] font-medium ${
              eq === v ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : 'text-muted-foreground hover:bg-muted/50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    );
  } else if (def.type === 'number' || def.type === 'date') {
    control = (
      <DebouncedRangePair
        type={def.type === 'number' ? 'number' : 'date'}
        gte={gte}
        lte={lte}
        onCommit={(d) => setParams({ [`${eqKey}_gte`]: d.gte || null, [`${eqKey}_lte`]: d.lte || null })}
        label={def.label}
      />
    );
  } else {
    control = (
      <DebouncedParamInput
        value={eq}
        onCommit={(v) => setParams({ [eqKey]: v || null })}
        placeholder="Contains…"
        ariaLabel={`Filter by ${def.label}`}
      />
    );
  }

  return (
    <div className="px-1.5 py-1 min-w-0">
      <span className="block text-[10px] font-semibold text-muted-foreground/75 mb-0.5 truncate" title={def.label}>{def.label}</span>
      {control}
    </div>
  );
}

/**
 * Wraps a facet section to make it drag-reorderable (native HTML5 DnD). Only the
 * grip handle initiates the drag (so checkboxes/inputs stay clickable); the whole
 * block is a drop target. Reordering persists per-user (localStorage).
 */
function SortableFacet({ id, order, dragKey, setDragKey, onDropOn, children }) {
  const dragging = dragKey === id;
  return (
    <div
      style={{ order }}
      onDragOver={(e) => { if (dragKey && dragKey !== id) e.preventDefault(); }}
      onDrop={(e) => { e.preventDefault(); if (dragKey && dragKey !== id) onDropOn(id); }}
      className={`relative group/facet transition-opacity ${dragging ? 'opacity-40' : dragKey ? 'hover:bg-blue-50/40 dark:hover:bg-blue-500/10' : ''}`}
    >
      <span
        draggable
        onDragStart={(e) => { setDragKey(id); e.dataTransfer.effectAllowed = 'move'; }}
        onDragEnd={() => setDragKey(null)}
        title="Drag to reorder"
        aria-label={`Reorder ${id} section`}
        className="absolute left-0 top-2 z-10 cursor-grab active:cursor-grabbing text-muted-foreground/50 hover:text-muted-foreground opacity-0 group-hover/facet:opacity-100"
      >
        <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
      </span>
      {children}
    </div>
  );
}

/**
 * Docked faceted filter rail (Linear/Datadog-table style): always visible on
 * desktop, collapsible to a slim bar, every facet URL-persisted. On mobile it
 * becomes a slide-over drawer behind the Filters button.
 */
export default function TicketFilterRail({ meta, stats = null, facets = null, canSeeAi = true, mobileOpen = false, onMobileClose, sheet = false, docked = false, tucked = false, pull = null, createdWindow = null, onCreatedWindow = null }) {
  const [findQuery, setFindQuery] = useState('');
  const find = normFind(findQuery);
  // QA 09-18 #2: Source counts follow the current view when the list sent
  // them; the workspace-wide meta count is the fallback (first paint, errors).
  const sourceCounts = useMemo(() => {
    if (!Array.isArray(facets?.sources)) return null;
    return new Map(facets.sources.map((s) => [String(s.value), s.count]));
  }, [facets]);
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeTypes: registryTypes } = useTicketTypes();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('tp_filter_rail') === 'collapsed'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('tp_filter_rail', collapsed ? 'collapsed' : 'open'); } catch { /* no-op */ }
  }, [collapsed]);

  // Pin + auto-tuck (16 Oct 2026, Vahid): pinned is today's rail and the
  // default. Unpinned, the rail tucks to its slim strip while the list is
  // scrolled (`tucked`, the same moment the cards fold) and comes back when
  // you scroll up again once at the top (17 Oct 2026: `pull` = how far, shown
  // on the strip); resting the mouse on the strip slides the panel out OVER the list,
  // so the list never reflows for a quick filter change.
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem('tp_filter_rail_pin') !== 'auto'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('tp_filter_rail_pin', pinned ? 'pinned' : 'auto'); } catch { /* no-op */ }
  }, [pinned]);
  const autoTucked = docked && !pinned && tucked && !collapsed;
  const slim = collapsed || autoTucked;
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef(null);
  const asideRef = useRef(null);
  const schedulePeek = (open, ms) => {
    clearTimeout(peekTimer.current);
    if (ms <= 0) setPeek(open);
    else peekTimer.current = setTimeout(() => setPeek(open), ms);
  };
  useEffect(() => { if (!autoTucked) { clearTimeout(peekTimer.current); setPeek(false); } }, [autoTucked]);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const togglePin = () => {
    setPinned((p) => !p);
    schedulePeek(false, 0);
    try { localStorage.setItem('tp_filter_rail_hint', 'shown'); } catch { /* no-op */ }
  };
  // One-time hint: whoever collapses the rail by hand a third time is offered
  // the auto-tuck once, and never again.
  const [hintAt, setHintAt] = useState(null);
  const collapseByHand = () => {
    setCollapsed(true);
    if (!docked || !pinned) return;
    try {
      if (localStorage.getItem('tp_filter_rail_hint')) return;
      const n = Number(localStorage.getItem('tp_filter_rail_collapses') || 0) + 1;
      localStorage.setItem('tp_filter_rail_collapses', String(n));
      if (n < 3) return;
      localStorage.setItem('tp_filter_rail_hint', 'shown');
    } catch { return; }
    const r = asideRef.current?.getBoundingClientRect();
    setHintAt({ left: Math.round((r?.left || 0) + 44 + 10), top: Math.round((r?.top || 0) + 8) });
  };

  // Saved filter views (per-user + workspace-shared). Admins can share.
  const canShare = meta?.actor?.role === 'admin' || meta?.actor?.workspaceRole === 'admin';
  const [savedViews, setSavedViews] = useState([]);
  const [savingView, setSavingView] = useState(false); // shows the name input
  const [newViewName, setNewViewName] = useState('');
  const [confirmDeleteView, setConfirmDeleteView] = useState(null); // view id armed for delete
  const wsId = meta?.workspaceId;
  const loadSavedViews = async () => {
    try { const res = await ticketsAPI.listSavedViews(); setSavedViews(res.data || []); } catch { /* rail just hides them */ }
  };
  useEffect(() => { loadSavedViews(); }, [wsId]);
  // Mentions not opened yet (29 Oct 2026): refreshed with the stat cards.
  const [unseenMentions, setUnseenMentions] = useState(0);
  const hasActorTech = Boolean(meta?.actor?.technicianId);
  useEffect(() => {
    if (!hasActorTech || typeof ticketsAPI.mentionsUnseenCount !== 'function') return undefined;
    let live = true;
    ticketsAPI.mentionsUnseenCount()
      .then((res) => { if (live) setUnseenMentions(Number(res?.data?.count) || 0); })
      .catch(() => { /* the view still works without the number */ });
    return () => { live = false; };
  }, [wsId, hasActorTech, stats]);

  // Workspace custom-field definitions drive the "Custom fields" facet
  // (defs-driven typed inputs — same source ConditionGroupBuilder uses).
  const [cfDefs, setCfDefs] = useState([]);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.customFieldDefinitions()
      .then((res) => { if (!cancelled) setCfDefs(res?.data || []); })
      .catch(() => { if (!cancelled) setCfDefs([]); });
    return () => { cancelled = true; };
  }, [wsId]);

  // Personal, persisted facet-section order — drag to rearrange (e.g. Status
  // above Technician). New sections append so the list survives app updates.
  const FACET_KEYS = ['status', 'technician', 'mentions', 'requester', 'priority', 'type', 'category', 'tag', 'impact', 'group', 'source', 'parked', 'customFields', 'created', 'due', 'origin', 'approval'];
  const [sectionOrder, setSectionOrder] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('tp_filter_section_order') || 'null');
      if (Array.isArray(saved)) {
        const merged = saved.filter((k) => FACET_KEYS.includes(k));
        // A new section lands after its neighbour in the default order
        // (Requester under Members), not at the bottom.
        FACET_KEYS.forEach((k, i) => {
          if (merged.includes(k)) return;
          const after = i > 0 ? merged.indexOf(FACET_KEYS[i - 1]) : -1;
          if (after === -1) merged.push(k); else merged.splice(after + 1, 0, k);
        });
        return merged;
      }
    } catch { /* ignore */ }
    return FACET_KEYS;
  });
  const [dragKey, setDragKey] = useState(null);
  useEffect(() => { try { localStorage.setItem('tp_filter_section_order', JSON.stringify(sectionOrder)); } catch { /* no-op */ } }, [sectionOrder]);
  // Scroll anchoring (see RailScrollContext): pad = the room a closing section frees
  // beyond what the current scroll offset can still afford.
  const railScrollRef = useRef(null);
  const [railPad, setRailPad] = useState(0);
  const reserveRoom = useCallback((shrink) => {
    const el = railScrollRef.current;
    if (!el || !shrink) return;
    const content = el.scrollHeight - railPad; // content height without today's pad
    const needed = Math.max(0, el.scrollTop + el.clientHeight - (content - shrink));
    setRailPad(needed);
  }, [railPad]);
  const moveSection = (targetKey) => setSectionOrder((prev) => {
    if (!dragKey || dragKey === targetKey) return prev;
    const a = prev.filter((k) => k !== dragKey);
    const idx = a.indexOf(targetKey);
    a.splice(idx, 0, dragKey);
    return a;
  });
  // Props for wrapping a facet section so it reorders via CSS `order` (+1 keeps
  // Views, which has no order, pinned at the top).
  const facetProps = (id) => ({ id, order: sectionOrder.indexOf(id) + 1, dragKey, setDragKey, onDropOn: moveSection });

  const get = (k) => searchParams.get(k) || '';
  const setParams = (patch, { resetPage = true } = {}) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '' || v === 'all') next.delete(k);
        else next.set(k, String(v));
      }
      if (resetPage) next.delete('page');
      return next;
    }, { replace: true });
  };
  const toggleCsv = (key, value) => {
    const current = csvList(get(key));
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    setParams({ [key]: next.join(',') });
  };

  // Workspace status registry from the queue meta (Phase 8b) — canonical 4
  // until meta loads. Facets, defaults and the URL parser all key off it so
  // custom statuses round-trip through ?status=.
  const statusDefs = useMemo(() => statusDefsFromMeta(meta), [meta]);
  // Live counts (1 Oct 2026, QA "how many I have open, pending…"): the list
  // sends per-status (not parked) + parked counts and per-priority counts for
  // the CURRENT view, each facet's own pick dropped. null = not sent → no number.
  const statusCountMap = useMemo(() => (Array.isArray(facets?.statuses) ? new Map(facets.statuses.map((x) => [x.value, x.count])) : null), [facets]);
  const priorityCountMap = useMemo(() => (Array.isArray(facets?.priorities) ? new Map(facets.priorities.map((x) => [String(x.value), x.count])) : null), [facets]);
  const statusNames = useMemo(() => statusDefs.map((d) => d.name), [statusDefs]);
  // The default scope is every Open/Pending-BASE status (custom ones included).
  // QA 09-22 #4: no status is pre-selected (every status shows); "My open"
  // still pins the Open/Pending-BASE scope explicitly.
  const openStatuses = useMemo(() => statusNamesForBase(statusDefs, ['Open', 'Pending']), [statusDefs]);
  const openBaseStatuses = useMemo(() => statusNamesForBase(statusDefs, 'Open'), [statusDefs]);
  // QA 09-23 #4: the workspace's default status filter ([] = every status).
  const defaultStatuses = useMemo(() => withParkedDefault(Array.isArray(meta?.defaultStatuses) ? meta.defaultStatuses : [], statusDefs), [meta?.defaultStatuses, statusDefs]);

  // Status keeps its special default (Open+Pending bases when the param is
  // absent). The URL parser drops names the workspace doesn't define — but
  // ONLY once meta has loaded; before that, unknown names pass through so a
  // shared link with a custom status never silently loses it on first paint.
  const statusRaw = searchParams.get('status');
  const statuses = statusRaw === 'any'
    ? []
    : (statusRaw
      ? statusRaw.split(',').filter((s) => s === PARKED_STATUS || (meta?.statuses?.length ? statusNames.includes(s) : Boolean(s)))
      : defaultStatuses);
  const segment = get('segment');
  const toggleStatus = (status) => {
    const next = statuses.includes(status) ? statuses.filter((s) => s !== status) : [...statuses, status];
    setParams({ segment: null, status: next.length === 0 ? 'any' : next.join(',') });
  };

  const assignees = csvList(get('assignee'));
  // "Mentions me" (MEGA 11-14 Part H): a filter like Assignee, combinable with
  // everything; the server reads who "me" is from the session.
  const mentioned = get('mentioned') === 'me';
  const mentionSince = ['90', 'any'].includes(get('mentionedSince')) ? get('mentionedSince') : '30';
  const mentionUnseen = get('mentionedUnseen') === '1';
  const toggleMentioned = () => setParams(mentioned
    ? { mentioned: null, mentionedSince: null, mentionedUnseen: null }
    : { mentioned: 'me' });
  const priorities = csvList(get('priority'));
  const types = csvList(get('type'));
  const categories = csvList(get('category'));
  const subcategories = csvList(get('subcategory'));
  const groups = csvList(get('group'));
  const sources = csvList(get('source'));
  const tags = csvList(get('tag'));
  const tagMode = get('tagMode');
  const impacts = csvList(get('impact'));
  const urgencies = csvList(get('urgency'));
  const due = csvList(get('due'));
  const origin = get('origin');
  const createdFrom = get('createdFrom');
  const createdTo = get('createdTo');
  const noise = get('noise');
  const view = get('view');
  const aiState = get('aiState');
  const approval = get('approval');
  const approvalCats = csvList(get('approvalCategory'));

  // Custom-field filter params (Phase 2): dynamic `cf_*` family — every param
  // starting with cf_ is one active filter (capture/clear/count follow suit).
  const cfActiveKeys = useMemo(
    () => [...searchParams.keys()].filter((k) => k.startsWith('cf_') && searchParams.get(k)),
    [searchParams],
  );
  const clearCustomFieldParams = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const k of [...next.keys()]) if (k.startsWith('cf_')) next.delete(k);
      next.delete('page');
      return next;
    }, { replace: true });
  };

  const activeTotal = [
    segment && segment !== 'all', statusRaw, assignees.length, priorities.length, types.length,
    categories.length, subcategories.length, groups.length, sources.length, tags.length, impacts.length, urgencies.length, due.length,
    origin, createdFrom || createdTo || get('created'), noise, view, aiState, get('q'), approval || approvalCats.length,
    get('reopened'), // Re-opened view (QA 09-25 #1)
    get('parkKind'), // Auto-help waiting view
    get('requesterId'), // Requester (QA 10-27 #5)
    get('mentioned'), // Mentions view (29 Oct 2026)
    ...cfActiveKeys, // each cf_ param counts like the URL param it is
  ].filter(Boolean).length;
  // What the badge and "Clear all" SHOW (17 Oct 2026): the same number as the
  // Filtered view bar's "Reset filters (n)" — Open + Pending read "2" there
  // and "1" here. Each status counts, as each is its own chip. (activeTotal
  // itself still matches saved views by URL params.)
  const statusValues = statusRaw && statusRaw !== 'any' ? csvList(statusRaw).length : 0;
  const requesterValues = csvList(get('requesterId')).length;
  const shownTotal = activeTotal + Math.max(0, statusValues - 1) + Math.max(0, requesterValues - 1);

  const clearAll = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams();
      for (const key of ['sort', 'dir', 'peek']) {
        const v = prev.get(key);
        if (v) next.set(key, v);
      }
      return next;
    }, { replace: true });
  };

  // Technician search within the facet
  const [techQuery, setTechQuery] = useState('');
  const techs = useMemo(() => {
    const q = techQuery.trim().toLowerCase();
    const list = meta?.technicians || [];
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }, [meta?.technicians, techQuery]);
  // Show the first N technicians + "load more" so the list doesn't grow endlessly.
  const TECH_PAGE = 15;
  const [techLimit, setTechLimit] = useState(TECH_PAGE);
  // When searching, show all matches; otherwise cap to the current limit but
  // always keep any already-selected techs visible.
  const shownTechs = useMemo(() => {
    if (techQuery.trim()) return techs;
    const capped = techs.slice(0, techLimit);
    const extraSelected = techs.slice(techLimit).filter((t) => assignees.includes(String(t.id)));
    return [...capped, ...extraSelected];
  }, [techs, techLimit, techQuery, assignees]);

  // Requester (QA 10-27 #5): search-as-you-type over the requester directory
  // (the same endpoint the ticket form uses); the URL keeps the ids.
  const requesterIds = csvList(get('requesterId'));
  const requesterLabel = useRequesterNames(requesterIds, { hint: get('requesterName') });
  const [reqQuery, setReqQuery] = useState('');
  const [reqResults, setReqResults] = useState([]);
  const [reqLoading, setReqLoading] = useState(false);
  useEffect(() => {
    const q = reqQuery.trim();
    if (q.length < 2) { setReqResults([]); setReqLoading(false); return undefined; }
    let cancelled = false;
    setReqLoading(true);
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => ticketsAPI.requesterSearch(q))
        .then((res) => {
          if (cancelled) return;
          // Directory-only (Entra) hits have no requester id yet — nothing to filter on.
          const list = (res?.data?.requesters || []).filter((r) => r?.id != null);
          for (const r of list) rememberRequesterName(r.id, r.name || r.email);
          setReqResults(list);
        })
        .catch(() => { if (!cancelled) setReqResults([]); })
        .finally(() => { if (!cancelled) setReqLoading(false); });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [reqQuery]);
  const toggleRequester = (id) => {
    const key = String(id);
    const next = requesterIds.includes(key) ? requesterIds.filter((v) => v !== key) : [...requesterIds, key];
    // The deep link's one name is only a seed for the chip; the ids are the filter.
    setParams({ requesterId: next.join(','), requesterName: null });
  };

  // Category tree expansion
  const [expandedCats, setExpandedCats] = useState(() => new Set());
  const toggleCatExpand = (id) => setExpandedCats((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Category type-to-filter — drilling through a big tree is slow, so a search
  // narrows to matching categories/subcategories (parent kept if it or any child
  // matches; only matching children shown unless the parent name itself matches).
  const [catQuery, setCatQuery] = useState('');
  const filteredCategoryTree = useMemo(
    () => filterCategoryTree(meta?.categoryTree || [], catQuery),
    [meta?.categoryTree, catQuery],
  );
  const catSearching = catQuery.trim().length > 0;

  // Created range
  const [showCalendar, setShowCalendar] = useState(false);
  const windowCaptionId = useId();
  const presetCaptionId = useId();
  const now = new Date();
  const activePreset = CREATED_PRESETS.find((p) => {
    const [from, to] = p.range(now);
    return createdFrom === day(from) && createdTo === day(to);
  })?.key || null;
  const applyPreset = (preset) => {
    const [from, to] = preset.range(now);
    setParams({ createdFrom: day(from), createdTo: day(to), created: null });
    setShowCalendar(false);
  };
  // Date window (QA 10-16 #7): the page hands its resolved window and picker
  // down; standalone (tests, a page without one) the rail falls back to the
  // URL token alone.
  const win = createdWindow || resolveCreatedWindow({ token: get('created'), createdFrom, createdTo });
  const pickWindow = (key) => {
    if (onCreatedWindow) onCreatedWindow(key);
    else {
      // setParams treats 'all' as unset, so the token is written directly.
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('created', key);
        for (const k of ['createdFrom', 'createdTo', 'page']) next.delete(k);
        return next;
      }, { replace: true });
    }
    setShowCalendar(false);
  };
  const calendarRange = {
    from: createdFrom ? new Date(`${createdFrom}T00:00:00`) : undefined,
    to: createdTo ? new Date(`${createdTo}T00:00:00`) : undefined,
  };

  const CANNED_VIEWS = [
    { key: 'all', label: 'All tickets', params: { status: 'any' } },
    // QA 11-09 #7: everything still being worked, by anyone or nobody —
    // Open/Pending bases, parked included (the server's `unresolved` segment).
    { key: 'unresolved', label: 'All unresolved', params: { segment: 'unresolved' } },
    // "My open" is explicit about its status scope — an assignee-only filter
    // left board mode (which once fetched every status) showing closed cards
    // under an "open" label (QA 08-04 #15). Scope = Open/Pending-BASE names
    // so custom open statuses stay in "my open" (Phase 8b).
    // QA 10-16 #5: "My open" is Open-base only (Pending and Pending Response
    // are not "open" to the person reading it); "My tickets" is everything of
    // mine still being worked — Open/Pending bases plus parked.
    ...(meta?.actor?.technicianId ? [
      { key: 'mine', label: 'My open', params: { assignee: String(meta.actor.technicianId), status: openBaseStatuses.join(',') } },
      { key: 'my_tickets', label: 'My tickets', params: { assignee: String(meta.actor.technicianId), status: [...openStatuses, PARKED_STATUS].join(',') } },
      // @mentions (29 Oct 2026): notes that named me in the last 30 days, any status.
      { key: 'mentions', label: 'Mentions', params: { mentioned: 'me', status: 'any' }, icon: AtSign },
    ] : []),
    { key: 'unassigned', label: 'Unassigned', params: { segment: 'unassigned' } },
    // QA 12-03 #1: not for a viewer the workspace hides AI suggestions from.
    ...(canSeeAi ? [{ key: 'awaiting_approval', label: 'Awaiting AI approval', params: { aiState: 'suggested' }, icon: Sparkles }] : []),
    { key: 'awaiting', label: 'Awaiting reply', params: { segment: 'awaiting' } },
    // Re-opened (QA 09-25 #1): open tickets that came back from Resolved/Closed
    // and stayed open (10-minute automation flips never count).
    { key: 'reopened', label: 'Re-opened', params: { reopened: '1' }, icon: RotateCcw },
    { key: 'noise', label: 'Noise & spam', params: { noise: 'only', status: 'any' }, icon: VolumeX },
    { key: 'deleted', label: 'Deleted', params: { segment: 'deleted', status: 'any' }, icon: Trash2 },
    // QA 11-09 #4: "Recently closed" (was "Recently resolved"; several
    // workspaces retired Resolved). Still the `resolved` segment, which counts
    // Resolved and Closed, so old links and saved views keep working.
    { key: 'resolved', label: 'Recently closed', params: { segment: 'resolved' } },
    { key: 'solutions', label: 'Verified solutions', params: { solution: 'verified', status: 'any' }, icon: BadgeCheck },
    { key: 'scheduled', label: 'Scheduled', params: { view: 'scheduled' }, icon: CalendarClock },
    // Grouped (plans/TICKET_GROUPING_PLAN.md): repeats closed into an open ticket, tickets combined, suggestions to decide.
    { key: 'grouped', label: 'Grouped', params: { view: 'grouped' }, icon: Layers },
    // Parked (plans/PARKED_BUILD_PLAN.md): waiting on purpose, soonest wake first.
    { key: 'parked', label: 'Parked', params: { segment: 'parked', status: 'any', sort: 'parkedUntil', dir: 'asc' }, icon: PauseCircle },
    // Auto-help (plans/AUTO_HELP_PLAN.md): tickets an automatic answer is
    // waiting on (active park of kind auto_help). Empty while P0 is shadow-only.
    { key: 'auto_help_waiting', label: 'Auto-help waiting', params: { parkKind: 'auto_help', status: 'any' }, icon: Hourglass },
  // QA 10-14 #1: an admin can hide the feature views a workspace does not use.
  ].filter((v) => !(Array.isArray(meta?.hiddenViews) && meta.hiddenViews.includes(v.key)));
  const myCount = (map) => {
    const me = meta?.actor?.technicianId;
    if (me == null || !map) return undefined;
    return map[me] ?? 0;
  };
  const applyView = (v) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams();
      for (const key of ['sort', 'dir']) {
        const val = prev.get(key);
        if (val) next.set(key, val);
      }
      for (const [k, val] of Object.entries(v.params)) next.set(k, String(val));
      return next;
    }, { replace: true });
    onMobileClose?.();
  };
  const viewActive = (v) => Object.entries(v.params).every(([k, val]) => (searchParams.get(k) || '') === String(val))
    && activeTotal === Object.keys(v.params).length;

  // Find a filter (5 Nov 2026): what each section answers to — its rows'
  // words, matched against what is loaded. `show` mirrors each section's own
  // render condition, so "nothing matches" never counts a hidden section.
  const typeNames = registryTypes.length ? registryTypes.map((t) => t.name) : TYPE_OPTIONS_FALLBACK;
  const findSpec = {
    views: { title: 'Views', options: [...CANNED_VIEWS.map((v) => v.label), ...savedViews.map((v) => v.name)] },
    status: { title: 'Status', options: [...statusDefs.map((d) => d.name), 'Parked'] },
    technician: {
      title: 'Members',
      aliases: ['Assignee', 'Technician', 'Agent'],
      options: ['Unassigned', ...(meta?.actor?.technicianId ? ['Assigned to me'] : []), ...(meta?.technicians || []).map((t) => t.name)],
    },
    mentions: { title: 'Mentions', aliases: ['@', 'Mentioned'], options: ['Mentions me', 'Not opened yet'], show: hasActorTech },
    requester: { title: 'Requester', options: requesterIds.map((id) => requesterLabel(id)) },
    priority: { title: 'Priority', options: [4, 3, 2, 1].map((p) => PRIORITY_LABELS[p]) },
    type: { title: 'Type', options: [...typeNames, 'No type'] },
    category: {
      title: 'Category',
      aliases: ['Subcategory'],
      optionMatch: (q) => filterCategoryTree(meta?.categoryTree || [], q).length > 0,
    },
    group: { title: 'Group', options: (meta?.groups || []).map((g) => g.name), show: (meta?.groups?.length || 0) > 0 },
    tag: { title: 'Tags', options: [...(meta?.tags || []).map((t) => t.name), 'Untagged'], show: (meta?.tags?.length || 0) > 0 },
    impact: { title: 'Impact / Urgency', options: ['Low', 'Medium', 'High'], show: Boolean(meta?.hasImpactUrgency) },
    source: { title: 'Source', options: (meta?.sources || []).map((s) => s.label), show: (meta?.sources?.length || 0) > 0 },
    parked: { title: 'Parked', options: PARKED_FILTERS.map((o) => o.label) },
    customFields: {
      title: 'Custom fields',
      options: cfDefs.flatMap((d) => [d.label, ...(Array.isArray(d.options) ? d.options : [])]),
      show: cfDefs.length > 0,
    },
    created: { title: 'Created', options: [...WINDOW_CHOICES.map((c) => (c.key === 'all' ? 'All time' : `Last ${c.label}`)), ...CREATED_PRESETS.map((p) => p.label), 'Between days'] },
    due: { title: 'Due', options: DUE_OPTIONS.map((o) => o.label) },
    origin: { title: 'Origin', options: ORIGIN_FILTERS.map((o) => o.label) },
    approval: { title: 'Approvals', options: [...APPROVAL_FILTERS.map((o) => o.label), ...(meta?.approvalCategories || []).map((c) => c.name)] },
  };
  const findHits = Object.fromEntries(Object.entries(findSpec).map(([k, s]) => [k, sectionFind(s, find)]));
  const findNothing = Boolean(find) && !Object.entries(findSpec).some(([k, s]) => s.show !== false && findHits[k].hit);

  // Searchable sections reached through one of their rows get the typed words
  // in their own box (Members' list is capped, Category's tree stems, the
  // requester search is the server's), and lose them again when the find box
  // clears — unless the person has typed something else there since.
  const seededRef = useRef({ tech: null, cat: null, req: null });
  const techSeed = find && findHits.technician.optionHit ? find : '';
  const catSeed = find && findHits.category.optionHit ? find : '';
  const reqSeed = find && findHits.requester.optionHit ? find : '';
  useEffect(() => {
    const seed = (key, value, setter) => {
      if (value) { seededRef.current[key] = value; setter(value); return; }
      const was = seededRef.current[key];
      if (was === null) return;
      seededRef.current[key] = null;
      setter((cur) => (cur === was ? '' : cur));
    };
    seed('tech', techSeed, setTechQuery);
    seed('cat', catSeed, setCatQuery);
    seed('req', reqSeed, setReqQuery);
  }, [techSeed, catSeed, reqSeed]);

  // Snapshot the active filter query for a new saved view.
  const FILTER_KEYS = ['segment', 'status', 'assignee', 'requesterId', 'priority', 'type', 'category', 'subcategory', 'group', 'source', 'tag', 'tagMode', 'impact', 'urgency', 'due', 'origin', 'createdFrom', 'createdTo', 'created', 'resolvedFrom', 'resolvedTo', 'noise', 'solution', 'parked', 'parkKind', 'reopened', 'mentioned', 'mentionedSince', 'mentionedUnseen', 'q', 'view', 'aiState', 'approval', 'approvalCategory'];
  const captureParams = () => {
    const out = {};
    for (const k of FILTER_KEYS) { const val = searchParams.get(k); if (val) out[k] = val; }
    // Dynamic cf_* family (Phase 2): saved views capture every custom-field
    // param — the params blob is schema-free Json, so they round-trip as-is.
    for (const k of cfActiveKeys) out[k] = searchParams.get(k);
    return out;
  };
  const saveCurrentView = async () => {
    const name = newViewName.trim();
    if (!name) return;
    try {
      await ticketsAPI.createSavedView({ name, params: captureParams(), shared: false });
      setNewViewName(''); setSavingView(false);
      await loadSavedViews();
    } catch { /* non-fatal */ }
  };
  const deleteSavedView = async (id) => {
    try { await ticketsAPI.deleteSavedView(id); await loadSavedViews(); } catch { /* non-fatal */ }
  };
  const toggleShareView = async (v) => {
    try { await ticketsAPI.updateSavedView(v.id, { shared: !v.shared }); await loadSavedViews(); } catch { /* non-fatal */ }
  };

  const body = (
    <RailScrollContext.Provider value={reserveRoom}>
      <div className="flex items-center gap-1.5 px-3 py-2.5 border-b border-border/60">
        <ListFilter className="w-4 h-4 text-blue-500" aria-hidden="true" />
        <span className="text-sm font-bold text-foreground">Filters</span>
        {activeTotal > 0 && (
          <button
            onClick={clearAll}
            className="tp-focus-ring text-[11px] font-semibold text-red-500 hover:text-red-700 dark:hover:text-red-200 rounded px-1"
          >
            Clear all ({shownTotal})
          </button>
        )}
        {docked && !mobileOpen && (
          <button
            type="button"
            onClick={togglePin}
            aria-pressed={pinned}
            aria-label={pinned ? 'Unpin filters' : 'Pin filters open'}
            title={pinned
              ? 'Pinned: the filters stay open. Click to let them tuck away while you scroll the list.'
              : 'Unpinned: the filters tuck away while you scroll the list. Click to keep them open.'}
            data-testid="rail-pin"
            className={`tp-focus-ring ml-auto p-1 rounded-lg hover:bg-muted ${pinned ? 'text-blue-600 dark:text-blue-300' : 'text-muted-foreground/50 hover:text-muted-foreground'}`}
          >
            {pinned ? <Pin className="w-4 h-4" aria-hidden="true" /> : <PinOff className="w-4 h-4" aria-hidden="true" />}
          </button>
        )}
        {mobileOpen ? (
          <button onClick={onMobileClose} aria-label="Close filters" className="tp-focus-ring ml-auto p-1 rounded-lg text-muted-foreground/75 hover:bg-muted">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        ) : (
          <button
            onClick={collapseByHand}
            aria-label="Collapse filters"
            title="Collapse filters"
            className={`tp-focus-ring ${docked ? '' : 'ml-auto '}p-1 rounded-lg text-muted-foreground/50 hover:text-muted-foreground hover:bg-muted`}
          >
            <ChevronsLeft className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="px-3 pt-2 pb-1.5 border-b border-border/60">
        <label className="relative block">
          <span className="sr-only">Find a filter</span>
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" aria-hidden="true" />
          <input
            type="search"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && findQuery) { e.stopPropagation(); setFindQuery(''); } }}
            placeholder="Find a filter…"
            data-testid="rail-find"
            className="tp-focus-ring w-full rounded-md border border-input bg-card py-1 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/60"
          />
        </label>
      </div>

      <div
        ref={railScrollRef}
        style={{ paddingBottom: railPad }}
        className="flex flex-col flex-1 min-h-0 overflow-y-auto settings-scrollbar"
        data-testid="rail-scroll"
      >
        {/* Desktop: natural height, scrolls with the page (one scrollbar). Mobile
            drawer: this region scrolls inside the fixed-height slide-over. */}
        {findNothing && (
          <p className="px-3 py-3 text-xs text-muted-foreground" data-testid="rail-find-none">
            No filter matches “{findQuery.trim()}”.
          </p>
        )}
        <Section title="Views" icon={LayoutList} defaultOpen options={findSpec.views.options}>
          {(sf) => (
            <div className="space-y-0.5">
              {CANNED_VIEWS.filter((v) => sf.match(v.label)).map((v) => {
                const count = {
                  all: stats?.all, unresolved: stats?.unresolved, unassigned: stats?.unassigned, awaiting: stats?.awaiting,
                  // QA 10-16 #5: each "my" view counts exactly what its list shows.
                  mine: myCount(stats?.byTechnicianOpenOnly),
                  my_tickets: myCount(stats?.byTechnicianActive),
                  awaiting_approval: stats?.awaitingApproval,
                  noise: stats?.noise, deleted: stats?.deleted, resolved: stats?.resolved,
                }[v.key];
                return (
                  <button
                    key={v.key}
                    onClick={() => applyView(v)}
                    className={`tp-focus-ring w-full min-w-0 flex items-center gap-1.5 text-left px-1.5 py-1 rounded-md text-sm ${
                      viewActive(v) ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 font-semibold' : 'text-muted-foreground hover:bg-muted/50'
                    }`}
                  >
                    {v.icon && <v.icon className="w-3.5 h-3.5 text-muted-foreground/75 flex-shrink-0" aria-hidden="true" />}
                    <span className="flex-1 min-w-0 truncate"><Hit text={v.label} /></span>
                    {count != null && <span className="text-xs font-medium text-muted-foreground/80 tabular-nums flex-shrink-0 pl-1">{count.toLocaleString()}</span>}
                    {v.key === 'mentions' && unseenMentions > 0 && (
                      <span data-testid="mentions-unseen" title={`${unseenMentions} not opened yet`} className="text-xs font-semibold text-blue-600 dark:text-blue-300 tabular-nums flex-shrink-0 pl-1">
                        {unseenMentions} new
                      </span>
                    )}
                  </button>
                );
              })}

              {/* Saved views — the user's own + workspace-shared */}
              {savedViews.some((v) => sf.match(v.name)) && (
                <div className="mt-1.5 pt-1.5 border-t border-border/60 space-y-0.5">
                  {savedViews.filter((v) => sf.match(v.name)).map((v) => (
                    <div key={v.id} className="group/sv flex items-center gap-1">
                      <button
                        onClick={() => applyView(v)}
                        title={v.shared && !v.mine ? `Shared by ${v.ownerEmail}` : undefined}
                        className={`tp-focus-ring flex-1 min-w-0 flex items-center gap-1.5 text-left px-1.5 py-1 rounded-md text-sm ${
                          viewActive(v) ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 font-semibold' : 'text-muted-foreground hover:bg-muted/50'
                        }`}
                      >
                        {v.shared ? <Users className="w-3 h-3 text-indigo-400 flex-shrink-0" aria-hidden="true" /> : <Star className="w-3 h-3 text-amber-400 flex-shrink-0" aria-hidden="true" />}
                        <span className="flex-1 truncate"><Hit text={v.name} /></span>
                      </button>
                      {canShare && v.mine && (
                        <button
                          onClick={() => toggleShareView(v)}
                          title={v.shared ? 'Unshare from workspace' : 'Share to workspace'}
                          className={`tp-focus-ring p-0.5 rounded opacity-0 group-hover/sv:opacity-100 focus:opacity-100 ${v.shared ? 'text-indigo-500' : 'text-muted-foreground/50 hover:text-indigo-500'}`}
                        >
                          <Users className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {v.mine && (
                        confirmDeleteView === v.id ? (
                          <span className="flex items-center gap-0.5 flex-shrink-0" onMouseLeave={() => setConfirmDeleteView(null)}>
                            <button
                              onClick={() => { deleteSavedView(v.id); setConfirmDeleteView(null); }}
                              title="Confirm delete"
                              className="tp-focus-ring px-1.5 py-0.5 rounded text-[10px] font-bold text-white bg-red-500 hover:bg-red-600"
                            >
                            Delete
                            </button>
                            <button
                              onClick={() => setConfirmDeleteView(null)}
                              title="Cancel"
                              className="tp-focus-ring p-0.5 rounded text-muted-foreground/75 hover:text-muted-foreground"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteView(v.id)}
                            title="Delete view"
                            className="tp-focus-ring p-0.5 rounded text-muted-foreground/50 hover:text-red-500 opacity-0 group-hover/sv:opacity-100 focus:opacity-100 flex-shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Save current filters (not while the find narrows the views) */}
              {!sf.filtering && (
                <div className="mt-1.5 pt-1.5 border-t border-border/60">
                  {savingView ? (
                    <div className="flex items-center gap-1">
                      <input
                        autoFocus
                        value={newViewName}
                        onChange={(e) => setNewViewName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') saveCurrentView(); if (e.key === 'Escape') { setSavingView(false); setNewViewName(''); } }}
                        placeholder="View name…"
                        className="tp-focus-ring flex-1 min-w-0 px-2 py-1 text-xs bg-card border border-input rounded-md placeholder:text-muted-foreground/75"
                      />
                      <button onClick={saveCurrentView} disabled={!newViewName.trim()} className="tp-focus-ring p-1 rounded-md bg-primary text-primary-foreground disabled:opacity-50" title="Save view">
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button onClick={() => { setSavingView(false); setNewViewName(''); }} className="tp-focus-ring p-1 rounded-md text-muted-foreground/75 hover:bg-muted" title="Cancel">
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setSavingView(true)}
                      disabled={activeTotal === 0}
                      title={activeTotal === 0 ? 'Apply some filters first' : 'Save the current filters as a view'}
                      className="tp-focus-ring w-full flex items-center gap-1.5 px-1.5 py-1 rounded-md text-[13px] text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 disabled:opacity-40 disabled:hover:bg-transparent"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Save current filters…
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </Section>

        {/* Status */}
        <SortableFacet {...facetProps('status')}>
          <Section
            title="Status"
            activeCount={statusRaw && statusRaw !== 'any' ? statuses.length : 0}
            onClear={() => setParams({ status: null, segment: null })}
            defaultOpen
            options={findSpec.status.options}
          >
            {statusDefs.map((d) => (
              <Facet
                key={d.name}
                checked={segment === '' && statuses.includes(d.name)}
                onToggle={() => toggleStatus(d.name)}
                count={statusCountMap ? (statusCountMap.get(d.name) || 0) : undefined}
                onOnly={() => setParams({ segment: null, status: d.name })}
                findText={d.name}
              >
                <span aria-hidden="true" className={`w-2 h-2 rounded-full flex-shrink-0 ${statusDotClass(d)}`} />
                <span className="truncate"><Hit text={d.name} /></span>
              </Facet>
            ))}
            {/* Parked is its own option: a parked ticket keeps Pending underneath,
                so the statuses above count it only when it is NOT parked. */}
            <Facet
              checked={segment === '' && statuses.includes(PARKED_STATUS)}
              onToggle={() => toggleStatus(PARKED_STATUS)}
              count={statusCountMap ? (facets?.statusParked || 0) : undefined}
              onOnly={() => setParams({ segment: null, status: PARKED_STATUS })}
              findText="Parked"
            >
              <PauseCircle className="w-3 h-3 flex-shrink-0 text-violet-500 dark:text-violet-300" aria-hidden="true" />
              <span className="truncate"><Hit text="Parked" /></span>
            </Facet>
          </Section>
        </SortableFacet>

        {/* Technician */}
        <SortableFacet {...facetProps('technician')}>
          <Section
            title="Members"
            activeCount={assignees.length}
            onClear={() => setParams({ assignee: null })}
            defaultOpen
            options={findSpec.technician.options}
            aliases={findSpec.technician.aliases}
            onShowAll={() => setTechQuery('')}
          >
            <div className="relative mb-1">
              <Search className="w-3 h-3 text-muted-foreground/50 absolute left-2 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={techQuery}
                onChange={(e) => setTechQuery(e.target.value)}
                placeholder="Find member…"
                aria-label="Search members"
                className="tp-focus-ring w-full pl-6 pr-2 py-1 text-xs bg-muted/50 border border-border rounded-md placeholder:text-muted-foreground/75"
              />
            </div>
            <div>
              <Facet checked={assignees.includes('unassigned')} onToggle={() => toggleCsv('assignee', 'unassigned')} findText="Unassigned">
                <span className="text-muted-foreground/75 italic"><Hit text="Unassigned" /></span>
              </Facet>
              {meta?.actor?.technicianId && (
                <Facet
                  checked={assignees.includes(String(meta.actor.technicianId))}
                  onToggle={() => toggleCsv('assignee', String(meta.actor.technicianId))}
                  findText="Assigned to me"
                >
                  <span className="font-medium"><Hit text="Assigned to me" /></span>
                </Facet>
              )}
              {shownTechs.map((t) => (
                <Facet
                  key={t.id}
                  checked={assignees.includes(String(t.id))}
                  onToggle={() => toggleCsv('assignee', String(t.id))}
                  count={stats?.byTechnician?.[t.id]}
                  findText={t.name}
                >
                  <PersonAvatar name={t.name} photoUrl={t.photoUrl} size="h-4.5 w-4.5 h-[18px] w-[18px]" textSize="text-[8px]" />
                  <span className="truncate"><Hit text={t.name} /></span>
                </Facet>
              ))}
              {!techQuery.trim() && techs.length > techLimit && (
                <button
                  onClick={() => setTechLimit((n) => n + TECH_PAGE)}
                  className="tp-focus-ring w-full text-left px-1.5 py-1 mt-0.5 rounded-md text-[12px] font-medium text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15"
                >
                  Show {Math.min(TECH_PAGE, techs.length - techLimit)} more · {techs.length - techLimit} hidden
                </button>
              )}
            </div>
          </Section>
        </SortableFacet>

        {/* Mentions (MEGA 11-14 Part H): "Mentions me" next to Members,
            combinable with every other filter and the search. Only for someone
            who can be mentioned here: mentions are kept per agent of this
            workspace, so without an agent row there is nothing to find. */}
        {hasActorTech && (
          <SortableFacet {...facetProps('mentions')}>
            <Section
              title="Mentions"
              activeCount={mentioned ? 1 : 0}
              onClear={() => setParams({ mentioned: null, mentionedSince: null, mentionedUnseen: null })}
              defaultOpen
              options={findSpec.mentions.options}
              aliases={findSpec.mentions.aliases}
              rowFilter={false}
            >
              <div data-testid="mentions-filter">
                <Facet checked={mentioned} onToggle={toggleMentioned}>
                  <AtSign className="w-3.5 h-3.5 flex-shrink-0 text-blue-500 dark:text-blue-300" aria-hidden="true" />
                  <span className="truncate"><Hit text="Mentions me" /></span>
                  {unseenMentions > 0 && (
                    <span className="ml-auto pl-1 text-xs font-semibold tabular-nums text-blue-600 dark:text-blue-300" title={`${unseenMentions} not opened yet`}>
                      {unseenMentions} new
                    </span>
                  )}
                </Facet>
                {mentioned && (
                  <div className="mt-1 space-y-1.5 pl-2" data-testid="mentions-options">
                    <ChoiceRow
                      label="Show"
                      value={mentionUnseen ? 'unseen' : 'all'}
                      onChange={(v) => setParams({ mentionedUnseen: v === 'unseen' ? '1' : null })}
                      choices={[{ value: 'unseen', label: 'Not opened yet' }, { value: 'all', label: 'All' }]}
                    />
                    <ChoiceRow
                      label="From"
                      value={mentionSince}
                      onChange={(v) => setParams({ mentionedSince: v === '30' ? null : v })}
                      choices={[{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: 'any', label: 'Any time' }]}
                    />
                  </div>
                )}
              </div>
            </Section>
          </SortableFacet>
        )}

        {/* Requester (QA 10-27 #5): the Members pattern, fed by a search */}
        <SortableFacet {...facetProps('requester')}>
          <Section
            title="Requester"
            activeCount={requesterIds.length}
            onClear={() => setParams({ requesterId: null, requesterName: null })}
            options={findSpec.requester.options}
            onShowAll={() => setReqQuery('')}
          >
            <div className="relative mb-1">
              <Search className="w-3 h-3 text-muted-foreground/50 absolute left-2 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={reqQuery}
                onChange={(e) => setReqQuery(e.target.value)}
                placeholder="Find requester…"
                aria-label="Search requesters"
                className="tp-focus-ring w-full pl-6 pr-2 py-1 text-xs bg-muted/50 border border-border rounded-md placeholder:text-muted-foreground/75"
              />
            </div>
            <div data-testid="requester-facet">
              {requesterIds.map((id) => (
                <Facet key={`picked-${id}`} checked onToggle={() => toggleRequester(id)} findText={requesterLabel(id)}>
                  <PersonAvatar name={requesterLabel(id)} size="h-[18px] w-[18px]" textSize="text-[8px]" />
                  <span className="truncate"><Hit text={requesterLabel(id)} /></span>
                </Facet>
              ))}
              {reqResults.filter((r) => !requesterIds.includes(String(r.id))).map((r) => (
                <Facet key={r.id} checked={false} onToggle={() => toggleRequester(r.id)}>
                  <PersonAvatar name={r.name || r.email} size="h-[18px] w-[18px]" textSize="text-[8px]" />
                  <span className="truncate" title={r.email || undefined}>{r.name || r.email}</span>
                </Facet>
              ))}
              {reqQuery.trim().length < 2 && requesterIds.length === 0 && (
                <p className="px-1.5 py-1 text-[12px] text-muted-foreground/75">Type a name or e-mail to find a requester.</p>
              )}
              {reqQuery.trim().length >= 2 && reqLoading && reqResults.length === 0 && (
                <p className="px-1.5 py-1 text-[12px] text-muted-foreground/75">Searching…</p>
              )}
              {reqQuery.trim().length >= 2 && !reqLoading && reqResults.length === 0 && (
                <p className="px-1.5 py-1 text-[12px] text-muted-foreground/75">No requester matches “{reqQuery.trim()}”.</p>
              )}
            </div>
          </Section>
        </SortableFacet>

        {/* Priority */}
        <SortableFacet {...facetProps('priority')}>
          <Section title="Priority" activeCount={priorities.length} onClear={() => setParams({ priority: null })} defaultOpen options={findSpec.priority.options}>
            {[4, 3, 2, 1].map((p) => (
              <Facet
                key={p}
                checked={priorities.includes(String(p))}
                onToggle={() => toggleCsv('priority', String(p))}
                count={priorityCountMap ? (priorityCountMap.get(String(p)) || 0) : undefined}
                onOnly={() => setParams({ priority: String(p) })}
                findText={PRIORITY_LABELS[p]}
              >
                <span aria-hidden="true" className={`w-2 h-2 rounded-full ${PRIORITY_STRIP_COLORS[p] || 'bg-muted-foreground/40'}`} />
                <Hit text={PRIORITY_LABELS[p]} />
              </Facet>
            ))}
          </Section>
        </SortableFacet>

        {/* Type — the workspace's registry vocabulary + "No type" (FS leaves
            type optional, so type-less tickets are a real population). */}
        <SortableFacet {...facetProps('type')}>
          <Section title="Type" activeCount={types.length} onClear={() => setParams({ type: null })} options={findSpec.type.options}>
            {typeNames.map((t) => (
              <Facet key={t} checked={types.includes(t)} onToggle={() => toggleCsv('type', t)} findText={t}><Hit text={t} /></Facet>
            ))}
            <Facet checked={types.includes('none')} onToggle={() => toggleCsv('type', 'none')} findText="No type">
              <span className="italic text-muted-foreground/75"><Hit text="No type" /></span>
            </Facet>
          </Section>
        </SortableFacet>

        {/* Category tree */}
        <SortableFacet {...facetProps('category')}>
          <Section
            title="Category"
            activeCount={categories.length + subcategories.length}
            onClear={() => setParams({ category: null, subcategory: null })}
            aliases={findSpec.category.aliases}
            optionMatch={findSpec.category.optionMatch}
            onShowAll={() => setCatQuery('')}
          >
            <div className="relative mb-1">
              <Search className="w-3 h-3 text-muted-foreground/50 absolute left-2 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={catQuery}
                onChange={(e) => setCatQuery(e.target.value)}
                placeholder="Find category…"
                aria-label="Search categories"
                className="tp-focus-ring w-full pl-6 pr-2 py-1 text-xs bg-muted/50 border border-border rounded-md placeholder:text-muted-foreground/75"
              />
            </div>
            <div>
              {filteredCategoryTree.map((cat) => {
                const expanded = catSearching || expandedCats.has(cat.id);
                return (
                  <div key={cat.id}>
                    <div className="flex items-center">
                      {cat.subcategories.length > 0 && !catSearching ? (
                        <button
                          onClick={() => toggleCatExpand(cat.id)}
                          aria-label={`${expandedCats.has(cat.id) ? 'Collapse' : 'Expand'} ${cat.name}`}
                          className="tp-focus-ring p-0.5 rounded text-muted-foreground/50 hover:text-muted-foreground"
                        >
                          {expandedCats.has(cat.id)
                            ? <ChevronDown className="w-3 h-3" aria-hidden="true" />
                            : <ChevronRight className="w-3 h-3" aria-hidden="true" />}
                        </button>
                      ) : <span className="w-4" aria-hidden="true" />}
                      <div className="flex-1 min-w-0">
                        <Facet checked={categories.includes(String(cat.id))} onToggle={() => toggleCsv('category', String(cat.id))}>
                          <span className="truncate"><Hit text={cat.name} /></span>
                        </Facet>
                      </div>
                    </div>
                    {expanded && cat.subcategories.map((sub) => (
                      <div key={sub.id} className="pl-7">
                        <Facet checked={subcategories.includes(String(sub.id))} onToggle={() => toggleCsv('subcategory', String(sub.id))}>
                          <span className="truncate text-muted-foreground"><Hit text={sub.name} /></span>
                        </Facet>
                      </div>
                    ))}
                  </div>
                );
              })}
              {catSearching && filteredCategoryTree.length === 0 && (
                <p className="px-2 py-2 text-xs text-muted-foreground/75">No category matches “{catQuery}”.</p>
              )}
            </div>
          </Section>
        </SortableFacet>

        {/* Group */}
        {(meta?.groups?.length || 0) > 0 && (
          <SortableFacet {...facetProps('group')}>
            <Section title="Group" activeCount={groups.length} onClear={() => setParams({ group: null })} options={findSpec.group.options}>
              <div>
                {meta.groups.map((g) => (
                  <Facet
                    key={g.id}
                    checked={groups.includes(String(g.freshserviceId))}
                    onToggle={() => toggleCsv('group', String(g.freshserviceId))}
                    findText={g.name}
                  >
                    <span className="truncate"><Hit text={g.name} /></span>
                  </Facet>
                ))}
              </div>
            </Section>
          </SortableFacet>
        )}

        {/* Tags (gap plan P1) */}
        {(meta?.tags?.length || 0) > 0 && (
          <SortableFacet {...facetProps('tag')}>
            <Section title="Tags" activeCount={tags.length} onClear={() => setParams({ tag: null, tagMode: null })} options={findSpec.tag.options}>
              {tags.length > 1 && (
                <div className="flex items-center gap-1 mb-1 px-1.5">
                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground/75">Match</span>
                  {['any', 'all'].map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setParams({ tagMode: mode === 'any' ? null : mode })}
                      aria-pressed={(tagMode || 'any') === mode}
                      className={`tp-focus-ring px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                        (tagMode || 'any') === mode ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : 'text-muted-foreground/75 hover:bg-muted/50'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}
              {/* QA 11-12 #3: a 200-tag workspace scrolls inside the section
                  instead of making the rail endless (Find a filter still narrows it). */}
              <div className={meta.tags.length > 12 ? 'max-h-72 overflow-y-auto settings-scrollbar pr-1' : ''} data-testid="rail-tag-list">
                {meta.tags.map((t) => (
                  <Facet
                    key={t.id}
                    checked={tags.includes(String(t.id))}
                    onToggle={() => toggleCsv('tag', String(t.id))}
                    findText={t.name}
                  >
                    <TagChip tag={t} size="xs" />
                  </Facet>
                ))}
              </div>
              <Facet checked={tags.includes('none')} onToggle={() => toggleCsv('tag', 'none')} findText="Untagged">
                <span className="text-muted-foreground/75 italic"><Hit text="Untagged" /></span>
              </Facet>
            </Section>
          </SortableFacet>
        )}

        {/* Impact / urgency (P1.5) — appears once anyone uses the fields */}
        {meta?.hasImpactUrgency && (
          <SortableFacet {...facetProps('impact')}>
            <Section title="Impact / Urgency" activeCount={impacts.length + urgencies.length} onClear={() => setParams({ impact: null, urgency: null })} options={findSpec.impact.options} rowFilter={false}>
              {[['impact', impacts], ['urgency', urgencies]].map(([key, active]) => (
                <div key={key} className="flex items-center gap-1 px-1.5 py-0.5">
                  <span className="w-14 text-[10px] uppercase tracking-wide text-muted-foreground/75">{key}</span>
                  {[1, 2, 3].map((v) => (
                    <button
                      key={v}
                      onClick={() => toggleCsv(key, String(v))}
                      aria-pressed={active.includes(String(v))}
                      className={`tp-focus-ring px-1.5 py-0.5 rounded text-[11px] font-medium ${
                        active.includes(String(v)) ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : 'text-muted-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Hit text={['Low', 'Med', 'High'][v - 1]} />
                    </button>
                  ))}
                </div>
              ))}
            </Section>
          </SortableFacet>
        )}

        {/* Source */}
        {(meta?.sources?.length || 0) > 0 && (
          <SortableFacet {...facetProps('source')}>
            <Section title="Source" activeCount={sources.length} onClear={() => setParams({ source: null })} options={findSpec.source.options}>
              {meta.sources.map((s) => (
                <Facet
                  key={s.value}
                  checked={sources.includes(String(s.value))}
                  onToggle={() => toggleCsv('source', String(s.value))}
                  count={sourceCounts ? (sourceCounts.get(String(s.value)) || 0) : s.count}
                  findText={s.label}
                >
                  <Hit text={s.label} />
                </Facet>
              ))}
              <p className="px-1.5 pt-1 text-[10.5px] text-muted-foreground/70">
                {sourceCounts ? 'Counts follow the current view (status, dates, other filters).' : 'Counts cover the whole workspace.'}
              </p>
            </Section>
          </SortableFacet>
        )}

        {/* Parked (plans/PARKED_BUILD_PLAN.md): one pick; counts follow the view. */}
        <SortableFacet {...facetProps('parked')}>
          <Section title="Parked" activeCount={get('parked') ? 1 : 0} onClear={() => setParams({ parked: null })} options={findSpec.parked.options}>
            {PARKED_FILTERS.map((opt) => (
              <Facet
                key={opt.value}
                checked={get('parked') === opt.value}
                onToggle={() => setParams({ parked: get('parked') === opt.value ? null : opt.value })}
                count={facets?.parked ? (facets.parked[opt.value] ?? 0) : undefined}
                findText={opt.label}
              >
                <Hit text={opt.label} />
              </Facet>
            ))}
          </Section>
        </SortableFacet>

        {/* Custom fields (Phase 2) — defs-driven typed inputs over cf_* params */}
        {cfDefs.length > 0 && (
          <SortableFacet {...facetProps('customFields')}>
            <Section
              title="Custom fields"
              icon={SlidersHorizontal}
              activeCount={cfActiveKeys.length}
              onClear={clearCustomFieldParams}
              options={findSpec.customFields.options}
            >
              {(sf) => (
                <div className="space-y-0.5">
                  {cfDefs.filter((def) => sf.match([def.label, ...(Array.isArray(def.options) ? def.options : [])])).map((def) => (
                    <CustomFieldFacetInput key={def.key} def={def} get={get} setParams={setParams} />
                  ))}
                </div>
              )}
            </Section>
          </SortableFacet>
        )}

        {/* Created */}
        <SortableFacet {...facetProps('created')}>
          <Section
            title="Created"
            icon={CalendarDays}
            activeCount={createdFrom || createdTo || get('created') ? 1 : 0}
            onClear={() => { setParams({ createdFrom: null, createdTo: null, created: null }); setShowCalendar(false); }}
            options={findSpec.created.options}
            rowFilter={false}
          >
            {/* The date window — the toolbar's 7d · 30d · 90d · All. It only
                hides FINISHED tickets; open and pending work always shows,
                so it is labelled apart from the strict presets below (QA 11-30). */}
            <p id={windowCaptionId} className="px-1.5 pb-0.5 text-[10px] font-medium text-muted-foreground truncate" data-testid="rail-window-caption">
              {WINDOW_CAPTION}
            </p>
            <div className="mb-1.5 flex items-center gap-0.5" role="group" aria-labelledby={windowCaptionId} data-testid="rail-window">
              {WINDOW_CHOICES.map((c) => {
                const on = !win.custom && win.key === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => pickWindow(c.key)}
                    aria-pressed={on}
                    title={windowChipTitle(c)}
                    className={`tp-focus-ring flex-1 rounded-md px-1 py-1 text-xs tabular-nums ${on ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 font-semibold' : 'text-muted-foreground hover:bg-muted/50'}`}
                  >
                    {c.key === 'all' ? 'All time' : c.label}
                  </button>
                );
              })}
            </div>
            {!win.custom && win.key !== 'all' && (
              <p className="px-1.5 pb-1.5 text-[10px] text-muted-foreground/75">
                {win.searching ? 'The search stays in this window; pick All time to search every date.' : 'Open and pending tickets always show, whatever their age.'}
              </p>
            )}
            <p id={presetCaptionId} className="px-1.5 pb-0.5 text-[10px] font-medium text-muted-foreground" data-testid="rail-presets-caption">
              Exact dates
            </p>
            <div className="grid grid-cols-2 gap-0.5 mb-1" role="group" aria-labelledby={presetCaptionId}>
              {CREATED_PRESETS.map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  title={createdRangeTitle(...preset.range(now), now)}
                  onClick={() => applyPreset(preset)}
                  className={`tp-focus-ring text-left px-1.5 py-1 rounded-md text-xs ${
                    activePreset === preset.key ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 font-semibold' : 'text-muted-foreground hover:bg-muted/50'
                  }`}
                >
                  <Hit text={preset.label} />
                </button>
              ))}
              <button
                onClick={() => setShowCalendar((v) => !v)}
                aria-expanded={showCalendar}
                className={`tp-focus-ring text-left px-1.5 py-1 rounded-md text-xs ${
                  showCalendar || (createdFrom && !activePreset) ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 font-semibold' : 'text-muted-foreground hover:bg-muted/50'
                }`}
              >
              Between days…
              </button>
            </div>
            {(createdFrom || createdTo) && (
              <p className="px-1.5 pb-1 text-[10px] text-muted-foreground/75">
                {createdFrom || '…'} → {createdTo || 'today'}
              </p>
            )}
            {showCalendar && (
              <div className="tp-rail-calendar rounded-lg border border-border/60 bg-muted/30 p-1">
                <ErrorBoundary variant="inline" label="calendar"><Suspense fallback={<div className="h-64" role="status" aria-label="Loading calendar" />}><DayPicker
                  mode="range"
                  numberOfMonths={1}
                  weekStartsOn={1}
                  selected={calendarRange.from ? calendarRange : undefined}
                  onSelect={(range) => {
                    setParams({
                      createdFrom: range?.from ? day(range.from) : null,
                      createdTo: range?.to ? day(range.to) : (range?.from ? day(range.from) : null),
                    });
                  }}
                  disabled={{ after: new Date() }}
                /></Suspense></ErrorBoundary>
              </div>
            )}
          </Section>
        </SortableFacet>

        {/* Due */}
        <SortableFacet {...facetProps('due')}>
          <Section title="Due" activeCount={due.length} onClear={() => setParams({ due: null })} options={findSpec.due.options}>
            {DUE_OPTIONS.map((o) => (
              <Facet key={o.value} checked={due.includes(o.value)} onToggle={() => toggleCsv('due', o.value)} findText={o.label}>
                <Hit text={o.label} />
              </Facet>
            ))}
          </Section>
        </SortableFacet>

        {/* Origin */}
        <SortableFacet {...facetProps('origin')}>
          <Section title="Origin" activeCount={origin ? 1 : 0} onClear={() => setParams({ origin: null })} options={findSpec.origin.options}>
            {ORIGIN_FILTERS.map(({ v, label }) => (
              <Facet key={v} checked={origin === v} onToggle={() => setParams({ origin: origin === v ? null : v })} findText={label}>
                <Hit text={label} />
              </Facet>
            ))}
          </Section>
        </SortableFacet>

        {/* Approvals — has one / waiting / approved / rejected, by category */}
        <SortableFacet {...facetProps('approval')}>
          <Section title="Approvals" activeCount={(approval ? 1 : 0) + approvalCats.length} onClear={() => setParams({ approval: null, approvalCategory: null })} options={findSpec.approval.options}>
            {(sf) => (
              <>
                {APPROVAL_FILTERS.map(({ v, label }) => (
                  <Facet key={v} checked={approval === v} onToggle={() => setParams({ approval: approval === v ? null : v })} findText={label}>
                    <Hit text={label} />
                  </Facet>
                ))}
                {(meta?.approvalCategories || []).some((c) => sf.match(c.name)) && (
                  <div className="mt-1.5 pt-1.5 border-t border-border/60">
                    <p className="px-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/60">Category</p>
                    {(meta?.approvalCategories || []).map((c) => (
                      <Facet key={c.id} checked={approvalCats.includes(String(c.id))} onToggle={() => toggleCsv('approvalCategory', String(c.id))} findText={c.name}>
                        <Hit text={c.name} />
                      </Facet>
                    ))}
                  </div>
                )}
              </>
            )}
          </Section>
        </SortableFacet>
      </div>
    </RailScrollContext.Provider>
  );

  // Mobile: a native-feeling bottom sheet (drag the handle down to dismiss).
  // Always mounted so vaul can animate both in and out; visibility = `mobileOpen`.
  if (sheet) {
    return (
      <Drawer.Root open={mobileOpen} onOpenChange={(o) => { if (!o) onMobileClose?.(); }} shouldScaleBackground>
        <Drawer.Portal>
          <Drawer.Overlay className="lg:hidden fixed inset-0 z-50 bg-slate-900/40 dark:bg-black/60" />
          <Drawer.Content className="lg:hidden fixed inset-x-0 bottom-0 z-50 flex flex-col rounded-t-2xl bg-card shadow-soft max-h-[88vh] focus:outline-none">
            <Drawer.Title className="sr-only">Ticket filters</Drawer.Title>
            <div className="pt-2.5 pb-1 flex justify-center shrink-0" aria-hidden="true">
              <span className="h-1.5 w-10 rounded-full bg-muted-foreground/40" />
            </div>
            <RailFindContext.Provider value={find}>{body}</RailFindContext.Provider>
            <div className="pb-safe shrink-0" aria-hidden="true" />
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  // Desktop: one always-full-height sticky rail whose WIDTH animates, so the
  // grid track (and the table next to it) reflows smoothly and reclaims the
  // freed space. Both content layers stay mounted and cross-fade.
  return (
    <aside
      ref={asideRef}
      aria-label="Ticket filters"
      data-collapsed={collapsed ? 'true' : undefined}
      data-tucked={autoTucked ? 'true' : undefined}
      data-peek={peek ? 'true' : undefined}
      onMouseEnter={autoTucked ? () => schedulePeek(true, 350) : undefined}
      // The mouse leaving closes the peek, unless you are typing in a box
      // inside it (Find a filter, a date). Focus left on a hidden button
      // would otherwise hold it open after any click.
      onMouseLeave={autoTucked ? (e) => {
        const el = document.activeElement;
        if (e.currentTarget.contains(el) && el?.matches?.('input[type="text"], input[type="search"], input:not([type]), textarea')) { clearTimeout(peekTimer.current); return; }
        clearTimeout(peekTimer.current);
        peekTimer.current = setTimeout(() => {
          if (asideRef.current?.contains(document.activeElement)) document.activeElement.blur();
          setPeek(false);
        }, 300);
      } : undefined}
      onBlur={autoTucked ? (e) => { if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) schedulePeek(false, 0); } : undefined}
      onKeyDown={peek ? (e) => { if (e.key === 'Escape') schedulePeek(false, 0); } : undefined}
      // Docked (fixed working area): fills its grid cell, never longer than the
      // window. Otherwise sticky UNDER the app header — top-4 used to slide the
      // "Filters" title beneath the 64 px bar and push the bottom off screen.
      className={`hidden lg:flex flex-col tp-card rounded-xl ${peek ? 'overflow-visible' : 'overflow-hidden'}
        transition-[width] duration-300 ease-out motion-off:transition-none
        ${docked ? 'relative h-full min-h-0' : 'sticky top-[calc(var(--tp-app-header-h,0px)_+_1rem)] self-start max-h-[calc(100vh_-_var(--tp-app-header-h,0px)_-_2rem)]'}
        ${slim ? `w-11 ${docked ? '' : 'h-[calc(100vh_-_var(--tp-app-header-h,0px)_-_2rem)]'}` : 'w-[clamp(256px,15vw,320px)]'}`}
    >
      {/* Slim layer (collapsed) */}
      <div
        aria-hidden={!slim}
        className={`absolute inset-x-0 top-0 flex flex-col items-center gap-2 py-3 transition-opacity duration-200 ${
          slim ? 'opacity-100 delay-150' : 'opacity-0 pointer-events-none'
        }`}
      >
        <button
          onClick={() => { setCollapsed(false); if (autoTucked || (collapsed && docked && !pinned && tucked)) schedulePeek(true, 0); }}
          aria-label="Expand filters"
          title={autoTucked ? 'Show filters (they tuck away again when the mouse leaves)' : 'Expand filters'}
          tabIndex={slim ? 0 : -1}
          className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15"
        >
          <ChevronsRight className="w-4 h-4" aria-hidden="true" />
        </button>
        <button
          onClick={() => { setCollapsed(false); if (autoTucked || (collapsed && docked && !pinned && tucked)) schedulePeek(true, 0); }}
          aria-label={`Filters${shownTotal ? ` (${shownTotal} active)` : ''}`}
          tabIndex={slim ? 0 : -1}
          className="tp-focus-ring relative p-1.5 rounded-lg text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15"
        >
          <ListFilter className="w-4 h-4" aria-hidden="true" />
          {shownTotal > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-0.5 rounded-full bg-blue-600 text-white text-[9px] font-bold inline-flex items-center justify-center">
              {shownTotal}
            </span>
          )}
        </button>
        {/* At the top of the list while tucked (17 Oct 2026): scrolling up
            again brings the filters back; the bar fills as you pull. */}
        {autoTucked && pull !== null && (
          <div className="mt-2 flex flex-col items-center gap-1.5 animate-fadeIn motion-off:animate-none" data-testid="rail-pull" title="Scroll up again to show the filters">
            <ChevronsUp className="h-3.5 w-3.5 text-muted-foreground/75" aria-hidden="true" />
            <span className="relative h-12 w-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span className="absolute inset-x-0 bottom-0 rounded-full bg-primary transition-[height] duration-150 ease-out motion-off:transition-none" style={{ height: `${Math.round(Math.min(1, Math.max(0, pull)) * 100)}%` }} data-testid="rail-pull-fill" />
            </span>
            <span className="text-[10px] font-medium text-muted-foreground/75 [writing-mode:vertical-rl] rotate-180 select-none">Scroll up to show</span>
          </div>
        )}
      </div>

      {/* Full layer — a floor (not a fixed width) so the counts never clip when
          the rail is narrower than the old 248px at 100% zoom (16 Sep 2026). */}
      <div
        aria-hidden={slim && !peek}
        className={`flex flex-col min-w-[256px] min-h-0 transition-[opacity,transform] duration-200 ease-out motion-off:transition-none ${
          peek
            ? 'absolute inset-y-0 left-0 z-[35] w-[clamp(256px,15vw,320px)] rounded-xl border border-border bg-card shadow-soft opacity-100 translate-x-0'
            : `w-full flex-1 ${slim ? 'opacity-0 pointer-events-none -translate-x-2' : 'opacity-100 delay-100'}`
        }`}
        data-testid="rail-panel"
      >
        <RailFindContext.Provider value={find}>{body}</RailFindContext.Provider>
      </div>
      {hintAt && createPortal(
        <div
          role="dialog"
          aria-label="Tuck the filters away automatically"
          data-testid="rail-tuck-hint"
          onKeyDown={(e) => { if (e.key === 'Escape') setHintAt(null); }}
          className="fixed z-50 w-72 rounded-xl border border-border bg-card p-3.5 shadow-soft animate-popIn"
          style={{ left: hintAt.left, top: hintAt.top }}
        >
          <p className="text-sm font-semibold text-foreground">Tuck the filters away automatically?</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            They stay open while you set them, slide aside once you scroll the list, and come back at the top.
            Rest the mouse on the strip to use them in between. The pin beside &ldquo;Filters&rdquo; switches it.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setHintAt(null)} className="tp-focus-ring rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted">
              No thanks
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => { setPinned(false); setCollapsed(false); setHintAt(null); }}
              className="tp-focus-ring rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-blue-700"
            >
              Turn it on
            </button>
          </div>
        </div>,
        document.body,
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------

// Year appears automatically when the date isn't this year (QA 08-04 #17a).
const fmtDay = (s) => {
  const d = new Date(`${s}T00:00:00`);
  return Number.isNaN(d.getTime()) ? s : formatDay(d);
};

/**
 * Always-visible "you are looking at a filtered view" bar: sticky under the
 * app header, one removable chip per active facet, and a prominent reset.
 */
export function ActiveFilterBar({ meta }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const get = (k) => searchParams.get(k) || '';
  const requesterIds = csvList(get('requesterId'));
  const requesterLabel = useRequesterNames(requesterIds, { hint: get('requesterName') });

  const patch = (changes) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, String(v));
      }
      next.delete('page');
      return next;
    }, { replace: true });
  };
  const removeFromCsv = (key, value) => {
    const left = csvList(get(key)).filter((v) => v !== value);
    patch({ [key]: left.join(',') });
  };

  const techName = (id) => (id === 'unassigned' ? 'Unassigned' : (meta?.technicians || []).find((t) => String(t.id) === id)?.name || `Tech ${id}`);
  const catName = (id) => {
    for (const c of meta?.categoryTree || []) {
      if (String(c.id) === id) return c.name;
      const sub = c.subcategories.find((s) => String(s.id) === id);
      // Subcategory chips carry their parent for context — bare sub names
      // ("Quebec") are ambiguous now that same-name subs can exist under
      // different parents.
      if (sub) return `${c.name} / ${sub.name}`;
    }
    return `Category ${id}`;
  };
  const groupName = (fsId) => (meta?.groups || []).find((g) => String(g.freshserviceId) === fsId)?.name || `Group ${fsId}`;
  const sourceName = (v) => (meta?.sources || []).find((s) => String(s.value) === v)?.label || `Source ${v}`;
  const PRIOS = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' };
  const SEGMENT_LABELS = {
    open: 'Open', unresolved: 'All unresolved', unassigned: 'Unassigned', awaiting: 'Awaiting reply', due_today: 'Due today', overdue: 'Overdue',
    // QA 11-09 #4: the `resolved` segment holds Resolved and Closed tickets.
    resolved: 'Recently closed', closed: 'Closed', parked: 'Parked', deleted: 'Deleted & spam', noise: 'Noise',
  };
  const DUE_LABELS = { overdue: 'Overdue', today: 'Due today', week: 'Due in 7 days', none: 'No due date' };

  const chips = [];
  const q = get('q');
  // QA 11-26 #7: the search term is its own chip (drawn apart below) so it is
  // easy to find and clear: a search often outlives the moment (F5 keeps ?q=).
  // Perf Phase 1: a 1–2 letter term is not applied to the list — the chip says
  // so (muted, "Type 3 or more letters") instead of the list ignoring it silently.
  if (q) chips.push({ search: true, short: !listSearchText(q), label: `Search: ${q}`, onRemove: () => patch({ q: null }) });
  const segment = get('segment');
  if (segment && segment !== 'all') chips.push({ label: SEGMENT_LABELS[segment] || segment, onRemove: () => patch({ segment: null }) });
  const statusRaw = searchParams.get('status');
  if (statusRaw === 'any') chips.push({ label: 'Any status', onRemove: () => patch({ status: null }) });
  else if (statusRaw) for (const s of csvList(statusRaw)) chips.push({ label: s === PARKED_STATUS ? 'Parked' : s, onRemove: () => removeFromCsv('status', s) });
  for (const a of csvList(get('assignee'))) chips.push({ label: techName(a), onRemove: () => removeFromCsv('assignee', a) });
  for (const r of requesterIds) {
    chips.push({
      label: `Requester: ${requesterLabel(r)}`,
      onRemove: () => patch({ requesterId: requesterIds.filter((v) => v !== r).join(','), requesterName: null }),
    });
  }
  for (const p of csvList(get('priority'))) chips.push({ label: PRIOS[p] || `P${p}`, onRemove: () => removeFromCsv('priority', p) });
  for (const t of csvList(get('type'))) chips.push({ label: t, onRemove: () => removeFromCsv('type', t) });
  for (const c of csvList(get('category'))) chips.push({ label: catName(c), onRemove: () => removeFromCsv('category', c) });
  for (const s of csvList(get('subcategory'))) chips.push({ label: catName(s), onRemove: () => removeFromCsv('subcategory', s) });
  for (const g of csvList(get('group'))) chips.push({ label: groupName(g), onRemove: () => removeFromCsv('group', g) });
  for (const s of csvList(get('source'))) chips.push({ label: sourceName(s), onRemove: () => removeFromCsv('source', s) });
  for (const t of csvList(get('tag'))) {
    const tagObj = (meta?.tags || []).find((x) => String(x.id) === t);
    chips.push({
      label: t === 'none' ? 'Untagged' : `#${tagObj?.name || t}`,
      onRemove: () => removeFromCsv('tag', t),
    });
  }
  const createdTok = get('created');
  if (createdTok) {
    const choice = windowChoice(createdTok);
    if (choice) chips.push({ label: choice.key === 'all' ? 'Created: all time' : `Created: last ${choice.label}`, onRemove: () => patch({ created: null }) });
  }
  const from = get('createdFrom');
  const to = get('createdTo');
  if (from || to) {
    chips.push({
      label: `Created ${from ? fmtDay(from) : '…'} – ${to ? fmtDay(to) : 'today'}`,
      onRemove: () => patch({ createdFrom: null, createdTo: null }),
    });
  }
  // Resolved date (5 Nov 2026): set by links such as the daily brief's
  // "resolved in the last 7 days"; no rail control yet, so the chip explains it.
  const rFrom = get('resolvedFrom');
  const rTo = get('resolvedTo');
  if (rFrom || rTo) {
    chips.push({
      label: rFrom && !rTo ? `Resolved since ${fmtDay(rFrom)}` : `Resolved ${rFrom ? fmtDay(rFrom) : '…'} – ${rTo ? fmtDay(rTo) : 'today'}`,
      onRemove: () => patch({ resolvedFrom: null, resolvedTo: null }),
    });
  }
  for (const d of csvList(get('due'))) chips.push({ label: DUE_LABELS[d] || d, onRemove: () => removeFromCsv('due', d) });
  // cf_* family (Phase 2): one generic chip for however many custom-field
  // params are active — the rail's facet shows the per-field detail.
  const cfKeys = [...searchParams.keys()].filter((k) => k.startsWith('cf_') && searchParams.get(k));
  if (cfKeys.length) {
    chips.push({
      label: cfKeys.length > 1 ? `Custom fields (${cfKeys.length})` : 'Custom fields',
      onRemove: () => patch(Object.fromEntries(cfKeys.map((k) => [k, null]))),
    });
  }
  const origin = get('origin');
  if (origin) chips.push({ label: origin === 'ticketpulse' ? 'Born in Ticket Pulse' : 'From FreshService', onRemove: () => patch({ origin: null }) });
  if (get('noise') === 'only') chips.push({ label: 'Noise & spam', onRemove: () => patch({ noise: null }) });
  if (get('mentioned') === 'me') {
    // MEGA 11-14 Part H: the chip says the choices that differ from the default.
    const extra = [
      get('mentionedUnseen') === '1' ? 'not opened yet' : null,
      get('mentionedSince') === '90' ? '90 days' : get('mentionedSince') === 'any' ? 'any time' : null,
    ].filter(Boolean);
    chips.push({
      label: ['Mentions of me', ...extra].join(' · '),
      onRemove: () => patch({ mentioned: null, mentionedSince: null, mentionedUnseen: null }),
    });
  }
  if (get('view') === 'scheduled') chips.push({ label: 'Scheduled view', onRemove: () => patch({ view: null }) });
  if (get('view') === 'grouped') chips.push({ label: 'Grouped view', onRemove: () => patch({ view: null }) });
  if (get('aiState') === 'suggested') chips.push({ label: 'Awaiting AI approval', onRemove: () => patch({ aiState: null }) });
  const approvalMode = get('approval');
  if (approvalMode) chips.push({ label: (APPROVAL_FILTERS.find((f) => f.v === approvalMode) || {}).label || `Approval: ${approvalMode}`, onRemove: () => patch({ approval: null }) });
  const approvalCatName = (v) => (meta?.approvalCategories || []).find((c) => String(c.id) === v)?.name || `Approval category ${v}`;
  for (const c of csvList(get('approvalCategory'))) chips.push({ label: approvalCatName(c), onRemove: () => removeFromCsv('approvalCategory', c) });

  if (chips.length === 0) return null;

  const resetAll = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams();
      for (const key of ['sort', 'dir', 'peek']) {
        const v = prev.get(key);
        if (v) next.set(key, v);
      }
      return next;
    }, { replace: true });
  };

  return (
    <div className="sticky top-[64px] z-30 mb-3 animate-fadeIn">
      {/* Opaque on purpose (16 Sep 2026): the glass version let the toolbar's
          refresh / sort buttons ghost through when the page scrolled under it. */}
      <div className="rounded-xl border border-blue-200/70 bg-card shadow-subtle px-3 py-2 flex flex-wrap items-center gap-1.5 dark:border-blue-500/30">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-blue-700 dark:text-blue-200">
          <ListFilter className="w-3.5 h-3.5" aria-hidden="true" />
          Filtered view
        </span>
        {chips.map((chip, i) => (chip.search ? (
          // The search term: a search icon, the words "Search:", an amber tint
          // and a labelled Clear button, so it never reads as one more filter.
          <span
            key="search"
            className={chip.short
              ? 'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/50 py-0.5 pl-2 pr-0.5 text-xs text-muted-foreground'
              : 'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 py-0.5 pl-2 pr-0.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-100'}
            data-testid="search-chip"
            data-short={chip.short ? 'true' : undefined}
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate" title={chip.short ? 'The list searches from 3 letters (a ticket number works at any length)' : q}>
              <span className="font-medium">Search:</span> <span className="font-semibold">{q}</span>
              {chip.short && <span> · Type 3 or more letters</span>}
            </span>
            <button
              type="button"
              onClick={chip.onRemove}
              aria-label="Clear search"
              className={chip.short
                ? 'tp-focus-ring inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 font-semibold text-muted-foreground hover:bg-muted'
                : 'tp-focus-ring inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 font-semibold text-amber-800 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-500/25'}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Clear
            </button>
          </span>
        ) : (
          <span
            key={`${chip.label}-${i}`}
            className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-card border border-border text-xs text-foreground/85 shadow-subtle"
          >
            {chip.label}
            <button
              onClick={chip.onRemove}
              aria-label={`Remove filter ${chip.label}`}
              className="tp-focus-ring rounded-full p-0.5 text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </span>
        )))}
        <button
          onClick={resetAll}
          className="tp-focus-ring ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 shadow-subtle"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
          Reset filters ({chips.length + Math.max(0, cfKeys.length - 1)})
        </button>
      </div>
    </div>
  );
}
