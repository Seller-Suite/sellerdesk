export const space = {
  none: 0,
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

// Converts a Tailwind-style spacing step (1 step = 4px) into pixels.
export function spacing(factor: number): number {
  return factor * space.xs;
}
