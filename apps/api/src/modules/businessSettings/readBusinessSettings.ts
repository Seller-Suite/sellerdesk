import { WorkspaceStatus } from '@repo/contracts';
import { workspaces, type Database } from '@repo/database';
import { and, eq } from 'drizzle-orm';

import { authorizeSettingsActor } from './authorizeSettingsActor';
import type { ReadBusinessSettingsResult, SettingsActor } from './types';
import { toBusinessSettings, versionTokenSql } from './utils';

/**
 * Reads the business settings for a caller whose member row, role and active workspace are
 * re-checked first. The member row stays share-locked until the read ends, so a removal that is
 * in flight cannot commit between the check and the select. The workspace row is selected only while
 * it is active and is share-locked (member first, then workspace, the same order as the write), so a
 * deletion in flight waits for this read or is seen by it; a deleting workspace returns nothing.
 * The tax ID and company email are selected only after those checks pass.
 */
export async function readBusinessSettings(
  db: Database,
  actor: SettingsActor
): Promise<ReadBusinessSettingsResult> {
  return db.transaction(async (tx) => {
    const verdict = await authorizeSettingsActor(tx, actor, { lock: true });
    if (verdict !== 'allowed') return { status: verdict };

    const [row] = await tx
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
        version: versionTokenSql(workspaces.updatedAt),
      })
      .from(workspaces)
      .where(
        and(eq(workspaces.id, actor.workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE))
      )
      .for('share');
    return row ? { status: 'ok', settings: toBusinessSettings(row) } : { status: 'not_found' };
  });
}
