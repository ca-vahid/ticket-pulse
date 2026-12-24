import { useEffect, useState } from 'react';
import { ticketsAPI } from '../services/api';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { COUNT_FROM_DAY, EMPTY_LINES, countdownText, greetingFor } from './acts';
import { useHoliday } from './holidayState';

/** Re-render each second while there is a countdown, else once a minute. */
function useNow(act, everySecond) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!act) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, everySecond ? 1000 : 60000);
    return () => clearInterval(timer);
  }, [act, everySecond]);
  return now;
}

function useGreeting() {
  const act = useHoliday();
  const [ticking, setTicking] = useState(true);
  const now = useNow(act, ticking);
  const greeting = act ? greetingFor(act, now) : null;
  const left = greeting?.countdown ? greeting.countdown.to - now : 0;
  useEffect(() => { setTicking(left > 0); }, [left > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return { act, greeting, left };
}

/** One line in the top bar, on wide screens. */
export function HolidayGreeting() {
  const { greeting, left } = useGreeting();
  if (!greeting) return null;
  return (
    <div data-testid="holiday-greeting" className="hidden flex-none items-baseline gap-2 whitespace-nowrap text-xs min-[1500px]:flex">
      <span className="font-semibold text-[hsl(var(--holiday-gold))]">{greeting.title}</span>
      {left > 0 && <span className="tabular-nums text-muted-foreground" title={greeting.countdown.label}>{countdownText(left)}</span>}
    </div>
  );
}

/** Tickets the team finished since 23 December, or null until it is known. */
function useWrappedUp(enabled) {
  const { currentWorkspace } = useWorkspace();
  const workspaceId = currentWorkspace?.id;
  const [count, setCount] = useState(null);
  useEffect(() => {
    setCount(null);
    if (!enabled || !workspaceId) return undefined;
    let gone = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await ticketsAPI.list({ segment: 'resolved', resolvedFrom: COUNT_FROM_DAY, pageSize: 1 });
        const total = res?.data?.total ?? res?.data?.pagination?.total;
        if (!gone && Number.isFinite(total)) setCount(total);
      } catch { /* the line is left out */ }
    };
    load();
    const timer = setInterval(load, 5 * 60000);
    // A tab opened in the background asks when it is first looked at.
    const onShow = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { gone = true; clearInterval(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [enabled, workspaceId]);
  return count;
}

/** The scene across the top of the dashboard. */
export default function HolidayBanner({ className = '' }) {
  const { act, greeting, left } = useGreeting();
  const count = useWrappedUp(Boolean(act));
  if (!greeting) return null;
  return (
    <div className={className}><div className="tp-holiday-cap relative">
      <section aria-label={greeting.title} data-testid="holiday-banner" className="dark tp-holiday-frame tp-holiday-scene">
        <div className="min-w-0">
          <h2 className="text-balance text-2xl font-extrabold tracking-tight text-foreground sm:text-[32px] sm:leading-9">{greeting.title}</h2>
          <p className="mt-1.5 text-sm text-foreground/85">{greeting.line}</p>
        </div>
        <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-2">
          {left > 0 && (
            <div>
              <dd className="text-xl font-bold tabular-nums text-[hsl(var(--holiday-gold))]">{countdownText(left)}</dd>
              <dt className="text-xs text-foreground/75">{greeting.countdown.label}</dt>
            </div>
          )}
          {count > 0 && (
            <div>
              <dd className="text-xl font-bold tabular-nums text-[hsl(var(--holiday-gold))]" data-testid="holiday-count">{count.toLocaleString()}</dd>
              <dt className="text-xs text-foreground/75">{act === 'christmas' ? 'presents delivered (tickets closed since 23 December)' : 'tickets wrapped up since 23 December'}</dt>
            </div>
          )}
        </dl>
      </section>
    </div></div>
  );
}

/** Art and a line for an empty list; `fallback` on an ordinary day. */
export function HolidayEmpty({ fallback }) {
  const act = useHoliday();
  if (!act) return fallback;
  return (
    <div className="mb-3">
      <img src={act === 'christmas' ? '/brand/holiday/stockings.webp' : `/brand/holiday/scene-${act}.webp`} alt="" className={act === 'christmas' ? 'mx-auto h-44 w-44 object-contain' : 'mx-auto h-40 w-full max-w-sm rounded-xl object-cover object-right'} />
      <p className="mt-3 text-base font-semibold text-foreground">{EMPTY_LINES[act]}</p>
    </div>
  );
}

