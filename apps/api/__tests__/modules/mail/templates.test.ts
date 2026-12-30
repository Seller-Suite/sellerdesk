import { buildAuthCodeMail } from '../../../src/modules/mail/templates';

describe('buildAuthCodeMail', () => {
  it('builds the verification email with its subject, and the ten-minute expiry', () => {
    expect(buildAuthCodeMail('verification', '123456')).toEqual({
      subject: 'Your SellerSet verification code',
      text: 'Your SellerSet verification code is 123456. It expires in 10 minutes.',
    });
  });

  it('builds the sign-in email with the code and expiry', () => {
    const payload = buildAuthCodeMail('signIn', '654321');

    expect(payload).toEqual({
      subject: 'Your SellerSet sign-in code',
      text: 'Your SellerSet sign-in code is 654321. It expires in 10 minutes.',
    });
  });
});
