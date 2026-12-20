import { Box, Icon, Text } from '@repo/ui';

import { PLAN_FEATURE_ROWS } from './constants';

/** Names and explains each comparison row beside the plan columns; the top padding matches the plan header so rows line up. */
export function PlanFeatureGuide() {
  return (
    <Box className="w-64 pb-6 pt-[214px] web:pt-51.5 web:pb-4" testID="plan-feature-guide">
      {PLAN_FEATURE_ROWS.map((row, index) => (
        <Box
          className={`flex-row items-center gap-4 ${index === PLAN_FEATURE_ROWS.length - 1 ? 'h-26' : 'h-16'}`}
          key={row.key}
        >
          <Box className="size-10 items-center justify-center rounded-md bg-accent">
            <Icon color="primary" icon={row.icon} size={24} />
          </Box>
          <Box className="min-w-0 flex-1 gap-1">
            <Text variant="label">{row.title}</Text>
            <Text className="text-muted-foreground" variant="caption">
              {row.description}
            </Text>
          </Box>
        </Box>
      ))}
    </Box>
  );
}
