import { useEffect, useState } from 'react';
import { technicianPhotoMap } from '../services/api';
import { subscribeDemoMode } from '../utils/demoMode';

const EMPTY = new Map();

/**
 * The workspace's technician photos as a Map(technicianId → photo URL), from
 * the shared GET /tickets/meta/photos map (one request per workspace, cached
 * 10 minutes in services/api.js). For surfaces whose rows carry an id but no
 * photo — Analytics Team Balance, Capacity and the category Agent Lens (perf
 * Phase 2C). Pass the current workspace id so a switch refetches. Demo mode:
 * the map is scrubbed like any response and its cache is keyed on the demo
 * state, so a mode switch refetches here too. Missing photos simply aren't in
 * the map; callers fall back to initials.
 */
export function useTechnicianPhotos(workspaceId = null) {
  const [photos, setPhotos] = useState(EMPTY);
  const [demoTick, setDemoTick] = useState(0);

  useEffect(() => {
    try {
      return subscribeDemoMode(() => setDemoTick((n) => n + 1));
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    // Inside a promise so a missing or failing map can never throw here.
    Promise.resolve()
      .then(() => technicianPhotoMap())
      .then((map) => { if (alive) setPhotos(map instanceof Map ? map : EMPTY); })
      .catch(() => { if (alive) setPhotos(EMPTY); });
    return () => { alive = false; };
  }, [workspaceId, demoTick]);

  return photos;
}

export default useTechnicianPhotos;
