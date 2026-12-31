import {
  inboxContacts,
  inboxConversations,
  inboxMessages,
  productVariants,
  products,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { MAX_HISTORY_MESSAGES, MAX_TEXT_LENGTH } from '../../src/modules/aiAgent/constants';
import {
  createAgentCatalogResolver,
  createAgentConversationAccess,
  createAgentHistoryReader,
} from '../../src/modules/aiAgent/repository';
import { inboxTenant } from '../utils/inboxFixtures';
import { orderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Tenant = Awaited<ReturnType<typeof inboxTenant>>;
type MessageSeed = {
  origin?: 'customer' | 'seller' | 'native_echo';
  content?: string;
  isPrivate?: boolean;
  isDeleted?: boolean;
  kind?: 'text' | 'media';
  deliveryStatus?: 'sent' | 'failed' | null;
};

describe('AI copilot readers (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
  });

  /** Creates one synthetic conversation in the tenant and returns its id. */
  async function seedConversation(tenant: Tenant, identityRef: string) {
    const [contact] = await db
      .insert(inboxContacts)
      .values({ workspaceId: tenant.workspaceId, channelId: tenant.channelId, identityRef })
      .returning();
    const [conversation] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: tenant.workspaceId,
        channelId: tenant.channelId,
        contactId: contact!.id,
        sortAt: new Date(),
      })
      .returning();
    return conversation!.id;
  }

  /** Adds one message in order, with defaults that satisfy the table's origin and delivery rules. */
  async function addMessage(tenant: Tenant, conversationId: string, seed: MessageSeed = {}) {
    const origin = seed.origin ?? 'customer';
    const isPrivate = seed.isPrivate ?? false;
    const deliveryStatus =
      seed.deliveryStatus !== undefined
        ? seed.deliveryStatus
        : origin === 'seller' && !isPrivate
          ? 'sent'
          : null;
    await db.insert(inboxMessages).values({
      workspaceId: tenant.workspaceId,
      channelId: tenant.channelId,
      conversationId,
      seq: sql`nextval('inbox_item_seq')`,
      direction: origin === 'customer' ? 'incoming' : 'outgoing',
      origin,
      kind: seed.kind ?? 'text',
      isPrivate,
      isDeleted: seed.isDeleted ?? false,
      deliveryStatus,
      content: seed.isDeleted ? '' : (seed.content ?? 'TEST-ONLY hello'),
      providerCreatedAt: new Date(),
    });
  }

  describe('conversation access', () => {
    it('is true only for a conversation inside the asked workspace', async () => {
      const tenant = await inboxTenant(db);
      const other = await inboxTenant(db);
      const conversationId = await seedConversation(tenant, 'c-1');
      const access = createAgentConversationAccess(db);
      expect(await access({ workspaceId: tenant.workspaceId, conversationId })).toBe(true);
      expect(await access({ workspaceId: other.workspaceId, conversationId })).toBe(false);
      expect(
        await access({
          workspaceId: tenant.workspaceId,
          conversationId: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        })
      ).toBe(false);
    });
  });

  describe('history reader', () => {
    it('returns readable text oldest first with customer and seller roles', async () => {
      const tenant = await inboxTenant(db);
      const conversationId = await seedConversation(tenant, 'c-1');
      await addMessage(tenant, conversationId, { content: 'TEST-ONLY first' });
      await addMessage(tenant, conversationId, { origin: 'seller', content: 'TEST-ONLY second' });
      await addMessage(tenant, conversationId, {
        origin: 'native_echo',
        content: 'TEST-ONLY third',
      });
      const history = (await createAgentHistoryReader(db).readHistory({
        workspaceId: tenant.workspaceId,
        conversationId,
      })) as { role: string; text: string }[];
      expect(history.map(({ role, text }) => [role, text])).toEqual([
        ['customer', 'TEST-ONLY first'],
        ['seller', 'TEST-ONLY second'],
        ['seller', 'TEST-ONLY third'],
      ]);
    });

    it('leaves out private notes, deleted, failed, empty and non-text messages', async () => {
      const tenant = await inboxTenant(db);
      const conversationId = await seedConversation(tenant, 'c-1');
      await addMessage(tenant, conversationId, { content: 'TEST-ONLY visible' });
      await addMessage(tenant, conversationId, {
        origin: 'seller',
        isPrivate: true,
        content: 'TEST-ONLY private note',
      });
      await addMessage(tenant, conversationId, { isDeleted: true });
      await addMessage(tenant, conversationId, {
        origin: 'seller',
        deliveryStatus: 'failed',
        content: 'TEST-ONLY failed send',
      });
      await addMessage(tenant, conversationId, { content: '' });
      await addMessage(tenant, conversationId, { kind: 'media', content: 'TEST-ONLY caption' });
      const history = (await createAgentHistoryReader(db).readHistory({
        workspaceId: tenant.workspaceId,
        conversationId,
      })) as { text: string }[];
      expect(history.map(({ text }) => text)).toEqual(['TEST-ONLY visible']);
    });

    it('keeps the newest bounded window and cuts overlong text to the agent bound', async () => {
      const tenant = await inboxTenant(db);
      const conversationId = await seedConversation(tenant, 'c-1');
      for (let index = 0; index < MAX_HISTORY_MESSAGES + 3; index += 1) {
        await addMessage(tenant, conversationId, { content: `TEST-ONLY m${index}` });
      }
      await addMessage(tenant, conversationId, { content: 'x'.repeat(MAX_TEXT_LENGTH + 500) });
      const history = (await createAgentHistoryReader(db).readHistory({
        workspaceId: tenant.workspaceId,
        conversationId,
      })) as { text: string }[];
      expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
      expect(history.at(-1)!.text).toHaveLength(MAX_TEXT_LENGTH);
      expect(history[0]!.text).toBe('TEST-ONLY m4');
    });

    it('never returns messages of another workspace or conversation', async () => {
      const tenant = await inboxTenant(db);
      const other = await inboxTenant(db);
      const conversationId = await seedConversation(tenant, 'c-1');
      const siblingId = await seedConversation(tenant, 'c-2');
      const foreignId = await seedConversation(other, 'c-3');
      await addMessage(tenant, conversationId, { content: 'TEST-ONLY mine' });
      await addMessage(tenant, siblingId, { content: 'TEST-ONLY sibling' });
      await addMessage(other, foreignId, { content: 'TEST-ONLY foreign' });
      const reader = createAgentHistoryReader(db);
      const own = (await reader.readHistory({
        workspaceId: tenant.workspaceId,
        conversationId,
      })) as { text: string }[];
      expect(own.map(({ text }) => text)).toEqual(['TEST-ONLY mine']);
      expect(
        await reader.readHistory({ workspaceId: tenant.workspaceId, conversationId: foreignId })
      ).toEqual([]);
    });
  });

  describe('catalog resolver', () => {
    it('reports price, free stock (on hand minus reserved) and the workspace currency', async () => {
      const tenant = await orderTenant(db, 10);
      await db
        .update(productVariants)
        .set({ reserved: 3 })
        .where(eq(productVariants.id, tenant.variantId));
      await db
        .update(workspaces)
        .set({ currency: 'INR' })
        .where(eq(workspaces.id, tenant.workspaceId));
      const rows = await createAgentCatalogResolver(db).resolveVariants(tenant.workspaceId, [
        tenant.variantId,
      ]);
      expect(rows).toEqual([
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          status: 'active',
          productName: 'Cotton kurta',
          variantLabel: 'M / Blue',
          unitPriceMinor: 10_000,
          currency: 'INR',
          availableQuantity: 7,
        },
      ]);
    });

    it('reads an archived variant or an archived product as archived', async () => {
      const tenant = await orderTenant(db);
      const resolver = createAgentCatalogResolver(db);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      expect(
        (await resolver.resolveVariants(tenant.workspaceId, [tenant.variantId])) as {
          status: string;
        }[]
      ).toMatchObject([{ status: 'archived' }]);
      await db
        .update(productVariants)
        .set({ status: 'active' })
        .where(eq(productVariants.id, tenant.variantId));
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      expect(
        (await resolver.resolveVariants(tenant.workspaceId, [tenant.variantId])) as {
          status: string;
        }[]
      ).toMatchObject([{ status: 'archived' }]);
    });

    it('never returns a variant of another workspace, and returns nothing for no ids', async () => {
      const tenant = await orderTenant(db);
      const other = await orderTenant(db);
      const resolver = createAgentCatalogResolver(db);
      expect(await resolver.resolveVariants(tenant.workspaceId, [other.variantId])).toEqual([]);
      expect(await resolver.resolveVariants(tenant.workspaceId, [])).toEqual([]);
    });
  });
});
