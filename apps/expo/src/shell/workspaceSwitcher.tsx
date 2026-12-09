import { Avatar, Box, Icon, Menu, Pressable, Text } from '@repo/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';

import { shellStrings } from './strings';
import { buildBusinessMenuItems } from './utils';
import { useWorkspaceContext } from './workspaceContext';

export type WorkspaceSwitcherProps = {
  isCompact?: boolean;
  /** Draws the switcher as the bordered card of the desktop sidebar, with the workspace type under the name. */
  isCard?: boolean;
};

// Business switcher: a button that names the current business and opens a menu of the businesses and Create business.
export function WorkspaceSwitcher({ isCompact = false, isCard = false }: WorkspaceSwitcherProps) {
  const { workspaces, selectedWorkspace, selectWorkspace } = useWorkspaceContext();
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  if (selectedWorkspace === undefined) return null;

  const menuItems = buildBusinessMenuItems({
    workspaces,
    selectedWorkspaceId: selectedWorkspace.id,
    onSelectWorkspace: selectWorkspace,
    onCreateBusiness: () => router.push('/workspace/create'),
  });
  const cardClasses = isCard ? 'min-h-16 gap-3 border border-border bg-card p-3' : 'gap-2 px-2';

  return (
    <>
      <Pressable
        accessibilityLabel={`${shellStrings.switchBusiness}: ${selectedWorkspace.name}`}
        accessibilityState={{ expanded: isMenuOpen }}
        className={
          isCompact
            ? 'min-h-11 items-center justify-center rounded-md'
            : `min-h-11 flex-row items-center rounded-md ${cardClasses}`
        }
        onPress={() => setIsMenuOpen(true)}
      >
        <Avatar name={selectedWorkspace.name} size={isCard ? 'md' : 'sm'} />
        {isCompact ? null : (
          <>
            <Box className="min-w-0 flex-1">
              <Text numberOfLines={1} variant="label">
                {selectedWorkspace.name}
              </Text>
              {isCard ? (
                <Text className="text-muted-foreground" numberOfLines={1} variant="caption">
                  {shellStrings.businessWorkspaceLabel}
                </Text>
              ) : null}
            </Box>
            <Icon color="mutedForeground" icon="chevronDown" size={16} />
          </>
        )}
      </Pressable>
      <Menu
        isOpen={isMenuOpen}
        items={menuItems}
        onClose={() => setIsMenuOpen(false)}
        title={shellStrings.switchBusiness}
      />
    </>
  );
}
