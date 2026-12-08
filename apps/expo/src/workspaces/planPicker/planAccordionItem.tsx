import { type BillingCurrency, getPlanPrice, type PlanDefinition } from '@repo/contracts';
import { Box, Icon, Pressable, Text } from '@repo/ui';
import { useRef } from 'react';
import type { View } from 'react-native';

import { PLAN_FEATURE_ROWS, PLAN_PRICE_COPY, PLAN_SELECTED_LABEL } from './constants';
import { formatPlanAmount, formatPlanPrice, getPlanLimitPhrase } from './utils';

type PlanAccordionItemProps = {
  plan: PlanDefinition;
  billingCurrency: BillingCurrency;
  isSelected: boolean;
  isExpanded: boolean;
  onPress: (plan: PlanDefinition, trigger: View | null) => void;
};

/** Shows one plan as a collapsible card for narrow screens: the summary row is always visible, and the included limits show when it is open. */
export function PlanAccordionItem({
  plan,
  billingCurrency,
  isSelected,
  isExpanded,
  onPress,
}: PlanAccordionItemProps) {
  const priceMinor = getPlanPrice(plan, billingCurrency);
  const summaryRef = useRef<View>(null);

  return (
    <Box
      className="gap-4 rounded-lg border border-border bg-card p-4"
      testID={`plan-card-${plan.code}`}
    >
      <Pressable
        accessibilityLabel={`${plan.name}, ${formatPlanPrice(priceMinor, billingCurrency)}`}
        accessibilityRole="radio"
        accessibilityState={{ checked: isSelected, expanded: isExpanded }}
        className="min-h-16 flex-row items-center gap-4"
        dimWhenDisabled={false}
        onPress={() => onPress(plan, summaryRef.current)}
        ref={summaryRef}
      >
        <Box className="min-w-0 flex-1 gap-2">
          <Box className="flex-row items-center justify-between gap-2">
            <Text variant="title">{plan.name}</Text>
            {isSelected ? (
              <Box className="flex-row items-center gap-1 rounded-full bg-primary py-0.5 pl-1 pr-2">
                <Icon color="primaryForeground" icon="check" size={16} />
                <Text className="text-primary-foreground" variant="caption">
                  {PLAN_SELECTED_LABEL}
                </Text>
              </Box>
            ) : null}
            {plan.proposedPrice ? (
              <Box className="rounded-md bg-accent px-2 py-1">
                <Text className="text-primary" variant="caption">
                  {PLAN_PRICE_COPY.proposed}
                </Text>
              </Box>
            ) : null}
          </Box>
          <Box className="flex-row items-baseline gap-1">
            <Text variant="heading">{formatPlanAmount(priceMinor, billingCurrency)}</Text>
            {priceMinor === 0 ? null : (
              <Text className="text-muted-foreground" variant="bodyCompact">
                {PLAN_PRICE_COPY.perMonth}
              </Text>
            )}
          </Box>
        </Box>
        <Icon
          color={isExpanded ? 'primary' : 'foreground'}
          icon={isExpanded ? 'chevronUp' : 'chevronDown'}
        />
      </Pressable>
      {isExpanded ? (
        <Box className="gap-2 border-t border-border pt-2">
          {PLAN_FEATURE_ROWS.map((row) => (
            <Box className="flex-row items-center gap-2" key={row.key}>
              <Icon color="primary" icon="check" size={16} />
              <Text className="min-w-0 flex-1">{getPlanLimitPhrase(plan.limits, row.key)}</Text>
            </Box>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}
