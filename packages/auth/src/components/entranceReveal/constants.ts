/** Fade-up played once when the sign-in page first appears; short and eased so it reads as polish, not motion. */
export const REVEAL_DURATION_MS = 360;
export const REVEAL_DISTANCE = 12;

/** Delays that stagger the illustration, its card and the form so the page settles left to right. */
export const REVEAL_DELAYS_MS = { illustration: 0, illustrationCard: 110, form: 70 } as const;

/** Press feedback for the main auth action: a slight, quick shrink. */
export const PRESS_SCALE = 0.98;
export const PRESS_DURATION_MS = 90;

/** Hover fill on the main auth action: a left-to-right sweep in, a quicker retreat out. */
export const HOVER_FILL_IN_MS = 380;
export const HOVER_FILL_OUT_MS = 240;
/** Strength of the darkening sweep in the light theme, where the button is already the primary colour. */
export const LIGHT_FILL_OPACITY = 0.22;
