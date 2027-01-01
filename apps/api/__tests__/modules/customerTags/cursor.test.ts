import { decodeTagCursor, encodeTagCursor } from '../../../src/modules/customerTags/utils';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  workspaceId: uuid(1),
  memberId: uuid(2),
  userId: uuid(3),
  permissions: ['inbox.read'] as const,
};

describe('customer tag cursor', () => {
  it('binds the opaque cursor to actor, customer and version', () => {
    const cursor = encodeTagCursor(actor, uuid(4), 1, uuid(5));
    expect(decodeTagCursor(cursor, actor, uuid(4), 1)).toMatchObject({
      customerId: uuid(4),
      customerVersion: 1,
      tagId: uuid(5),
    });
    expect(() => decodeTagCursor(cursor, { ...actor, userId: uuid(9) }, uuid(4), 1)).toThrow(
      'validation_failed'
    );
    expect(() => decodeTagCursor(cursor, actor, uuid(6), 1)).toThrow('validation_failed');
    expect(() => decodeTagCursor(cursor, actor, uuid(4), 2)).toThrow('version_conflict');
  });
  it.each(['invalid!', 'a', 'YQ==', 'e30', 'x'.repeat(513)])(
    'refuses malformed cursors',
    (value) => {
      expect(() => decodeTagCursor(value, actor, null, null)).toThrow('validation_failed');
    }
  );
  it('keeps workspace suggestion cursors separate from assigned tag pages', () => {
    const cursor = encodeTagCursor(actor, null, null, uuid(5));
    expect(decodeTagCursor(cursor, actor, null, null)).toMatchObject({
      customerId: null,
      customerVersion: null,
    });
    expect(() => decodeTagCursor(cursor, actor, uuid(4), 1)).toThrow('validation_failed');
  });
});
