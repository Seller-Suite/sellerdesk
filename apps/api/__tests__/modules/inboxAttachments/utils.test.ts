import {
  isWorkspaceStorageKey,
  parseAttachmentPolicy,
  toSafeByteSize,
} from '../../../src/modules/inboxAttachments/utils';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

describe('parseAttachmentPolicy', () => {
  it('accepts exactly the injected policy and invents nothing', () => {
    expect(
      parseAttachmentPolicy({
        downloadUrlTtlSeconds: 90,
        downloadUrlOrigin: 'https://objects.example.test',
      })
    ).toEqual({
      downloadUrlTtlSeconds: 90,
      downloadUrlOrigin: 'https://objects.example.test',
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['an empty object', {}],
    ['a missing ttl with a stray field', { maxBytes: 10 }],
    ['an unknown extra field', { downloadUrlTtlSeconds: 90, uploadRetentionSeconds: 86400 }],
    ['zero', { downloadUrlTtlSeconds: 0 }],
    ['a negative ttl', { downloadUrlTtlSeconds: -1 }],
    ['a fraction', { downloadUrlTtlSeconds: 1.5 }],
    ['a string', { downloadUrlTtlSeconds: '90' }],
    ['not a number', { downloadUrlTtlSeconds: Number.NaN }],
    ['infinity', { downloadUrlTtlSeconds: Number.POSITIVE_INFINITY }],
  ])('refuses %s', (_label, input) => {
    expect(() => parseAttachmentPolicy(input)).toThrow('attachment_policy_invalid');
  });
});

describe('isWorkspaceStorageKey', () => {
  it('accepts a key inside the workspace prefix only', () => {
    expect(isWorkspaceStorageKey(`${WORKSPACE_ID}/a/b/c.bin`, WORKSPACE_ID)).toBe(true);
    expect(isWorkspaceStorageKey(`${WORKSPACE_ID}/x`, WORKSPACE_ID)).toBe(true);
  });

  it.each([
    ['another workspace', '22222222-2222-4222-8222-222222222222/a/b'],
    ['the bare prefix', `${WORKSPACE_ID}/`],
    ['a prefix without a slash', `${WORKSPACE_ID}a/b`],
    ['a traversal', `${WORKSPACE_ID}/../22222222-2222-4222-8222-222222222222/a`],
    ['a doubled slash', `${WORKSPACE_ID}//a`],
    ['a backslash', `${WORKSPACE_ID}/a\\b`],
    ['an absolute path', `/${WORKSPACE_ID}/a`],
    ['an empty key', ''],
  ])('refuses %s', (_label, key) => {
    expect(isWorkspaceStorageKey(key, WORKSPACE_ID)).toBe(false);
  });
});

describe('toSafeByteSize', () => {
  it('maps absent and unsafe sizes to null and keeps safe ones', () => {
    expect(toSafeByteSize(null)).toBeNull();
    expect(toSafeByteSize(0n)).toBe(0);
    expect(toSafeByteSize(1234n)).toBe(1234);
    expect(toSafeByteSize(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toBeNull();
    expect(toSafeByteSize(-1n)).toBeNull();
  });
});
