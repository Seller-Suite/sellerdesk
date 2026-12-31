import {
  READINESS_CHECK_KEYS,
  ROLE_PERMISSIONS,
  WorkspaceRole,
  type Permission,
  type ReadinessCheckKey,
  type ReadinessCheckState,
  type ReceiptHealth,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

export const OVERVIEW_WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const OVERVIEW_OTHER_WORKSPACE_ID = '9a1d2c3e-5b64-4f70-8e8b-2d3c4e5f6a71';
export const OVERVIEW_MEMBER_ID = '5b7e2f10-8c34-4d1a-9e6f-3a4b5c6d7e80';
export const OVERVIEW_CHECKED_AT = '2026-12-30T10:00:00.000Z';

export const OWNER_PERMISSIONS: readonly Permission[] = ROLE_PERMISSIONS[WorkspaceRole.OWNER];
export const AGENT_PERMISSIONS: readonly Permission[] = ROLE_PERMISSIONS[WorkspaceRole.AGENT];

/** A synthetic selected business as the shell's authorized selection carries it. */
export function buildSelectedWorkspace(
  overrides: Partial<{
    id: string;
    name: string;
    timezone: string;
    role: WorkspaceRole;
    permissions: readonly Permission[];
  }> = {}
) {
  return {
    id: OVERVIEW_WORKSPACE_ID,
    name: 'TEST-ONLY Saree House',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.OWNER,
    permissions: OWNER_PERMISSIONS,
    ...overrides,
  };
}

/** A synthetic write-capability answer that follows its contract's permission rules. */
export function buildCapabilities(
  overrides: Partial<WorkspaceWriteCapabilities> = {}
): WorkspaceWriteCapabilities {
  return {
    workspaceId: OVERVIEW_WORKSPACE_ID,
    memberId: OVERVIEW_MEMBER_ID,
    currency: 'INR',
    permissions: [...OWNER_PERMISSIONS],
    canCreateOrder: true,
    canCreateProduct: true,
    canAdjustStock: false,
    ...overrides,
  };
}

const NO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};

/** Every closed check exactly once; local checks pass and provider checks are not checked unless overridden. */
export function buildChecks(
  overrides: Partial<Record<ReadinessCheckKey, ReadinessCheckState>> = {}
): ReceiptHealth['checks'] {
  return READINESS_CHECK_KEYS.map((key) => ({
    key,
    state:
      overrides[key] ??
      (key === 'providerPermissions' || key === 'appReview' ? 'not_checked' : 'ok'),
  }));
}

/** A synthetic readiness snapshot whose local checks passed and whose Meta checks were not evaluated. */
export function buildHealth(overrides: Partial<ReceiptHealth> = {}): ReceiptHealth {
  return {
    workspaceId: OVERVIEW_WORKSPACE_ID,
    generatedAt: OVERVIEW_CHECKED_AT,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 12, failed: 0, dead: 0 },
      byEventType: { inbound_message: 9, echo_message: 0, message_status: 3 },
      bySource: { whatsapp: 12, instagram: 0 },
      failedByError: NO_CODES,
      deadByError: NO_CODES,
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: OVERVIEW_CHECKED_AT,
    },
    recentDead: [],
    channels: {
      total: 2,
      byStatus: {
        connecting: 0,
        connected: 1,
        reauthorization_required: 1,
        disconnected: 0,
        error: 0,
      },
    },
    checks: buildChecks(),
    ...overrides,
  };
}
