import { socialProviders, type SocialProvider } from '@repo/contracts';
import { Pressable, Text } from '@repo/ui';
import { View } from 'react-native';

import { SOCIAL_PROVIDER_LABELS } from './constants';
import { SOCIAL_PROVIDER_LOGOS } from './providerLogos';

export type SocialSignInRowProps = {
  pendingProvider?: SocialProvider;
  disabled?: boolean;
  /** Compact buttons are 48px on native, as in the sign-up frames; the default is 52px. */
  compact?: boolean;
  onSelectProvider: (provider: SocialProvider) => void;
};

// One button per supported provider, always shown; every button is disabled while any provider request is pending.
// A provider that is not configured stays pressable, and the screen explains it rather than the button hiding.
export function SocialSignInRow({
  compact = false,
  disabled = false,
  onSelectProvider,
  pendingProvider,
}: SocialSignInRowProps) {
  const isAnyRequestPending = pendingProvider !== undefined;

  return (
    <View className="w-full flex-row gap-4">
      {socialProviders.map((provider) => {
        const Logo = SOCIAL_PROVIDER_LOGOS[provider];
        const isPending = pendingProvider === provider;
        const isBlocked = disabled || isAnyRequestPending;

        return (
          <Pressable
            accessibilityLabel={`Continue with ${SOCIAL_PROVIDER_LABELS[provider]}`}
            accessibilityState={{ busy: isPending, disabled: isBlocked }}
            className={
              compact
                ? 'h-12 flex-1 flex-row items-center justify-center gap-2 rounded-sm border border-border bg-surface px-4 lg:h-14'
                : 'h-[52px] flex-1 flex-row items-center justify-center gap-2 rounded-sm border border-border bg-surface px-4 lg:h-14'
            }
            disabled={isBlocked}
            key={provider}
            onPress={() => onSelectProvider(provider)}
          >
            <Logo size={24} />
            <Text className="text-foreground" variant="label">
              {SOCIAL_PROVIDER_LABELS[provider]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
