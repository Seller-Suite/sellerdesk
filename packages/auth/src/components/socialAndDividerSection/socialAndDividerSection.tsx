import type { SocialProvider } from '@repo/contracts';
import { Divider } from '@repo/ui';
import { View } from 'react-native';

import { SocialSignInRow } from '../socialSignInRow';
import { SOCIAL_DIVIDER_LABEL } from '../socialSignInRow/constants';

export type SocialAndDividerSectionProps = {
  pendingProvider?: SocialProvider;
  disabled?: boolean;
  onSelectProvider: (provider: SocialProvider) => void;
};

// Provider buttons followed by the divider that introduces the email form; the buttons always render, on every screen.
export function SocialAndDividerSection({
  disabled,
  onSelectProvider,
  pendingProvider,
}: SocialAndDividerSectionProps) {
  return (
    <View className="w-full gap-[22px] pb-[13px] lg:gap-6 lg:pb-6">
      <SocialSignInRow
        disabled={disabled}
        onSelectProvider={onSelectProvider}
        pendingProvider={pendingProvider}
      />
      <Divider label={SOCIAL_DIVIDER_LABEL} />
    </View>
  );
}
