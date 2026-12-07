import {
  BILLING_CURRENCIES,
  type BillingCurrency,
  DEFAULT_PLAN_CODE,
  getBillingCurrency,
  getPlanPrice,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  PlanCode,
  type PlanDefinition,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { render, screen, within } from '@testing-library/react-native';

import { PlanPicker } from '@/workspaces/planPicker/planPicker';
import { formatPlanPrice } from '@/workspaces/planPicker/utils';

// The symbol a non-free price must start with in each currency, so a card cannot quietly show the other currency.
const PRICE_SYMBOL_PATTERN: Record<BillingCurrency, RegExp> = { INR: /^₹/, USD: /^\$/ };
// The billed-in line written out here, so the test does not reuse the copy it is checking.
const BILLED_IN_TEXT: Record<BillingCurrency, string> = {
  INR: 'Billed in INR',
  USD: 'Billed in USD',
};
// Country and currency pairs a seller can enter, with the billing currency each must produce on the plan step.
const DRAFT_BILLING_CASES = [
  { country: 'IN', currency: 'INR', expected: 'INR' },
  { country: 'US', currency: 'USD', expected: 'USD' },
  { country: 'GB', currency: 'EUR', expected: 'USD' },
  { country: 'IN', currency: 'USD', expected: 'INR' },
  { country: 'US', currency: 'INR', expected: 'INR' },
] as const;

/** Renders the picker in the given billing currency, under the theme provider that its shared UI reads. */
async function renderPicker(billingCurrency: BillingCurrency) {
  const storage = { read: async () => null, write: async () => undefined };
  await render(
    <ThemeModeProvider storage={storage}>
      <PlanPicker billingCurrency={billingCurrency} />
    </ThemeModeProvider>
  );
}

/** The workspace phrase a plan card should show, written out here so the test does not reuse the code under test. */
function workspacePhraseFor(plan: PlanDefinition) {
  const workspaces = plan.limits['workspaces.max'];
  if (workspaces === null) return 'Unlimited workspaces';
  return workspaces === 1 ? '1 workspace' : `${workspaces} workspaces`;
}

describe('PlanPicker', () => {
  it('lists every catalogue plan in display order', async () => {
    await renderPicker('INR');

    expect(screen.getAllByTestId(/^plan-card-/).map((card) => card.props.testID)).toEqual(
      PLAN_CODES_IN_ORDER.map((code) => `plan-card-${code}`)
    );
  });

  it('marks the default plan as your plan and every other plan as coming soon, with nothing selectable', async () => {
    await renderPicker('INR');

    for (const code of PLAN_CODES_IN_ORDER) {
      const card = screen.getByTestId(`plan-card-${code}`);
      const isDefault = code === DEFAULT_PLAN_CODE;
      expect(within(card).getByText(isDefault ? 'Your plan' : 'Coming soon')).toBeOnTheScreen();
      expect(within(card).queryByText(isDefault ? 'Coming soon' : 'Your plan')).toBeNull();
    }
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(BILLING_CURRENCIES)(
    'names %s above the plans as the billing currency',
    async (currency) => {
      await renderPicker(currency);

      expect(screen.getByText(BILLED_IN_TEXT[currency])).toBeOnTheScreen();
    }
  );

  it.each(BILLING_CURRENCIES)(
    'shows each plan name and price in %s, with the proposed note only where it applies',
    async (currency) => {
      await renderPicker(currency);

      for (const code of PLAN_CODES_IN_ORDER) {
        const plan = PLAN_CATALOGUE[code];
        const price = getPlanPrice(plan, currency);
        const card = screen.getByTestId(`plan-card-${code}`);
        expect(within(card).getByText(plan.name)).toBeOnTheScreen();
        expect(within(card).getByText(formatPlanPrice(price, currency))).toBeOnTheScreen();
        if (price === 0) {
          expect(within(card).getByText('Free')).toBeOnTheScreen();
        } else {
          expect(within(card).getByText(PRICE_SYMBOL_PATTERN[currency])).toBeOnTheScreen();
        }
        if (plan.proposedPrice) {
          expect(within(card).getByText('Proposed price')).toBeOnTheScreen();
        } else {
          expect(within(card).queryByText('Proposed price')).toBeNull();
        }
      }
    }
  );

  it.each(DRAFT_BILLING_CASES)(
    'bills in $expected for country $country with currency $currency',
    async ({ country, currency, expected }) => {
      await renderPicker(getBillingCurrency({ country, currency }));

      expect(screen.getByText(BILLED_IN_TEXT[expected])).toBeOnTheScreen();
      const growthCard = screen.getByTestId(`plan-card-${PlanCode.GROWTH}`);
      expect(within(growthCard).getByText(PRICE_SYMBOL_PATTERN[expected])).toBeOnTheScreen();
    }
  );

  it.each([
    ['INR', /\$/],
    ['USD', /₹/],
  ] as const)(
    'shows no price in the other currency when billing in %s',
    async (currency, otherSymbol) => {
      await renderPicker(currency);

      expect(screen.queryByText(otherSymbol)).toBeNull();
    }
  );

  it('describes only the enforced workspace limit, and no members, products or orders limit', async () => {
    await renderPicker('INR');

    for (const code of PLAN_CODES_IN_ORDER) {
      const card = screen.getByTestId(`plan-card-${code}`);
      expect(within(card).getByText(workspacePhraseFor(PLAN_CATALOGUE[code]))).toBeOnTheScreen();
    }
    expect(screen.queryByText(/member|product|order/i)).toBeNull();
  });

  it('shows no trial copy', async () => {
    await renderPicker('USD');

    expect(screen.queryByText(/trial|free for|, then/i)).toBeNull();
  });
});
