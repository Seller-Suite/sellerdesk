import { useEffect } from 'react';
import { View } from 'react-native';

import { Button, Screen, Text } from '@repo/ui';

import { reportError } from '@/observability/errorReporter';

export type RootErrorScreenProps = {
  error: Error;
  retry: () => void;
};

// Full-screen fallback for a render failure; reports the error and offers a retry without showing its details.
export function RootErrorScreen({ error, retry }: RootErrorScreenProps) {
  useEffect(() => {
    reportError(error, { source: 'root-error-boundary' });
  }, [error]);

  return (
    <Screen contentContainerClassName="justify-center">
      <View accessibilityRole="alert" className="gap-2">
        <Text variant="heading">Something went wrong</Text>
        <Text className="text-muted-foreground">
          The app hit an unexpected problem. Try again to reload this screen.
        </Text>
      </View>
      <Button label="Try again" onPress={retry} />
    </Screen>
  );
}
