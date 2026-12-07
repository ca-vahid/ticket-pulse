import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { UPDATE_AVAILABLE_EVENT } from '../utils/unsavedWork';

/**
 * A quiet line when a new release is out but the page could not reload on its
 * own because work was in progress (a draft, an open dialog, a dirty editor —
 * perf plan Phase 2C). Non-blocking: the person reloads when ready, or
 * dismisses it. Sits in the bottom-left banner stack.
 */
export default function UpdateAvailableBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const show = () => setVisible(true);
    window.addEventListener(UPDATE_AVAILABLE_EVENT, show);
    return () => window.removeEventListener(UPDATE_AVAILABLE_EVENT, show);
  }, []);

  if (!visible) return null;

  return (
    <div className="max-w-sm animate-fadeIn" role="status" aria-live="polite" data-testid="update-available">
      <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-foreground shadow-lg dark:shadow-black/50">
        <RefreshCw className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0">
          Ticket Pulse was updated — reload when ready
        </span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="tp-focus-ring rounded font-semibold text-primary underline-offset-2 hover:underline"
        >
          Reload
        </button>
        <button
          type="button"
          onClick={() => setVisible(false)}
          aria-label="Dismiss"
          className="tp-focus-ring -mr-1 rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
