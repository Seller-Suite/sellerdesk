import { QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import CreateWorkspaceRoute from '@/app/workspace/create';
import type { WorkspaceListItem } from '@repo/contracts';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { buildSelectedWorkspaceStorageKey } from '@/shell/utils';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
} from '../../utils/shellTestProviders';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), navigate: jest.fn() }),
}));

// The onboarding form is covered by its own tests; here only the props the route hands it matter.
jest.mock('@/workspaces/onboardingScreen', () => ({ OnboardingScreen: jest.fn(() => null) }));

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({ data: { user: { id: 'user-seller-1' } } })),
    signOut: jest.fn(),
  },
}));

// Provides the query client and the workspace provider the route reads, with a list the test can change.
function CreateRouteHarness({
  workspaces,
  queryClient,
  storage,
}: {
  workspaces: readonly WorkspaceListItem[];
  queryClient: ReturnType<typeof createTestQueryClient>;
  storage: ReturnType<typeof createMemoryStorage>['storage'];
}): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <WorkspaceProvider storage={storage} userId={SELLER_USER_ID} workspaces={workspaces}>
        <CreateWorkspaceRoute />
      </WorkspaceProvider>
    </QueryClientProvider>
  );
}

describe('workspace/create route', () => {
  beforeEach(() => jest.clearAllMocks());

  it('selects the new business when it is created, and leaves setup once the list shows it', async () => {
    const { storage } = createMemoryStorage();
    const queryClient = createTestQueryClient();
    const rendered = await render(
      <CreateRouteHarness
        queryClient={queryClient}
        storage={storage}
        workspaces={[ACME_WORKSPACE]}
      />
    );
    const onboardingProps = jest.mocked(OnboardingScreen).mock.calls;
    const onWorkspaceCreated = onboardingProps[onboardingProps.length - 1]?.[0].onWorkspaceCreated;

    await act(async () => onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));

    expect(storage.write).toHaveBeenCalledWith(
      buildSelectedWorkspaceStorageKey(SELLER_USER_ID),
      GLOBEX_WORKSPACE.id
    );
    // The list has not caught up yet, so setup stays open rather than leaving to a shell that cannot show the new business.
    expect(mockReplace).not.toHaveBeenCalled();

    await act(async () => {
      rendered.rerender(
        <CreateRouteHarness
          queryClient={queryClient}
          storage={storage}
          workspaces={[ACME_WORKSPACE, GLOBEX_WORKSPACE]}
        />
      );
    });

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/inbox');
  });
});
