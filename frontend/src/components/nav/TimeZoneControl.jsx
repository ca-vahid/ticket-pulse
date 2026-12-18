import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Globe2, Loader2, Search, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { ticketsAPI, uiPreferencesAPI } from '../../services/api';
import { zoneCity } from '../../utils/ticketDates';
import {
  TIME_ZONE_AUTO,
  TIME_ZONE_PREF_KEY,
  ZONE_GROUPS,
  publishViewerTime,
  resolveViewerZone,
  searchZones,
  sourceWords,
  useViewerTime,
  zoneClock,
  zoneOffsetLabel,
} from '../../utils/viewerTimeZone';

const CURATED_NAMES = new Map(ZONE_GROUPS.flatMap((g) => g.zones.map((z) => [z.zone, z.cities.split(',')[0].trim()])));

/** "St. John's" for America/St_Johns, else the zone's city. */
export function zoneName(zone) {
  return CURATED_NAMES.get(zone) || zoneCity(zone) || zone || '';
}

// BC keeps UTC−7 all year, and people there say "Pacific": never "Mountain".
const BC_ZONE = 'America/Vancouver';

/** The short label the avatar menu uses: "Pacific", "Halifax", "St. John's". */
export function zoneShortLabel(zone) {
  return zone === BC_ZONE ? 'Pacific' : zoneName(zone);
}

/** The longer label for the picker: "Pacific (UTC−7)" for BC, else the zone's city. */
export function zoneLongLabel(zone) {
  return zone === BC_ZONE ? 'Pacific (UTC−7)' : zoneName(zone);
}

/** Where a zone came from, as it reads after "from": "your profile", "this computer". */
export function zoneSourceName(resolved) {
  switch (resolved?.source) {
  case 'trip': return `your Vacation Pulse trip to ${resolved.place || zoneCity(resolved.zone)}`;
  case 'profile': return 'your profile';
  case 'browser': return 'this computer';
  case 'preference': return 'your choice';
  default: return 'the default';
  }
}

/** The avatar section's "why": "automatic", "your choice" or "from your trip to Halifax". */
export function lineWhy(resolved) {
  if (resolved?.source === 'preference') return 'your choice';
  if (resolved?.source === 'trip') return `from your trip to ${resolved.place || zoneCity(resolved.zone)}`;
  return 'automatic';
}

/** { zone, source, place } that Automatic gives right now, from the server's answer. */
export function automaticZone(viewerTime) {
  const auto = viewerTime?.automatic
    || (viewerTime?.source === 'trip' ? viewerTime : null);
  if (auto?.source === 'trip') return resolveViewerZone({ viewerTime: auto });
  return resolveViewerZone({ viewerTime: { profileZone: viewerTime?.profileZone ?? null, source: 'profile', zone: null } });
}

/** Touch screens: no autofocus on the search (it would pop the keyboard over the list). */
function coarsePointer() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), [tabindex="0"]';

/**
 * "Time zone" in the account menu (QA 12-17 #1). A row — "Automatic ·
 * Vancouver" with why underneath — that opens the picker: Automatic
 * (recommended: an approved Vacation Pulse trip, then the profile, then this
 * computer) or a zone from a searchable list grouped by region. The choice is
 * the person's `ui.timeZone` preference; ticket pages switch to it at once.
 */
