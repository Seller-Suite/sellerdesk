// Synthetic, TEST-ONLY API fixtures for the local web runtime check. Every name, number and address is fake.
// Plain data only (no TypeScript-only syntax beyond annotations), so Node can load this file directly as well as Jest.
// The app validates each body with the same contract schemas it uses in production, so a drifted fixture shows up as an error state.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const WORKSPACE_ID = uuid(1);
export const ORDER_ID = uuid(11);
export const PRODUCT_ID = uuid(21);
export const VARIANT_ID = uuid(31);
export const OUT_OF_STOCK_VARIANT_ID = uuid(32);
export const MEMBER_ID = uuid(41);
export const OTHER_MEMBER_ID = uuid(42);
export const CUSTOMER_ID = uuid(71);

export const SESSION = {
  session: {
    id: 'TEST-ONLY-session',
    userId: 'TEST-ONLY-user',
    token: 'TEST-ONLY-token',
    expiresAt: '2027-12-31T00:00:00.000Z',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
  },
  user: {
    id: 'TEST-ONLY-user',
    name: 'TEST-ONLY Member',
    email: 'member@example.test',
    emailVerified: true,
    image: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
};

const READ_PERMISSIONS = ['inbox.read', 'products.read', 'orders.read', 'members.view'];
const WRITE_PERMISSIONS = [...READ_PERMISSIONS, 'products.write'];

/** How a run varies the synthetic member and server: read-only or write-permitted, write gates on or off, full or masked ledger. */
export type FixtureOptions = {
  member?: 'read' | 'write';
  gate?: 'on' | 'off';
  ledger?: 'full' | 'masked';
};

/** The workspace list for one member kind. */
function buildWorkspaces(member: 'read' | 'write') {
  return {
    workspaces: [
      {
        id: WORKSPACE_ID,
        name: 'Acme',
        timezone: 'Asia/Kolkata',
        role: 'agent',
        permissions: member === 'write' ? WRITE_PERMISSIONS : READ_PERMISSIONS,
      },
    ],
  };
}

export const WORKSPACES = buildWorkspaces('read');

/** The server's write-capability answer: every flag follows the one gate switch, and the permissions match the member's. */
function buildWriteCapabilities(gate: 'on' | 'off') {
  return {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    currency: 'INR',
    permissions: WRITE_PERMISSIONS,
    canCreateOrder: false,
    canCreateProduct: gate === 'on',
    canAdjustStock: gate === 'on',
  };
}

const ORDER_DETAIL = {
  id: ORDER_ID,
  version: 3,
  orderNumber: 'ORD-000101',
  customerId: CUSTOMER_ID,
  conversationId: null,
  currency: 'INR',
  status: 'shipped',
  paymentStatus: 'partially_paid',
  fulfilmentStatus: 'shipped',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [
    {
      lineId: uuid(81),
      variantId: VARIANT_ID,
      productName: 'TEST-ONLY Linen shirt',
      variantLabel: 'Blue / M',
      sku: 'LIN-BLU-M',
      quantity: 2,
      unitPriceMinor: 12000,
      taxBasisPoints: 0,
      discountMinor: 0,
      grossMinor: 24000,
      netMinor: 24000,
      taxMinor: 0,
      totalMinor: 24000,
    },
  ],
  totals: {
    subtotalMinor: 24000,
    discountMinor: 0,
    taxMinor: 0,
    shippingMinor: 0,
    totalMinor: 24000,
  },
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550101',
    line1: 'TEST-ONLY 1 Example Road',
    city: 'TEST City',
    state: 'TS',
    postalCode: '00000',
    country: 'US',
  },
  notes: null,
  createdAt: '2026-12-28T09:00:00.000Z',
  updatedAt: '2026-12-29T09:00:00.000Z',
  payment: { paidMinor: 20000, refundedMinor: 5000, netPaidMinor: 15000, remainingMinor: 9000 },
};

const ORDER_LIST_ROW = {
  id: ORDER_ID,
  orderNumber: ORDER_DETAIL.orderNumber,
  customerId: CUSTOMER_ID,
  conversationId: null,
  currency: 'INR',
  status: 'shipped',
  paymentStatus: 'partially_paid',
  fulfilmentStatus: 'shipped',
  returnStatus: 'none',
  lineCount: 1,
  unitCount: 2,
  totalMinor: 24000,
  payment: ORDER_DETAIL.payment,
  createdAt: ORDER_DETAIL.createdAt,
  updatedAt: ORDER_DETAIL.updatedAt,
};

const PRODUCT = {
  id: PRODUCT_ID,
  name: 'TEST-ONLY Linen shirt',
  description: 'TEST-ONLY description',
  category: 'TEST-ONLY Apparel',
  version: 1,
};

const IN_STOCK_VARIANT = {
  id: VARIANT_ID,
  productId: PRODUCT_ID,
  productName: 'TEST-ONLY Linen shirt',
  sku: 'LIN-BLU-M',
  label: 'Blue / M',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};

