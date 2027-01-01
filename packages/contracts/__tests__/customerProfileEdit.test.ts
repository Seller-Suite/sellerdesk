import {
  customerProfileEditPatchSchema,
  customerProfileEditRequestSchema,
  customerProfileEditSnapshotSchema,
} from '../src/customerProfileEdit';

const MEMBER = '11111111-1111-4111-8111-111111111111';

it('allows only explicit seller-owned name and nullable location patch', () => {
  expect(
    customerProfileEditPatchSchema.parse({ displayName: '  Name  ', locationLabel: null })
  ).toEqual({
    displayName: 'Name',
    locationLabel: null,
  });
  expect(
    customerProfileEditRequestSchema.parse({
      expectedMemberId: MEMBER,
      expectedUserId: MEMBER,
      expectedVersion: 1,
      locationLabel: 'City',
    })
  ).toMatchObject({
    locationLabel: 'City',
  });
  expect(customerProfileEditPatchSchema.safeParse({ displayName: '😊'.repeat(120) }).success).toBe(
    true
  );
  expect(customerProfileEditPatchSchema.safeParse({ displayName: '😊'.repeat(121) }).success).toBe(
    false
  );
});

it.each([
  {},
  { displayName: ' ' },
  { displayName: 'Name\nNew' },
  { locationLabel: '' },
  { phoneE164: '+12025550142' },
  { email: 'private@example.test' },
  { erasedAt: null },
  { displayName: 'Name', customerId: MEMBER },
  { version: 5 },
  { tags: [] },
])('refuses unsupported or malformed fields: %p', (patch) => {
  expect(customerProfileEditPatchSchema.safeParse(patch).success).toBe(false);
});

it('requires version and actual member attestation and rejects private response fields', () => {
  expect(
    customerProfileEditRequestSchema.safeParse({
      expectedMemberId: MEMBER,
      expectedUserId: MEMBER,
      expectedVersion: 0,
      displayName: 'Name',
    }).success
  ).toBe(false);
  const snapshot = {
    workspaceId: MEMBER,
    customerId: MEMBER,
    memberId: MEMBER,
    userId: MEMBER,
    version: 1,
    displayName: 'Name',
    locationLabel: null,
  };
  expect(customerProfileEditSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  expect(
    customerProfileEditSnapshotSchema.safeParse({ ...snapshot, phoneLast4: '0142' }).success
  ).toBe(false);
});
