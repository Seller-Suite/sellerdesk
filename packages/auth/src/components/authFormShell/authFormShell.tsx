import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '@repo/ui';

import { AUTH_CENTERED_HEADING_CLASSES, AUTH_HEADING_CLASSES } from './constants';

/** Section spacing: compact is 16px everywhere; relaxed is 24px at lg and 16px below lg; loose is 24px everywhere. */
export type AuthFormSpacing = 'compact' | 'relaxed' | 'loose';

export type AuthFormShellProps = {
  leading?: ReactNode;
  heading: string;
  subtitle?: ReactNode;
  banner?: ReactNode;
  centered?: boolean;
  spacing?: AuthFormSpacing;
  children: ReactNode;
  footer?: ReactNode;
};

// Maps the spacing option to the outer column classes so the standard layout stays at 16px.
function resolveShellClasses(spacing: AuthFormSpacing): string {
  if (spacing === 'compact') return 'w-full gap-4';
  if (spacing === 'loose') return 'w-full gap-6';
  return 'w-full gap-4 lg:gap-6';
}

// Form column content: optional leading link, heading and subtitle, a banner slot, the fields and actions, then a footer slot.
export function AuthFormShell({
  banner,
  centered = false,
  children,
  footer,
  heading,
  leading,
  spacing = 'relaxed',
  subtitle,
}: AuthFormShellProps) {
  return (
    <View className={resolveShellClasses(spacing)}>
      {leading ? <View className="w-full">{leading}</View> : null}
      <View className={centered ? 'w-full items-center gap-2' : 'w-full gap-2'}>
        <Text
          accessibilityRole="header"
          className={centered ? AUTH_CENTERED_HEADING_CLASSES : AUTH_HEADING_CLASSES}
          variant="heading"
        >
          {heading}
        </Text>
        {subtitle ? <View className="w-full gap-1">{subtitle}</View> : null}
      </View>
      {banner ? <View className="w-full">{banner}</View> : null}
      {children}
      {footer ? <View className="w-full gap-4">{footer}</View> : null}
    </View>
  );
}
