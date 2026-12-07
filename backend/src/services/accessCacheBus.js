/**
 * Tiny hook between writers and the 30 s access caches (perf Phase 1 review
 * fix). workspaceRepository registers its invalidator here; technicianRepository
 * tells it when a technician is switched off. A separate module so neither
 * imports the other (and a test that mocks one never breaks the other).
 */
const technicianListeners = new Set();

export function onTechnicianAccessChanged(fn) {
  technicianListeners.add(fn);
  return () => technicianListeners.delete(fn);
}

export function technicianAccessChanged() {
  for (const fn of technicianListeners) {
    try { fn(); } catch { /* best effort */ }
  }
}
