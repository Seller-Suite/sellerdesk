import { type BillingCurrency, getPlanPrice, type PlanDefinition } from '@repo/contracts';
import { Box, Icon, Pressable, Text } from '@repo/ui';
import { useRef } from 'react';
import type { View } from 'react-native';

import { PLAN_PRICE_COPY } from './constants';
import { PlanFeatureValues } from './planFeatureValues';
import { formatPlanAmount, formatPlanPrice } from './utils';

type PlanCardProps = {
  plan: PlanDefinition;
  billingCurrency: BillingCurrency;
  isSelected: boolean;
  onSelect: (plan: PlanDefinition, trigger: View | null) => void;
};

/** Shows one plan as a pressable column for wide screens: name, a check when selected or a Proposed badge, price and the comparison values. */
export function PlanCard({ plan, billingCurrency, isSelected, onSelect }: PlanCardProps) {
  const priceMinor = getPlanPrice(plan, billingCurrency);
  const cardRef = useRef<View>(null);

  return (
    <Pressable
      accessibilityLabel={`${plan.name}, ${formatPlanPrice(priceMinor, billingCurrency)}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: isSelected }}
      className={`min-w-0 flex-1 rounded-md bg-card ${isSelected ? 'border-2 border-primary p-[23px] web:p-[15px]' : 'border border-border p-6 web:p-4'}`}
      dimWhenDisabled={false}
      onPress={() => onSelect(plan, cardRef.current)}
      ref={cardRef}
      testID={`plan-card-${plan.code}`}
    >
      <Box className="h-47.5 gap-6">
        <Box className="flex-row items-center justify-between gap-2">
          <Text variant="heading">{plan.name}</Text>
          {isSelected ? (
            <Box className="size-7 items-center justify-center rounded-full bg-primary">
              <Icon color="primaryForeground" icon="check" size={16} />
            </Box>
          ) : null}
          {!isSelected && plan.proposedPrice ? (
            <Box className="rounded-md bg-accent px-2 py-1">
              <Text className="text-primary" variant="label">
                {PLAN_PRICE_COPY.proposed}
              </Text>
            </Box>
          ) : null}
        </Box>
        <Text variant="display">
          {formatPlanAmount(priceMinor, billingCurrency)}
          {priceMinor === 0 ? null : <Text variant="title">{PLAN_PRICE_COPY.perMonth}</Text>}
        </Text>
      </Box>
      <PlanFeatureValues plan={plan} />
    </Pressable>
  );
}
