import type { WorkspaceSetupInput, WorkspaceSetupResult } from '@repo/auth';
import { useState } from 'react';

import { getDeviceTimezone, toWorkspaceSetupError } from '../utils';

import { useCreateWorkspace } from './useCreateWorkspace';

// Adapts the create-workspace mutation to the setup screen: adds the device timezone and never throws.
export function useWorkspaceSetup(userId?: string) {
  const { mutateAsync } = useCreateWorkspace(userId);
  // Keep the form’s device default stable so a manual retry sends the same payload.
  const [timezone] = useState(getDeviceTimezone);

  // Creates the workspace and resolves with ok, or with the error shaped for the screen.
  async function createWorkspace(input: WorkspaceSetupInput): Promise<WorkspaceSetupResult> {
    try {
      await mutateAsync({ ...input, timezone });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: toWorkspaceSetupError(error) };
    }
  }

  return { createWorkspace };
}