export default function TimeZoneControl({ className = '', itemRole = 'menuitem', variant = 'line' }) {
  const [viewerTimeFromServer, setViewerTimeFromServer] = useState(null);
  const viewerTime = useViewerTime(viewerTimeFromServer);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    // Through a promise so a missing API (tests, an older mock) fails soft.
    Promise.resolve()
      .then(() => ticketsAPI.myTimeZone())
      .then((res) => { if (!cancelled) setViewerTimeFromServer(res?.data || null); })
      .catch(() => { /* Automatic, from this computer */ });
    return () => { cancelled = true; };
  }, []);

  // Focus goes back to the row that opened the picker (when it is still on screen).
  const close = useCallback(() => {
    setOpen(false);
    const trigger = triggerRef.current;
    if (trigger) setTimeout(() => { if (trigger.isConnected) trigger.focus(); }, 0);
  }, []);

  const resolved = resolveViewerZone({ viewerTime });
  const isAuto = !viewerTime?.preference || viewerTime.preference === TIME_ZONE_AUTO;
  const value = isAuto ? `Automatic · ${zoneShortLabel(resolved.zone)}` : zoneShortLabel(resolved.zone);

  const dialog = open && (
    <TimeZoneDialog
      viewerTime={viewerTime}
      onClose={close}
      onSaved={(next) => { setViewerTimeFromServer(next); close(); }}
    />
  );

  // The avatar menu: a fourth section beside Theme / Page width / Motion.
  // The row below stays for the phone sheet.
  if (variant === 'line') {
    return (
      <div className={cn('px-3 py-2', className)} data-testid="time-zone-control">
        <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Time zone</p>
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-xs text-foreground" data-testid="time-zone-line">
            <span data-testid="time-zone-value">{zoneLongLabel(resolved.zone)}</span>
            <span className="text-muted-foreground"> · {lineWhy(resolved)}</span>
          </p>
          <button
            ref={triggerRef}
            type="button"
            role={itemRole}
            aria-label="Change time zone"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setOpen(true)}
            className="tp-focus-ring flex-none rounded-md px-1.5 py-0.5 text-xs font-semibold text-primary hover:bg-muted"
          >
            Change
          </button>
        </div>
        {dialog}
      </div>
    );
  }

  return (
    <div className={cn('px-3 py-2', className)} data-testid="time-zone-control">
      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Time zone</p>
      <button
        ref={triggerRef}
        type="button"
        role={itemRole}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="tp-focus-ring flex w-full items-center gap-2 rounded-lg bg-muted px-2.5 py-2 text-left hover:bg-secondary"
      >
        <Globe2 className="h-4 w-4 flex-none text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-foreground" data-testid="time-zone-value">{value}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{sourceWords(resolved)}</span>
        </span>
        <ChevronRight className="h-4 w-4 flex-none text-muted-foreground" aria-hidden="true" />
      </button>
      {dialog}
    </div>
  );
}

/**
 * The picker: a modal dialog (focus kept inside, Escape closes) with a search
 * box and ONE listbox — Automatic first, then the zones in region groups.
 * Arrow keys / Home / End move between choices (roving tabindex); Enter or
 * Space picks one, which saves straight away.
 */
