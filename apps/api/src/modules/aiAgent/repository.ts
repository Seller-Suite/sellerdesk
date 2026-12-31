import {
  inboxConversations,
  inboxMessages,
  productVariants,
  products,
  workspaces,
  type Database,
} from '@repo/database';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';

import { ARCHIVED_STATUS, MAX_HISTORY_MESSAGES, MAX_TEXT_LENGTH } from './constants';
import type { AgentCatalogResolver, AgentConversationAccess, AgentHistoryReader } from './types';

/** Checks that the conversation exists inside the workspace; another workspace's id is treated as missing. */
export function createAgentConversationAccess(db: Database): AgentConversationAccess {
  return async ({ workspaceId, conversationId }) => {
    const rows = await db
      .select({ id: inboxConversations.id })
      .from(inboxConversations)
      .where(
        and(
          eq(inboxConversations.workspaceId, workspaceId),
          eq(inboxConversations.id, conversationId)
        )
      )
      .limit(1);
    return rows.length === 1;
  };
}

/**
 * Reads the newest readable text messages of one conversation, oldest first. Private notes, deleted and
 * failed messages, empty text and non-text kinds are left out. Text is cut to the agent's bound so a long
 * message cannot make the whole history invalid.
 */
export function createAgentHistoryReader(db: Database): AgentHistoryReader {
  return {
    async readHistory({ workspaceId, conversationId }) {
      const rows = await db
        .select({
          workspaceId: inboxMessages.workspaceId,
          conversationId: inboxMessages.conversationId,
          origin: inboxMessages.origin,
          content: inboxMessages.content,
        })
        .from(inboxMessages)
        .where(
          and(
            eq(inboxMessages.workspaceId, workspaceId),
            eq(inboxMessages.conversationId, conversationId),
            eq(inboxMessages.isPrivate, false),
            eq(inboxMessages.isDeleted, false),
            eq(inboxMessages.kind, 'text'),
            ne(inboxMessages.content, ''),
            sql`${inboxMessages.deliveryStatus} is distinct from 'failed'`
          )
        )
        .orderBy(desc(inboxMessages.seq))
        .limit(MAX_HISTORY_MESSAGES);
      return rows.reverse().map((row) => ({
        workspaceId: row.workspaceId,
        conversationId: row.conversationId,
        role: row.origin === 'customer' ? 'customer' : 'seller',
        text: row.content.slice(0, MAX_TEXT_LENGTH),
      }));
    },
  };
}

/**
 * Reads the current price and free stock of the requested variants inside one workspace. Free stock is on
 * hand minus reserved, and an archived variant or product reads as archived. Currency is the workspace's.
 */
export function createAgentCatalogResolver(db: Database): AgentCatalogResolver {
  return {
    async resolveVariants(workspaceId, variantIds) {
      if (variantIds.length === 0) {
        return [];
      }
      const rows = await db
        .select({
          workspaceId: productVariants.workspaceId,
          variantId: productVariants.id,
          variantStatus: productVariants.status,
          productStatus: products.status,
          productName: products.name,
          variantLabel: productVariants.label,
          unitPriceMinor: productVariants.salePriceMinor,
          currency: workspaces.currency,
          onHand: productVariants.onHand,
          reserved: productVariants.reserved,
        })
        .from(productVariants)
        .innerJoin(
          products,
          and(
            eq(products.workspaceId, productVariants.workspaceId),
            eq(products.id, productVariants.productId)
          )
        )
        .innerJoin(workspaces, eq(workspaces.id, productVariants.workspaceId))
        .where(
          and(eq(productVariants.workspaceId, workspaceId), inArray(productVariants.id, variantIds))
        );
      return rows.map((row) => ({
        workspaceId: row.workspaceId,
        variantId: row.variantId,
        status:
          row.variantStatus === ARCHIVED_STATUS || row.productStatus === ARCHIVED_STATUS
            ? 'archived'
            : 'active',
        productName: row.productName,
        variantLabel: row.variantLabel,
        unitPriceMinor: row.unitPriceMinor,
        currency: row.currency,
        availableQuantity: Math.max(0, row.onHand - row.reserved),
      }));
    },
  };
}
