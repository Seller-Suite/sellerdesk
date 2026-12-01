import { resolveApiUrl } from '@/lib/apiUrl';

describe('resolveApiUrl', () => {
  it('uses the configured URL', () => {
    expect(resolveApiUrl(' https://api.example.com ', false)).toBe('https://api.example.com');
  });

  it('falls back to localhost in development', () => {
    expect(resolveApiUrl(undefined, true)).toBe('http://localhost:3001');
  });

  it('fails closed outside development', () => {
    expect(() => resolveApiUrl('  ', false)).toThrow('EXPO_PUBLIC_API_URL');
  });
});
