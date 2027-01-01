import { useLayoutEffect, type PropsWithChildren } from 'react';

import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from './rootSessionProofFixture';

type Read = () => {
  data?: { user: { id: string }; session: { id: string } };
};

/** The historical mocked catalog data fixtures now provide actual committed root/selection proof.
 * Transport and network are synthetic but the production read opening and lifecycle remain real. */
export function createCatalogReadAuthorityFixture(
  read: Read,
  workspace: () => { id: string; permissions: string[] } | undefined,
  client: () => object,
  ready: () => boolean = () => true
) {
  const selection = createWorkspaceSelectionProof();
  const root = createRootSessionProofFixture(read);
  function Wrapper({ children }: PropsWithChildren) {
    const selected = workspace();
    const session = read().data;
    const transport = client();
    const userId = session?.user.id;
    const sessionId = session?.session.id;
    const fingerprint = selected?.permissions.slice().sort().join(',');
    const workspaceId = selected?.id;
    const selectionReady = ready();
    useLayoutEffect(() => {
      if (selectionReady && workspaceId && userId && sessionId && fingerprint !== undefined)
        selection.commit(workspaceId, fingerprint, { userId, sessionId, client: transport });
      else selection.retire();
      return () => selection.retire();
    }, [selectionReady, workspaceId, userId, sessionId, fingerprint, transport]);
    return <root.Wrapper>{children}</root.Wrapper>;
  }
  return { selection, Wrapper };
}
export const catalogFixtureNavigation = {
  isFocused: () => true,
  addListener: () => () => undefined,
};
export const catalogFixtureNativeProof = {
  getSnapshot: () => 1,
  subscribe: () => () => undefined,
};

/** Provides browser visibility/focus/network facts for synthetic web route fixtures. */
export function installCatalogBrowserProof() {
  const descriptors = new Map(
    ['document', 'window', 'navigator'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ])
  );
  const events = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { ...events, visibilityState: 'visible', hasFocus: () => true },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  return () => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}
