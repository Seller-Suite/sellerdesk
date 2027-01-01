import { useIsFocused } from 'expo-router';
import { useLayoutEffect, useMemo, useState, type PropsWithChildren } from 'react';

import type { WorkspaceSelectionProof } from '@/shell/selectionProof';

import type { InboxVisit } from '../received/types';

import {
  createInboxFocusProof,
  createInboxHostPort,
  createInboxSelectionProof,
} from './hostProofs';
import { InboxRefreshBoundary } from './inboxRefreshBoundary';
import type { InboxSelectionExpectation } from './types';

type InboxLifecycleHostProps = PropsWithChildren<{
  visit: InboxVisit;
  selectionProof: WorkspaceSelectionProof | undefined;
  expected: InboxSelectionExpectation;
}>;

/** Mounts the refresh boundary for one Inbox visit with the host's live proofs; the caller keys it by that visit. */
export function InboxLifecycleHost({
  visit,
  selectionProof,
  expected,
  children,
}: InboxLifecycleHostProps) {
  const focused = useIsFocused();
  const [focus] = useState(() => createInboxFocusProof(focused));
  // A route that stays mounted under another screen is paused until it is focused again.
  useLayoutEffect(() => focus.set(focused), [focus, focused]);
  const { userId, sessionId, client, workspaceId, permissionFingerprint, generation } = expected;
  const port = useMemo(
    () =>
      createInboxHostPort({
        focus,
        selection: createInboxSelectionProof(selectionProof, {
          userId,
          sessionId,
          client,
          workspaceId,
          permissionFingerprint,
          generation,
        }),
      }),
    [
      focus,
      selectionProof,
      userId,
      sessionId,
      client,
      workspaceId,
      permissionFingerprint,
      generation,
    ]
  );
  return (
    <InboxRefreshBoundary port={port} visit={visit}>
      {children}
    </InboxRefreshBoundary>
  );
}
