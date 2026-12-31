import { CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH, CUSTOMER_DIRECTORY_NAME_MAX } from '@repo/contracts';

import {
  decodeCustomerCursor,
  encodeCustomerCursor,
  phoneDigitsFragment,
} from '../../../src/modules/customers/utils';

const ID = '11111111-1111-4111-8111-111111111111';

describe('customer cursor', () => {
  it.each([
    ['ascii', 'TEST-ONLY Alice'],
    ['emoji', '😀'.repeat(CUSTOMER_DIRECTORY_NAME_MAX)],
    ['Malayalam', 'അ'.repeat(CUSTOMER_DIRECTORY_NAME_MAX)],
    ['JSON-hostile characters', '"\\\n\t<>&' + ' '.repeat(10)],
    ['leading U+FEFF with Malayalam and emoji', '\uFEFFഅ😀 TEST-ONLY'],
    ['only U+FEFF', '\uFEFF'],
    ['repeated leading U+FEFF', '\uFEFF\uFEFFAlice'],
    ['interior and trailing U+FEFF', 'Al\uFEFFice\uFEFF'],
  ])('round-trips a %s name within the bounded length', (_label, name) => {
    const cursor = encodeCustomerCursor(name, ID);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursor.length).toBeLessThanOrEqual(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH);
    expect(decodeCustomerCursor(cursor)).toEqual({ displayName: name, id: ID });
  });

  it('keeps a leading U+FEFF as a different sort key from the same name without it', () => {
    // A stored leading BOM is part of the name and must not be stripped, or the keyset anchor would change.
    expect(decodeCustomerCursor(encodeCustomerCursor('\uFEFFAlice', ID))?.displayName).toBe(
      '\uFEFFAlice'
    );
    expect(encodeCustomerCursor('\uFEFFAlice', ID)).not.toBe(encodeCustomerCursor('Alice', ID));
  });

  it('decodes raw BOM bytes followed by a name as that exact name, and rejects the stripped form', () => {
    const idBytes = Buffer.from(ID.replaceAll('-', ''), 'hex');
    const raw = Buffer.concat([idBytes, Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Alice')]);
    expect(decodeCustomerCursor(raw.toString('base64url'))).toEqual({
      displayName: '\uFEFFAlice',
      id: ID,
    });
    // A cursor whose name bytes lost the BOM is a different sort key, so it is not the BOM-prefixed cursor.
    expect(raw.toString('base64url')).not.toBe(encodeCustomerCursor('Alice', ID));
  });

  it('stays within the documented 662-character worst case', () => {
    expect(encodeCustomerCursor('😀'.repeat(CUSTOMER_DIRECTORY_NAME_MAX), ID).length).toBe(662);
  });

  it('treats any well-formed position as only a position, never as authorization', () => {
    // Arbitrary id bytes and a valid name decode to an anchor; the query that uses it stays workspace-scoped.
    const arbitrary = Buffer.concat([Buffer.alloc(16, 7), Buffer.from('name')]).toString(
      'base64url'
    );
    expect(decodeCustomerCursor(arbitrary)).toEqual({
      displayName: 'name',
      id: '07070707-0707-0707-0707-070707070707',
    });
  });

  it.each([
    ['empty', ''],
    ['id only', Buffer.from(ID.replaceAll('-', ''), 'hex').toString('base64url')],
    [
      'invalid UTF-8',
      Buffer.concat([
        Buffer.from(ID.replaceAll('-', ''), 'hex'),
        Buffer.from([0xff, 0xfe]),
      ]).toString('base64url'),
    ],
    ['NUL in the name', encodeCustomerCursor('a\u0000b', ID)],
    ['too many code points', encodeCustomerCursor('😀'.repeat(121), ID)],
    [
      'a raw CESU-8 surrogate',
      Buffer.concat([
        Buffer.from(ID.replaceAll('-', ''), 'hex'),
        Buffer.from([0xed, 0xa0, 0x80]),
      ]).toString('base64url'),
    ],
    [
      'a truncated UTF-8 BOM prefix',
      Buffer.concat([
        Buffer.from(ID.replaceAll('-', ''), 'hex'),
        Buffer.from([0xef, 0xbb]),
      ]).toString('base64url'),
    ],
    ['a non-canonical padding variant', encodeCustomerCursor('abc', ID) + 'A'],
  ])('rejects %s', (_label, cursor) => {
    expect(decodeCustomerCursor(cursor)).toBeNull();
  });
});

describe('phoneDigitsFragment', () => {
  it('accepts a formatted fragment of 3 to 15 digits and nothing else', () => {
    expect(phoneDigitsFragment('+1 (202) 555-0100')).toBe('12025550100');
    expect(phoneDigitsFragment('12')).toBeNull();
    expect(phoneDigitsFragment('Alice')).toBeNull();
    expect(phoneDigitsFragment('1'.repeat(16))).toBeNull();
  });
});
