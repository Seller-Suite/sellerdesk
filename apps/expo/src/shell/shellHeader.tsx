import { desktopDensity } from '@repo/theme';
import { Platform } from 'react-native';
import { Wordmark } from '@repo/auth';
import { Box, Icon, Pressable, ThemeToggle } from '@repo/ui';

import { AccountControl } from './accountControl';
import { SHELL_HEADER_HEIGHT_CLASSES } from './constants';
import { useComingSoon } from './hooks/useComingSoon';
import { shellStrings } from './strings';
import { WorkspaceSwitcher } from './workspaceSwitcher';

export type ShellHeaderProps = {
  /** The sidebar owns workspace selection when present. */
  hasSidebar: boolean;
};

// Show the wordmark only when the sidebar already contains the workspace switcher.
// Notifications are not built yet, so the bell says so instead of showing a count.
export function ShellHeader({ hasSidebar }: ShellHeaderProps) {
  const isCompact = !hasSidebar;
  const showComingSoon = useComingSoon();

  return (
    <Box
      className={`flex-row items-center ${isCompact ? 'z-10 gap-2' : `gap-0 px-3 ${SHELL_HEADER_HEIGHT_CLASSES}`}`}
      testID="shell-header"
    >
      <Box className="min-w-0 flex-1">
        {isCompact ? (
          <WorkspaceSwitcher inHeader />
        ) : (
          <Box className="flex-row">
            <Wordmark />
          </Box>
        )}
      </Box>
      <Pressable
        accessibilityLabel={shellStrings.notificationsLabel}
        className="size-11 items-center justify-center rounded-full"
        onPress={() => showComingSoon(shellStrings.notificationsComingSoon)}
      >
        <Icon
          color="foreground"
          icon="bell"
          size={!isCompact && Platform.OS === 'web' ? desktopDensity.icon.default : 24}
        />
      </Pressable>
      {isCompact ? null : <ThemeToggle />}
      <AccountControl isCompact />
      {isCompact ? <ThemeToggle /> : null}
    </Box>
  );
}
