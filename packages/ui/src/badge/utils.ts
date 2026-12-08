// Formats a count for display: null for zero or invalid counts, max+ above max, otherwise the whole number.
export function formatBadgeCount(count: number, max: number): string | null {
  if (!Number.isFinite(count) || count < 1) return null;
  return count > max ? `${max}+` : String(Math.floor(count));
}
