import { useEffect, useState, type PropsWithChildren } from 'react';
import { Animated, Easing, Platform } from 'react-native';

import { useReducedMotion } from '../../hooks/useReducedMotion';

import { REVEAL_DISTANCE, REVEAL_DURATION_MS } from './constants';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';

type EntranceRevealProps = PropsWithChildren<{
  /** Wait this long before starting, to stagger neighbouring blocks. */
  delayMs?: number;
  testID?: string;
}>;

/** Fades and lifts its children into place once on mount; skipped entirely when the system asks for reduced motion. */
export function EntranceReveal({ children, delayMs = 0, testID }: EntranceRevealProps) {
  const reduceMotion = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(0));

  // Starts the reveal after the reduce-motion answer arrives; reduced motion jumps straight to the final state.
  useEffect(() => {
    if (reduceMotion === undefined) return;
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    const reveal = Animated.timing(progress, {
      toValue: 1,
      delay: delayMs,
      duration: REVEAL_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    });
    reveal.start();
    return () => reveal.stop();
  }, [delayMs, progress, reduceMotion]);

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [REVEAL_DISTANCE, 0],
  });

  return (
    <Animated.View style={{ opacity: progress, transform: [{ translateY }] }} testID={testID}>
      {children}
    </Animated.View>
  );
}
