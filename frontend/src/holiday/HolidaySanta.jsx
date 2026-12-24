import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useHoliday } from './holidayState';
import { POKED, VISITS, busy, nextVisit, planNext, shoo, shooed, visitTiming } from './santaVisits';

const pick = (list, not) => {
  const rest = list.filter((x) => x !== not);
  return (rest.length ? rest : list)[Math.floor(Math.random() * (rest.length || list.length))];
};
const STAY = 11000;
const LEAVE = 1400;
// ?santa=1 brings him straight away and often; ?santa=rocket asks for one pose.
const asked = () => { try { return new URLSearchParams(window.location.search).get('santa'); } catch { return null; } };

/**
 * Santa drops in on the ticket pages, says one line and leaves. Only he and
 * his bubble take clicks; the page under and around him keeps working. He
 * never comes while somebody types, and goes as soon as they start.
 */
export default function HolidaySanta() {
  const act = useHoliday();
  const { pathname } = useLocation();
  const [visit, setVisit] = useState(null); // { pose, move, line, leaving, key }
  const [eager] = useState(asked);
  const lastPose = useRef(null);
  const here = Boolean(visit);
  const leaving = Boolean(visit?.leaving);
  const leave = useCallback(() => setVisit((v) => (v && !v.leaving ? { ...v, leaving: true } : v)), []);

  const kind = visitTiming(pathname)?.[0]; // same number = same sort of page
  useEffect(() => {
    if (!act || here || !kind) return undefined;
    const timing = eager ? [1.5, 3, 4] : visitTiming(pathname);
    let timer = null;
    const attempt = () => {
      if (shooed() && !eager) return;
      const wait = eager ? 0 : nextVisit() - Date.now();
      if (wait > 0) { timer = setTimeout(attempt, wait + 500); return; }
      if (document.hidden || document.documentElement.dataset.holidayStill || busy()) { timer = setTimeout(attempt, 15000); return; }
      planNext(timing);
      const next = Object.values(VISITS).flat().find((v) => v.pose === eager) || pick(VISITS[act], VISITS[act].find((v) => v.pose === lastPose.current));
      lastPose.current = next.pose;
      const img = new Image();
      img.onload = () => setVisit({ pose: next.pose, move: next.move, line: pick(next.lines), key: Date.now() });
      img.src = `/brand/holiday/santa-${next.pose}.webp`;
      timer = null;
    };
    timer = setTimeout(attempt, timing[0] * 1000);
    return () => clearTimeout(timer);
  }, [act, here, kind, eager]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stay a while, or go at once when somebody types or opens something.
  useEffect(() => {
    if (!here) return undefined;
    if (leaving) {
      const gone = setTimeout(() => setVisit(null), LEAVE);
      return () => clearTimeout(gone);
    }
    const timer = setTimeout(leave, visit.poked ? 1300 : STAY);
    const watch = setInterval(() => { if (busy()) leave(); }, 700);
    document.addEventListener('input', leave, true);
    return () => { clearTimeout(timer); clearInterval(watch); document.removeEventListener('input', leave, true); };
  }, [here, leaving, leave, visit?.poked]);

  useEffect(() => { if (!kind || !act) setVisit(null); }, [kind, act]);

  if (!visit || !act) return null;
  return (
    <div key={visit.key} aria-hidden="true" data-testid="holiday-santa" className={`tp-santa tp-santa--${visit.move} ${leaving ? 'tp-santa--out' : ''}`}>
      <div className="tp-santa-bubble">
        <span>{visit.line}</span>
        {!visit.poked && <button type="button" tabIndex={-1} onClick={() => { shoo(); leave(); }} title="Santa stays away for the rest of today">Shoo</button>}
      </div>
      <button
        type="button" tabIndex={-1} aria-label="Poke Santa" className={`tp-santa-body ${visit.poked ? 'tp-santa-body--poked' : ''}`}
        onClick={() => setVisit((v) => (v && !v.poked && !v.leaving ? { ...v, poked: true, line: pick(POKED) } : v))}
      >
        <img src={`/brand/holiday/santa-${visit.pose}.webp`} alt="" draggable="false" />
      </button>
    </div>
  );
}
