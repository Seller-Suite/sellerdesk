import { Avatar, Box, Icon, Menu, Pressable, Text } from '@repo/ui';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Platform, type View } from 'react-native';

import { shellStrings } from './strings';
import { buildBusinessMenuItems } from './utils';
import { useWorkspaceContext } from './workspaceContext';

export type WorkspaceSwitcherProps = {
  isCompact?: boolean;
  /** Draws the switcher as the bordered card of the desktop sidebar. */
  isCard?: boolean;
  inHeader?: boolean;
};

// Business switcher: a button that names the current business and opens a menu of the businesses and Create business.
export function WorkspaceSwitcher({
  isCompact = false,
  isCard = false,
  inHeader = false,
}: WorkspaceSwitcherProps) {
  const { workspaces, selectedWorkspace, selectWorkspace } = useWorkspaceContext();
  const triggerRef = useRef<View>(null);
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  if (selectedWorkspace === undefined) return null;

  const menuItems = buildBusinessMenuItems({
    workspaces,
    selectedWorkspaceId: selectedWorkspace.id,
    onSelectWorkspace: selectWorkspace,
    onCreateBusiness: () => router.push('/workspace/create'),
  });
  // Keep the desktop card mounted so the avatar can slide without moving the rows below it.
  const isWebCard = isCard && Platform.OS === 'web';
  const anchored = isWebCard || (inHeader && Platform.OS === 'web');
  const compactLayout = isCompact && !isWebCard;
  const cardClasses = isCard
    ? 'shell-sidebar-switcher gap-3 border border-border bg-card px-3 py-1.5'
    : inHeader
      ? 'gap-2'
      : 'gap-2 px-2';

  const switcher = (
    <>
      <Pressable
        ref={triggerRef}
        accessibilityLabel={`${shellStrings.switchBusiness}: ${selectedWorkspace.name}`}
        accessibilityState={{ expanded: isMenuOpen }}
        className={
          compactLayout
            ? 'min-h-11 items-center justify-center rounded-md'
            : `min-h-11 flex-row items-center rounded-md ${cardClasses}`
        }
        onPress={() => setIsMenuOpen(!isMenuOpen)}
      >
        <Avatar name={selectedWorkspace.name} size={isCard ? 'md' : 'sm'} />
        {compactLayout ? null : (
          <>
            <Box
              aria-hidden={isCompact}
              className={inHeader ? 'min-w-0 shrink' : 'shell-sidebar-label min-w-0 flex-1'}
            >
              <Text numberOfLines={1} variant="label">
                {selectedWorkspace.name}
              </Text>
            </Box>
            <Box aria-hidden={isCompact} className="shell-sidebar-label">
              <Icon color="mutedForeground" icon="chevronDown" size={16} />
            </Box>
          </>
        )}
      </Pressable>
      <Menu
        anchorRef={anchored ? triggerRef : undefined}
        isOpen={isMenuOpen}
        items={menuItems}
        onClose={() => setIsMenuOpen(false)}
        title={shellStrings.switchBusiness}
      />
    </>
  );
  return anchored ? <Box className="relative">{switcher}</Box> : switcher;
}
