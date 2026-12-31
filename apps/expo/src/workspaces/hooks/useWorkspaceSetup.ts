import type { WorkspaceSetupInput, WorkspaceSetupResult } from '@repo/auth';
import { createContext, useCallback, useContext, useState } from 'react';

import { CREATE_WORKSPACE_NETWORK_MESSAGE } from '../constants';
import { getDeviceTimezone, toWorkspaceSetupError } from '../utils';

import { CreateRefusedError, useCreateWorkspace } from './useCreateWorkspace';

const NOT_READY_MESSAGE = 'Your account is still loading. Try again in a moment.';
const BUSY_MESSAGE = 'Your workspace is already being created. Wait for it to finish.';
const STALE_MESSAGE = 'This setup belongs to a different session. Start again.';
const UNCERTAIN_CHANGED_MESSAGE =
  'Your last attempt may already have created this business. Create it again with the same details to confirm before changing anything.';

/**
 * The signed-in session the setup flow is bound to. Without a provider (null) no session is bound; a provider
 * that supplies undefined says the session is not known yet, so nothing can be created until it is.
 */
export const SetupSessionContext = createContext<string | null | undefined>(null);

/** Says, in the words the setup screen shows, why a refused create was not sent or no longer counts. */
function toRefusalResult(error: CreateRefusedError): WorkspaceSetupResult {
  switch (error.reason) {
    case 'offline':
      return {
        ok: false,
        error: { message: CREATE_WORKSPACE_NETWORK_MESSAGE, isNetworkError: true },
      };
    case 'busy':
      return { ok: false, error: { message: BUSY_MESSAGE } };
    case 'halted':
      return { ok: false, error: { message: UNCERTAIN_CHANGED_MESSAGE } };
    case 'not-ready':
      return { ok: false, error: { message: NOT_READY_MESSAGE } };
    default:
      return { ok: false, error: { message: STALE_MESSAGE } };
  }
}

// Adapts the create-workspace mutation to the setup screen: adds the device timezone and never throws.
// onCreated receives the new workspace id once the server has acknowledged it, so the caller can select it. It is
// called only while the seller, session and client that pressed create are still the current ones. The refusal rules
// (one flight, same details after an unconfirmed create, online, ready) live in useCreateWorkspace.
export function useWorkspaceSetup(userId?: string, onCreated?: (workspaceId: string) => void) {
  const sessionId = useContext(SetupSessionContext);
  const { mutateAsync } = useCreateWorkspace(userId, sessionId);
  // Keep the form’s device default stable so a manual retry sends the same payload.
  const [timezone] = useState(getDeviceTimezone);

  // Creates the workspace and resolves with ok, or with the error shaped for the screen.
  const createWorkspace = useCallback(
    async (input: WorkspaceSetupInput): Promise<WorkspaceSetupResult> => {
      let createdWorkspaceId: string;
      try {
        const outcome = await mutateAsync({ ...input, timezone });
        createdWorkspaceId = outcome.workspace.id;
      } catch (error) {
        if (error instanceof CreateRefusedError) return toRefusalResult(error);
        return { ok: false, error: toWorkspaceSetupError(error) };
      }
      onCreated?.(createdWorkspaceId);
      return { ok: true };
    },
    [mutateAsync, onCreated, timezone]
  );

  return { createWorkspace };
}
