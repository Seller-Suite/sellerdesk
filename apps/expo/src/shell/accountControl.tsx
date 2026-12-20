import { authClient } from '@/lib/authClient';
import { Avatar, Icon, Menu, Pressable, Text, type MenuItem } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';

import { ACCOUNT_SIGN_OUT_KEY } from './constants';
import { shellStrings } from './strings';
import { buildBusinessMenuItems } from './utils';
import { useWorkspaceContext } from './workspaceContext';

export type AccountControlProps = {
  /** Shows the avatar alone, as in the mobile masthead. */
  isCompact?: boolean;
  /** Lists the businesses and Create business above Sign out, for layouts with no sidebar business switcher. */
  includeBusinessSwitcher?: boolean;
};

// Account chip of the header: the signed-in person's avatar and name, opening a menu whose account action is sign out.
export function AccountControl({
  isCompact = false,
  includeBusinessSwitcher = false,
}: AccountControlProps) {
  const { data } = authClient.useSession();
  const { workspaces, selectedWorkspace, selectWorkspace } = useWorkspaceContext();
  const router = useRouter();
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
  const businessItems: MenuItem[] =
    includeBusinessSwitcher && selectedWorkspace !== undefined
      ? buildBusinessMenuItems({
          workspaces,
          selectedWorkspaceId: selectedWorkspace.id,
          onSelectWorkspace: selectWorkspace,
          onCreateBusiness: () => router.push('/workspace/create'),
        })
      : [];
  const menuItems: MenuItem[] = [
    ...businessItems,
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
            : 'min-h-11 flex-row items-center gap-2 rounded-md'
        }
        onPress={() => setIsMenuOpen(true)}
      >
        <Avatar name={displayName} size="md" />
        {isCompact ? null : (
          <>
            <Text className="max-w-48" numberOfLines={1} variant="label">
              {displayName}
            </Text>
            <Icon color="mutedForeground" icon="chevronDown" size={16} />
          </>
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
