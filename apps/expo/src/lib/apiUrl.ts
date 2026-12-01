const DEV_API_URL = 'http://localhost:3001';

export function resolveApiUrl(value: string | undefined, isDev: boolean): string {
  const configured = value?.trim();

  if (configured) {
    return configured;
  }

  if (isDev) {
    return DEV_API_URL;
  }

  throw new Error('EXPO_PUBLIC_API_URL must be set for non-development builds.');
}
