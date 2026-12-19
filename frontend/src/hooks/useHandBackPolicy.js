import { useEffect, useState } from 'react';
// Namespace import, read lazily: a test that mocks services/api without these
// exports must still render every dialog (the defaults apply).
import * as api from '../services/api';

const currentWorkspace = () => {
  try { return api.getWorkspaceId?.() ?? null; } catch { return null; }
};

/**
 * How the hand-back reason dialog behaves for the signed-in person in the
 * workspace on screen (QA 12-18 #5): { mode, ask, canSkip, showAdvancedTeam }.
 *
 * One request per workspace, shared by every dialog on the page and kept for
 * a minute. Until it lands (or when it fails) the dialog behaves as it always
 * has: ask, Skip only by today's rule, Escalate offered.
 */
export const DEFAULT_HAND_BACK_POLICY = Object.freeze({ mode: 'ask', ask: true, canSkip: false, showAdvancedTeam: true });
const KEEP_MS = 60 * 1000;
const cache = new Map(); // workspaceId → { at, value, pending }

/** For tests and after an admin saves the setting. */
export function resetHandBackPolicyCache() {
  cache.clear();
}

function load(ws) {
  const key = String(ws ?? '');
  const hit = cache.get(key);
  if (hit?.value && Date.now() - hit.at < KEEP_MS) return Promise.resolve(hit.value);
  if (hit?.pending) return hit.pending;
  const pending = Promise.resolve()
    .then(() => api.handBacksAPI.policy())
    .then((res) => {
      const d = res?.data || {};
      const value = {
        mode: ['ask', 'skip_all', 'skip_some', 'off'].includes(d.mode) ? d.mode : 'ask',
        ask: d.ask !== false,
        canSkip: d.canSkip === true,
        showAdvancedTeam: d.showAdvancedTeam !== false,
      };
      cache.set(key, { at: Date.now(), value });
      return value;
    })
    .catch(() => {
      cache.delete(key);
      return DEFAULT_HAND_BACK_POLICY;
    });
  cache.set(key, { pending });
  return pending;
}

export default function useHandBackPolicy(enabled = true) {
  const ws = currentWorkspace();
  const [policy, setPolicy] = useState(() => cache.get(String(ws ?? ''))?.value || null);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    load(ws).then((value) => { if (live) setPolicy(value); });
    return () => { live = false; };
  }, [ws, enabled]);
  return { policy: policy || DEFAULT_HAND_BACK_POLICY, loaded: Boolean(policy) };
}
