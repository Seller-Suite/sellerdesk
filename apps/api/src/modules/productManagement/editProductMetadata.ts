import {
  editProductMetadataInputSchema,
  editProductMetadataPathSchema,
  isWorkspaceRole,
  WorkspaceStatus,
  type EditProductMetadataResponse,
} from '@repo/contracts';
import { products, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { toFieldMessages } from '../../middleware/utils';
import type { CatalogWriteActor, CatalogWritePolicy } from './types';

export class ProductMetadataEditError extends Error {
  constructor(
    readonly kind: 'forbidden' | 'not_found' | 'validation_failed' | 'version_conflict',
    readonly fields?: Record<string, string>
  ) {
    super(kind);
    this.name = 'ProductMetadataEditError';
  }
}

export type EditProductMetadataRequest = {
  actor: CatalogWriteActor;
  productId: string;
  input: unknown;
};

/** Compare-and-swap only: a stale/replayed revision never mutates a second time. No receipt is
 * inferred from equality; a caller losing this response must reload using fresh authorization. */
export async function editProductMetadata(
  db: Database,
  request: EditProductMetadataRequest,
  canWriteCatalog: CatalogWritePolicy
): Promise<EditProductMetadataResponse> {
  const { actor, productId } = request;
  if (
    ![actor.workspaceId, actor.memberId, actor.userId].every((id) => z.uuid().safeParse(id).success)
  ) {
    throw new ProductMetadataEditError('forbidden');
  }
  if (
    !editProductMetadataPathSchema.safeParse({ workspaceId: actor.workspaceId, productId }).success
  ) {
    throw new ProductMetadataEditError('validation_failed', { productId: 'Invalid product.' });
  }
  const parsed = editProductMetadataInputSchema.safeParse(request.input);
  if (!parsed.success) {
    throw new ProductMetadataEditError('validation_failed', toFieldMessages(parsed.error.issues));
  }
  const { expectedVersion, expectedMemberId, expectedUserId, name, description, category } =
    parsed.data;
  if (
    expectedMemberId.toLowerCase() !== actor.memberId.toLowerCase() ||
    expectedUserId.toLowerCase() !== actor.userId.toLowerCase()
  ) {
    throw new ProductMetadataEditError('forbidden');
  }
  return db.transaction(async (tx) => {
    // Lock both rows until commit: workspace disablement, member removal and demotion cannot
    // race the update. Verify the original request user as well as the membership's current role.
    const [member] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, actor.workspaceId),
          eq(workspaceMembers.id, actor.memberId),
          eq(workspaceMembers.userId, actor.userId),
          isNull(workspaceMembers.removedAt),
          eq(workspaces.status, WorkspaceStatus.ACTIVE)
        )
      )
      .for('share', { of: [workspaceMembers, workspaces] });
    if (!member || !isWorkspaceRole(member.role) || !canWriteCatalog(member.role)) {
      throw new ProductMetadataEditError('forbidden');
    }

    const scope = and(
      eq(products.workspaceId, actor.workspaceId),
      eq(products.id, productId),
      eq(products.status, 'active')
    );
    const [current] = await tx
      .select({ version: products.version })
      .from(products)
      .where(scope)
      .for('update');
    if (!current) throw new ProductMetadataEditError('not_found');
    if (current.version !== expectedVersion) throw new ProductMetadataEditError('version_conflict');

    const [product] = await tx
      .update(products)
      .set({
        name,
        description,
        category,
        version: sql`${products.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(scope, eq(products.version, expectedVersion)))
      .returning({
        id: products.id,
        name: products.name,
        description: products.description,
        category: products.category,
        version: products.version,
      });
    if (!product) throw new ProductMetadataEditError('version_conflict');
    return {
      actor: { workspaceId: actor.workspaceId, memberId: actor.memberId, userId: actor.userId },
      product,
    };
  });
}
