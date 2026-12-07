import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

// Tracks the system reduce-motion setting; undefined until the first answer arrives, so callers can wait before animating.
export function useReducedMotion(): boolean | undefined {
  const [reduceMotion, setReduceMotion] = useState<boolean>();

  useEffect(() => {
    let isActive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (isActive) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      isActive = false;
      subscription.remove();
    };
  }, []);

  return reduceMotion;
}
