import type { AppStateStatus } from 'react-native';

export type ConnectivityStatus = 'online' | 'offline' | 'unknown';

// Native link and first-party service signals must be true; missing/null is unknown, never online.
export type ConnectivityReading = {
  isConnected: boolean | null;
  isServiceReachable?: boolean | null;
};

// The injected network source: one fresh read plus a change subscription that returns its own cleanup.
export type ConnectivityPort = {
  fetch: () => Promise<ConnectivityReading>;
  subscribe: (listener: (reading: ConnectivityReading) => void) => () => void;
};

/** A positive generation is valid only within its owning source; null never authorizes dispatch. */
export type NativeConnectionProof = Readonly<{
  getSnapshot: () => number | null;
  subscribe: (notify: () => void) => () => void;
}>;

export type ConnectivityMonitor = {
  start: (initialState?: AppStateStatus | null) => void;
  stop: () => void;
  refresh: () => void;
  handleAppState: (state: AppStateStatus) => void;
  getStatus: () => ConnectivityStatus;
  getGeneration: () => number;
  proof: NativeConnectionProof;
  subscribe: (listener: () => void) => () => void;
};
