import { Animated } from 'react-native';

import { Box } from '../box';
import { joinClassNames } from '../utils';

import {
  SKELETON_BASE_CLASSES,
  SKELETON_HEIGHT_CLASSES,
  SKELETON_RADIUS_CLASSES,
  SKELETON_WIDTH_CLASSES,
} from './constants';
import type { SkeletonHeight, SkeletonRadius, SkeletonWidth } from './types';
import { useSkeletonPulse } from './useSkeletonPulse';

export type { SkeletonHeight, SkeletonRadius, SkeletonWidth } from './types';

// Animated wrapper around Box, so className still reaches the native view through NativeWind while opacity animates.
const AnimatedBox = Animated.createAnimatedComponent(Box);

export type SkeletonProps = {
  className?: string;
  height?: SkeletonHeight;
  radius?: SkeletonRadius;
  width?: SkeletonWidth;
};

// Renders one pulsing placeholder block for loading content; it is hidden from assistive technology, and SkeletonRow announces the loading state.
export function Skeleton({
  className,
  height = 'body',
  radius = 'sm',
  width = 'full',
}: SkeletonProps) {
  const opacity = useSkeletonPulse();

  return (
    <AnimatedBox
      accessibilityElementsHidden
      className={joinClassNames(
        SKELETON_BASE_CLASSES,
        SKELETON_WIDTH_CLASSES[width],
        SKELETON_HEIGHT_CLASSES[height],
        SKELETON_RADIUS_CLASSES[radius],
        className
      )}
      importantForAccessibility="no-hide-descendants"
      style={{ opacity }}
    />
  );
}
