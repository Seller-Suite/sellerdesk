import {
  BUSINESS_SETTINGS_EDITABLE_FIELDS,
  businessSettingsResponseSchema,
  buildBusinessSettingsReadiness,
  updateBusinessSettingsInputSchema,
  type BusinessSettings,
  type UpdateBusinessSettingsInput,
} from '@repo/contracts';

/** A staged-only injection seam. No production caller wires a writer and no fallback transport exists. */
export type StagedBusinessSettingsEditor = Readonly<{
  /** This admission must retire permanently on expiry or any gate/authority change. */
  isCurrent: () => boolean;
  writer?: (
    command: Readonly<{
      workspaceId: string;
      request: UpdateBusinessSettingsInput & { expectedMemberId: string };
      signal: AbortSignal;
      /** The injected port must check immediately before any dispatch, including after credential awaits. */
      isCurrent: () => boolean;
    }>
  ) => Promise<unknown>;
}>;

export type StagedBusinessSettingsBinding = {
  editor: StagedBusinessSettingsEditor;
  writer: StagedBusinessSettingsEditor['writer'];
  signal: AbortSignal;
  isCurrent: () => boolean;
};

export function stagedEditorCurrent(binding: StagedBusinessSettingsBinding | undefined) {
  try {
    return Boolean(
      binding?.writer &&
      binding.editor.writer === binding.writer &&
      !binding.signal.aborted &&
      binding.isCurrent()
    );
  } catch {
    return false;
  }
}

/** Strictly validate changed fields and response against the exact read/version/actor. Tax ID
 * remains read-only here; tax, currency, hours and notification policies have no staged writer. */
export async function invokeStagedBusinessSettings(
  binding: StagedBusinessSettingsBinding,
  workspaceId: string,
  base: BusinessSettings,
  rawRequest: unknown,
  canDispatch: () => boolean
): Promise<BusinessSettings> {
  const request = updateBusinessSettingsInputSchema.parse(rawRequest);
  const expectedMemberId = request.expectedMemberId;
  const writer = binding.writer;
  const isCurrent = () => stagedEditorCurrent(binding) && canDispatch();
  if (
    !writer ||
    !expectedMemberId ||
    request.taxId !== undefined ||
    workspaceId.toLowerCase() !== base.workspaceId.toLowerCase() ||
    request.expectedVersion !== base.version ||
    !isCurrent()
  ) {
    throw new Error('Staged business settings command retired or unsupported.');
  }
  const receipt = businessSettingsResponseSchema.parse(
    await writer({
      workspaceId,
      request: { ...request, expectedMemberId },
      signal: binding.signal,
      isCurrent,
    })
  );
  const saved = receipt.settings;
  const fieldsMatch = BUSINESS_SETTINGS_EDITABLE_FIELDS.every(
    (field) => saved[field] === (request[field] === undefined ? base[field] : request[field])
  );
  const readiness = buildBusinessSettingsReadiness(saved);
  if (
    !isCurrent() ||
    receipt.actorMemberId?.toLowerCase() !== expectedMemberId.toLowerCase() ||
    saved.workspaceId.toLowerCase() !== workspaceId.toLowerCase() ||
    !fieldsMatch ||
    saved.country !== base.country ||
    saved.currency !== base.currency ||
    saved.version <= base.version ||
    saved.lockedFields.length !== base.lockedFields.length ||
    !base.lockedFields.every((field) => saved.lockedFields.includes(field)) ||
    Object.keys(readiness).some(
      (key) =>
        readiness[key as keyof typeof readiness] !== saved.readiness[key as keyof typeof readiness]
    )
  ) {
    throw new Error('Staged business settings receipt not confirmed.');
  }
  return saved;
}
