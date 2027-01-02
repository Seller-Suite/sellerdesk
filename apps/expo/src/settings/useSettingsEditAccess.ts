import { useLayoutEffect } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { SettingsEditAccess } from './types';
import { toSettingsEditProof } from './utils';

/**
 * Gives the form the authoritative proof a save needs, from the existing workspace capability read. The read starts
 * only once the seller has edited something (`enabled`), so merely viewing the profile asks for nothing more. A proof
 * counts only if it names this workspace and the member holds the settings permission; it is never read for a
 * `canCreate*` gate and never grants a write by itself. A real refusal of the read retires the whole visit.
 */
export function useSettingsEditAccess({
  enabled,
  expectedMemberId,
  visitId,
  workspaceId,
  visit,
  isSupported,
  connection,
  expectedCurrency,
}: {
  enabled: boolean;
  expectedMemberId: string | undefined;
  visitId: string;
  workspaceId: string;
  visit: PrivateReadVisit;
  isSupported: boolean;
  connection?: CapabilityConnectionProof;
  expectedCurrency?: string;
}): SettingsEditAccess {
  const capabilities = useWorkspaceWriteCapabilities({
    enabled: enabled && isSupported && !visit.refused,
    visitId,
    connection,
    onAccessRefused: connection ? () => visit.refuse() : undefined,
  });
  const matchesMember = (memberId: string) =>
    !!expectedMemberId && expectedMemberId.toLowerCase() === memberId.toLowerCase();
  const matchesCurrency = (currency: string | null) =>
    expectedCurrency === undefined || expectedCurrency === currency;
  const candidate = toSettingsEditProof(capabilities.capability, workspaceId);
  const capability =
    candidate && matchesMember(candidate.memberId) && matchesCurrency(candidate.currency)
      ? candidate
      : null;
  // A refused read means this member lost access: the visit closes like a refused settings read.
  const isRefused = isPrivateReadRefusal(capabilities.error) || Boolean(candidate && !capability);
  useLayoutEffect(() => {
    if (isRefused) visit.refuse();
  }, [isRefused, visit]);

  let state: SettingsEditAccess['state'] = 'unconfirmed';
  if (!isSupported) state = 'unsupported';
  else if (!enabled) state = 'idle';
  else if (capability) state = 'ready';
  else if (capabilities.isPending) state = 'checking';

  return {
    state,
    capability,
    refresh: async () => {
      const fresh = toSettingsEditProof(await capabilities.refresh(), workspaceId);
      if (fresh && (!matchesMember(fresh.memberId) || !matchesCurrency(fresh.currency))) {
        visit.refuse();
        return null;
      }
      return fresh;
    },
    isCurrent: (proof) =>
      proof !== null &&
      matchesMember(proof.memberId) &&
      matchesCurrency(proof.currency) &&
      capabilities.isCurrent(proof),
  };
}
