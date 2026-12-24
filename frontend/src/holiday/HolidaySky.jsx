import { useEffect, useRef } from 'react';
import { useHoliday } from './holidayState';
import { motionReduced } from '../utils/motionPreference';

// What falls in each act. Boxing Day: the snow has stopped.
const SKIES = {
  christmas: { density: 1 / 6500, max: 280, speed: 36, sway: 16, size: [1.3, 4.6], colors: ['#ffffff'] },
  between: { density: 1 / 30000, max: 60, speed: 13, sway: 26, size: [1.4, 3.2], colors: ['#ffffff'] },
  eve: { density: 1 / 26000, max: 70, speed: 11, sway: 10, size: [0.8, 2], colors: ['#c79a3b', '#e2b659'] },
  newyear: { density: 1 / 30000, max: 60, speed: 15, sway: 20, size: [1.6, 3], colors: ['#e2b659', '#ec9fb0', '#f3c9a8'], paper: true },
};
const FRAME_MS = 1000 / 30;

/** Weather behind the cards: one canvas, 30 frames a second, asleep in hidden tabs. */
export default function HolidaySky() {
  const act = useHoliday();
  const ref = useRef(null);
  useEffect(() => {
    const sky = SKIES[act];
    const canvas = ref.current;
    const ctx = sky && canvas?.getContext?.('2d');
    if (!ctx) return undefined;
    let w = 0; let h = 0; let flakes = []; let raf = 0; let last = 0;
    const rand = (a, b) => a + Math.random() * (b - a);
    const make = () => ({
      x: Math.random() * w, y: Math.random() * h, r: rand(...sky.size), phase: Math.random() * 6.28,
      color: sky.colors[Math.floor(Math.random() * sky.colors.length)], alpha: rand(0.55, 1),
    });
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      flakes = Array.from({ length: Math.min(sky.max, Math.round(w * h * sky.density)) }, make);
    };
    const draw = (dt) => {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.phase += dt * 0.8;
        f.y += sky.speed * (0.45 + f.r / sky.size[1]) * dt;
        const x = f.x + Math.sin(f.phase) * sky.sway;
        if (f.y > h + 6) { f.y = -6; f.x = Math.random() * w; }
        ctx.globalAlpha = f.alpha;
        ctx.fillStyle = f.color;
        ctx.beginPath();
        if (sky.paper) ctx.rect(x, f.y, f.r * 1.6, f.r * (0.5 + Math.abs(Math.sin(f.phase * 1.7)))); else ctx.arc(x, f.y, f.r, 0, 6.283);
        ctx.fill();
      }
    };
    const loop = (t) => {
      raf = requestAnimationFrame(loop);
      if (t - last < FRAME_MS) return;
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      // An urgent clock is running on this ticket: clear skies.
      if (document.documentElement.dataset.holidayStill) { ctx.clearRect(0, 0, w, h); return; }
      if (motionReduced()) { ctx.clearRect(0, 0, w, h); return; }
      draw(dt);
    };
    const wake = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(loop);
    };
    resize(); wake();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', wake);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [act]);
  return SKIES[act] ? <canvas ref={ref} aria-hidden="true" data-testid="holiday-sky" className="tp-holiday-sky" /> : null;
}

/** While `on`, falling snow and closing moments stay out of the way. */
export function useHolidayStill(on) {
  useEffect(() => {
    if (!on) return undefined;
    document.documentElement.dataset.holidayStill = 'true';
    return () => { delete document.documentElement.dataset.holidayStill; };
  }, [on]);
}
