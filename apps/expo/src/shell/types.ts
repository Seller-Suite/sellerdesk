import type { WorkspaceListItem } from '@repo/contracts';
import type { IconName } from '@repo/ui';
import type { Href } from 'expo-router';

import type { WorkspaceSelectionProof } from './selectionProof';

// Where a module appears on mobile: a primary tab in the floating bar, or the More menu.
export type ShellMobileTab = 'primary' | 'more';

// Fields every module has, whether or not its screen exists yet.
type ShellModuleBase = {
  key: string;
  label: string;
  shortLabel?: string;
  icon: IconName;
  mobileTab: ShellMobileTab;
};

// A module whose screen exists: only these carry a route, so the shell can never link to a missing screen.
export type BuiltShellModule = ShellModuleBase & { isBuilt: true; href: Href };

// A planned module: shown in the navigation as designed, but it has no route; selecting it says it is coming soon.
export type PlannedShellModule = ShellModuleBase & { isBuilt: false };

// One entry of the shell's navigation model.
export type ShellModule = BuiltShellModule | PlannedShellModule;

// Storage for the selected business id; the key is built per user, and each call resolves when the value is saved or read.
export type WorkspaceSelectionStorage = {
  read: (storageKey: string) => Promise<string | null>;
  write: (storageKey: string, workspaceId: string) => Promise<void>;
};

// What the host (the root layout) knows about the current sign-in beyond the user: the session record and the api client in use.
// A session or client replacement for the same user is a new sign-in for the selection. A missing sessionId means the session
// is not coherent with the user, and the selection stays closed.
export type SelectionHostBinding = {
  sessionId: string | undefined;
  client: object | undefined;
};

// The selection as loaded for one sign-in; isLoaded is false until the stored id has been read.
// generation counts sign-in changes (a new user, session or client), so a callback kept from an earlier sign-in of the same user is still stale.
export type SelectionState = {
  userId: string | undefined;
  sessionId: string | undefined;
  client: object | undefined;
  generation: number;
  workspaceId: string | null;
  isLoaded: boolean;
};

// Selection storage whose writes of one key run in call order; a guarded write is skipped when it is no longer current as its turn comes.
export type SerializedSelectionStorage = WorkspaceSelectionStorage & {
  writeIfCurrent: (
    storageKey: string,
    workspaceId: string,
    isCurrent: () => boolean
  ) => Promise<boolean>;
};

// What the workspace context exposes to the shell and to the screens inside it.
export type WorkspaceContextValue = {
  workspaces: readonly WorkspaceListItem[];
  selectedWorkspace: WorkspaceListItem | undefined;
  isSelectionReady: boolean;
  selectWorkspace: (workspaceId: string) => void;
  /** Actual provider-owned committed selection proof. Legacy mock/standalone hosts may omit it. */
  selectionProof?: WorkspaceSelectionProof;
};
