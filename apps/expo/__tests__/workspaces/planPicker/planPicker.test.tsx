import {
  BILLING_CURRENCIES,
  type BillingCurrency,
  DEFAULT_PLAN_CODE,
  getPlanPrice,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  PlanCode,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { PlanPicker } from '@/workspaces/planPicker/planPicker';
import { formatPlanAmount } from '@/workspaces/planPicker/utils';

const WIDE_WIDTH = 1280;
const NARROW_WIDTH = 390;
// The symbol a non-free price must start with in each currency, so a card cannot quietly show the other currency.
const PRICE_SYMBOL_PATTERN: Record<BillingCurrency, RegExp> = { INR: /^₹/, USD: /^\$/ };

/** Sets the window width the picker reads to choose between the table and the accordion. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Renders the picker in the given billing currency, under the theme provider that its shared UI reads. */
async function renderPicker(billingCurrency: BillingCurrency, width = WIDE_WIDTH) {
  setWindowWidth(width);
  const storage = { read: async () => null, write: async () => undefined };
  await render(
    <ThemeModeProvider storage={storage}>
      <PlanPicker billingCurrency={billingCurrency} />
    </ThemeModeProvider>
  );
}

describe('PlanPicker on a wide screen', () => {
  it('lists every catalogue plan in display order beside the feature guide', async () => {
    await renderPicker('INR');

    expect(screen.getAllByTestId(/^plan-card-/).map((card) => card.props.testID)).toEqual(
      PLAN_CODES_IN_ORDER.map((code) => `plan-card-${code}`)
    );
    expect(screen.getByTestId('plan-feature-guide')).toBeOnTheScreen();
    for (const title of ['Product catalog', 'Workspaces', 'Team members', 'Order limit']) {
      expect(screen.getByText(title)).toBeOnTheScreen();
    }
  });

  it('checks only the default plan, and shows no "Your plan", "Coming soon", trial or billed-in copy', async () => {
    await renderPicker('INR');

    for (const code of PLAN_CODES_IN_ORDER) {
      const card = screen.getByTestId(`plan-card-${code}`);
      if (code === DEFAULT_PLAN_CODE) expect(card).toBeChecked();
      else expect(card).not.toBeChecked();
    }
    expect(screen.queryByText(/your plan|coming soon|trial|, then|billed in/i)).toBeNull();
  });

  it.each(BILLING_CURRENCIES)(
    'shows each plan name and price in %s, with the Proposed badge only where it applies',
    async (currency) => {
      await renderPicker(currency);

      for (const code of PLAN_CODES_IN_ORDER) {
        const plan = PLAN_CATALOGUE[code];
        const price = getPlanPrice(plan, currency);
        const card = screen.getByTestId(`plan-card-${code}`);
        expect(within(card).getByText(plan.name)).toBeOnTheScreen();
        expect(
          within(card).getByText(formatPlanAmount(price, currency), { exact: false })
        ).toBeOnTheScreen();
        if (price === 0) {
          expect(within(card).getByText('Free')).toBeOnTheScreen();
        } else {
          expect(
            within(card).getByText(PRICE_SYMBOL_PATTERN[currency], { exact: false })
          ).toBeOnTheScreen();
          expect(within(card).getByText('/month')).toBeOnTheScreen();
        }
        if (plan.proposedPrice) {
          expect(within(card).getByText('Proposed')).toBeOnTheScreen();
        } else {
          expect(within(card).queryByText('Proposed')).toBeNull();
        }
      }
    }
  );

  it.each([
    ['INR', /\$/],
    ['USD', /₹/],
  ] as const)(
    'shows no price in the other currency when billing in %s',
    async (currency, otherSymbol) => {
      await renderPicker(currency);

      expect(screen.queryByText(otherSymbol, { exact: false })).toBeNull();
    }
  );

  it('shows every comparison limit for every plan', async () => {
    await renderPicker('INR');

    const basic = screen.getByTestId(`plan-card-${PlanCode.BASIC}`);
    for (const phrase of ['20 active products', '1 workspace', '1 member', '50 orders/month']) {
      expect(within(basic).getByText(phrase)).toBeOnTheScreen();
    }
    const pro = screen.getByTestId(`plan-card-${PlanCode.PRO}`);
    for (const phrase of [
      'Unlimited products',
      '5 workspaces',
      'Unlimited members',
      'Unlimited orders',
    ]) {
      expect(within(pro).getByText(phrase)).toBeOnTheScreen();
    }
  });

  it.each([PlanCode.GROWTH, PlanCode.PRO])(
    'opens a coming-soon dialog naming %s when it is pressed, and keeps the default plan selected',
    async (code) => {
      await renderPicker('INR');

      await fireEvent.press(screen.getByTestId(`plan-card-${code}`));

      const dialog = screen.getByTestId('plan-coming-soon-dialog');
      expect(within(dialog).getByText('Coming soon')).toBeOnTheScreen();
      expect(within(dialog).getByText(new RegExp(PLAN_CATALOGUE[code].name))).toBeOnTheScreen();
      expect(screen.getByTestId(`plan-card-${DEFAULT_PLAN_CODE}`)).toBeChecked();
      expect(screen.getByTestId(`plan-card-${code}`)).not.toBeChecked();

      await fireEvent.press(within(dialog).getByRole('button', { name: 'Got it' }));
      expect(screen.queryByTestId('plan-coming-soon-dialog')).toBeNull();
    }
  );

  it('names each plan control with its price, so the price is not hidden from assistive technology', async () => {
    await renderPicker('INR');

    expect(screen.getByRole('radio', { name: 'Basic, Free' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Growth, ₹999/month' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Pro, ₹2,499/month' })).toBeOnTheScreen();
  });

  it('gives the coming-soon dialog the plan-independent accessible name "Coming soon"', async () => {
    await renderPicker('INR');

    await fireEvent.press(screen.getByTestId(`plan-card-${PlanCode.GROWTH}`));

    expect(screen.getByTestId('plan-coming-soon-dialog')).toHaveProp(
      'accessibilityLabel',
      'Coming soon'
    );
  });

  it('opens no dialog when the default plan is pressed', async () => {
    await renderPicker('INR');

    await fireEvent.press(screen.getByTestId(`plan-card-${DEFAULT_PLAN_CODE}`));

    expect(screen.queryByTestId('plan-coming-soon-dialog')).toBeNull();
  });
});

describe('PlanPicker on a narrow screen', () => {
  it('shows the plans as an accordion with the default plan open and selected', async () => {
    await renderPicker('INR', NARROW_WIDTH);

    expect(screen.queryByTestId('plan-feature-guide')).toBeNull();
    const basic = screen.getByTestId(`plan-card-${PlanCode.BASIC}`);
    expect(within(basic).getByText('Selected')).toBeOnTheScreen();
    expect(within(basic).getByText('20 active products')).toBeOnTheScreen();
    const growth = screen.getByTestId(`plan-card-${PlanCode.GROWTH}`);
    expect(within(growth).queryByText('Selected')).toBeNull();
    expect(within(growth).queryByText('2 workspaces')).toBeNull();
  });

  it('collapses and reopens the default plan details when it is pressed, without a dialog', async () => {
    await renderPicker('INR', NARROW_WIDTH);
    const basic = screen.getByTestId(`plan-card-${PlanCode.BASIC}`);

    await fireEvent.press(within(basic).getByRole('radio', { name: /^Basic, Free$/ }));
    expect(within(basic).queryByText('20 active products')).toBeNull();
    expect(within(basic).getByText('Selected')).toBeOnTheScreen();

    await fireEvent.press(within(basic).getByRole('radio', { name: /^Basic, Free$/ }));
    expect(within(basic).getByText('20 active products')).toBeOnTheScreen();
    expect(screen.queryByTestId('plan-coming-soon-dialog')).toBeNull();
  });

  it.each([PlanCode.GROWTH, PlanCode.PRO])(
    'opens the coming-soon dialog when %s is pressed',
    async (code) => {
      await renderPicker('USD', NARROW_WIDTH);

      await fireEvent.press(
        within(screen.getByTestId(`plan-card-${code}`)).getByRole('radio', {
          name: new RegExp(`^${PLAN_CATALOGUE[code].name}, `),
        })
      );

      expect(
        within(screen.getByTestId('plan-coming-soon-dialog')).getByText('Coming soon')
      ).toBeOnTheScreen();
      expect(
        within(screen.getByTestId(`plan-card-${DEFAULT_PLAN_CODE}`)).getByText('Selected')
      ).toBeOnTheScreen();
    }
  );
});
