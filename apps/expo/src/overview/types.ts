import type { Permission, WorkspaceListItem } from '@repo/contracts';
import type { Href } from 'expo-router';

/** A screen the Overview can link to; it is shown only when the business grants `permission`. */
export type OverviewDestination = {
  key: string;
  label: string;
  description: string;
  href: Href;
  permission: Permission;
};

/** The signed-in account as the Overview shows it. */
export type OverviewAccount = {
  name: string;
  email: string;
  username: string | undefined;
  isAdmin: boolean;
};

/** One business as the Overview needs it: only what the shell's authorized selection carries. */
export type OverviewWorkspace = Pick<WorkspaceListItem, 'id' | 'name' | 'timezone' | 'role'> & {
  permissions: readonly Permission[];
};

/** One row of the capability list: a name and whether it is available at the time of the read. */
export type CapabilityRow = {
  key: string;
  label: string;
  available: boolean;
};

/** What a panel may show for one read. Only `data` carries the answer, and only while it is current, settled and online. */
export type OverviewReadState<Data> =
  | { kind: 'loading' }
  | { kind: 'offline' }
  | { kind: 'unavailable' }
  | { kind: 'error'; retry: () => void }
  | { kind: 'data'; data: Data };
