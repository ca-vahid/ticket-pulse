/**
 * Request cancellation for long reads (Analytics). When the browser leaves the page or changes a filter it aborts
 * its fetch; the server should stop working on that answer too, instead of
 * finishing a 12-month compute nobody will read while every other page waits.
 *
 * Listen on the RESPONSE's 'close', not the request's: since Node 16 an
 * IncomingMessage emits 'close' as soon as its (empty GET) body has been read
 * — before the handler has answered — so `req.on('close')` would cancel every
 * request. `res` closes either after it finished (writableEnded) or because
 * the connection dropped first (the abort we want).
 */

export class RequestAbortedError extends Error {
  constructor(message = 'The request was cancelled') {
    super(message);
    this.name = 'RequestAbortedError';
    this.code = 'request_aborted';
    // Not an HTTP answer anyone sees (the client is gone); 499 is nginx's
    // "client closed request" and keeps it out of 5xx dashboards.
    this.statusCode = 499;
    this.isOperational = true;
  }
}

/** The signal's reason as a RequestAbortedError (a bare abort() gives a DOMException). */
export function abortReason(signal) {
  return signal?.reason instanceof RequestAbortedError ? signal.reason : new RequestAbortedError();
}

export function isAbortError(error) {
  return Boolean(error)
    && (error instanceof RequestAbortedError
      || error.name === 'RequestAbortedError'
      || error.name === 'AbortError'
      || error.code === 'request_aborted');
}

/** Throw when the signal has fired. Call between stages of a long compute. */
export function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw abortReason(signal);
  }
}

/**
 * An AbortSignal that fires when the client disconnects before the response
 * was sent. The listener is removed once the response closes either way.
 */
export function requestAbortSignal(req, res) {
  const controller = new AbortController();
  const target = res || req;
  if (!target?.once) return controller.signal;
  const onClose = () => {
    if (res && res.writableEnded) return;
    controller.abort(new RequestAbortedError());
  };
  target.once('close', onClose);
  return controller.signal;
}

/**
 * A promise that rejects with RequestAbortedError when `signal` fires, so a
 * caller can stop WAITING on shared work (the work itself may continue for
 * other waiters). Returns { promise, cleanup }.
 */
export function abortPromise(signal) {
  if (!signal) return { promise: new Promise(() => {}), cleanup: () => {} };
  let onAbort;
  const promise = new Promise((_, reject) => {
    onAbort = () => reject(abortReason(signal));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  // Never an unhandled rejection when nobody is racing it any more.
  promise.catch(() => {});
  return { promise, cleanup: () => signal.removeEventListener('abort', onAbort) };
}
