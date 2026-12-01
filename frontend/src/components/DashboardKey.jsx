import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot, CheckSquare, EyeOff, Hand, HelpCircle, PenLine, RotateCcw, Send, Star, Trophy, X,
} from 'lucide-react';
import { SELF_PICK_THRESHOLD } from './dashboardBadges';

/**
 * Dashboard "Key" (QA 11-30): one button in the controls row that opens a
 * popover naming every badge, icon and colour on the technician cards, in one
 * plain sentence each. Replaces the old hover-only column legend.
 *
 * Accurate to the cards (TechCard / TechCardCompact / AgentStatusPill):
 *  - rank badge = top 3 by tickets picked up from the queue; shown only to
 *    viewers who can see it (never agents — team-safe rule)
 *  - SELF badge = SELF_PICK_THRESHOLD or more queue pick-ups in the view
 *  - card tint is relative to the busiest person; the phone "open now" number
 *    uses the fixed load bands (<5 / 5–9 / 10+)
 */
const PANEL_WIDTH = 352;

function Row({ icon, label, children }) {
  return (
    <li className="flex items-start gap-2.5 py-1.5">
      <span className="mt-0.5 flex h-5 w-10 flex-shrink-0 items-center justify-center" aria-hidden="true">{icon}</span>
      <span className="min-w-0 text-xs leading-snug text-muted-foreground">
        <span className="font-semibold text-foreground">{label}</span>
        {' '}
        {children}
      </span>
    </li>
  );
}

function Group({ title, children }) {
  return (
    <section className="pt-2 first:pt-0">
      <h3 className="pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75">{title}</h3>
      <ul className="divide-y divide-border/60">{children}</ul>
    </section>
  );
}

// 8px dots: four of them (CSAT colour) fit the 40px icon column with their gaps.
const dot = (cls) => <span className={`block h-2 w-2 rounded-full ${cls}`} />;

export default function DashboardKey({ showRanks = false, canHide = true, className = '' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();
  const titleId = useId();

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  // Place under the trigger, right-aligned; full width (16px gutters) on phones.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = window.innerWidth || 1024;
      const top = rect.bottom + 6;
      if (vw < 640) setPos({ left: 16, right: 16, top });
      else setPos({ left: Math.max(16, Math.min(rect.right, vw - 16) - PANEL_WIDTH), top, width: PANEL_WIDTH });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  // Escape closes (focus back on the button); a click outside closes.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } };
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || triggerRef.current?.contains(e.target)) return;
      close(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, close]);

  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        title="What do the icons mean?"
        className={`tp-focus-ring inline-flex h-8 flex-shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors ${open ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'} ${className}`}
        data-testid="dashboard-key-button"
      >
        <HelpCircle className="h-4 w-4" aria-hidden="true" />
        Key
      </button>

      {open && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="settings-scrollbar fixed z-[100] max-h-[70vh] overflow-y-auto rounded-xl border border-border bg-card p-3 text-card-foreground shadow-soft outline-none animate-fadeIn"
          style={pos || { left: 16, right: 16, top: 72 }}
          data-testid="dashboard-key"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h2 id={titleId} className="text-sm font-semibold text-foreground">What the cards show</h2>
            <button
              type="button"
              onClick={() => close(true)}
              aria-label="Close key"
              className="tp-focus-ring rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <Group title="Next to the name">
            {showRanks && (
              <Row
                label="Top 3"
                icon={(
                  <span className="flex items-center gap-0.5">
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-yellow-400"><Trophy className="h-2.5 w-2.5 text-yellow-900" /></span>
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-orange-400"><Star className="h-2 w-2 text-orange-900" /></span>
                  </span>
                )}
              >
                picked up the most tickets from the queue: gold trophy 1st, silver star 2nd, bronze star 3rd. Only coordinators and managers see this.
              </Row>
            )}
            <Row label="SELF" icon={<Star className="h-3.5 w-3.5 fill-purple-600 text-purple-600 dark:text-purple-300" />}>
              picked up {SELF_PICK_THRESHOLD} or more tickets from the queue in this view.
            </Row>
            <Row label="OFF · WFH · OTH" icon={<span className="flex gap-0.5">{dot('bg-amber-400')}{dot('bg-teal-400')}{dot('bg-purple-400')}</span>}>
              away, working from home, or other time out that day. AM or PM means half a day.
            </Row>
            <Row label="Heaviest load" icon={dot('bg-violet-400')}>
              most tickets in this view (Simple style).
            </Row>
          </Group>

          <Group title="Numbers">
            <Row label="Open" icon={<img src="/brand/icon-workload.png" alt="" className="h-4 w-4 opacity-90" />}>
              open tickets right now, pending in brackets. Day view only.
            </Row>
            <Row label="Today / Total" icon={<span className="text-sm font-bold text-indigo-600 dark:text-indigo-300">9</span>}>
              tickets they got today, or in the week or month.
            </Row>
            <Row label="Self" icon={<Hand className="h-4 w-4 text-purple-600 dark:text-purple-300" />}>
              picked up from the queue themselves.
            </Row>
            <Row label="Log" icon={<PenLine className="h-4 w-4 text-teal-600 dark:text-teal-300" />}>
              wrote the ticket themselves (+ New ticket) and took it.
            </Row>
            <Row label="App" icon={<Bot className="h-4 w-4 text-sky-600 dark:text-sky-300" />}>
              assigned by the app: the AI, a rule or an integration.
            </Row>
            <Row label="Asgn" icon={<Send className="h-4 w-4 text-orange-600 dark:text-orange-300" />}>
              assigned by a coordinator.
            </Row>
            <Row label="Done" icon={<CheckSquare className="h-4 w-4 text-green-600 dark:text-green-300" />}>
              closed in this view.
            </Row>
            <Row label="Rej" icon={<RotateCcw className="h-4 w-4 text-red-500" />}>
              picked up, then put back in the queue. Click the number to see which.
            </Row>
            <Row label="CSAT" icon={<Star className="h-4 w-4 text-yellow-600 dark:text-yellow-300" />}>
              average survey score out of 5, with the number of responses in brackets.
            </Row>
          </Group>

          <Group title="Colours">
            <Row label="Card tint" icon={<span className="flex gap-0.5">{dot('bg-green-400')}{dot('bg-yellow-400')}{dot('bg-red-400')}</span>}>
              how many open tickets compared with the busiest person: green up to a third, amber up to two thirds, red above. Detailed style.
            </Row>
            <Row label="Open on phones" icon={<span className="flex gap-0.5">{dot('bg-load-light')}{dot('bg-load-medium')}{dot('bg-load-heavy')}</span>}>
              green under 5 open, amber 5 to 9, red 10 or more.
            </Row>
            <Row label="Week tiles" icon={<span className="block h-3.5 w-3.5 rounded-sm border border-green-600 bg-green-500" />}>
              darker green is more tickets that day. Rose is a Canadian holiday, indigo another holiday, grey a weekend; a ring marks today.
            </Row>
            <Row label="CSAT colour" icon={<span className="flex gap-0.5">{dot('bg-green-500')}{dot('bg-yellow-500')}{dot('bg-orange-500')}{dot('bg-red-500')}</span>}>
              green 4.4 and up, yellow 3.1 and up, orange 1.9 and up, red below.
            </Row>
          </Group>

          {canHide && (
            <Group title="Buttons">
              <Row label="Hide" icon={<EyeOff className="h-4 w-4 text-muted-foreground" />}>
                takes a person off your dashboard. The Hidden button brings them back.
              </Row>
            </Group>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
