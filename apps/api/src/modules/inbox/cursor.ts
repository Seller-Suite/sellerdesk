// Preserve the existing JSON wire format across runtimes.
export function encodeCursor(value: { t: Date; id: string } | { s: string }) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

// Cursor payloads are bounded and use unpadded URL-safe characters.
function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

// Reject trailing bits, bad UTF-8 and malformed JSON before validating the key.
export function decodeCursor(token: string): unknown {
  if (token.length > 512 || !/^[A-Za-z0-9_-]+$/.test(token) || token.length % 4 === 1) return null;
  try {
    const binary = atob(token.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    if (base64url(bytes) !== token) return null;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return null;
  }
}
