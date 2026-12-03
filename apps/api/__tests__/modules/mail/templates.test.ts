import { buildAuthCodeMailPayload } from '../../../src/modules/mail/templates';

describe('buildAuthCodeMailPayload', () => {
  it('builds the verification email with the bare code, its subject, and the ten-minute expiry', () => {
    expect(buildAuthCodeMailPayload('verification', '123456')).toEqual({
      code: '123456',
      subject: 'Your SellerDesk verification code',
      text: 'Your SellerDesk verification code is 123456. It expires in 10 minutes.',
    });
  });

  it('builds the password reset email with the same three-field payload', () => {
    const payload = buildAuthCodeMailPayload('passwordReset', '654321');

    expect(payload).toEqual({
      code: '654321',
      subject: 'Your SellerDesk password reset code',
      text: 'Your SellerDesk password reset code is 654321. It expires in 10 minutes.',
    });
    expect(Object.keys(payload).sort()).toEqual(['code', 'subject', 'text']);
  });
});
