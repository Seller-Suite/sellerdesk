import {
  CONNECT_FAILURE_REASONS,
  CONNECT_TICKET_PATTERN,
  CONNECT_TICKET_TTL_MINUTES,
  channelDisconnectResultSchema,
  connectAttemptStatusSchema,
  whatsappConnectCompleteInputSchema,
  whatsappConnectCompleteResultSchema,
  whatsappConnectStartInputSchema,
  whatsappConnectStartResultSchema,
} from '../../src';

const ID = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const TICKET = 'T'.repeat(43);

describe('WhatsApp connect contracts', () => {
  it('lists the safe failure reasons, including the unconfirmed and superseded ones', () => {
    expect([...CONNECT_FAILURE_REASONS].sort()).toEqual(
      [
        'forbidden',
        'not_ready',
        'provider_rejected',
        'provider_timeout',
        'provider_unconfirmed',
        'superseded',
        'wrong_account',
      ].sort()
    );
  });

  it('fixes the ticket lifetime at 60 minutes', () => {
    expect(CONNECT_TICKET_TTL_MINUTES).toBe(60);
  });

  it('accepts only 43 character base64url tickets', () => {
    expect(CONNECT_TICKET_PATTERN.test(TICKET)).toBe(true);
    for (const bad of [
      '',
      'a'.repeat(42),
      'a'.repeat(44),
      `${'a'.repeat(42)}+`,
      `${'a'.repeat(42)}=`,
    ]) {
      expect(CONNECT_TICKET_PATTERN.test(bad)).toBe(false);
    }
  });

  describe('start input', () => {
    it('accepts a return target with an optional reconnect channel', () => {
      expect(whatsappConnectStartInputSchema.parse({ returnTarget: 'native' })).toEqual({
        returnTarget: 'native',
      });
      expect(
        whatsappConnectStartInputSchema.parse({ returnTarget: 'web', reconnectChannelId: ID })
      ).toEqual({ returnTarget: 'web', reconnectChannelId: ID });
    });

    it.each([
      {},
      { returnTarget: 'desktop' },
      { returnTarget: 'web', reconnectChannelId: 'x' },
      { returnTarget: 'web', importHistory: true },
      { returnTarget: 'web', channelType: 'instagram' },
    ])('refuses %j, including any history import request', (input) => {
      expect(whatsappConnectStartInputSchema.safeParse(input).success).toBe(false);
    });
  });

  describe('complete input', () => {
    const valid = { ticket: TICKET, code: 'c', wabaId: '123', phoneNumberId: '456' };

    it('accepts the ticket, code and numeric Meta ids', () => {
      expect(whatsappConnectCompleteInputSchema.parse(valid)).toEqual(valid);
    });

    it.each([
      { ...valid, ticket: 'short' },
      { ...valid, code: '' },
      { ...valid, code: 'x'.repeat(2049) },
      { ...valid, wabaId: 'abc' },
      { ...valid, phoneNumberId: '1'.repeat(33) },
      { ...valid, extra: true },
    ])('refuses %j', (input) => {
      expect(whatsappConnectCompleteInputSchema.safeParse(input).success).toBe(false);
    });
  });

  it('refuses results that carry anything beyond the contract', () => {
    const start = {
      attemptId: ID,
      setupUrl: 'https://a.example/x',
      expiresAt: '2026-12-30T10:00:00.000Z',
    };
    expect(whatsappConnectStartResultSchema.safeParse(start).success).toBe(true);
    expect(whatsappConnectStartResultSchema.safeParse({ ...start, ticket: TICKET }).success).toBe(
      false
    );

    const complete = {
      attemptId: ID,
      status: 'completed',
      failureReason: null,
      returnUrl: 'https://a.example/r',
    };
    expect(whatsappConnectCompleteResultSchema.safeParse(complete).success).toBe(true);
    expect(
      whatsappConnectCompleteResultSchema.safeParse({ ...complete, accessToken: 't' }).success
    ).toBe(false);
    expect(
      whatsappConnectCompleteResultSchema.safeParse({ ...complete, status: 'open' }).success
    ).toBe(false);
    expect(
      whatsappConnectCompleteResultSchema.safeParse({ ...complete, failureReason: 'Meta said no' })
        .success
    ).toBe(false);
  });

  it('allows every stored status and only safe failure reasons on a status read', () => {
    const base = {
      attemptId: ID,
      channelType: 'whatsapp',
      failureReason: null,
      resultChannelId: null,
      expiresAt: '2026-12-30T10:00:00.000Z',
    };
    for (const status of [
      'open',
      'calling_provider',
      'unknown',
      'completed',
      'failed',
      'cancelled',
      'expired',
    ]) {
      expect(connectAttemptStatusSchema.safeParse({ ...base, status }).success).toBe(true);
    }
    expect(
      connectAttemptStatusSchema.safeParse({
        ...base,
        status: 'open',
        failureReason: 'raw provider text',
      }).success
    ).toBe(false);
  });

  it('describes a disconnect only as disconnected', () => {
    expect(
      channelDisconnectResultSchema.safeParse({ channelId: ID, status: 'disconnected' }).success
    ).toBe(true);
    expect(
      channelDisconnectResultSchema.safeParse({ channelId: ID, status: 'connected' }).success
    ).toBe(false);
  });
});
