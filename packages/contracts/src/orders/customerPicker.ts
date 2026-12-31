import { z } from 'zod';

import { countCodePoints } from '../customerDirectory';
import {
  CUSTOMER_PICKER_LIMIT,
  CUSTOMER_PICKER_QUERY_MAX,
  CUSTOMER_PICKER_QUERY_MIN,
} from './constants';

/** Reports whether every UTF-16 surrogate is half of a valid pair, since the database cannot store a lone one. */
function hasNoLoneSurrogates(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** A well-formed string of min..max Unicode code points, matching the database's char_length (an emoji counts once). */
function boundedCodePoints(min: number, max: number) {
  return z
    .string()
    .refine(hasNoLoneSurrogates, { message: 'Invalid Unicode text.' })
    .refine((value) => countCodePoints(value) >= min && countCodePoints(value) <= max);
}

/** A private, explicit search rather than exposing or downloading the whole customer directory. */
export const customerPickerBodySchema = z.strictObject({
  search: z
    .string()
    .refine(hasNoLoneSurrogates, { message: 'Invalid Unicode text.' })
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), {
      message: 'Control characters are not allowed.',
    })
    .trim()
    .refine(
      (value) =>
        countCodePoints(value) >= CUSTOMER_PICKER_QUERY_MIN &&
        countCodePoints(value) <= CUSTOMER_PICKER_QUERY_MAX,
      { message: 'Search must be 3 to 120 characters.' }
    ),
});

/** Only the details needed to identify a customer; the shipping address and telephone are entered separately. */
export const customerPickerItemSchema = z.strictObject({
  customerId: z.uuid(),
  displayName: boundedCodePoints(1, CUSTOMER_PICKER_QUERY_MAX),
  phoneLast4: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullable(),
});

export const customerPickerResponseSchema = z.strictObject({
  items: z.array(customerPickerItemSchema).max(CUSTOMER_PICKER_LIMIT),
  /** A bounded first page: refine the search rather than enumerating the directory. */
  hasMore: z.boolean(),
});

export type CustomerPickerBody = z.infer<typeof customerPickerBodySchema>;
export type CustomerPickerResponse = z.infer<typeof customerPickerResponseSchema>;
