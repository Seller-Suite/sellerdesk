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
const actor = {
  workspaceId: '44444444-4444-4444-8444-444444444444',
  memberId: '55555555-5555-4555-8555-555555555555',
  userId: '66666666-6666-4666-8666-666666666666',
};
const scope = { ...actor, tagId: TAG_ID };

describe('segment cursor', () => {
  it('round-trips exact names including 4-byte code points, ZWJ sequences and separators', () => {
    for (const name of ['TEST-ONLY Alice', '😀😀😀', '👩‍👩‍👧', 'Ünï cödé 日本語', "O'Brien!%_"]) {
      const cursor = encodeSegmentCursor(scope, name, CUSTOMER_ID);
      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeSegmentCursor(cursor, scope)).toEqual({ displayName: name, id: CUSTOMER_ID });
    }
  });

  it('keeps a legitimate leading U+FEFF in a stored name instead of stripping it as a BOM', () => {
    for (const name of ['\uFEFFAlice', '\uFEFF', '\uFEFF\uFEFFAlice', 'Al\uFEFFice', '\uFEFF😀']) {
      const cursor = encodeSegmentCursor(scope, name, CUSTOMER_ID);
      const decoded = decodeSegmentCursor(cursor, scope);
      expect(decoded).toEqual({ displayName: name, id: CUSTOMER_ID });
      expect(Array.from(decoded!.displayName)).toEqual(Array.from(name));
    }
  });

  it('stays within the published length bound for the longest possible name', () => {
    const cursor = encodeSegmentCursor(scope, '😀'.repeat(120), CUSTOMER_ID);
    expect(cursor.length).toBeLessThanOrEqual(CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH);
    expect(decodeSegmentCursor(cursor, scope)?.displayName).toBe('😀'.repeat(120));
    expect(
      decodeSegmentCursor(encodeSegmentCursor(scope, '😀'.repeat(121), CUSTOMER_ID), scope)
    ).toBeNull();
  });

  it('is bound to the tag it was issued for, whatever the id case', () => {
    const cursor = encodeSegmentCursor(scope, 'TEST-ONLY Alice', CUSTOMER_ID);
    expect(decodeSegmentCursor(cursor, { ...scope, tagId: OTHER_TAG_ID })).toBeNull();
    expect(decodeSegmentCursor(cursor, { ...scope, tagId: TAG_ID.toUpperCase() })).not.toBeNull();
  });

  it('refuses actor, workspace and search changes, without putting raw search in the position', () => {
    const filtered = { ...scope, search: 'private-search-synthetic' };
    const cursor = encodeSegmentCursor(filtered, 'TEST-ONLY Alice', CUSTOMER_ID);
    expect(Buffer.from(cursor, 'base64url').toString('utf8')).not.toContain(filtered.search);
    expect(decodeSegmentCursor(cursor, filtered)).toEqual({
      displayName: 'TEST-ONLY Alice',
      id: CUSTOMER_ID,
    });
    for (const changed of [
      scope,
      { ...filtered, search: 'another-search' },
      { ...filtered, workspaceId: OTHER_TAG_ID },
      { ...filtered, memberId: OTHER_TAG_ID },
      { ...filtered, userId: OTHER_TAG_ID },
    ])
      expect(decodeSegmentCursor(cursor, changed)).toBeNull();
    const old = Buffer.concat([
      Buffer.from(TAG_ID.replaceAll('-', ''), 'hex'),
      Buffer.from(CUSTOMER_ID.replaceAll('-', ''), 'hex'),
      Buffer.from('TEST-ONLY Alice'),
    ]).toString('base64url');
    expect(decodeSegmentCursor(old, scope)).toBeNull();
  });

  it('refuses cursors this service could not have issued', () => {
    const valid = encodeSegmentCursor(scope, 'TEST-ONLY Alice', CUSTOMER_ID);
    const ids = Buffer.from(valid, 'base64url').subarray(0, 49);
    const refused = [
      '',
      'AAAA',
      ids.toString('base64url'),
      Buffer.concat([ids, Buffer.from([0xc3, 0x28])]).toString('base64url'),
      Buffer.concat([ids, Buffer.from('a\u0000b')]).toString('base64url'),
      Buffer.concat([ids, Buffer.from('😀'.repeat(121))]).toString('base64url'),
      `${valid}=`,
    ];
    for (const cursor of refused) expect(decodeSegmentCursor(cursor, scope)).toBeNull();
  });
});

describe('tag cursor', () => {
  it('round-trips exact tag names and stays within its bound', () => {
    for (const name of ['TEST-ONLY VIP', '🏷️', 'Ünï']) {
      expect(decodeTagCursor(encodeTagCursor(actor, name, TAG_ID), actor)).toEqual({
        name,
        id: TAG_ID,
      });
    }
    const longest = encodeTagCursor(actor, '😀'.repeat(40), TAG_ID);
    expect(longest.length).toBeLessThanOrEqual(CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH);
    expect(decodeTagCursor(longest, actor)?.name).toBe('😀'.repeat(40));
  });

  it('keeps a leading U+FEFF in a tag name', () => {
    for (const name of ['\uFEFFVIP', '\uFEFF', '\uFEFF\uFEFF']) {
      expect(decodeTagCursor(encodeTagCursor(actor, name, TAG_ID), actor)).toEqual({
        name,
        id: TAG_ID,
      });
    }
  });

  it('rejects replay from another actor, workspace or endpoint', () => {
    const cursor = encodeTagCursor(actor, 'TEST-ONLY VIP', TAG_ID);
    for (const changed of [
      { ...actor, workspaceId: OTHER_TAG_ID },
      { ...actor, memberId: OTHER_TAG_ID },
      { ...actor, userId: OTHER_TAG_ID },
    ])
      expect(decodeTagCursor(cursor, changed)).toBeNull();
    expect(decodeSegmentCursor(cursor, scope)).toBeNull();
    expect(
      decodeTagCursor(encodeSegmentCursor(scope, 'TEST-ONLY Alice', CUSTOMER_ID), actor)
    ).toBeNull();
  });

  it('refuses over-long, empty, invalid and non-canonical cursors', () => {
    expect(decodeTagCursor(encodeTagCursor(actor, '😀'.repeat(41), TAG_ID), actor)).toBeNull();
    expect(
      decodeTagCursor(Buffer.from(TAG_ID.replaceAll('-', ''), 'hex').toString('base64url'), actor)
    ).toBeNull();
    expect(decodeTagCursor('AAAA', actor)).toBeNull();
    expect(decodeTagCursor(`${encodeTagCursor(actor, 'VIP', TAG_ID)}=`, actor)).toBeNull();
  });
});
