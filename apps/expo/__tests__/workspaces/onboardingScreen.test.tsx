import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  type BillingCurrency,
  DEFAULT_PLAN_CODE,
  getPlanPrice,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  PlanCode,
  WorkspaceRole,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';
import { formatPlanAmount } from '@/workspaces/planPicker/utils';

// The device country is fixed so these tests give the same result on any machine's time zone and language.
jest.mock('@/workspaces/utils', () => ({
  ...jest.requireActual('@/workspaces/utils'),
  getDeviceCountry: () => 'IN',
}));

const USER_ID = 'seller-1';
const DEFAULT_PLAN_NAME = PLAN_CATALOGUE[DEFAULT_PLAN_CODE].name;
const CREATE_BUTTON_NAME = `Create workspace on ${DEFAULT_PLAN_NAME}`;
const CHOOSE_PLAN_HEADING = 'Choose a plan';

// The symbol a non-free price must start with in each currency, so the plan step cannot show the wrong currency.
const PRICE_SYMBOL_PATTERN: Record<BillingCurrency, RegExp> = { INR: /^₹/, USD: /^\$/ };

// The country and currency a seller picks on the business step, by option label.
type BusinessDetails = { country: string; currency: string };

// Business details as a seller picks them on the business step, with the currency the plan step must bill in.
// Country and currency are always picked explicitly, so the result never depends on the test machine's locale.
const BILLING_CASES: readonly (BusinessDetails & { billingCurrency: BillingCurrency })[] = [
  { country: 'India', currency: 'INR — Indian Rupee', billingCurrency: 'INR' },
  { country: 'United States', currency: 'USD — US Dollar', billingCurrency: 'USD' },
  { country: 'United Kingdom', currency: 'EUR — Euro', billingCurrency: 'USD' },
  { country: 'India', currency: 'USD — US Dollar', billingCurrency: 'INR' },
  { country: 'United States', currency: 'INR — Indian Rupee', billingCurrency: 'INR' },
];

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
async function renderOnboarding(fetchMock: FetchMock, onSignOut = jest.fn(async () => true)) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const storage = { read: async () => null, write: async () => undefined };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <ThemeModeProvider storage={storage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <OnboardingScreen
            account={{ email: 'seller@example.test' }}
            onSignOut={onSignOut}
            userId={USER_ID}
          />
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  return queryClient;
}

/** Picks the country, then the currency, by their option labels; picking the currency last keeps it from following the country. */
async function chooseBusinessDetails({ country, currency }: BusinessDetails) {
  await fireEvent.press(screen.getByRole('combobox', { name: 'Country' }));
  await fireEvent.press(screen.getByRole('option', { name: country }));
  await fireEvent.press(screen.getByRole('combobox', { name: 'Currency' }));
  await fireEvent.press(screen.getByRole('option', { name: currency }));
}

