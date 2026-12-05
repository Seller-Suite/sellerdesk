import { BrandHeader } from '@repo/auth';
import type { PropsWithChildren } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AUTH_STACK_FILL_STYLE } from './constants';

// Supplies the common brand header and safe areas to auth routes and web startup.
export function AuthShell({ children, loading = false }: PropsWithChildren<{ loading?: boolean }>) {
  return (
    <View className={loading ? 'flex-1 bg-background' : 'flex-1 bg-canvas'}>
      <SafeAreaView edges={['top']}>
        <BrandHeader />
      </SafeAreaView>
      <SafeAreaView edges={['bottom']} style={AUTH_STACK_FILL_STYLE}>
        {children}
      </SafeAreaView>
    </View>
  );
}
