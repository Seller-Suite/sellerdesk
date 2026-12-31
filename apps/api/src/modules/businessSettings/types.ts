import type {
  BusinessSettings,
  Permission,
  BusinessSettingsEditableField,
  UpdateBusinessSettingsInput,
} from '@repo/contracts';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../middleware/types';

/** The caller the route authorized, as claimed by the middleware; the service re-checks every part against the database. */
export type SettingsActor = {
  workspaceId: string;
  actorUserId: string;
  actorMemberId: string;
  permissions: readonly Permission[];
};

/** The fresh authorization verdict: allowed, a current member without the permission, or no longer a member of an active workspace. */
export type SettingsAuthorization = 'allowed' | 'forbidden' | 'not_found';

/** The validated change from an authorized caller; the workspace id comes from the checked route, never the body. */
export type UpdateBusinessSettingsCommand = SettingsActor & {
  input: UpdateBusinessSettingsInput;
};

export type ReadBusinessSettingsResult =
  { status: 'ok'; settings: BusinessSettings } | { status: 'forbidden' } | { status: 'not_found' };

export type UpdateBusinessSettingsResult =
  | {
      status: 'updated';
      settings: BusinessSettings;
      changedFields: BusinessSettingsEditableField[];
    }
  | { status: 'unchanged'; settings: BusinessSettings }
  | { status: 'conflict' }
  | { status: 'forbidden' }
  | { status: 'not_found' };

export type BusinessSettingsReader = (actor: SettingsActor) => Promise<ReadBusinessSettingsResult>;
export type BusinessSettingsUpdater = (
  command: UpdateBusinessSettingsCommand
) => Promise<UpdateBusinessSettingsResult>;

export type BusinessSettingsDependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readBusinessSettings: BusinessSettingsReader;
  updateBusinessSettings: BusinessSettingsUpdater;
};