/** Fills the business step, optionally picking the country and currency, and continues so the plan review step is shown. */
async function reviewPlanFor(name: string, details?: BusinessDetails) {
  await fireEvent.changeText(screen.getByLabelText(/^Business name/), name);
  await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
  await fireEvent.press(screen.getByRole('option', { name: 'Footwear' }));
  if (details) await chooseBusinessDetails(details);
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  return screen.findByRole('header', { name: CHOOSE_PLAN_HEADING });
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

  it('shows the plan step with Basic selected, the Figma heading and no subtitle, trial or billed-in copy', async () => {
    const queryClient = await renderOnboarding(
      createFetchMock(() => Response.json({}, { status: 500 }))
    );

    await reviewPlanFor('Linen Boutique');

    expect(screen.getByTestId(`plan-card-${DEFAULT_PLAN_CODE}`)).toBeOnTheScreen();
    expect(
      within(screen.getByTestId(`plan-card-${DEFAULT_PLAN_CODE}`)).getByText('Selected')
    ).toBeOnTheScreen();
    expect(screen.getAllByTestId(/^plan-card-/)).toHaveLength(PLAN_CODES_IN_ORDER.length);
    expect(
      screen.queryByText(/trial|, then|billed in|coming soon|Every account starts/i)
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to business setup' })).toBeOnTheScreen();
    queryClient.clear();
  });

  it('opens a coming-soon dialog for Growth and sends nothing, so Basic is still what gets created', async () => {
    const fetchMock = createFetchMock(() =>
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    await fireEvent.press(
      within(screen.getByTestId(`plan-card-${PlanCode.GROWTH}`)).getByRole('radio', {
        name: /^Growth, /,
      })
    );

    expect(
      within(screen.getByTestId('plan-coming-soon-dialog')).getByText('Coming soon')
    ).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Got it' }));
    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).not.toHaveProperty('planCode');
    queryClient.clear();
  });

  it('marks step 1 as current on the business step and step 2 as current, with step 1 done, on the plan step', async () => {
    const queryClient = await renderOnboarding(
      createFetchMock(() => Response.json({}, { status: 500 }))
    );

    expect(screen.getByRole('progressbar', { name: 'Onboarding progress' })).toHaveProp(
      'accessibilityValue',
      expect.objectContaining({ now: 1, text: 'Step 1 of 2: Set up your business' })
    );
    expect(screen.queryByText('Review your plan')).toBeNull();

    await reviewPlanFor('Linen Boutique');

    expect(screen.getAllByRole('progressbar', { name: 'Onboarding progress' }).at(-1)).toHaveProp(
      'accessibilityValue',
      expect.objectContaining({ now: 2, text: 'Step 2 of 2: Choose a plan' })
    );
    queryClient.clear();
  });

  it('signs out from the account button on the plan step, and keeps the dialog with a message when it fails', async () => {
    const onSignOut = jest.fn(async () => false);
    const queryClient = await renderOnboarding(
      createFetchMock(() => Response.json({}, { status: 500 })),
      onSignOut
    );
    await reviewPlanFor('Linen Boutique');

    await fireEvent.press(screen.getAllByRole('button', { name: 'Account' }).at(-1)!);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Could not sign out. Please try again.')).toBeOnTheScreen();
    queryClient.clear();
  });

  it.each(BILLING_CASES)(
    'bills in $billingCurrency and prices the plan step in it for $country with $currency',
    async ({ country, currency, billingCurrency }) => {
      const queryClient = await renderOnboarding(
        createFetchMock(() => Response.json({}, { status: 500 }))
      );

      await reviewPlanFor('Linen Boutique', { country, currency });

      const growthCard = screen.getByTestId(`plan-card-${PlanCode.GROWTH}`);
      const growthPrice = getPlanPrice(PLAN_CATALOGUE[PlanCode.GROWTH], billingCurrency);
      expect(
        within(growthCard).getByText(formatPlanAmount(growthPrice, billingCurrency), {
          exact: false,
        })
      ).toBeOnTheScreen();
      expect(
        within(growthCard).getByText(PRICE_SYMBOL_PATTERN[billingCurrency], { exact: false })
      ).toBeOnTheScreen();
      queryClient.clear();
    }
  );

  it('reprices the plan step after Back and a country and currency change, and still sends no planCode or billing currency', async () => {
    const fetchMock = createFetchMock(() =>
      Response.json({ workspace: WORKSPACE }, { status: 201 })
    );
    const queryClient = await renderOnboarding(fetchMock);

    await reviewPlanFor('Linen Boutique');
    expect(
      within(screen.getByTestId(`plan-card-${PlanCode.GROWTH}`)).getByText(
        PRICE_SYMBOL_PATTERN.INR,
        {
          exact: false,
        }
      )
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));
    await chooseBusinessDetails({ country: 'United States', currency: 'USD — US Dollar' });
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('header', { name: CHOOSE_PLAN_HEADING })).toBeOnTheScreen();

    const growthCard = screen.getByTestId(`plan-card-${PlanCode.GROWTH}`);
    expect(within(growthCard).queryByText(PRICE_SYMBOL_PATTERN.INR, { exact: false })).toBeNull();
    expect(
      within(growthCard).getByText(PRICE_SYMBOL_PATTERN.USD, { exact: false })
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0];
    const body: unknown = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ country: 'US', currency: 'USD' });
    expect(body).not.toHaveProperty('planCode');
    expect(body).not.toHaveProperty('billingCurrency');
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
    expect(await screen.findByRole('header', { name: CHOOSE_PLAN_HEADING })).toBeOnTheScreen();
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
    expect(screen.getByRole('header', { name: CHOOSE_PLAN_HEADING })).toBeOnTheScreen();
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
    expect(screen.getByRole('header', { name: CHOOSE_PLAN_HEADING })).toBeOnTheScreen();
    queryClient.clear();
  });
});
