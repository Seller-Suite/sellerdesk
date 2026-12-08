import { Avatar, Icon, Menu, Pressable, Text, type MenuItem } from '@repo/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';

import { SWITCHER_CREATE_BUSINESS_KEY } from './constants';
import { shellStrings } from './strings';
import { useWorkspaceContext } from './workspaceContext';

// Business switcher: a button that names the current business and opens a menu of the businesses and Create business.
export function WorkspaceSwitcher({ isCompact = false }: { isCompact?: boolean }) {
  const { workspaces, selectedWorkspace, selectWorkspace } = useWorkspaceContext();
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  if (selectedWorkspace === undefined) return null;

  const menuItems: MenuItem[] = [
    ...workspaces.map((workspace): MenuItem => ({
      key: workspace.id,
      label: workspace.name,
      icon: workspace.id === selectedWorkspace.id ? 'check' : undefined,
      onPress: () => selectWorkspace(workspace.id),
    })),
    {
      key: SWITCHER_CREATE_BUSINESS_KEY,
      label: shellStrings.createBusiness,
      icon: 'plus',
      onPress: () => router.push('/workspace/create'),
    },
  ];

  return (
    <>
      <Pressable
        accessibilityLabel={`${shellStrings.switchBusiness}: ${selectedWorkspace.name}`}
        accessibilityState={{ expanded: isMenuOpen }}
        className={
          isCompact
            ? 'min-h-11 items-center justify-center rounded-md'
            : 'min-h-11 flex-row items-center gap-2 rounded-md px-2'
        }
        onPress={() => setIsMenuOpen(true)}
      >
        <Avatar name={selectedWorkspace.name} size="sm" />
        {isCompact ? null : (
          <>
            <Text className="min-w-0 flex-1" numberOfLines={1} variant="label">
              {selectedWorkspace.name}
            </Text>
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
