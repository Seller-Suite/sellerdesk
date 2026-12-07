/** How long the outgoing step takes to slide and fade away. */
export const STEP_EXIT_DURATION_MS = 140;

/** How long the incoming step takes to fade in while it springs into place. */
export const STEP_ENTER_DURATION_MS = 220;

/** Distance in points the outgoing step drifts before it disappears. */
export const STEP_EXIT_DISTANCE = 18;

/** Distance in points the incoming step starts from before springing to rest. */
export const STEP_ENTER_DISTANCE = 28;

/** Spring that gives the incoming step a small, friendly bounce. */
export const STEP_SPRING_CONFIG = { friction: 7, tension: 80 } as const;

/** Native animation is unavailable in the browser, so web animates on the JavaScript thread. */
export const STEP_USE_NATIVE_DRIVER_PLATFORM_EXCLUSION = 'web';
