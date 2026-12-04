import { useThemeMode } from '@repo/ui';
import { Stack, ThemeProvider } from 'expo-router';

import { AuthShell } from '@/auth/authShell';
import { getAuthNavigationTheme } from '@/theme/navigationTheme';

// Opens the auth group on sign-in so back navigation and deep links always have a base screen.
export const unstable_settings = {
  initialRouteName: 'sign-in',
};

// Shared shell for every auth screen: the brand header above a stack inside a bottom-edge SafeAreaView, so screens stop above the home indicator.
// The stack uses a transparent navigation theme so the canvas shows in dark mode; screens draw only their own content.
export default function AuthGroupLayout() {
  const { mode } = useThemeMode();

  return (
    <AuthShell>
      <ThemeProvider value={getAuthNavigationTheme(mode)}>
        <Stack screenOptions={{ headerShown: false }} />
      </ThemeProvider>
    </AuthShell>
  );
}
