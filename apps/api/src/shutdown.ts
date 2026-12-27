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
    pending ??= Promise.all([stopHttp(), stopDrain()]).then(closeClients);
    return pending;
  };
}
