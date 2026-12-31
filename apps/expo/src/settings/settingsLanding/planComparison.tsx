import { Banner, Box, Card, Text } from '@repo/ui';
import { View } from 'react-native';

import { SETTINGS_LANDING_STRINGS as STRINGS } from './constants';
import { buildPlanComparison } from './utils';

/**
 * A read-only comparison of the catalogue plans. It has no selection, no button and no link: it cannot start a change or a
 * payment, it sends nothing, and it does not say which plan this business is on.
 */
export function PlanComparison() {
  const plans = buildPlanComparison();
  return (
    <View className="gap-3" testID="plan-comparison">
      <Text accessibilityRole="header" variant="title">
        {STRINGS.planSectionTitle}
      </Text>
      <Banner icon="info" tone="info">
        {STRINGS.planInfoOnly}
      </Banner>
      <Text className="text-muted-foreground" variant="caption">
        {STRINGS.planPricesNotice}
      </Text>
      <Box className="gap-3 lg:flex-row lg:items-stretch">
        {plans.map((plan) => (
          <Card className="gap-3 lg:flex-1" key={plan.code} testID={`plan-${plan.code}`}>
            <Text accessibilityRole="header" variant="label">
              {plan.name}
            </Text>
            <Box className="gap-1">
              {plan.prices.map((price) => (
                <Box className="flex-row flex-wrap items-center gap-2" key={price.currency}>
                  <Text variant="body">{`${price.currency}: ${price.text}`}</Text>
                  {price.isProposed ? (
                    <Text className="text-muted-foreground" variant="caption">
                      {STRINGS.proposedBadge}
                    </Text>
                  ) : null}
                </Box>
              ))}
            </Box>
            {plan.limits.map((limit) => (
              <Box className="gap-1" key={limit.key}>
                <Text className="text-muted-foreground" variant="caption">
                  {`${STRINGS.planLimitsHeading}: ${limit.title}`}
                </Text>
                <Text variant="body">{limit.text}</Text>
              </Box>
            ))}
          </Card>
        ))}
      </Box>
    </View>
  );
}
