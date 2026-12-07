import {
  DEFAULT_PLAN_CODE,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  type PlanDefinition,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { render, screen, within } from '@testing-library/react-native';

import { PlanPicker } from '@/workspaces/planPicker/planPicker';
import { formatPlanPrice } from '@/workspaces/planPicker/utils';

/** Renders the picker under the theme provider that its shared UI reads. */
async function renderPicker() {
  const storage = { read: async () => null, write: async () => undefined };
  await render(
    <ThemeModeProvider storage={storage}>
      <PlanPicker />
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
    await renderPicker();

    expect(screen.getAllByTestId(/^plan-card-/).map((card) => card.props.testID)).toEqual(
      PLAN_CODES_IN_ORDER.map((code) => `plan-card-${code}`)
    );
  });

  it('marks the default plan as your plan and every other plan as coming soon, with nothing selectable', async () => {
    await renderPicker();

    for (const code of PLAN_CODES_IN_ORDER) {
      const card = screen.getByTestId(`plan-card-${code}`);
      const isDefault = code === DEFAULT_PLAN_CODE;
      expect(within(card).getByText(isDefault ? 'Your plan' : 'Coming soon')).toBeOnTheScreen();
      expect(within(card).queryByText(isDefault ? 'Coming soon' : 'Your plan')).toBeNull();
    }
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows each plan name and price from the catalogue, with the proposed note only where it applies', async () => {
    await renderPicker();

    for (const code of PLAN_CODES_IN_ORDER) {
      const plan = PLAN_CATALOGUE[code];
      const card = screen.getByTestId(`plan-card-${code}`);
      expect(within(card).getByText(plan.name)).toBeOnTheScreen();
      expect(within(card).getByText(formatPlanPrice(plan.priceMinor))).toBeOnTheScreen();
      if (plan.proposedPrice) {
        expect(within(card).getByText('Proposed price')).toBeOnTheScreen();
      } else {
        expect(within(card).queryByText('Proposed price')).toBeNull();
      }
    }
  });

  it('describes only the enforced workspace limit, and no members, products or orders limit', async () => {
    await renderPicker();

    for (const code of PLAN_CODES_IN_ORDER) {
      const card = screen.getByTestId(`plan-card-${code}`);
      expect(within(card).getByText(workspacePhraseFor(PLAN_CATALOGUE[code]))).toBeOnTheScreen();
    }
    expect(screen.queryByText(/member|product|order/i)).toBeNull();
  });

  it('shows no trial copy', async () => {
    await renderPicker();

    expect(screen.queryByText(/trial|free for|, then/i)).toBeNull();
  });
});
