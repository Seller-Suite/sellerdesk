/** Displays integer minor units as the currency returned by the server. */
export function formatOrderMoney(currency: string, minor: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100);
}

/** Formats server enum labels without changing their semantics. */
export function formatOrderStatus(value: string): string {
  const label = value.replace(/_/g, ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}
