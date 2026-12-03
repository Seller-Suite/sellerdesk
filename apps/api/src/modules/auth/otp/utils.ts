import { OTP_HASH_CONTEXT } from './constants';

/** Creates the code hasher Better Auth stores codes with: HMAC-SHA-256 keyed by the server secret, so the table alone cannot reveal a live code. */
export function createOtpHasher(secret: string) {
  const encoder = new TextEncoder();

  /** Returns the hex HMAC that Better Auth stores in place of one code. */
  return async (otp: string) => {
    // The key is imported per call; the cost is negligible next to a mail send, and nothing is held if it fails.
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await crypto.subtle.sign(
      'HMAC',
      key,
      encoder.encode(`${OTP_HASH_CONTEXT}:${otp}`)
    );
    // Plain Uint8Array hex keeps this file free of Node typings, which the api-client package lacks.
    return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
      ''
    );
  };
}
