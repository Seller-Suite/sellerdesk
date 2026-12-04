import { expoClient } from '@better-auth/expo/client';
import { usernameClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import * as SecureStore from 'expo-secure-store';

import { resolveApiUrl } from './apiUrl';
import { sellerDeskEmailOtpClient } from './emailOtpClient';

export const authClient = createAuthClient({
  baseURL: resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__),
  plugins: [
    expoClient({ storage: SecureStore, storagePrefix: 'sellerdesk', disableCache: true }),
    usernameClient({ displayUsername: false }),
    sellerDeskEmailOtpClient(),
  ],
});
