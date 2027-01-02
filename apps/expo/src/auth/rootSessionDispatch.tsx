import type { ApiClient, ApiClientOptions } from '@repo/api-client';
import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';

import type { RootSessionProof } from './rootSessionAuthority';

export type RootSessionTransport = Readonly<{
  client: ApiClient;
  baseUrl: string;
  options: ApiClientOptions;
}>;

/** The actual root owns the request-opening registration, not the SDK consumer's render. */
type RootSessionDispatch = {
  proof: RootSessionProof | undefined;
  /** Optional transport registration; no recovery is mounted by this context. */
  transport?: RootSessionTransport;
  isCurrent: (proof: RootSessionProof | undefined) => boolean;
};
const RootSessionDispatchContext = createContext<RootSessionDispatch | null>(null);

export function RootSessionDispatchProvider({
  children,
  proof,
  isCurrent,
  transport,
}: PropsWithChildren<RootSessionDispatch>) {
  const value = useMemo(() => ({ proof, isCurrent, transport }), [proof, isCurrent, transport]);
  return (
    <RootSessionDispatchContext.Provider value={value}>
      {children}
    </RootSessionDispatchContext.Provider>
  );
}

export function useRootSessionDispatch() {
  return useContext(RootSessionDispatchContext);
}
