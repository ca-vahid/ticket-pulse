import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useHoliday } from './holidayState';

// Bulbs per act, in hanging order. null = burnt out.
const BULBS = {
  christmas: ['#f7b92e', '#d3202a', '#1f9d5b', '#f7b92e', '#2f86d8', '#d3202a', '#f7b92e', '#1f9d5b'],
  boxing: ['#f7c84b', '#f0a24b', '#d9553f', '#f7c84b', '#f0a24b', '#f7c84b', '#d9553f', '#f0a24b'],
  between: ['#cfe6f7', null, '#cfe6f7', '#9cc7e8', null, null, '#cfe6f7', '#9cc7e8'],
  eve: ['#f5dc9a', '#fff3cf', '#e2b659', '#f5dc9a', '#fff3cf', '#e2b659', '#f5dc9a', '#fff3cf'],
  newyear: ['#f7c84b', '#f39ab0', '#fff0d8', '#f7c84b', '#f39ab0', '#fff0d8', '#f7c84b', '#f39ab0'],
};
const TILE = 360;
const HEIGHT = 30;
const SPAN = TILE / 2; // two swags to a tile
const wireY = (x) => { const t = (x % SPAN) / SPAN; return 1 + 4 * 11 * t * (1 - t); };
const uri = (body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${HEIGHT}">${body}</svg>`)}")`;

const wire = uri(`<path d="M0 1 Q${SPAN / 2} 23 ${SPAN} 1 Q${SPAN * 1.5} 23 ${TILE} 1" fill="none" stroke="#1d3a30" stroke-width="1.6"/>`);
function bulbs(colors, group) {
  const step = TILE / colors.length;
  return uri(colors.map((color, i) => {
    if (i % 4 !== group) return '';
    const x = step * (i + 0.5);
    const y = wireY(x);
    const lit = color || '#7d8b98';
    const glow = color ? `<circle cx="${x}" cy="${y + 8}" r="8.5" fill="${color}" opacity=".28"/>` : '';
    return `${glow}<rect x="${x - 1.8}" y="${y - 0.5}" width="3.6" height="3.6" rx=".8" fill="#1d3a30"/><path d="M${x} ${y + 14.5}c-3.6-2.6-4-6.4-2.7-11.4h5.4c1.3 5 .9 8.8-2.7 11.4z" fill="${lit}"/>`;
  }).join(''));
}

/**
 * String lights hung under the top bar. They fade while the page is scrolled,
 * so they never cover a column header docked beneath the bar.
 */
export default function HolidayLights({ className = '' }) {
  const act = useHoliday();
  const [away, setAway] = useState(false);
  const { pathname } = useLocation();
  // A new page starts at its own top; the scrolled element may be gone.
  useEffect(() => { setAway((document.scrollingElement?.scrollTop || 0) > 24); }, [pathname]);
  useEffect(() => {
    if (!act) return undefined;
    const onScroll = (e) => {
      const el = e.target === document ? document.scrollingElement : e.target;
      if (!el || el.clientHeight < window.innerHeight * 0.5) return;
      if (el.closest('[role="dialog"], .fixed')) return; // a pop-up, not the page
      setAway(el.scrollTop > 24);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [act]);
  if (!act) return null;
  return (
    <div aria-hidden="true" data-testid="holiday-lights" className={`tp-holiday-lights ${away ? 'opacity-0' : ''} ${className}`}>
      <i style={{ backgroundImage: wire }} />
      {[0, 1, 2, 3].map((g) => (
        <i key={g} className="tp-holiday-bulbs" style={{ backgroundImage: bulbs(BULBS[act], g), animationDelay: `${g * 0.7}s` }} />
      ))}
    </div>
  );
}
