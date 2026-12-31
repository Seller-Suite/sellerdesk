import { expoClient } from '@better-auth/expo/client';

import { sellerDeskEmailOtpClient } from '../../src/lib/emailOtpClient';

jest.mock('@better-auth/expo/client', () => ({
  expoClient: jest.fn(() => ({ id: 'expo-client-test-double' })),
}));
jest.mock('better-auth/react', () => ({ createAuthClient: jest.fn(() => ({})) }));
jest.mock('better-auth/client/plugins', () => ({
  usernameClient: jest.fn(() => ({ id: 'username-client-test-double' })),
}));
jest.mock('expo-secure-store', () => ({}));

describe('SellerSet rebrand keeps auth client identifiers', () => {
  it('keeps the SecureStore prefix that holds existing signed-in sessions', () => {
    jest.isolateModules(() => {
      jest.requireActual('../../src/lib/authClient');
    });

    expect(expoClient).toHaveBeenCalledWith(
      expect.objectContaining({ storagePrefix: 'sellerdesk' })
    );
  });

  it('keeps the email OTP plugin id the API and client agree on', () => {
    expect(sellerDeskEmailOtpClient().id).toBe('sellerdesk-email-otp');
  });
});
