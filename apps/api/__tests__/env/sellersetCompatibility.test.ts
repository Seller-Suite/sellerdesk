import { ORDER_CONTRACT_V2_MEDIA_TYPE } from '@repo/contracts';

import { parseEnv } from '../../src/env';
import { AUTH_APP_NAME, AUTH_CLIENT_IP_HEADER } from '../../src/modules/auth/constants';
import { OTP_HASH_CONTEXT } from '../../src/modules/auth/otp/constants';
import { initializeMail, sendMail } from '../../src/modules/mail';

const requiredEnv = {
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgres://localhost/example',
  BETTER_AUTH_URL: 'http://localhost:3001',
  BETTER_AUTH_SECRET: 'test-only-secret-with-at-least-32-characters',
};

const WEB_URL = 'https://app.example.test';
const OTHER_WEB_URL = 'https://other.example.test';

describe('SellerSet web URL alias', () => {
  it('leaves both names unset when neither is configured', () => {
    const env = parseEnv(requiredEnv);
    expect(env.SELLERSET_WEB_URL).toBeUndefined();
    expect(env.SELLERDESK_WEB_URL).toBeUndefined();
  });

  it('accepts the canonical name alone and keeps the legacy name filled', () => {
    const env = parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: WEB_URL });
    expect(env.SELLERSET_WEB_URL).toBe(WEB_URL);
    expect(env.SELLERDESK_WEB_URL).toBe(WEB_URL);
  });

  it('normalizes the legacy name alone to the canonical name', () => {
    const env = parseEnv({ ...requiredEnv, SELLERDESK_WEB_URL: WEB_URL });
    expect(env.SELLERSET_WEB_URL).toBe(WEB_URL);
    expect(env.SELLERDESK_WEB_URL).toBe(WEB_URL);
  });

  it('accepts both names when they hold the same value, ignoring surrounding spaces', () => {
    const env = parseEnv({
      ...requiredEnv,
      SELLERSET_WEB_URL: WEB_URL,
      SELLERDESK_WEB_URL: ` ${WEB_URL} `,
    });
    expect(env.SELLERSET_WEB_URL).toBe(WEB_URL);
    expect(env.SELLERDESK_WEB_URL).toBe(WEB_URL);
  });

  it('treats a blank name as unset so it never conflicts', () => {
    expect(
      parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: WEB_URL, SELLERDESK_WEB_URL: '  ' })
        .SELLERSET_WEB_URL
    ).toBe(WEB_URL);
    expect(
      parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: '', SELLERDESK_WEB_URL: WEB_URL })
        .SELLERSET_WEB_URL
    ).toBe(WEB_URL);
    const bothBlank = parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: '', SELLERDESK_WEB_URL: '' });
    expect(bothBlank.SELLERSET_WEB_URL).toBeUndefined();
    expect(bothBlank.SELLERDESK_WEB_URL).toBeUndefined();
  });

  it('fails closed on conflicting values and names the variables without either URL or any logging', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined)
    );
    try {
      let message = '';
      try {
        parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: WEB_URL, SELLERDESK_WEB_URL: OTHER_WEB_URL });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain('SELLERSET_WEB_URL');
      expect(message).toContain('SELLERDESK_WEB_URL');
      expect(message).not.toContain(WEB_URL);
      expect(message).not.toContain(OTHER_WEB_URL);
      expect(message).not.toContain('example.test');
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  it('still rejects a value that is not an HTTP(S) URL under either name', () => {
    expect(() => parseEnv({ ...requiredEnv, SELLERSET_WEB_URL: 'not-a-url' })).toThrow();
    expect(() => parseEnv({ ...requiredEnv, SELLERDESK_WEB_URL: 'ftp://example.test' })).toThrow();
  });
});

describe('SellerSet auth email display name', () => {
  const message = {
    to: 'test@example.test',
    subject: 'Subject',
    text: 'Text',
    html: '<p>Text</p>',
  };

  // Sends one synthetic message through a stubbed network call and returns the display name used.
  async function sendWithEnvFromName(fromName: string): Promise<string | undefined> {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ success: true, data: { reference_id: 'test-id' } }));
    try {
      initializeMail({ sendingKey: 'test-key', fromEmail: 'mail@example.test', fromName });
      await sendMail(message);
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
        from: { display_name?: string };
      };
      return body.from.display_name;
    } finally {
      fetchMock.mockRestore();
    }
  }

  it('defaults the sender display name to SellerSet', async () => {
    const { MAIL_FROM_NAME } = parseEnv(requiredEnv);
    expect(MAIL_FROM_NAME).toBe('SellerSet');
    await expect(sendWithEnvFromName(MAIL_FROM_NAME)).resolves.toBe('SellerSet');
  });

  it('lets MAIL_FROM_NAME override the default, including a deployment that keeps the old name', async () => {
    const custom = parseEnv({ ...requiredEnv, MAIL_FROM_NAME: ' Acme Test Store ' });
    expect(custom.MAIL_FROM_NAME).toBe('Acme Test Store');
    await expect(sendWithEnvFromName(custom.MAIL_FROM_NAME)).resolves.toBe('Acme Test Store');

    const legacy = parseEnv({ ...requiredEnv, MAIL_FROM_NAME: 'SellerDesk' });
    await expect(sendWithEnvFromName(legacy.MAIL_FROM_NAME)).resolves.toBe('SellerDesk');
  });

  it('shows SellerSet as the Better Auth app name', () => {
    expect(AUTH_APP_NAME).toBe('SellerSet');
  });
});

describe('SellerSet rebrand keeps compatibility identifiers', () => {
  it('keeps the trusted client IP header, OTP hash context and media type exactly as deployed', () => {
    expect(AUTH_CLIENT_IP_HEADER).toBe('x-sellerdesk-client-ip');
    expect(OTP_HASH_CONTEXT).toBe('sellerdesk:email-otp');
    expect(ORDER_CONTRACT_V2_MEDIA_TYPE).toBe('application/vnd.sellerdesk.orders.v2+json');
  });

  it('keeps the default Redis rate-limit namespace', () => {
    expect(parseEnv(requiredEnv).REDIS_RATE_LIMIT_PREFIX).toBe('sellerdesk:rate-limit');
  });
});
