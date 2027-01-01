import {
  CUSTOMER_NOTES_PAGE_SIZE,
  customerNoteSchema,
  customerNotesPageSchema,
  customerNotesRequestSchema,
} from '../src/customerNotes';

let nextId = 1;
function randomUUID() {
  return '00000000-0000-4000-8000-' + String(nextId++).padStart(12, '0');
}

const id = randomUUID();
const item = {
  id,
  body: 'TEST-ONLY note',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

it('enforces strict actor-bound request and opaque cursor bounds', () => {
  const input = { expectedMemberId: id, expectedUserId: id };
  expect(customerNotesRequestSchema.parse(input)).toEqual(input);
  expect(customerNotesRequestSchema.safeParse({ ...input, cursor: 'invalid cursor' }).success).toBe(
    false
  );
  expect(customerNotesRequestSchema.safeParse({ ...input, cursor: 'a'.repeat(257) }).success).toBe(
    false
  );
  expect(customerNotesRequestSchema.safeParse({ ...input, body: 'not a write' }).success).toBe(
    false
  );
});

it('keeps bodies exact by code point and refuses author fields, oversized or duplicate pages', () => {
  expect(customerNoteSchema.parse({ ...item, body: '😀'.repeat(4000) }).body.length).toBe(8000);
  expect(customerNoteSchema.safeParse({ ...item, body: '😀'.repeat(4001) }).success).toBe(false);
  expect(customerNoteSchema.safeParse({ ...item, authorMemberId: id }).success).toBe(false);
  const page = { workspaceId: id, memberId: id, customerId: id, items: [item], nextCursor: null };
  expect(customerNotesPageSchema.parse(page)).toEqual(page);
  expect(customerNotesPageSchema.safeParse({ ...page, items: [item, item] }).success).toBe(false);
  expect(
    customerNotesPageSchema.safeParse({
      ...page,
      items: Array.from({ length: CUSTOMER_NOTES_PAGE_SIZE + 1 }, () => ({
        ...item,
        id: randomUUID(),
      })),
    }).success
  ).toBe(false);
  expect(customerNotesPageSchema.safeParse({ ...page, nextCursor: 'opaque' }).success).toBe(false);
});
