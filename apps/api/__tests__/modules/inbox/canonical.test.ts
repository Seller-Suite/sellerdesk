import { canonicalHash, canonicalPayload } from '../../../src/modules/inbox/canonical';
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

  it('hashes sender, conversation, privacy and payload', () => {
    const hash = canonicalHash('c', 'm', 'text', false, { content: 'Hi' });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalHash('c', 'm', 'text', false, { content: 'Hi' })).toBe(hash);
    for (const other of [
      canonicalHash('d', 'm', 'text', false, { content: 'Hi' }),
      canonicalHash('c', 'n', 'text', false, { content: 'Hi' }),
      canonicalHash('c', 'm', 'template', false, { content: 'Hi' }),
      canonicalHash('c', 'm', 'text', true, { content: 'Hi' }),
      canonicalHash('c', 'm', 'text', false, { content: 'Hi!' }),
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
