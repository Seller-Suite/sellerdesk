/** Stop operations concurrently, but never report failure before the other stops settle.
 * A callback may synchronously throw despite its Promise return type.
 */
export async function settleStops(stops: readonly (() => Promise<void>)[]): Promise<void> {
  const results = await Promise.allSettled(stops.map((stop) => Promise.resolve().then(stop)));
  // Do not expose a rejected provider/database error through an aggregate error.
  if (results.some((result) => result.status === 'rejected')) {
    throw new Error('shutdown_stop_failed');
  }
}

/** Stop accepting requests and claiming receipts before releasing shared clients.
 * Both process signals share one shutdown even if they arrive together.
 */
export function createShutdown(
  stopHttp: () => Promise<void>,
  stopDrain: () => Promise<void>,
  closeClients: () => Promise<void>
) {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= settleStops([stopHttp, stopDrain]).then(closeClients);
    return pending;
  };
}
