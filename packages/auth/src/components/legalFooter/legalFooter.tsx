import { View } from 'react-native';
import { Text } from '@repo/ui';

import { COMING_SOON_HINT } from '../../constants';
import { ignoreInertLinkPress } from '../../utils';

import { LEGAL_LINK_LABELS } from './constants';

// Desktop footer with the copyright line and inert legal links; the links are placeholders until their pages exist.
// The links are link-role text in the muted colour, because TextLink always applies the primary colour.
export function LegalFooter() {
  const copyrightYear = new Date().getFullYear();

  return (
    <View
      className="hidden w-full flex-row flex-wrap items-center justify-between gap-4 lg:flex"
      testID="auth-legal-footer"
    >
      <Text
        className="text-muted-foreground"
        variant="caption"
      >{`© ${copyrightYear} SellerDesk`}</Text>
      <View className="flex-row flex-wrap gap-4">
        {LEGAL_LINK_LABELS.map((label) => (
          <Text
            accessibilityHint={COMING_SOON_HINT}
            accessibilityRole="link"
            className="text-muted-foreground"
            key={label}
            onPress={ignoreInertLinkPress}
            variant="caption"
          >
            {label}
          </Text>
        ))}
      </View>
    </View>
  );
}
