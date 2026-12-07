import { Suspense } from 'react';
import { Activity } from 'lucide-react';
import ErrorBoundary from './ErrorBoundary';
import { lazyRoute } from '../utils/lazyRoute';

// The release notes (data/changelog.js, ~860 KB) load only when someone opens
// "What's new" — not with every page (perf plan Phase 2C). Once opened the
// window stays mounted, so its search and filters survive closing it; closed
// before it loaded (or after a failed load) it unmounts, so the next open
// starts clean and imports again.
const ChangelogModal = lazyRoute(() => import('./ChangelogModal'));

// The modal's own shell (dimmed page, card) with the standard spinner, so the
// window opens at once and fills in when the notes arrive.
function ModalLoading({ onClose }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" aria-hidden="true" />
      <div className="relative mx-4 flex h-64 w-full max-w-2xl items-center justify-center rounded-2xl bg-card shadow-2xl" role="status" aria-label="Loading release notes">
        <div className="text-center">
          <Activity className="mx-auto mb-3 h-10 w-10 animate-spin text-primary" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">Loading release notes...</p>
        </div>
      </div>
    </div>
  );
}

export default function LazyChangelogModal({ isOpen, onClose }) {
  if (!isOpen && !ChangelogModal.isLoaded()) return null;
  return (
    // A notes chunk that cannot load shows its card over the page (with Close),
    // never taking the header or tab bar down with it.
    <ErrorBoundary variant="overlay" label="release notes" onDismiss={onClose}>
      <Suspense fallback={isOpen ? <ModalLoading onClose={onClose} /> : null}>
        <ChangelogModal isOpen={isOpen} onClose={onClose} />
      </Suspense>
    </ErrorBoundary>
  );
}
