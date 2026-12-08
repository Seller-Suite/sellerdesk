import { Box, type BoxProps } from '../box';
import { joinClassNames } from '../utils';

import { SKELETON_ROW_DEFAULT_LABEL } from './constants';
import { Skeleton } from './skeleton';

export type SkeletonRowProps = Omit<BoxProps, 'children'> & {
  accessibilityLabel?: string;
};

// Renders a placeholder for one list row (an avatar and two text lines) as a single busy progress element with a loading label.
export function SkeletonRow({
  accessibilityLabel = SKELETON_ROW_DEFAULT_LABEL,
  className,
  ...props
}: SkeletonRowProps) {
  return (
    <Box
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessible
      className={joinClassNames('flex-row items-center gap-3 p-3', className)}
      {...props}
    >
      <Skeleton height="block" radius="full" width="block" />
      <Box className="flex-1 gap-2">
        <Skeleton height="body" width="half" />
        <Skeleton height="caption" width="threeQuarters" />
      </Box>
    </Box>
  );
}
