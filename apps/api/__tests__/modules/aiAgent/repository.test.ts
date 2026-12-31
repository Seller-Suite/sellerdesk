import { MAX_TEXT_LENGTH } from '../../../src/modules/aiAgent/constants';
import {
  createAgentCatalogResolver,
  createAgentConversationAccess,
  createAgentHistoryReader,
} from '../../../src/modules/aiAgent/repository';
import { createFakeDatabase } from '../../utils/fakeDatabase';
import { WORKSPACE_ID } from '../../utils/workspaceTestApp';

const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const VARIANT_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e';

describe('AI copilot repository mapping (SQL is checked in __tests__/db/aiAgentRepository)', () => {
  it('reports access only when the conversation row exists', async () => {
    const found = createAgentConversationAccess(createFakeDatabase([[{ id: CONVERSATION_ID }]]).db);
    expect(await found({ workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID })).toBe(true);
    const missing = createAgentConversationAccess(createFakeDatabase([[]]).db);
    expect(await missing({ workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID })).toBe(
      false
    );
  });

  it('maps newest-first rows to oldest-first roles and cuts text to the agent bound', async () => {
    const base = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };
    const { db } = createFakeDatabase([
      [
        { ...base, origin: 'seller', content: 'x'.repeat(MAX_TEXT_LENGTH + 10) },
        { ...base, origin: 'native_echo', content: 'TEST-ONLY echo' },
        { ...base, origin: 'customer', content: 'TEST-ONLY hello' },
      ],
    ]);
    const history = await createAgentHistoryReader(db).readHistory({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
    });
    expect(history).toEqual([
      { ...base, role: 'customer', text: 'TEST-ONLY hello' },
      { ...base, role: 'seller', text: 'TEST-ONLY echo' },
      { ...base, role: 'seller', text: 'x'.repeat(MAX_TEXT_LENGTH) },
    ]);
  });

  it('maps catalog rows to free stock and archived status, and skips the query for no ids', async () => {
    const row = {
      workspaceId: WORKSPACE_ID,
      variantId: VARIANT_ID,
      variantStatus: 'active',
      productStatus: 'active',
      productName: 'TEST-ONLY Kurta',
      variantLabel: null,
      unitPriceMinor: 100,
      currency: 'INR',
      onHand: 5,
      reserved: 2,
    };
    const { db, calls } = createFakeDatabase([
      [
        row,
        { ...row, productStatus: 'archived', onHand: 1, reserved: 1 },
        { ...row, variantStatus: 'archived', onHand: 0, reserved: 0 },
      ],
    ]);
    const resolver = createAgentCatalogResolver(db);
    expect(await resolver.resolveVariants(WORKSPACE_ID, [])).toEqual([]);
    expect(calls).toHaveLength(0);
    const rows = (await resolver.resolveVariants(WORKSPACE_ID, [VARIANT_ID])) as {
      status: string;
      availableQuantity: number;
    }[];
    expect(rows.map(({ status, availableQuantity }) => [status, availableQuantity])).toEqual([
      ['active', 3],
      ['archived', 0],
      ['archived', 0],
    ]);
  });

  it('never reports negative free stock', async () => {
    const { db } = createFakeDatabase([
      [
        {
          workspaceId: WORKSPACE_ID,
          variantId: VARIANT_ID,
          variantStatus: 'active',
          productStatus: 'active',
          productName: 'TEST-ONLY Kurta',
          variantLabel: 'M',
          unitPriceMinor: 100,
          currency: 'INR',
          onHand: 1,
          reserved: 4,
        },
      ],
    ]);
    const [row] = (await createAgentCatalogResolver(db).resolveVariants(WORKSPACE_ID, [
      VARIANT_ID,
    ])) as { availableQuantity: number }[];
    expect(row!.availableQuantity).toBe(0);
  });
});
