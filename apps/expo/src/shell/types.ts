import type { WorkspaceListItem } from '@repo/contracts';
import type { IconName } from '@repo/ui';
import type { Href } from 'expo-router';

// Where a module appears in the desktop sidebar: the workspace list, the growth list, or the footer above the account control.
export type ShellSection = 'workspace' | 'growth' | 'footer';

// Where a module appears on mobile: a primary tab in the floating bar, or the More menu.
export type ShellMobileTab = 'primary' | 'more';

// Fields every module has, whether or not its screen exists yet.
type ShellModuleBase = {
  key: string;
  label: string;
  shortLabel?: string;
  icon: IconName;
  section: ShellSection;
  mobileTab: ShellMobileTab;
};

// A module whose screen exists: only these carry a route, so the shell can never link to a missing screen.
export type BuiltShellModule = ShellModuleBase & { isBuilt: true; href: Href };

// A planned module: shown in no navigation until its screen is built.
export type PlannedShellModule = ShellModuleBase & { isBuilt: false };

// One entry of the shell's navigation model.
export type ShellModule = BuiltShellModule | PlannedShellModule;

// Storage for the selected business id; the key is built per user, and each call resolves when the value is saved or read.
export type WorkspaceSelectionStorage = {
  read: (storageKey: string) => Promise<string | null>;
  write: (storageKey: string, workspaceId: string) => Promise<void>;
};

// The selection as loaded for one user; isLoaded is false until the stored id has been read.
export type SelectionState = {
  userId: string | undefined;
  workspaceId: string | null;
  isLoaded: boolean;
};

// What the workspace context exposes to the shell and to the screens inside it.
export type WorkspaceContextValue = {
  workspaces: readonly WorkspaceListItem[];
  selectedWorkspace: WorkspaceListItem | undefined;
  isSelectionReady: boolean;
  selectWorkspace: (workspaceId: string) => void;
};
