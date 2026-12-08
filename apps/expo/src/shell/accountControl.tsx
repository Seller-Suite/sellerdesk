import { authClient } from '@/lib/authClient';
import { Avatar, Box, Menu, Pressable, Text, type MenuItem } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ACCOUNT_SIGN_OUT_KEY } from './constants';
import { shellStrings } from './strings';

// Account control for the sidebar footer: shows the signed-in person and opens a menu whose only action is sign out.
export function AccountControl({ isCompact = false }: { isCompact?: boolean }) {
  const { data } = authClient.useSession();
  const queryClient = useQueryClient();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isSignOutFailed, setIsSignOutFailed] = useState(false);
  const user = data?.user;

  // Signs out and clears cached data; a refused or failed sign out keeps the person signed in and shows a message.
  async function signOut() {
    setIsSignOutFailed(false);
    try {
      const result = await authClient.signOut();
      if (result.error) setIsSignOutFailed(true);
      else queryClient.clear();
    } catch {
      setIsSignOutFailed(true);
    }
  }

  if (user === undefined) return null;

  const displayName = user.name || user.email;
  const menuItems: MenuItem[] = [
    {
      key: ACCOUNT_SIGN_OUT_KEY,
      label: shellStrings.signOut,
      destructive: true,
      onPress: () => void signOut(),
    },
  ];

  return (
    <>
      <Pressable
        accessibilityLabel={`${shellStrings.accountMenuLabel}: ${displayName}`}
        accessibilityState={{ expanded: isMenuOpen }}
        className={
          isCompact
            ? 'min-h-11 items-center justify-center rounded-md'
            : 'min-h-11 flex-row items-center gap-3 rounded-md px-2'
        }
        onPress={() => setIsMenuOpen(true)}
      >
        <Avatar name={displayName} size="sm" />
        {isCompact ? null : (
          <Box className="min-w-0 flex-1">
            <Text numberOfLines={1} variant="label">
              {displayName}
            </Text>
            {user.email && user.email !== displayName ? (
              <Text className="text-muted-foreground" numberOfLines={1} variant="caption">
                {user.email}
              </Text>
            ) : null}
          </Box>
        )}
      </Pressable>
      {isSignOutFailed ? (
        <Text accessibilityRole="alert" className="text-destructive" variant="caption">
          {shellStrings.signOutFailed}
        </Text>
      ) : null}
      <Menu
        isOpen={isMenuOpen}
        items={menuItems}
        onClose={() => setIsMenuOpen(false)}
        title={shellStrings.accountMenuTitle}
      />
    </>
  );
}
