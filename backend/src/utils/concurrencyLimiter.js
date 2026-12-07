import { abortReason } from './requestAbort.js';

/**
 * A small FIFO semaphore: at most `max` tasks run at once, the rest wait their
 * turn. A waiting task whose AbortSignal fires leaves the queue (and rejects)
 * without ever running. Used to keep Analytics to two heavy computations per
 * instance so the shared 2-vCPU database is not flooded and other pages keep
 * their share of it.
 */
export function createLimiter(max = 1) {
  const limit = Math.max(1, Number(max) || 1);
  let active = 0;
  const queue = [];

  const release = () => {
    active -= 1;
    while (queue.length && active < limit) {
      const next = queue.shift();
      if (next.cancelled) continue;
      active += 1;
      next.start();
    }
  };

  function run(task, { signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(abortReason(signal));
    }
    return new Promise((resolve, reject) => {
      let onAbort = null;
      const entry = {
        cancelled: false,
        start: () => {
          if (onAbort) signal.removeEventListener('abort', onAbort);
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(release);
        },
      };
      if (active < limit) {
        active += 1;
        entry.start();
        return;
      }
      if (signal) {
        onAbort = () => {
          entry.cancelled = true;
          const at = queue.indexOf(entry);
          if (at >= 0) queue.splice(at, 1);
          reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      queue.push(entry);
    });
  }

  return {
    run,
    get active() { return active; },
    get waiting() { return queue.length; },
    get max() { return limit; },
  };
}

export default createLimiter;
