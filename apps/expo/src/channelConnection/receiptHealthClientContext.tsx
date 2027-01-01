import { type ActorBoundReceiptHealthClient } from '@repo/api-client';
import { createContext, useContext, type PropsWithChildren } from 'react';

const ReceiptHealthClientContext = createContext<ActorBoundReceiptHealthClient | null>(null);

// Supplies the actor-bound readiness transport built beside the root API client, so it shares that client's session proof.
export function ReceiptHealthClientProvider({
  client,
  children,
}: PropsWithChildren<{ client: ActorBoundReceiptHealthClient | null }>) {
  return (
    <ReceiptHealthClientContext.Provider value={client}>
      {children}
    </ReceiptHealthClientContext.Provider>
  );
}

// The actor-bound readiness transport, or null when the root has not provided one; null means readiness stays unavailable.
export function useReceiptHealthClient(): ActorBoundReceiptHealthClient | null {
  return useContext(ReceiptHealthClientContext);
}
