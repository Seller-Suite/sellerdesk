import { useGuardedSignOut } from '@/auth/hooks/useGuardedSignOut';
import { Avatar, Icon, Menu, Pressable, Text, type MenuItem } from '@repo/ui';
import { useRouter } from 'expo-router';
import { useLayoutEffect, useRef, useState } from 'react';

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
  const { user, phase, visit, isLive, signOut, reconcile } = useGuardedSignOut();
  const { workspaces, selectedWorkspace, selectWorkspace } = useWorkspaceContext();
  const router = useRouter();
  const [menuOpening, setMenuOpening] = useState<{ visit: typeof visit } | null>(null);
  const activeMenu = menuOpening?.visit === visit ? menuOpening : null;
  const isMenuOpen = activeMenu !== null;
  const committed = useRef<{ opening: typeof activeMenu; phase: typeof phase } | null>(null);
  useLayoutEffect(() => {
    committed.current = { opening: activeMenu, phase };
    return () => {
      committed.current = null;
    };
  }, [activeMenu, phase]);
  // The shared Menu closes then calls its item in the same event. Retire at the close commit,
  // so the selected action executes once but a callback kept from that closed opening cannot.
  const isMenuLive = () => {
    const current = committed.current;
    return (
      isLive() && activeMenu !== null && current?.opening === activeMenu && current.phase === phase
    );
  };
  const isBusy = phase === 'sending' || phase === 'checking';
  const needsCheck = phase === 'unknown' || phase === 'confirmed';

  if (user === undefined) return null;

  const displayName = user.name || user.email;
  const businessItems: MenuItem[] =
    includeBusinessSwitcher && selectedWorkspace !== undefined
      ? buildBusinessMenuItems({
          workspaces,
          selectedWorkspaceId: selectedWorkspace.id,
          onSelectWorkspace: selectWorkspace,
          onCreateBusiness: () => router.push('/workspace/create'),
        }).map((item) => ({
          ...item,
          onPress: () => {
            if (isMenuLive()) item.onPress();
          },
        }))
      : [];
  const menuItems: MenuItem[] = [
    ...businessItems,
    {
      key: ACCOUNT_SIGN_OUT_KEY,
      label: needsCheck ? 'Check sign-out status' : shellStrings.signOut,
      destructive: !needsCheck,
      disabled: isBusy,
      onPress: () => {
        if (!isMenuLive()) return;
        if (needsCheck) void reconcile();
        else void signOut();
      },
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
        onPress={() => {
          if (isLive()) setMenuOpening({ visit });
        }}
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
      {phase === 'unknown' ? (
        <Text accessibilityRole="alert" className="text-destructive" variant="caption">
          Sign-out outcome is unknown. Check sign-out status before trying again.
        </Text>
      ) : null}
      {isBusy ? (
        <Text accessibilityLiveRegion="polite" variant="caption">
          {phase === 'sending' ? 'Signing out…' : 'Checking sign-out status…'}
        </Text>
      ) : null}
      <Menu
        isOpen={isMenuOpen}
        items={menuItems}
        onClose={() => {
          if (isMenuLive()) setMenuOpening(null);
        }}
        title={shellStrings.accountMenuTitle}
      />
    </>
  );
}
