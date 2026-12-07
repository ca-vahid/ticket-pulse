import { Activity } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import SideRail from './SideRail';

/*
 * Suspense fallback while a page's chunk loads (perf plan Phase 2C).
 *
 * Signed-in pages draw their own chrome (AppShell / AppHeader / SideRail), so
 * while the chunk is on its way this keeps that chrome's footprint — the app
 * backdrop, the 58 px nav rail, the header band — and spins only in the
 * content area, so moving between pages never collapses the shell.
 *
 * Two kinds of pages have no rail and get a bare centred spinner instead:
 *  - public token pages, sign-in and the workspace picker: light-only
 *    (.tp-light), like LoadingScreen;
 *  - the agent's own pages (My Skills, Mail & alerts, Profile): their own
 *    simple chrome, following the theme.
 */

const LIGHT_PREFIXES = [
  '/login', '/workspace', '/auth/', '/summit/', '/ticket-status/', '/ticket-escalation/',
  '/ticket-urgency/', '/feedback/', '/approval/', '/approval-reply/',
];
const BARE_PREFIXES = ['/my-competencies', '/mail-alerts', '/notifications', '/profile'];

const matches = (p, prefixes) => prefixes.some((prefix) => (prefix.endsWith('/')
  ? p.startsWith(prefix)
  : p === prefix || p.startsWith(`${prefix}/`)));

/** Public / sign-in addresses: light-only, no chrome. */
export function isPlainFallbackPath(pathname = '') {
  return matches(String(pathname), LIGHT_PREFIXES);
}

/** Signed-in pages without the nav rail: no chrome, theme-following. */
export function isBareFallbackPath(pathname = '') {
  return matches(String(pathname), BARE_PREFIXES);
}

function Spinner({ label }) {
  return (
    <div role="status" aria-live="polite" className="text-center">
      <Activity className="mx-auto mb-4 h-12 w-12 animate-spin text-primary" aria-hidden="true" />
      <p className="text-muted-foreground">{label}</p>
    </div>
  );
}

export default function RouteFallback({ label = 'Loading...' }) {
  const { pathname } = useLocation();

  if (isPlainFallbackPath(pathname) || isBareFallbackPath(pathname)) {
    const light = isPlainFallbackPath(pathname);
    return (
      <div
        className={`${light ? 'tp-light ' : ''}flex min-h-screen items-center justify-center bg-background`}
        data-testid="route-fallback"
        data-variant={light ? 'light' : 'bare'}
      >
        <Spinner label={label} />
      </div>
    );
  }

  return (
    <div
      className="tp-app-backdrop relative flex min-h-screen flex-col bg-background bg-cover bg-fixed bg-no-repeat pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0 md:pl-[58px]"
      data-testid="route-fallback"
      data-variant="shell"
    >
      <SideRail />
      {/* The header band's footprint (AppHeader publishes its measured height). */}
      <div aria-hidden="true" className="sticky top-0 z-40 hidden h-[var(--tp-app-header-h,53px)] border-b border-border bg-card shadow-sm md:block" />
      <div className="flex flex-1 items-center justify-center py-16">
        <Spinner label={label} />
      </div>
    </div>
  );
}
