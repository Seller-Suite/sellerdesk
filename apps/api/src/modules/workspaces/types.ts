import type { CreateWorkspaceInput, WorkspaceListItem, WorkspaceMember } from '@repo/contracts';

import type {
  SessionUser,
  SessionUserReader,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import type { WriteCapabilitySnapshotReader } from './readWriteCapabilitySnapshot';

export type CreateWorkspaceCommand = CreateWorkspaceInput & {
  user: SessionUser;
  /** Caller-chosen key that makes a retried create return the first workspace instead of a new one. */
  idempotencyKey?: string;
};

/** The account-wide workspace limit that refused a create, with the limit and the active workspaces already held. */
export type WorkspaceLimitReached = {
  status: 'limit_reached';
  limitKey: 'workspaces.max';
  limit: number;
  current: number;
};

export type CreateWorkspaceResult =
  { status: 'created'; workspace: WorkspaceListItem; replayed: boolean } | WorkspaceLimitReached;

export type WorkspacesDependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** Optional single-statement snapshot for write capabilities; absent callers re-read through findMembership. */
  readWriteCapabilitySnapshot?: WriteCapabilitySnapshotReader;
  listWorkspaces: (userId: string) => Promise<WorkspaceListItem[]>;
  createWorkspace: (command: CreateWorkspaceCommand) => Promise<CreateWorkspaceResult>;
  listMembers: (workspaceId: string) => Promise<WorkspaceMember[]>;
};
