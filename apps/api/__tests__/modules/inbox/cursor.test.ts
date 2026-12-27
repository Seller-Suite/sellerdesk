import { decodeCursor, encodeCursor } from '../../../src/modules/inbox/cursor';

describe('Inbox cursor compatibility', () => {
  it('preserves timestamp and identifier formatting', () => {
    const t = new Date('2026-01-01T01:02:03.004Z');
    const id = '01976520-34af-7a86-b980-34ec9b1a2941';
    const token = encodeCursor({ t, id });
    expect(token).toBe(Buffer.from(JSON.stringify({ t, id })).toString('base64url'));
    expect(decodeCursor(token)).toEqual({ t: t.toISOString(), id });
  });
  it.each(['9223372036854775807', 'नमस्ते 🙋🏽‍♀️'])(
    'round trips UTF-8 without numeric coercion: %s',
    (s) => {
      const token = encodeCursor({ s });
      expect(token).toBe(Buffer.from(JSON.stringify({ s })).toString('base64url'));
      expect(decodeCursor(token)).toEqual({ s });
    }
  );
  it.each(['', 'A', 'e30=', 'e31', 'e30 ', '+/8', 'IgAi', 'Iv8i', 'e30'.repeat(200)])(
    'rejects invalid tokens %s',
    (token) => {
      expect(decodeCursor(token)).toBeNull();
    }
  );
});
