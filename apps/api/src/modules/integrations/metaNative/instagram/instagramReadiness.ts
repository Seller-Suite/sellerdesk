import {
  INSTAGRAM_ADAPTER_STATUS_VERSION,
  INSTAGRAM_APPROVAL_GATES,
  INSTAGRAM_CAPABILITIES,
  INSTAGRAM_STAGED_INTEGRATIONS,
  NOT_APPROVED,
} from './constants';
import type { InstagramApprovals } from './types';

/**
 * Report the versioned, typed adapter status. The mode is always synthetic and liveEnabled is the
 * literal false: approvals are recorded for review but cannot enable live use in this slice, and
 * every staged shared integration is listed as a blocker until it ships.
 */
export function getInstagramAdapterStatus(approvals: InstagramApprovals = NOT_APPROVED) {
  const pendingApprovals = INSTAGRAM_APPROVAL_GATES.filter(
    (gate) => approvals[gate] !== 'approved'
  );
  return {
    version: INSTAGRAM_ADAPTER_STATUS_VERSION,
    adapter: 'instagram',
    mode: 'synthetic',
    liveEnabled: false,
    capabilities: INSTAGRAM_CAPABILITIES,
    approvals,
    blockers: {
      pendingApprovals,
      stagedIntegrations: INSTAGRAM_STAGED_INTEGRATIONS,
    },
  } as const;
}
export type InstagramAdapterStatus = ReturnType<typeof getInstagramAdapterStatus>;
