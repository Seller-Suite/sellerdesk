import {
  AuditAction,
  BUSINESS_SETTINGS_EDITABLE_FIELDS,
  businessSettingsAuditMetadataSchema,
  type BusinessSettingsEditableField,
  type UpdateBusinessSettingsInput,
  WorkspaceStatus,
} from '@repo/contracts';
import { auditEvents, workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { authorizeSettingsActor } from './authorizeSettingsActor';
import { BUSINESS_SETTINGS_AUDIT_TARGET_TYPE } from './constants';
import type { UpdateBusinessSettingsCommand, UpdateBusinessSettingsResult } from './types';
import { toBusinessSettings, versionTokenSql, type BusinessSettingsRow } from './utils';

/** Maps each editable field to the stored column it is written to. */
const COLUMN_BY_FIELD = {
  name: 'name',
  timezone: 'timezone',
  category: 'businessCategory',
  description: 'description',
  websiteUrl: 'websiteUrl',
  taxId: 'taxId',
  companyEmail: 'companyEmail',
} as const satisfies Record<BusinessSettingsEditableField, keyof BusinessSettingsRow>;

/** Lists the fields the request sets to a value different from the stored one. */
function findChangedFields(
  current: BusinessSettingsRow,
  input: UpdateBusinessSettingsInput
): BusinessSettingsEditableField[] {
  return BUSINESS_SETTINGS_EDITABLE_FIELDS.filter((field) => {
    const next = input[field];
    return next !== undefined && next !== current[COLUMN_BY_FIELD[field]];
  });
}

/**
 * Applies one settings change under a row lock. The request's version must equal the stored one
 * (compare and set), otherwise nothing is written. A change that alters nothing is a no-op with no
 * audit row. A real change moves the version forward and writes its audit row in the same
 * transaction, so a failed audit write rolls the change back. Country and currency are never written.
 */
export async function updateBusinessSettings(
  db: Database,
  command: UpdateBusinessSettingsCommand
): Promise<UpdateBusinessSettingsResult> {
  const { workspaceId, actorUserId, actorMemberId, input } = command;
  return db.transaction(async (tx) => {
    // The caller is re-checked and their member row share-locked before the workspace row is locked, so a
    // removal or demotion that completed first is seen here, and one that starts later waits for this write.
    const verdict = await authorizeSettingsActor(tx, command, { lock: true });
    if (verdict !== 'allowed') return { status: verdict };

    const [current] = await tx
      .select({
        id: workspaces.id,
        name: workspaces.name,
        timezone: workspaces.timezone,
        businessCategory: workspaces.businessCategory,
        country: workspaces.country,
        currency: workspaces.currency,
        description: workspaces.description,
        websiteUrl: workspaces.websiteUrl,
        taxId: workspaces.taxId,
        companyEmail: workspaces.companyEmail,
        status: workspaces.status,
        version: versionTokenSql(workspaces.updatedAt),
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('no key update');
    if (!current || current.status !== WorkspaceStatus.ACTIVE) return { status: 'not_found' };
    if (current.version !== input.expectedVersion) return { status: 'conflict' };

    const changedFields = findChangedFields(current, input);
    if (changedFields.length === 0) {
      return { status: 'unchanged', settings: toBusinessSettings(current) };
    }

    // The new update time is always at least one millisecond past the old one, so the version token moves on every write.
    const [updated] = await tx
      .update(workspaces)
      .set({
        ...Object.fromEntries(changedFields.map((field) => [COLUMN_BY_FIELD[field], input[field]])),
        updatedAt: sql`greatest(clock_timestamp(), date_trunc('milliseconds', ${workspaces.updatedAt}) + interval '1 millisecond')`,
      })
      .where(eq(workspaces.id, workspaceId))
      .returning({
        id: workspaces.id,
        name: workspaces.name,
        timezone: workspaces.timezone,
        businessCategory: workspaces.businessCategory,
        country: workspaces.country,
        currency: workspaces.currency,
        description: workspaces.description,
        websiteUrl: workspaces.websiteUrl,
        taxId: workspaces.taxId,
        companyEmail: workspaces.companyEmail,
        version: versionTokenSql(workspaces.updatedAt),
      });
    if (!updated) throw new Error('Business settings update returned no row.');

    // Only field names and versions are audited, never a value.
    await tx.insert(auditEvents).values({
      workspaceId,
      actorUserId,
      actorMemberId,
      action: AuditAction.WORKSPACE_SETTINGS_UPDATED,
      targetType: BUSINESS_SETTINGS_AUDIT_TARGET_TYPE,
      targetId: workspaceId,
      metadata: businessSettingsAuditMetadataSchema.parse({
        changedFields,
        fromVersion: current.version,
        toVersion: updated.version,
      }),
    });

    return { status: 'updated', settings: toBusinessSettings(updated), changedFields };
  });
}
