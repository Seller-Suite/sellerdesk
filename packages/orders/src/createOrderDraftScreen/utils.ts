import { parseRupeeAmount } from '../utils';

// Require a deliberate INR amount, including zero, without guessing at separators or rounding.
export function readShippingMinor(text: string): number | null {
  const amount = text.trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) return null;
  if (/^0+(\.0{1,2})?$/.test(amount)) return 0;
  const parsed = parseRupeeAmount(amount);
  return parsed.ok ? parsed.minor : null;
}
