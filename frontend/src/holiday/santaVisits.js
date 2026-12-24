/**
 * Santa's visits: which poses belong to an act, what he says, and when he may
 * come back. He mostly haunts the ticket pages.
 *
 * `move`: float = drifts in from the side and hovers; hang = comes down from
 * the top; peek = pops up over the bottom edge; run = crosses along the bottom.
 */
export const VISITS = {
  christmas: [
    { pose: 'balloons', move: 'float', lines: ['The sleigh is in the shop. Don’t ask.', 'Could someone log a ticket for my sleigh?', 'This looked safer in the brochure.'] },
    { pose: 'tangled', move: 'hang', lines: ['I found the problem. It’s me.', 'Yes, I tried turning them off and on again.', 'Cable management is on my list. Twice.'] },
    { pose: 'peek', move: 'peek', lines: ['Don’t mind me. Just checking my list.', 'Is that ticket naughty or nice?', 'You’re doing great. Got any cookies?'] },
    { pose: 'laptop', move: 'float', lines: ['Billions of deliveries, one spreadsheet.', 'My password is not HoHoHo1. Any more.', 'Rudolph replied to all. Again.'] },
  ],
  boxing: [
    { pose: 'flamingo', move: 'float', lines: ['Out of office until next December.', 'Returns? Talk to the elves.', 'One day of work a year. Still tired.'] },
    { pose: 'peek', move: 'peek', lines: ['Any leftovers?', 'I think I left a glove in your chimney.'] },
  ],
  between: [
    { pose: 'asleep', move: 'float', lines: ['Zzz… five more days…', 'Zzz… is it Thursday?…', 'Zzz… no, Rudolph, reply, not reply all…'] },
    { pose: 'peek', move: 'peek', lines: ['What day is it?', 'Any chocolate left? Asking for an elf.'] },
  ],
  eve: [
    { pose: 'rocket', move: 'float', lines: ['Is this thing FreshService approved?', 'Next stop: 2027!', 'I was told this was a taxi.'] },
    { pose: 'peek', move: 'peek', lines: ['Is it midnight yet?', 'How about now?'] },
  ],
  newyear: [
    { pose: 'jog', move: 'run', lines: ['New year… new me… need a minute…', 'Day one. Never again.', 'Who put the gym so far away?'] },
    { pose: 'peek', move: 'peek', lines: ['My resolution: fewer chimneys.', 'Still writing 2026? Same.'] },
  ],
};

export const POKED = ['Ho ho… hey!', 'That tickles!', 'Straight to the naughty list.', 'I’m going, I’m going!'];

/** Pages he visits, with [first wait, shortest gap, longest gap] in seconds. */
export function visitTiming(pathname) {
  if (/^\/tickets\/new/.test(pathname)) return null;
  if (/^\/tickets(\/|$)/.test(pathname)) return [6, 240, 420];
  if (/^\/dashboard(\/|$)/.test(pathname)) return [25, 600, 900];
  return null;
}

const NEXT_KEY = 'tp_santa_next';
const AWAY_KEY = 'tp_santa_shooed';
const get = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const set = (key, value) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };

/** Shooed away: he stays out for the rest of that day. */
export const shoo = (now = new Date()) => set(AWAY_KEY, now.toDateString());
export const shooed = (now = new Date()) => get(AWAY_KEY) === now.toDateString();

/** One schedule for all tabs, so ten open tickets don't mean ten Santas. */
export const nextVisit = () => Number(get(NEXT_KEY)) || 0;
export const planNext = ([, min, max], now = Date.now()) => set(NEXT_KEY, String(now + (min + Math.random() * (max - min)) * 1000));

/** Someone is typing or has something open: not now. */
export function busy(doc = document) {
  const el = doc.activeElement;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return true;
  return Boolean(doc.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open]'));
}
