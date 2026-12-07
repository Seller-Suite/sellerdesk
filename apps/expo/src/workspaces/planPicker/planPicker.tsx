import { type BillingCurrency, PLAN_CATALOGUE, PLAN_CODES_IN_ORDER } from '@repo/contracts';
import { Box, Text } from '@repo/ui';

import { PLAN_BILLED_IN_COPY } from './constants';
import { PlanCard } from './planCard';

type PlanPickerProps = {
  billingCurrency: BillingCurrency;
};

/** Lists every catalogue plan in display order as read-only cards priced in the billing currency, with that currency named above them. */
export function PlanPicker({ billingCurrency }: PlanPickerProps) {
  return (
    <Box className="gap-3" testID="plan-picker">
      <Text variant="caption" className="text-muted-foreground">
        {PLAN_BILLED_IN_COPY[billingCurrency]}
      </Text>
      <Box className="gap-3 lg:flex-row lg:gap-4">
        {PLAN_CODES_IN_ORDER.map((code) => (
          <PlanCard key={code} plan={PLAN_CATALOGUE[code]} billingCurrency={billingCurrency} />
        ))}
      </Box>
    </Box>
  );
}
