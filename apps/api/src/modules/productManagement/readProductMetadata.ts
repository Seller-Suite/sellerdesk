import { editProductMetadataResponseSchema, editProductMetadataPathSchema } from '@repo/contracts';
import { products, type Database } from '@repo/database';
import { and, eq } from 'drizzle-orm';

import { authorizeCatalogReader } from '../products/authorizeCatalogReader';
import type { CatalogReadActor } from '../products/types';

/** An exact active-product read for reload/recovery; not an operation receipt. Authorization and
 * metadata are checked in the same snapshot and no internal or variant fields are projected. */
export async function readProductMetadata(
  db: Database,
  actor: CatalogReadActor,
  productId: string
) {
  if (
    !editProductMetadataPathSchema.safeParse({ workspaceId: actor.workspaceId, productId }).success
  ) {
    return null;
  }
  return db.transaction(
    async (tx) => {
      await authorizeCatalogReader(tx, actor);
      const [product] = await tx
        .select({
          id: products.id,
          name: products.name,
          description: products.description,
          category: products.category,
          version: products.version,
        })
        .from(products)
        .where(
          and(
            eq(products.workspaceId, actor.workspaceId),
            eq(products.id, productId),
            eq(products.status, 'active')
          )
        );
      return product
        ? editProductMetadataResponseSchema.parse({
            actor: {
              workspaceId: actor.workspaceId,
              memberId: actor.memberId,
              userId: actor.actorUserId,
            },
            product,
          })
        : null;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
}
