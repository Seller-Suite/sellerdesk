import { AuthCornerWash, BrandHeader } from '@repo/auth';
import { Box } from '@repo/ui';
import type { PropsWithChildren } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AUTH_STACK_FILL_STYLE } from './constants';

// Supplies the corner washes, shared brand header and safe areas for auth routes and web startup; the washes sit behind the header like the Figma frames.
export function AuthShell({ children, loading = false }: PropsWithChildren<{ loading?: boolean }>) {
  return (
    <Box className={loading ? 'flex-1 bg-background' : 'flex-1 bg-canvas'}>
      {loading ? null : <AuthCornerWash />}
      <SafeAreaView edges={['top']}>
        <BrandHeader />
      </SafeAreaView>
      <SafeAreaView edges={['bottom']} style={AUTH_STACK_FILL_STYLE}>
        {children}
      </SafeAreaView>
    </Box>
  );
}
