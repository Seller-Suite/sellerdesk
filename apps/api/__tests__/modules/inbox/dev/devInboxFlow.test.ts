import {
  buildSyntheticWhatsappBody,
  deliverSyntheticMessage,
  signWebhookBody,
} from '../../../../src/modules/inbox/dev/devInboxFlow';
import { metaNative } from '../../../../src/modules/integrations/metaNative/metaWebhookVerifier';

const SECRET = 'local-dummy-secret';

describe('synthetic signed delivery', () => {
  const body = buildSyntheticWhatsappBody({
    phoneNumberId: 'dev-local-1',
    from: '15555550100',
    text: 'Hi',
    messageId: 'wamid.x',
    timestampSeconds: 1_700_000_000,
  });
  it('builds a payload the real verifier parses, and signs the exact bytes', () => {
    const provider = metaNative({ META_APP_SECRET: SECRET, META_WEBHOOK_VERIFY_TOKEN: 'unused' });
    const events = provider.verifyAndParseWebhook(
      'whatsapp',
      Buffer.from(body),
      signWebhookBody(SECRET, body)
    );
    expect(events).toMatchObject([
      {
        route: 'dev-local-1',
        ref: 'wamid.x',
        payload: {
          type: 'inbound_message',
          identityRef: '15555550100',
          timestamp: 1_700_000_000_000,
        },
      },
    ]);
    expect(
      provider.verifyAndParseWebhook('whatsapp', Buffer.from(body), signWebhookBody('wrong', body))
    ).toBe('bad_signature');
  });
  it('generates a fresh message id and timestamp by default', () => {
    const a = JSON.parse(
      buildSyntheticWhatsappBody({ phoneNumberId: 'p', from: '15555550100', text: 't' })
    );
    const b = JSON.parse(
      buildSyntheticWhatsappBody({ phoneNumberId: 'p', from: '15555550100', text: 't' })
    );
    expect(a.entry[0].changes[0].value.messages[0].id).not.toBe(
      b.entry[0].changes[0].value.messages[0].id
    );
  });
  it('hands the signed body to an in-process receiver, with no URL and no network client', async () => {
    const request = jest.fn().mockResolvedValue({ status: 200 });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      expect(
        await deliverSyntheticMessage({ receiver: { request }, appSecret: SECRET, body })
      ).toBe(200);
      expect(request).toHaveBeenCalledWith(
        '/webhooks/meta/whatsapp',
        expect.objectContaining({
          method: 'POST',
          body,
          headers: expect.objectContaining({
            'x-hub-signature-256': signWebhookBody(SECRET, body),
          }),
        })
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
