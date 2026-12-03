import { createHash, createHmac } from 'node:crypto';

import { createOtpHasher } from '../../../../src/modules/auth/otp/utils';

const SECRET = 'test-secret-with-at-least-32-characters';
const CODE = '123456';

describe('createOtpHasher', () => {
  it('computes HMAC-SHA-256 over the labelled code with the server secret', async () => {
    const expected = createHmac('sha256', SECRET)
      .update(`sellerdesk:email-otp:${CODE}`)
      .digest('hex');

    await expect(createOtpHasher(SECRET)(CODE)).resolves.toBe(expected);
  });

  it('is deterministic for the same secret and code, so a stored hash can be checked again', async () => {
    const hash = createOtpHasher(SECRET);

    expect(await hash(CODE)).toBe(await hash(CODE));
  });

  it('does not match the unkeyed SHA-256 digest that anyone reading the table could compute', async () => {
    const unkeyed = createHash('sha256').update(CODE).digest('hex');

    expect(await createOtpHasher(SECRET)(CODE)).not.toBe(unkeyed);
  });

  it('changes with the secret, so a hash from one deployment cannot be checked with another', async () => {
    const otherSecret = 'another-secret-with-at-least-32-characters';

    expect(await createOtpHasher(otherSecret)(CODE)).not.toBe(await createOtpHasher(SECRET)(CODE));
  });

  it('changes with the code and produces hex with no colon, since Better Auth splits stored values on the last colon', async () => {
    const hash = createOtpHasher(SECRET);
    const first = await hash(CODE);

    expect(await hash('654321')).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });
});
