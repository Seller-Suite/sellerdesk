import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native';

import {
  STEP_ENTER_DISTANCE,
  STEP_ENTER_DURATION_MS,
  STEP_EXIT_DISTANCE,
  STEP_EXIT_DURATION_MS,
  STEP_SPRING_CONFIG,
  STEP_USE_NATIVE_DRIVER_PLATFORM_EXCLUSION,
} from './constants';

export type FormStepTransitionProps<Step extends string> = {
  /** The step that should be showing; the panel animates over to it. */
  step: Step;
  /** Every step in forward order, so moving later slides in from the right and moving earlier from the left. */
  order: readonly Step[];
  /** Renders the content for a step. */
  children: (step: Step) => ReactNode;
};

const USE_NATIVE_DRIVER = Platform.OS !== STEP_USE_NATIVE_DRIVER_PLATFORM_EXCLUSION;

/** Swaps form content in place: the old step slides and fades out, then the new one fades in with a small bounce. */
export function FormStepTransition<Step extends string>({
  children,
  order,
  step,
}: FormStepTransitionProps<Step>) {
  const [shownStep, setShownStep] = useState(step);
  const [opacity] = useState(() => new Animated.Value(1));
  const [offset] = useState(() => new Animated.Value(0));
  const reduceMotion = useRef(false);
  const exitInFlight = useRef(false);
  const needsRestore = useRef(false);

  // Follows the system reduce-motion setting so people who turn animation off get an instant swap.
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      reduceMotion.current = enabled;
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      reduceMotion.current = enabled;
    });
    return () => subscription.remove();
  }, []);

  // Runs the exit, content swap and entrance whenever the requested step differs from the visible one.
  useEffect(() => {
    if (step === shownStep) {
      // Only an interrupted exit leaves the panel half faded; a completed swap is already animating in.
      if (!needsRestore.current) return;
      needsRestore.current = false;
      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 100, useNativeDriver: USE_NATIVE_DRIVER }),
        Animated.timing(offset, { toValue: 0, duration: 100, useNativeDriver: USE_NATIVE_DRIVER }),
      ]).start();
      return;
    }
    if (reduceMotion.current) {
      setShownStep(step);
      return;
    }

    const direction = order.indexOf(step) > order.indexOf(shownStep) ? 1 : -1;
    const exit = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 0,
        duration: STEP_EXIT_DURATION_MS,
        easing: Easing.in(Easing.quad),
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
      Animated.timing(offset, {
        toValue: -direction * STEP_EXIT_DISTANCE,
        duration: STEP_EXIT_DURATION_MS,
        easing: Easing.in(Easing.quad),
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
    ]);
    exitInFlight.current = true;
    exit.start(({ finished }) => {
      exitInFlight.current = false;
      if (!finished) return;
      setShownStep(step);
      offset.setValue(direction * STEP_ENTER_DISTANCE);
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 1,
          duration: STEP_ENTER_DURATION_MS,
          easing: Easing.out(Easing.quad),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.spring(offset, {
          toValue: 0,
          ...STEP_SPRING_CONFIG,
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
      ]).start();
    });
    return () => {
      if (exitInFlight.current) needsRestore.current = true;
      exit.stop();
    };
  }, [offset, opacity, order, shownStep, step]);

  return (
    <Animated.View style={{ opacity, transform: [{ translateX: offset }] }}>
      {children(shownStep)}
    </Animated.View>
  );
}
