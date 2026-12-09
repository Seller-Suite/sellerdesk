import { Wordmark } from '@repo/auth';
import { Box, Icon, Pressable, ThemeToggle } from '@repo/ui';

import { AccountControl } from './accountControl';
import { SHELL_HEADER_HEIGHT_CLASSES } from './constants';
import { useComingSoon } from './hooks/useComingSoon';
import { shellStrings } from './strings';

export type ShellHeaderProps = {
  /** The mobile masthead: no fixed height, only the avatar for the account, and businesses listed in the account menu. */
  isCompact?: boolean;
};

// Global header from Figma: the SellerDesk lockup on the left, then notifications, the account and the light/dark toggle.
// Notifications are not built yet, so the bell says so instead of showing a count.
export function ShellHeader({ isCompact = false }: ShellHeaderProps) {
  const showComingSoon = useComingSoon();

  return (
    <Box
      className={`flex-row items-center ${isCompact ? 'gap-2' : `gap-4 px-3 ${SHELL_HEADER_HEIGHT_CLASSES}`}`}
      testID="shell-header"
    >
      <Box className="flex-1">
        <Box className="flex-row">
          <Wordmark />
        </Box>
      </Box>
      <Pressable
        accessibilityLabel={shellStrings.notificationsLabel}
        className="size-11 items-center justify-center rounded-full"
        onPress={() => showComingSoon(shellStrings.notificationsComingSoon)}
      >
        <Icon color="foreground" icon="bell" size={24} />
      </Pressable>
      <AccountControl includeBusinessSwitcher={isCompact} isCompact={isCompact} />
      <ThemeToggle />
    </Box>
  );
}
