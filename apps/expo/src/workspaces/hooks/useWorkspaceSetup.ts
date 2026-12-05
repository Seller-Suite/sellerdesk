import type { WorkspaceSetupInput, WorkspaceSetupResult } from '@repo/auth';

import { getDeviceTimezone, toWorkspaceSetupError } from '../utils';

import { useCreateWorkspace } from './useCreateWorkspace';

// Adapts the create-workspace mutation to the setup screen: adds the device timezone and never throws.
export function useWorkspaceSetup() {
  const { mutateAsync } = useCreateWorkspace();

  // Creates the workspace and resolves with ok, or with the error shaped for the screen.
  async function createWorkspace(input: WorkspaceSetupInput): Promise<WorkspaceSetupResult> {
    try {
      await mutateAsync({ ...input, timezone: getDeviceTimezone() });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: toWorkspaceSetupError(error) };
    }
  }

  return { createWorkspace };
}
