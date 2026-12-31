import { createHash } from 'node:crypto';
import { canonicalHash, canonicalPayload, hashMatches } from '../../../src/modules/inbox/canonical';
import { InboxError } from '../../../src/modules/inbox/errors';

describe('canonical send payloads', () => {
  it('builds the same payload shape that is queued and hashed', () => {
    expect(canonicalPayload({ kind: 'text', content: 'Hi' })).toEqual({ content: 'Hi' });
    expect(
      canonicalPayload({ kind: 'template', content: '', name: 'welcome', language: 'en' })
    ).toEqual({ name: 'welcome', language: 'en', content: '', params: [] });
    expect(
      Object.keys(
        canonicalPayload({
          kind: 'template',
          content: '',
          name: 'a',
          language: 'en',
          params: ['x'],
        })
      )
    ).toEqual(['name', 'language', 'content', 'params']);
  });

  it('hashes sender, acting user, conversation, privacy and payload', () => {
    const hash = canonicalHash('c', 'm', 'u', 'text', false, { content: 'Hi' });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalHash('c', 'm', 'u', 'text', false, { content: 'Hi' })).toBe(hash);
    for (const other of [
      canonicalHash('d', 'm', 'u', 'text', false, { content: 'Hi' }),
      canonicalHash('c', 'n', 'u', 'text', false, { content: 'Hi' }),
      // The same member acted for by another account is a different request.
      canonicalHash('c', 'm', 'v', 'text', false, { content: 'Hi' }),
      canonicalHash('c', 'm', 'u', 'template', false, { content: 'Hi' }),
      canonicalHash('c', 'm', 'u', 'text', true, { content: 'Hi' }),
      canonicalHash('c', 'm', 'u', 'text', false, { content: 'Hi!' }),
    ])
      expect(other).not.toBe(hash);
  });

  it('carries field detail without changing the error code', () => {
    const error = new InboxError('validation_failed', { recipient: 'blocked' });
    expect(error.message).toBe('validation_failed');
    expect(error.fields).toEqual({ recipient: 'blocked' });
    expect(new InboxError('x').fields).toBeUndefined();
  });
});

describe('hash matching across UUID letter case', () => {
  const payload = { content: 'Hi' };
  const upper = [
    'AAAAAAAA-0000-4000-8000-000000000001',
    'BBBBBBBB-0000-4000-8000-000000000002',
  ] as const;
  const user = 'CCCCCCCC-0000-4000-8000-000000000003';
  it('hashes ids in lowercase so a different case is the same request', () => {
    expect(canonicalHash(upper[0], upper[1], user, 'text', false, payload)).toBe(
      canonicalHash(
        upper[0].toLowerCase(),
        upper[1].toLowerCase(),
        user.toLowerCase(),
        'text',
        false,
        payload
      )
    );
  });
  it('still accepts a hash stored from the ids exactly as they were supplied', () => {
    const legacy = createHash('sha256')
      .update(JSON.stringify([upper[0], upper[1], user, 'text', false, payload]))
      .digest('hex');
    expect(hashMatches(legacy, upper[0], upper[1], user, 'text', false, payload)).toBe(true);
    expect(
      hashMatches(
        canonicalHash(upper[0], upper[1], user, 'text', false, payload),
        upper[0],
        upper[1],
        user,
        'text',
        false,
        payload
      )
    ).toBe(true);
    expect(hashMatches(legacy, upper[0], upper[1], user, 'text', false, { content: 'Other' })).toBe(
      false
    );
    expect(hashMatches(null, upper[0], upper[1], user, 'text', false, payload)).toBe(false);
  });
  it('never matches for another account, nor for a hash made before the account was part of it', () => {
    const stored = canonicalHash(upper[0], upper[1], user, 'text', false, payload);
    expect(hashMatches(stored, upper[0], upper[1], user, 'text', false, payload)).toBe(true);
    expect(hashMatches(stored, upper[0], upper[1], upper[0], 'text', false, payload)).toBe(false);
    // The earlier shape: conversation, member, kind, privacy and payload, with no account.
    const withoutAccount = createHash('sha256')
      .update(
        JSON.stringify([upper[0].toLowerCase(), upper[1].toLowerCase(), 'text', false, payload])
      )
      .digest('hex');
    expect(hashMatches(withoutAccount, upper[0], upper[1], user, 'text', false, payload)).toBe(
      false
    );
  });
});
