import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  DEFAULT_PLAN_CODE,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  WorkspaceRole,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';

const USER_ID = 'seller-1';
const DEFAULT_PLAN_NAME = PLAN_CATALOGUE[DEFAULT_PLAN_CODE].name;
const CREATE_BUTTON_NAME = `Create workspace on ${DEFAULT_PLAN_NAME}`;
const REVIEW_HEADING = 'Review your plan';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Linen Boutique',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['workspace.owner'],
};

type FetchCall = [RequestInfo | URL, RequestInit?];
type FetchMock = jest.Mock<Promise<Response>, FetchCall>;

/** A fetch mock that answers every request with a fresh response from the given factory. */
function createFetchMock(respond: () => Response): FetchMock {
  return jest.fn<Promise<Response>, FetchCall>(async () => respond());
}

/** Renders the onboarding screen for a signed-in seller, with the API client backed by the fetch mock. */
async function renderOnboarding(fetchMock: FetchMock) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const storage = { read: async () => null, write: async () => undefined };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <ThemeModeProvider storage={storage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <OnboardingScreen userId={USER_ID} />
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  return queryClient;
}

/** Fills the business step and continues, so the plan review step is shown. */
async function reviewPlanFor(name: string) {
  await fireEvent.changeText(screen.getByLabelText(/^Business name/), name);
  await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
  await fireEvent.press(screen.getByRole('option', { name: 'Footwear' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  return screen.findByRole('header', { name: REVIEW_HEADING });
}

describe('OnboardingScreen', () => {
  it('creates the workspace on the default plan with one POST, sending no plan lookup and no planCode', async () => {
    const fetchMock = createFetchMock(() =>
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [input, init] = fetchMock.mock.calls[0];
    const request = new Request(input, init);
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toBe('/api/workspaces');
    const body: unknown = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      name: 'Linen Boutique',
      category: 'Footwear',
      country: 'IN',
      currency: 'INR',
    });
    expect(body).not.toHaveProperty('planCode');
    queryClient.clear();
  });

  it('shows Basic as your plan and the other plans as coming soon, with no trial copy and no selection', async () => {
    const queryClient = await renderOnboarding(
      createFetchMock(() => Response.json({}, { status: 500 }))
    );

    await reviewPlanFor('Linen Boutique');

    expect(screen.getByText('Your plan')).toBeOnTheScreen();
    expect(screen.getAllByText('Coming soon')).toHaveLength(PLAN_CODES_IN_ORDER.length - 1);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/trial|free for|, then/i)).toBeNull();
    expect(
      screen.getByText(`Every account starts on ${DEFAULT_PLAN_NAME}. Other plans are coming soon.`)
    ).toBeOnTheScreen();
    queryClient.clear();
  });

  it('keeps the business details on Back and sends nothing until the create button is pressed', async () => {
    const fetchMock = createFetchMock(() =>
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));

    expect(screen.getByDisplayValue('Linen Boutique')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: CREATE_BUTTON_NAME })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('header', { name: REVIEW_HEADING })).toBeOnTheScreen();
    queryClient.clear();
  });

  it('shows the server plan-limit message, keeps the draft and re-enables create and Back', async () => {
    const fetchMock = createFetchMock(() =>
      Response.json(
        {
          error: {
            code: 'plan_limit_reached',
            message: 'Your plan allows 1 workspace.',
          },
        },
        { status: 403 }
      )
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));

    expect(await screen.findByText('Your plan allows 1 workspace.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: CREATE_BUTTON_NAME })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back to business setup' })).not.toBeDisabled();
    expect(screen.getByRole('header', { name: REVIEW_HEADING })).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });

  it('locks create and Back after success, so a second press creates no second workspace', async () => {
    let releaseResponse: () => void = () => undefined;
    const fetchMock = jest.fn<Promise<Response>, FetchCall>(
      () =>
        new Promise((resolve) => {
          releaseResponse = () => resolve(Response.json({ workspace: WORKSPACE }, { status: 201 }));
        })
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // A press while the first request is still in flight is ignored too.
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    await act(async () => releaseResponse());
    await waitFor(() =>
      expect(queryClient.getQueryData([...WORKSPACES_QUERY_KEY, USER_ID])).toBeDefined()
    );
    await act(async () => undefined);

    expect(screen.getByRole('button', { name: CREATE_BUTTON_NAME })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back to business setup' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('header', { name: REVIEW_HEADING })).toBeOnTheScreen();
    queryClient.clear();
  });
});
