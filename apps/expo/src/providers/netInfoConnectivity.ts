import type { HealthProbeOptions } from './serviceHealth';
import type { ConnectivityPort } from './types';

// Web keeps the browser signal; Metro resolves the native factory on devices.
export function createNetInfoConnectivityPort(
  _apiUrl: string,
  _options?: HealthProbeOptions
): ConnectivityPort | undefined {
  return undefined;
}
