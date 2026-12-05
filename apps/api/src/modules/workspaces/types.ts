import type { CreateWorkspaceInput, WorkspaceListItem, WorkspaceMember } from '@repo/contracts';

import type {
  SessionUser,
  SessionUserReader,
  WorkspaceMembershipFinder,
} from '../../middleware/types';

export type CreateWorkspaceCommand = CreateWorkspaceInput & { user: SessionUser };

export type CreateWorkspaceResult =
  { status: 'created'; workspace: WorkspaceListItem } | { status: 'limit_reached' };

export type WorkspacesDependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  listWorkspaces: (userId: string) => Promise<WorkspaceListItem[]>;
  createWorkspace: (command: CreateWorkspaceCommand) => Promise<CreateWorkspaceResult>;
  listMembers: (workspaceId: string) => Promise<WorkspaceMember[]>;
};
