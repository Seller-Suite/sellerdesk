import { Box, Skeleton } from '@repo/ui';

import { shellStrings } from './strings';

// Neutral placeholder laid over the content until the layout and the selected business are known; the content stays mounted underneath.
export function ShellCover() {
  return (
    <Box
      accessibilityLabel={shellStrings.loading}
      accessibilityRole="progressbar"
      accessible
      className="absolute inset-0 gap-3 bg-background p-6"
      testID="shell-cover"
    >
      <Skeleton height="title" width="half" />
      <Skeleton width="full" />
      <Skeleton width="threeQuarters" />
    </Box>
  );
}
