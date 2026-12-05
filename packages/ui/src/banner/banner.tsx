import type { ComponentProps, ReactNode } from 'react';
import { View } from 'react-native';

import { Icon, type IconSource } from '../icon';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import { BANNER_ICON_TOKEN, BANNER_TEXT_TONE_CLASSES, BANNER_TONE_CLASSES } from './constants';
import type { BannerTone } from './types';

export type { BannerTone } from './types';

export type BannerProps = ComponentProps<typeof View> & {
  children: ReactNode;
  icon?: IconSource;
  tone?: BannerTone;
};

// Renders a flat status message in the tone's colours; the error tone is announced to assistive technology as an alert.
export function Banner({ children, className, icon, tone = 'info', ...props }: BannerProps) {
  // Error banners are one accessible element so the whole message is announced at once.
  const isError = tone === 'error';

  return (
    <View
      accessibilityRole={isError ? 'alert' : undefined}
      accessible={isError}
      className={joinClassNames(
        'flex-row items-start gap-3 rounded-sm p-3 lg:p-4',
        BANNER_TONE_CLASSES[tone],
        className
      )}
      {...props}
    >
      {icon ? <Icon color={BANNER_ICON_TOKEN[tone]} icon={icon} size={20} /> : null}
      <View className="flex-1">
        <Text className={BANNER_TEXT_TONE_CLASSES[tone]} variant="bodyCompact">
          {children}
        </Text>
      </View>
    </View>
  );
}
