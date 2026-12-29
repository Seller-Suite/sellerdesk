/** Formats the server's price in the currency's minor-unit precision. */
export function formatCatalogPrice(currency: string, minor: number): string {
  const formatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(minor / 10 ** digits);
}
