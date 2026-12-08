import './TicketViewers.css';

/**
 * Three dots that rise and fall in turn — "someone is typing" (8 Dec 2026).
 * `bubble` draws them in a small chat bubble (the header eye, an avatar);
 * otherwise they sit inline after a sentence. With the app's motion setting
 * off (html[data-motion="reduce"]) they stay still. Decorative only: the
 * sentence beside them says who is writing.
 *
 * tone: 'amber' (writing) | 'violet'
 */
export default function TypingDots({ bubble = false, small = false, tone = 'amber', className = '' }) {
  const dot = tone === 'violet' ? 'bg-violet-500 dark:bg-violet-300' : 'bg-amber-500 dark:bg-amber-300';
  const size = small ? 'h-1 w-1' : 'h-[5px] w-[5px]';
  const dots = (
    <span className="tp-typing-dots inline-flex items-center gap-[3px]" aria-hidden="true">
      <span className={`tp-typing-dot ${size} rounded-full ${dot}`} />
      <span className={`tp-typing-dot ${size} rounded-full ${dot}`} />
      <span className={`tp-typing-dot ${size} rounded-full ${dot}`} />
    </span>
  );
  if (!bubble) return <span className={`inline-flex items-center ${className}`} data-testid="typing-dots">{dots}</span>;
  return (
    <span
      className={`tp-typing-bubble inline-flex ${small ? 'h-[14px] px-1' : 'h-[18px] px-1.5'} items-center rounded-full rounded-bl-[4px] border border-amber-200 bg-card shadow-subtle dark:border-amber-500/40 ${className}`}
      data-testid="typing-bubble"
      aria-hidden="true"
    >
      {dots}
    </span>
  );
}
