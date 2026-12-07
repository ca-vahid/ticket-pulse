import { useEffect, useRef } from 'react';

/**
 * Run `fn` now and every `ms` while the tab is visible (perf Phase 1, 6 Dec
 * 2026). A hidden tab stops polling; coming back runs `fn` once and resumes.
 * The Dashboard's 5-second sync-status poll kept hitting the API from
 * background tabs all day.
 *
 * @param {() => void} fn      latest callback is always used
 * @param {number} ms          interval while visible
 * @param {boolean} enabled    false = no polling at all
 */
export function useVisibleInterval(fn, ms, enabled = true) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return undefined;
    let interval = null;
    const run = () => { fnRef.current?.(); };
    const start = () => {
      if (interval) return;
      run();
      interval = setInterval(run, ms);
    };
    const stop = () => {
      if (interval) clearInterval(interval);
      interval = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ms, enabled]);
}

export default useVisibleInterval;