export function TimeZoneDialog({ viewerTime, onClose, onSaved }) {
  const titleId = useId();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const optionRefs = useRef(new Map());
  const now = useMemo(() => new Date(), []);

  const current = viewerTime?.preference && viewerTime.preference !== TIME_ZONE_AUTO ? viewerTime.preference : TIME_ZONE_AUTO;
  // What Automatic means right now: the server's `automatic` answer (a trip or
  // the profile), with the browser rule on top — never the person's own choice.
  const automatic = automaticZone(viewerTime);
  const groups = useMemo(() => searchZones(query), [query]);
  const order = useMemo(() => [TIME_ZONE_AUTO, ...groups.flatMap((g) => g.zones.map((z) => z.zone))], [groups]);
  const [active, setActive] = useState(current);
  const activeValue = order.includes(active) ? active : (order.includes(current) ? current : order[0]);

  useEffect(() => {
    if (coarsePointer()) optionRefs.current.get(activeValue)?.focus();
    else searchRef.current?.focus();
    // Mount only: the first focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = useCallback(async (value) => {
    if (saving) return;
    setSaving(value);
    setError(null);
    try {
      await uiPreferencesAPI.set(TIME_ZONE_PREF_KEY, value);
      let next = null;
      try { next = (await ticketsAPI.myTimeZone())?.data || null; } catch { /* the local answer below */ }
      if (!next) next = { ...(viewerTime || {}), preference: value, ...(value === TIME_ZONE_AUTO ? { source: 'profile', zone: null } : { source: 'preference', zone: value, place: null }) };
      publishViewerTime(next);
      onSaved?.(next);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not save the time zone');
      setSaving(null);
    }
  }, [saving, viewerTime, onSaved]);

  const moveTo = (value) => {
    if (!value) return;
    setActive(value);
    optionRefs.current.get(value)?.focus();
    optionRefs.current.get(value)?.scrollIntoView?.({ block: 'nearest' });
  };

  const onOptionKeyDown = (e, value) => {
    const i = order.indexOf(value);
    if (e.key === 'ArrowDown') { e.preventDefault(); moveTo(order[Math.min(order.length - 1, i + 1)]); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i === 0) searchRef.current?.focus(); else moveTo(order[i - 1]); }
    else if (e.key === 'Home') { e.preventDefault(); moveTo(order[0]); }
    else if (e.key === 'End') { e.preventDefault(); moveTo(order[order.length - 1]); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(value); }
  };

  // Keep Tab inside the dialog; Escape closes it.
  const onDialogKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); return; }
    if (e.key !== 'Tab') return;
    const items = [...(dialogRef.current?.querySelectorAll(FOCUSABLE) || [])];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const option = (value, label, detail, testId) => {
    const selected = current === value;
    return (
      <div
        key={value}
        ref={(el) => { if (el) optionRefs.current.set(value, el); else optionRefs.current.delete(value); }}
        role="option"
        id={`${listId}-${value}`}
        aria-selected={selected}
        aria-disabled={Boolean(saving) || undefined}
        tabIndex={activeValue === value ? 0 : -1}
        onClick={() => choose(value)}
        onKeyDown={(e) => onOptionKeyDown(e, value)}
        onFocus={() => setActive(value)}
        data-testid={testId}
        className={cn(
          'tp-focus-ring flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors motion-off:transition-none',
          selected ? 'bg-primary/10 text-foreground dark:bg-primary/20' : 'text-foreground hover:bg-muted',
          saving && 'opacity-70',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{label}</span>
          {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
        </span>
        {saving === value
          ? <Loader2 className="h-4 w-4 flex-none animate-spin text-muted-foreground motion-off:animate-none" aria-hidden="true" />
          : selected && <Check className="h-4 w-4 flex-none text-primary" aria-hidden="true" />}
      </div>
    );
  };

  return createPortal(
    <div
      data-tp-header-popup
      className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-900/40 p-0 animate-fadeIn motion-off:animate-none dark:bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onDialogKeyDown}
        className="flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-xl border border-border bg-card shadow-soft animate-scaleIn motion-off:animate-none sm:rounded-xl"
      >
        <div className="flex items-start gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-foreground">Time zone</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Ticket times show in this zone. Point at a time to see the workspace&rsquo;s own clock.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="tp-focus-ring rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 pb-2 pt-3">
          <label className="relative block">
            <span className="sr-only">Search a city or zone</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); moveTo(activeValue); } }}
              placeholder="Search a city or zone"
              aria-controls={listId}
              className="h-9 w-full rounded-md border border-input bg-card pl-8 pr-3 text-sm text-foreground placeholder:text-muted-foreground/75 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </label>
        </div>

        <div
          id={listId}
          role="listbox"
          aria-label="Time zone"
          aria-busy={Boolean(saving) || undefined}
          className="settings-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-3"
        >
          {option(
            TIME_ZONE_AUTO,
            `Automatic — ${zoneLongLabel(automatic.zone)} (from ${zoneSourceName(automatic)})`,
            'Recommended. Follows an approved Vacation Pulse trip, then your profile, then this computer.',
            'time-zone-auto',
          )}
          {groups.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">No zone matches &ldquo;{query}&rdquo;.</p>
          )}
          {groups.map((group) => {
            const headingId = `${listId}-${group.region.replace(/\W+/g, '-')}`;
            return (
              <div key={group.region} role="group" aria-labelledby={headingId} className="mt-2">
                <p id={headingId} className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{group.region}</p>
                {group.zones.map(({ zone, cities }) => option(
                  zone,
                  cities,
                  `${zone === BC_ZONE ? zoneLongLabel(zone) : zoneOffsetLabel(zone, now)} · ${zoneClock(zone, now)} now`,
                  `time-zone-option-${zone}`,
                ))}
              </div>
            );
          })}
        </div>

        {error && (
          <p role="alert" className="border-t border-border px-4 py-2 text-xs text-destructive">{error}</p>
        )}
      </div>
    </div>,
    document.body,
  );
}
