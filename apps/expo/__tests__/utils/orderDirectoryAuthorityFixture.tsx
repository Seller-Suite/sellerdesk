import type { ComponentType, PropsWithChildren } from 'react';
import { createRootSessionProofFixture } from './rootSessionProofFixture';
import { createMirroredSelection, createMirroredSessionAtom } from './selectionAuthority';

/** Preserve the existing transport and scope tests while using the actual root controller and
 * canonical member reader. The synthetic providers mirror each test's explicit auth/workspace. */
export function createOrderDirectoryAuthorityFixture(
  read: () => {
    data: { user: { id: string }; session: { id: string; userId: string } } | null;
    isPending: boolean;
    isRefetching: boolean;
    error: unknown;
  },
  workspace: () => { id: string; permissions: readonly string[] } | null,
  client: () => object | undefined
) {
  const root = createRootSessionProofFixture(read);
  const sdk = createMirroredSessionAtom(read);
  const selection = createMirroredSelection(() => ({
    workspaceId: workspace()?.id,
    permissions: workspace()?.permissions ?? [],
    userId: read().data?.user?.id,
    sessionId: read().data?.session?.id,
    client: client(),
  }));
  return {
    atom: sdk.atom,
    selection: selection.proof,
    notify() {
      root.notify();
      sdk.notify();
      selection.notify();
    },
    wrap(TransportWrapper: ComponentType<PropsWithChildren>) {
      return function Wrapper({ children }: PropsWithChildren) {
        return (
          <TransportWrapper>
            <root.Wrapper>{children}</root.Wrapper>
          </TransportWrapper>
        );
      };
    },
  };
}
