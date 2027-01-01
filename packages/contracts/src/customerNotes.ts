import { z } from 'zod';

export const CUSTOMER_NOTES_PAGE_SIZE = 20;
export const CUSTOMER_NOTES_CURSOR_MAX = 256;
export const CUSTOMER_NOTES_ROUTE = 'inbox/customers';
export const CUSTOMER_NOTES_SEGMENT = 'notes/actor-bound';

const id = z.uuid();
const cursor = z
  .string()
  .min(1)
  .max(CUSTOMER_NOTES_CURSOR_MAX)
  .regex(/^[A-Za-z0-9_-]+$/u);
const date = z.iso.datetime({ precision: 3 });

export const customerNotesPathSchema = z.strictObject({
  workspaceId: id,
  customerId: id,
});

/** Private read only: the expected actor and opaque cursor never enter the URL. */
export const customerNotesRequestSchema = z.strictObject({
  expectedMemberId: id,
  expectedUserId: id,
  cursor: cursor.optional(),
});

export const customerNoteSchema = z.strictObject({
  id,
  body: z.string().refine((text) => {
    const length = Array.from(text).length;
    return length >= 1 && length <= 4000;
  }),
  createdAt: date,
  updatedAt: date,
});

/** No author identity is returned: the historical author display policy is not settled. */
export const customerNotesPageSchema = z
  .strictObject({
    workspaceId: id,
    customerId: id,
    memberId: id,
    items: z.array(customerNoteSchema).max(CUSTOMER_NOTES_PAGE_SIZE),
    nextCursor: cursor.nullable(),
  })
  .refine(({ items, nextCursor }) => {
    return (
      new Set(items.map((item) => item.id.toLowerCase())).size === items.length &&
      (nextCursor === null || items.length === CUSTOMER_NOTES_PAGE_SIZE)
    );
  });

export type CustomerNote = z.infer<typeof customerNoteSchema>;
export type CustomerNotesRequest = z.infer<typeof customerNotesRequestSchema>;
export type CustomerNotesPage = z.infer<typeof customerNotesPageSchema>;
