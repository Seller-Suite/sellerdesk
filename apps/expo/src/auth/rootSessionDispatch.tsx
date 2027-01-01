import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';

import type { RootSessionProof } from './rootSessionAuthority';

/** The actual root owns the request-opening registration, not the SDK consumer's render. */
type RootSessionDispatch = {
  proof: RootSessionProof | undefined;
  isCurrent: (proof: RootSessionProof | undefined) => boolean;
};
const RootSessionDispatchContext = createContext<RootSessionDispatch | null>(null);

export function RootSessionDispatchProvider({
  children,
  proof,
  isCurrent,
}: PropsWithChildren<RootSessionDispatch>) {
  const value = useMemo(() => ({ proof, isCurrent }), [proof, isCurrent]);
  return (
    <RootSessionDispatchContext.Provider value={value}>
      {children}
    </RootSessionDispatchContext.Provider>
  );
}

export function useRootSessionDispatch() {
  return useContext(RootSessionDispatchContext);
}
