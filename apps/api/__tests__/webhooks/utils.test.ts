import { Hono } from 'hono';

import { verifyHmacSha256Signature } from '../../src/webhooks/utils';

// Synthetic vector (no real secret): HMAC-SHA256 of SYNTHETIC_BODY keyed with SYNTHETIC_SECRET, from openssl.
const SYNTHETIC_SECRET = 'test_app_secret_not_real';
const SYNTHETIC_BODY =
  '{"object":"whatsapp_business_account","entry":[{"id":"TEST_WABA","changes":[]}]}';
const SYNTHETIC_SIGNATURE =
  'sha256=7d71c80b3af84417ef9f4a6a8dc0f214e5b6429eb41bf079936b91790a32cb1b';

/** Builds a Hono app whose route reads the raw bytes once, before any JSON parsing, and verifies them. */
function createVerifyingApp() {
  const app = new Hono();
  app.post('/webhook', async (context) => {
    const rawBody = await context.req.arrayBuffer();
    const isValid = verifyHmacSha256Signature(
      rawBody,
      SYNTHETIC_SECRET,
      context.req.header('x-hub-signature-256')
    );
    return context.json({ isValid }, isValid ? 200 : 401);
  });
  return app;
}

/** Posts a body with a signature header to the verifying app. */
async function postWebhook(body: string, signature?: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (signature) {
    headers['x-hub-signature-256'] = signature;
  }
  const response = await createVerifyingApp().request('/webhook', {
    method: 'POST',
    headers,
    body,
  });
  return response.status;
}

describe('verifyHmacSha256Signature over the raw Hono body', () => {
  it('accepts the synthetic vector', async () => {
    expect(await postWebhook(SYNTHETIC_BODY, SYNTHETIC_SIGNATURE)).toBe(200);
  });

  it('rejects the vector after a one-byte change to the body', async () => {
    const tamperedBody = SYNTHETIC_BODY.replace('TEST_WABA', 'TEST_WABB');
    expect(await postWebhook(tamperedBody, SYNTHETIC_SIGNATURE)).toBe(401);
  });

  it('rejects a body that is equivalent JSON but not the same bytes', async () => {
    const reserializedBody = JSON.stringify(JSON.parse(SYNTHETIC_BODY), null, 1);
    expect(await postWebhook(reserializedBody, SYNTHETIC_SIGNATURE)).toBe(401);
  });

  it('rejects a missing, malformed or wrong-length signature header', async () => {
    expect(await postWebhook(SYNTHETIC_BODY)).toBe(401);
    expect(await postWebhook(SYNTHETIC_BODY, 'sha1=abcd')).toBe(401);
    expect(await postWebhook(SYNTHETIC_BODY, 'sha256=abcd')).toBe(401);
    expect(await postWebhook(SYNTHETIC_BODY, `sha256=${'z'.repeat(64)}`)).toBe(401);
  });

  it('accepts raw bytes as a Uint8Array', () => {
    const rawBytes = new TextEncoder().encode(SYNTHETIC_BODY);
    expect(verifyHmacSha256Signature(rawBytes, SYNTHETIC_SECRET, SYNTHETIC_SIGNATURE)).toBe(true);
  });
});
