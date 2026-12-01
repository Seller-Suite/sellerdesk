import { createContext, useContext, type PropsWithChildren } from 'react';

import type { ApiClient } from './client';

const ApiClientContext = createContext<ApiClient | null>(null);

export type ApiClientProviderProps = PropsWithChildren<{
  client: ApiClient;
}>;

export function ApiClientProvider({ children, client }: ApiClientProviderProps) {
  return <ApiClientContext.Provider value={client}>{children}</ApiClientContext.Provider>;
}

export function useApiClient(): ApiClient {
  const client = useContext(ApiClientContext);

  if (!client) {
    throw new Error('useApiClient must be used within an ApiClientProvider');
  }

  return client;
}
