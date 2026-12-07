import {
  type BillingCurrency,
  DEFAULT_PLAN_CODE,
  getPlanPrice,
  type PlanDefinition,
} from '@repo/contracts';
import { Box, Text } from '@repo/ui';

import { PLAN_PRICE_COPY, PLAN_STATUS_LABELS } from './constants';
import { formatPlanPrice, getEnforcedLimitPhrases } from './utils';

type PlanCardProps = {
  plan: PlanDefinition;
  billingCurrency: BillingCurrency;
};

/** Shows one plan as read-only information: its status, price in the billing currency and enforced limits. Nothing on the card can be pressed. */
export function PlanCard({ plan, billingCurrency }: PlanCardProps) {
  const isYourPlan = plan.code === DEFAULT_PLAN_CODE;
  const statusLabel = isYourPlan ? PLAN_STATUS_LABELS.yourPlan : PLAN_STATUS_LABELS.comingSoon;
  const limitPhrases = getEnforcedLimitPhrases(plan.limits);

  return (
    <Box
      className={`flex-1 gap-4 rounded-md border bg-card p-4 lg:p-6 ${isYourPlan ? 'border-primary' : 'border-border'}`}
      testID={`plan-card-${plan.code}`}
    >
      <Box className="flex-row items-center justify-between gap-3">
        <Text variant="heading">{plan.name}</Text>
        <Text
          variant="caption"
          className={`rounded-sm px-2 py-1 ${isYourPlan ? 'bg-accent text-foreground' : 'bg-muted text-muted-foreground'}`}
        >
          {statusLabel}
        </Text>
      </Box>
      <Box className="gap-1">
        <Text variant="heading">
          {formatPlanPrice(getPlanPrice(plan, billingCurrency), billingCurrency)}
        </Text>
        {plan.proposedPrice ? (
          <Text variant="caption" className="text-muted-foreground">
            {PLAN_PRICE_COPY.proposed}
          </Text>
        ) : null}
      </Box>
      <Box className="gap-1">
        {limitPhrases.map((phrase) => (
          <Text key={phrase}>{phrase}</Text>
        ))}
      </Box>
    </Box>
  );
}
