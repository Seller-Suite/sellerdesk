import {
  CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH,
  CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH,
} from '@repo/contracts';

import {
  decodeSegmentCursor,
  decodeTagCursor,
  encodeSegmentCursor,
  encodeTagCursor,
} from '../../../src/modules/customerSegments/utils';

const TAG_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TAG_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';

describe('segment cursor', () => {
  it('round-trips exact names including 4-byte code points, ZWJ sequences and separators', () => {
    for (const name of ['TEST-ONLY Alice', '😀😀😀', '👩‍👩‍👧', 'Ünï cödé 日本語', "O'Brien!%_"]) {
      const cursor = encodeSegmentCursor(TAG_ID, name, CUSTOMER_ID);
      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeSegmentCursor(cursor, TAG_ID)).toEqual({ displayName: name, id: CUSTOMER_ID });
    }
  });

  it('keeps a legitimate leading U+FEFF in a stored name instead of stripping it as a BOM', () => {
    for (const name of ['\uFEFFAlice', '\uFEFF', '\uFEFF\uFEFFAlice', 'Al\uFEFFice', '\uFEFF😀']) {
      const cursor = encodeSegmentCursor(TAG_ID, name, CUSTOMER_ID);
      const decoded = decodeSegmentCursor(cursor, TAG_ID);
      expect(decoded).toEqual({ displayName: name, id: CUSTOMER_ID });
      expect(Array.from(decoded!.displayName)).toEqual(Array.from(name));
    }
  });

  it('stays within the published length bound for the longest possible name', () => {
    const cursor = encodeSegmentCursor(TAG_ID, '😀'.repeat(120), CUSTOMER_ID);
    expect(cursor.length).toBeLessThanOrEqual(CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH);
    expect(decodeSegmentCursor(cursor, TAG_ID)?.displayName).toBe('😀'.repeat(120));
    expect(
      decodeSegmentCursor(encodeSegmentCursor(TAG_ID, '😀'.repeat(121), CUSTOMER_ID), TAG_ID)
    ).toBeNull();
  });

  it('is bound to the tag it was issued for, whatever the id case', () => {
    const cursor = encodeSegmentCursor(TAG_ID, 'TEST-ONLY Alice', CUSTOMER_ID);
    expect(decodeSegmentCursor(cursor, OTHER_TAG_ID)).toBeNull();
    expect(decodeSegmentCursor(cursor, TAG_ID.toUpperCase())).not.toBeNull();
  });

  it('refuses cursors this service could not have issued', () => {
    const valid = encodeSegmentCursor(TAG_ID, 'TEST-ONLY Alice', CUSTOMER_ID);
    const ids = Buffer.concat([
      Buffer.from(TAG_ID.replaceAll('-', ''), 'hex'),
      Buffer.from(CUSTOMER_ID.replaceAll('-', ''), 'hex'),
    ]);
    const refused = [
      '',
      'AAAA',
      ids.toString('base64url'),
      Buffer.concat([ids, Buffer.from([0xc3, 0x28])]).toString('base64url'),
      Buffer.concat([ids, Buffer.from('a\u0000b')]).toString('base64url'),
      Buffer.concat([ids, Buffer.from('😀'.repeat(121))]).toString('base64url'),
      `${valid}=`,
    ];
    for (const cursor of refused) expect(decodeSegmentCursor(cursor, TAG_ID)).toBeNull();
  });
});

describe('tag cursor', () => {
  it('round-trips exact tag names and stays within its bound', () => {
    for (const name of ['TEST-ONLY VIP', '🏷️', 'Ünï']) {
      expect(decodeTagCursor(encodeTagCursor(name, TAG_ID))).toEqual({ name, id: TAG_ID });
    }
    const longest = encodeTagCursor('😀'.repeat(40), TAG_ID);
    expect(longest.length).toBeLessThanOrEqual(CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH);
    expect(decodeTagCursor(longest)?.name).toBe('😀'.repeat(40));
  });

  it('keeps a leading U+FEFF in a tag name', () => {
    for (const name of ['\uFEFFVIP', '\uFEFF', '\uFEFF\uFEFF']) {
      expect(decodeTagCursor(encodeTagCursor(name, TAG_ID))).toEqual({ name, id: TAG_ID });
    }
  });

  it('refuses over-long, empty, invalid and non-canonical cursors', () => {
    expect(decodeTagCursor(encodeTagCursor('😀'.repeat(41), TAG_ID))).toBeNull();
    expect(
      decodeTagCursor(Buffer.from(TAG_ID.replaceAll('-', ''), 'hex').toString('base64url'))
    ).toBeNull();
    expect(decodeTagCursor('AAAA')).toBeNull();
    expect(decodeTagCursor(`${encodeTagCursor('VIP', TAG_ID)}=`)).toBeNull();
  });
});
