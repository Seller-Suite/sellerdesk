import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated } from 'react-native';

import {
  SKELETON_PULSE_HALF_CYCLE_MS,
  SKELETON_PULSE_MAX_OPACITY,
  SKELETON_PULSE_MIN_OPACITY,
} from './constants';

// Returns an opacity value that pulses while motion is allowed, and stays at full opacity when the user has reduced motion on.
// Until the system setting is read (null), the block stays still, so reduced-motion users never see a pulse start.
export function useSkeletonPulse(): Animated.Value {
  const [opacity] = useState(() => new Animated.Value(SKELETON_PULSE_MAX_OPACITY));
  const [isReduceMotionEnabled, setIsReduceMotionEnabled] = useState<boolean | null>(null);

  // Reads the system reduce-motion setting once and follows later changes.
  useEffect(() => {
    let isActive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (isActive) setIsReduceMotionEnabled(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setIsReduceMotionEnabled
    );

    return () => {
      isActive = false;
      subscription.remove();
    };
  }, []);

  // Runs the pulse loop once motion is known to be allowed, or holds the block at full opacity when it is reduced.
  useEffect(() => {
    if (isReduceMotionEnabled === null) return undefined;

    if (isReduceMotionEnabled) {
      opacity.setValue(SKELETON_PULSE_MAX_OPACITY);
      return undefined;
    }

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: SKELETON_PULSE_MIN_OPACITY,
          duration: SKELETON_PULSE_HALF_CYCLE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: SKELETON_PULSE_MAX_OPACITY,
          duration: SKELETON_PULSE_HALF_CYCLE_MS,
          useNativeDriver: true,
        }),
      ])
    );
    pulse.start();

    return () => pulse.stop();
  }, [isReduceMotionEnabled, opacity]);

  return opacity;
}
