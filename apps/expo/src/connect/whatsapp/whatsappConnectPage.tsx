import { Banner, Button, Screen, Text } from '@repo/ui';
import { View } from 'react-native';

import { whatsappConnectStrings as strings } from './strings';
import type { SetupState } from './types';
import { useWhatsAppConnect, type UseWhatsAppConnectOptions } from './useWhatsAppConnect';

type StateMessage = { tone: 'error' | 'info' | 'success'; title: string; hint?: string };

// Picks the banner for a state that ends the flow or needs the person to start again.
function messageFor(state: SetupState): StateMessage | null {
  switch (state.kind) {
    case 'invalidLink':
      return { tone: 'error', title: strings.invalidLink, hint: strings.invalidLinkHint };
    case 'unavailable':
      return { tone: 'info', title: strings.unavailable };
    case 'dismissed':
      return { tone: 'info', title: strings.dismissed, hint: strings.dismissedHint };
    case 'failed':
      return { tone: 'error', title: strings.failed, hint: strings.failedHint };
    case 'requestFailed':
      return { tone: 'error', title: strings.requestFailed, hint: strings.requestFailedHint };
    case 'finished':
      return {
        tone: state.result.status === 'completed' ? 'success' : 'info',
        title:
          state.result.status === 'completed'
            ? strings.finishedCompleted
            : state.result.status === 'unknown'
              ? strings.finishedUnknown
              : strings.finishedFailed,
      };
    default:
      return null;
  }
}

// Browser page opened from SellerDesk with a one-time setup link: runs WhatsApp signup and reports the result back.
export function WhatsAppConnectPage(options: UseWhatsAppConnectOptions) {
  const { state, startSignup, returnToSellerDesk } = useWhatsAppConnect(options);
  const message = messageFor(state);
  const isBusy = state.kind === 'waiting' || state.kind === 'submitting';

  return (
    <Screen
      contentContainerClassName="items-center justify-center p-6"
      testID="whatsapp-connect-page"
    >
      <View className="w-full max-w-md gap-4">
        <Text accessibilityRole="header" variant="heading">
          {strings.title}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {strings.subtitle}
        </Text>
        {state.kind === 'ready' ? <Button label={strings.start} onPress={startSignup} /> : null}
        {isBusy ? (
          <Text accessibilityLiveRegion="polite" className="text-muted-foreground" variant="body">
            {state.kind === 'waiting' ? strings.waiting : strings.submitting}
          </Text>
        ) : null}
        {message ? (
          <Banner tone={message.tone}>
            <Text variant="body">{message.title}</Text>
            {message.hint ? (
              <Text className="text-muted-foreground" variant="body">
                {message.hint}
              </Text>
            ) : null}
          </Banner>
        ) : null}
        {state.kind === 'finished' && state.isReturnLinkSafe ? (
          <>
            <Text className="text-muted-foreground" variant="body">
              {strings.returning}
            </Text>
            <Button
              label={strings.returnToSellerDesk}
              onPress={returnToSellerDesk}
              variant="secondary"
            />
          </>
        ) : null}
      </View>
    </Screen>
  );
}
