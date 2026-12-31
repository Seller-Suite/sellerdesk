import type { Permission } from '@repo/contracts';
import type { Database } from '@repo/database';

/** The exact session caller of a catalog read: the member, the real user bound to it and the permissions the request claimed. */
export type CatalogReadActor = {
  workspaceId: string;
  memberId: string;
  actorUserId: string;
  permissions: Permission[];
};

/** The transaction handle a catalog read runs its actor check and page query on. */
export type CatalogReadTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Why a catalog read was refused: no longer an active member of an active workspace, or not allowed to read. */
export type CatalogReadRefusalKind = 'workspace_not_found' | 'forbidden';
