import { registerRequestDispatchGuard } from '@repo/api-client';

import { InboxVisitClosedError } from './visit';

/** Keep the original query cancellation and a synchronous opening retirement linked throughout native credential retrieval. */
export async function withInboxRequestSignal<T>(
  source: AbortSignal,
  lifetime: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (!lifetime) return work(source);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const signals = [source, lifetime];
  for (const signal of signals) {
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  }
  try {
    return await work(controller.signal);
  } finally {
    signals.forEach((signal) => signal.removeEventListener('abort', abort));
  }
}

/** Exact command generation is checked at actual dispatch, not after a committed response.
 * The child lifetime still cancels requests when the selected thread or authority retires.
 */
export async function withInboxCommandDispatchGuard<T>(
  lifetime: AbortSignal | undefined,
  isCurrent: () => boolean,
  work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  lifetime?.addEventListener('abort', abort, { once: true });
  if (lifetime?.aborted) abort();
  const release = registerRequestDispatchGuard(controller.signal, isCurrent);
  try {
    if (controller.signal.aborted || !isCurrent()) throw new InboxVisitClosedError();
    return await work(controller.signal);
  } finally {
    release();
    lifetime?.removeEventListener('abort', abort);
  }
}
