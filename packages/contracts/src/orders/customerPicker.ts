import { z } from 'zod';

import {
  CUSTOMER_PICKER_LIMIT,
  CUSTOMER_PICKER_QUERY_MAX,
  CUSTOMER_PICKER_QUERY_MIN,
} from './constants';

/** A private, explicit search rather than exposing or downloading the whole customer directory. */
export const customerPickerBodySchema = z.strictObject({
  search: z
    .string()
    .max(CUSTOMER_PICKER_QUERY_MAX)
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), {
      message: 'Control characters are not allowed.',
    })
    .trim()
    .min(CUSTOMER_PICKER_QUERY_MIN),
});

/** Only the details needed to identify a customer; the shipping address and telephone are entered separately. */
export const customerPickerItemSchema = z.strictObject({
  customerId: z.uuid(),
  displayName: z.string().min(1).max(CUSTOMER_PICKER_QUERY_MAX),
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
