import { buildAuthCodeMail } from '../../../src/modules/mail/templates';

describe('buildAuthCodeMail', () => {
  it('builds the verification email with its subject, and the ten-minute expiry', () => {
    expect(buildAuthCodeMail('verification', '123456')).toEqual({
      subject: 'Your SellerDesk verification code',
      text: 'Your SellerDesk verification code is 123456. It expires in 10 minutes.',
    });
  });

  it('builds the sign-in email with the code and expiry', () => {
    const payload = buildAuthCodeMail('signIn', '654321');

    expect(payload).toEqual({
      subject: 'Your SellerDesk sign-in code',
      text: 'Your SellerDesk sign-in code is 654321. It expires in 10 minutes.',
    });
  });
});