const OUT_OF_STOCK_VARIANT = {
  ...IN_STOCK_VARIANT,
  id: OUT_OF_STOCK_VARIANT_ID,
  sku: 'LIN-RED-L',
  label: 'Red / L',
  onHand: 0,
  reserved: 0,
  available: 0,
};

const STOCK_MOVEMENT = {
  id: uuid(61),
  kind: 'deduct',
  source: 'order',
  occurredAt: '2026-12-30T10:00:00.000Z',
  variant: {
    id: VARIANT_ID,
    productId: PRODUCT_ID,
    productName: 'TEST-ONLY Linen shirt',
    variantLabel: 'Blue / M',
    sku: 'LIN-BLU-M',
  },
  onHandDelta: -2,
  reservedDelta: -2,
  availableDelta: 0,
  availableBefore: null,
  availableAfter: null,
  order: { id: ORDER_ID, orderNumber: 'ORD-000101' },
  actor: { memberId: MEMBER_ID, displayName: 'TEST-ONLY actor' },
  note: null,
};

const CUSTOMERS = [
  { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Asha Buyer', phoneLast4: '0001' },
  { customerId: uuid(72), displayName: 'TEST-ONLY Ravi Buyer', phoneLast4: null },
];

const CUSTOMER_DETAIL = {
  ...CUSTOMERS[0],
  channels: ['whatsapp'],
  customerSince: '2026-01-15T10:00:00.000Z',
  tags: ['TEST-VIP'],
  orders: {
    totalOrders: 2,
    totalSpentMinor: 250050,
    currency: 'INR',
    recent: [
      {
        orderId: ORDER_ID,
        orderNumber: 'ORD-000101',
        status: 'shipped',
        placedAt: '2026-12-28T09:00:00.000Z',
        totalMinor: 24000,
        currency: 'INR',
      },
    ],
  },
};

const MEMBER_ROSTER = {
  workspaceId: WORKSPACE_ID,
  currentMemberId: MEMBER_ID,
  writesEnabled: false,
  members: [
    {
      id: MEMBER_ID,
      displayName: 'TEST-ONLY Member',
      role: 'agent',
      joinedAt: '2026-11-01T00:00:00.000Z',
      version: '1',
      isCurrent: true,
      assignableRoles: [],
      canRemove: false,
    },
    {
      id: OTHER_MEMBER_ID,
      displayName: 'TEST-ONLY Owner',
      role: 'owner',
      joinedAt: '2026-10-01T00:00:00.000Z',
      version: '1',
      isCurrent: false,
      assignableRoles: [],
      canRemove: false,
    },
  ],
};

const PAYMENT_HISTORY = {
  items: [
    {
      id: uuid(51),
      kind: 'payment',
      amountMinor: 15000,
      method: 'upi',
      recordedByMemberId: MEMBER_ID,
      recordedAt: '2026-12-28T10:00:00.000Z',
    },
  ],
  nextCursor: null,
};

/** The ledger answer: full rows, or rows with the optional order, actor and note withheld and their access flags off. */
function buildStockHistory(ledger: 'full' | 'masked') {
  if (ledger === 'full') {
    return {
      items: [STOCK_MOVEMENT],
      access: { order: true, actor: true, note: true },
      nextCursor: null,
    };
  }
  return {
    items: [{ ...STOCK_MOVEMENT, order: null, actor: null, note: null }],
    access: { order: false, actor: false, note: false },
    nextCursor: null,
  };
}

/** Answers one read-only synthetic API request, or returns undefined when the fixture has no answer for it. */
export function answerApiRequest(
  method: string,
  pathname: string,
  { member = 'read', gate = 'off', ledger = 'full' }: FixtureOptions = {}
): unknown {
  if (method === 'GET' && pathname === '/api/auth/get-session') return SESSION;
  if (method === 'GET' && pathname === '/api/workspaces') return buildWorkspaces(member);

  const match = /^\/api\/workspaces\/([^/]+)\/(.+)$/.exec(pathname);
  if (!match || match[1] !== WORKSPACE_ID) return undefined;
  const route = match[2];

  if (method === 'GET' && route === 'orders') return { items: [ORDER_LIST_ROW], nextCursor: null };
  if (method === 'GET' && route === `orders/${ORDER_ID}`) return { order: ORDER_DETAIL };
  if (method === 'GET' && route === `orders/${ORDER_ID}/payment-history`) return PAYMENT_HISTORY;
  if (method === 'GET' && route === 'products') return { items: [PRODUCT], cursor: null };
  if (method === 'GET' && route === 'products/variants') {
    return { items: [IN_STOCK_VARIANT, OUT_OF_STOCK_VARIANT], cursor: null };
  }
  if (method === 'GET' && route === 'inventory/stock-movements') return buildStockHistory(ledger);
  if (method === 'GET' && route === 'write-capabilities' && member === 'write') {
    return buildWriteCapabilities(gate);
  }
  if (method === 'POST' && route === 'customers/search') {
    return { items: CUSTOMERS, nextCursor: null };
  }
  if (method === 'GET' && route === `customers/${CUSTOMER_ID}`) return CUSTOMER_DETAIL;
  if (method === 'GET' && route === 'members/management') return MEMBER_ROSTER;
  return undefined;
}
