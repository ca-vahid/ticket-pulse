import { useEffect, useRef, useState } from 'react';
import { HOLIDAY_CLOSED_EVENT, HOLIDAY_EVENT, useHoliday } from './holidayState';
import { motionReduced } from '../utils/motionPreference';

const GOLD = ['#f5dc9a', '#e2b659', '#fff3cf', '#c79a3b'];
const ROSE = ['#f7c84b', '#f39ab0', '#fff0d8', '#e2b659'];
const KRAFT = ['#b7402f', '#c89a62', '#e8cda3', '#f7c84b'];

/** Bursts of sparks on a full-screen canvas; resolves itself when they fade. */
function burst(canvas, shots, onDone) {
  const ctx = canvas?.getContext?.('2d');
  if (!ctx) { onDone(); return () => {}; }
  const w = canvas.width = window.innerWidth;
  const h = canvas.height = window.innerHeight;
  const sparks = shots.flatMap(({ x, y, at = 0, n = 70, power = 260, colors, up = false }) => Array.from({ length: n }, () => {
    const angle = up ? -Math.PI / 2 + (Math.random() - 0.5) * 1.3 : Math.random() * 6.283;
    const v = power * (0.35 + Math.random() * 0.65);
    return { x: x * w, y: y * h, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v, at, life: 1.1 + Math.random() * 0.7, color: colors[Math.floor(Math.random() * colors.length)], r: 1.4 + Math.random() * 2 };
  }));
  const start = performance.now(); let last = start; let raf = 0;
  const loop = (now) => {
    const t = (now - start) / 1000; const dt = Math.min(0.05, (now - last) / 1000); last = now;
    ctx.clearRect(0, 0, w, h);
    let alive = false;
    for (const s of sparks) {
      if (t < s.at) { alive = true; continue; }
      const left = 1 - (t - s.at) / s.life;
      if (left <= 0) continue;
      alive = true;
      s.vx *= 1 - 1.4 * dt; s.vy = s.vy * (1 - 1.4 * dt) + 170 * dt;
      s.x += s.vx * dt; s.y += s.vy * dt;
      ctx.globalAlpha = left; ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill();
    }
    if (alive) raf = requestAnimationFrame(loop); else onDone();
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}

const CLOSED = {
  boxing: [{ x: 0.5, y: 0.22, n: 80, power: 420, colors: KRAFT, up: true }],
  between: [{ x: 0.5, y: 0.14, n: 14, power: 90, colors: ['#cfe6f7', '#9cc7e8'] }],
  eve: [{ x: 0.42, y: 0.24, colors: GOLD }, { x: 0.6, y: 0.18, at: 0.35, colors: GOLD }],
  newyear: [{ x: 0.5, y: 0.2, n: 90, power: 380, colors: ROSE, up: true }],
};
const MIDNIGHT = Array.from({ length: 16 }, (_, i) => ({ x: 0.1 + ((i * 37) % 80) / 100, y: 0.14 + ((i * 23) % 40) / 100, at: i * 0.38, n: 90, power: 340, colors: i % 2 ? GOLD : ROSE }));

/** Closing a ticket plays the act's moment; 2027 arrives with fireworks. */
export default function HolidayMoment() {
  const act = useHoliday();
  const canvasRef = useRef(null);
  const [show, setShow] = useState(null); // { kind: 'sleigh' | 'sparks', shots, key }
  useEffect(() => {
    if (!act) return undefined;
    const quiet = () => motionReduced() || document.hidden || document.documentElement.dataset.holidayStill;
    const onClosed = () => {
      if (quiet()) return;
      setShow(act === 'christmas' ? { kind: 'sleigh', key: Date.now() } : { kind: 'sparks', shots: CLOSED[act], key: Date.now() });
    };
    const onAct = (e) => {
      if (e.detail?.before === 'eve' && e.detail?.act === 'newyear' && !quiet()) setShow({ kind: 'sparks', shots: MIDNIGHT, key: Date.now() });
    };
    window.addEventListener(HOLIDAY_CLOSED_EVENT, onClosed);
    window.addEventListener(HOLIDAY_EVENT, onAct);
    return () => {
      window.removeEventListener(HOLIDAY_CLOSED_EVENT, onClosed);
      window.removeEventListener(HOLIDAY_EVENT, onAct);
    };
  }, [act]);
  useEffect(() => {
    if (show?.kind !== 'sparks') return undefined;
    return burst(canvasRef.current, show.shots, () => setShow(null));
  }, [show]);
  if (!show) return null;
  return (
    <div key={show.key} aria-hidden="true" data-testid="holiday-moment" className="tp-holiday-moment">
      {show.kind === 'sleigh' ? (
        <>
          <img src="/brand/holiday/sleigh.webp" alt="" className="tp-holiday-sleigh" onAnimationEnd={() => setShow(null)} />
          <img src="/brand/holiday/present.webp" alt="" className="tp-holiday-drop" />
        </>
      ) : <canvas ref={canvasRef} className="h-full w-full" />}
    </div>
  );
}
