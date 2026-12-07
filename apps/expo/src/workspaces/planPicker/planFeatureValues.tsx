import type { PlanDefinition } from '@repo/contracts';
import { Box, Text } from '@repo/ui';

import { PLAN_FEATURE_ROWS } from './constants';
import { getPlanLimitPhrase } from './utils';

/** Lists a plan's value for each comparison row in fixed-height slots, so the rows line up with the guide beside the plans. The first row is highlighted and later rows are divided. */
export function PlanFeatureValues({ plan }: { plan: PlanDefinition }) {
  return (
    <Box>
      {PLAN_FEATURE_ROWS.map((row, index) => {
        const phrase = getPlanLimitPhrase(plan.limits, row.key);
        const isLast = index === PLAN_FEATURE_ROWS.length - 1;
        const slotHeight = isLast ? 'h-26' : 'h-16';
        if (index === 0) {
          return (
            <Box className={`${slotHeight} justify-center`} key={row.key}>
              <Box className="rounded-sm bg-accent p-2">
                <Text className="text-primary" variant="title">
                  {phrase}
                </Text>
              </Box>
            </Box>
          );
        }
        return (
          <Box
            className={`${slotHeight} justify-center ${isLast ? '' : 'border-b border-border'}`}
            key={row.key}
          >
            <Text>{phrase}</Text>
          </Box>
        );
      })}
    </Box>
  );
}
