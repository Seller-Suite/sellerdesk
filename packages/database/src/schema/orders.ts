import * as domain from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { customers, inboxConversations } from './inbox';
import { inList, matches } from './utils';
import { workspaceMembers, workspaces } from './workspaces';

const MAX = domain.MAX_MINOR_UNITS;

/** created_at and updated_at with the millisecond precision the inbox tables use. */
const rowTimestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
});

/** The tenant column every order table carries; the first column of every composite foreign key. */
const tenantColumn = () =>
  uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id);

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    name: text('name').notNull(),
    description: text('description'),
    category: text('category'),
    status: text('status', { enum: domain.CATALOG_STATUSES }).notNull().default('active'),
    version: integer('version').notNull().default(1),
    ...rowTimestamps(),
  },
  (t) => [
    unique('products_key_0').on(t.workspaceId, t.id),
    check('products_status_valid', inList('status', domain.CATALOG_STATUSES)),
    check(
      'products_rule_0',
      sql.raw(`char_length("name") between 1 and ${domain.PRODUCT_NAME_MAX_LENGTH}`)
    ),
    check(
      'products_rule_1',
      sql.raw(`char_length("description") <= ${domain.PRODUCT_DESCRIPTION_MAX_LENGTH}`)
    ),
    check(
      'products_rule_2',
      sql.raw(`char_length("category") between 1 and ${domain.PRODUCT_CATEGORY_MAX_LENGTH}`)
    ),
    index('products_idx_0').on(t.workspaceId, t.status),
  ]
).enableRLS();

/** A sellable variant. Stock lives here: on hand is physical, reserved is promised to orders. */
export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    productId: uuid('product_id').notNull(),
    sku: text('sku'),
    label: text('label'),
    salePriceMinor: integer('sale_price_minor').notNull(),
    purchasePriceMinor: integer('purchase_price_minor'),
    taxBasisPoints: integer('tax_basis_points').notNull().default(0),
    status: text('status', { enum: domain.CATALOG_STATUSES }).notNull().default('active'),
    onHand: integer('on_hand').notNull().default(0),
    reserved: integer('reserved').notNull().default(0),
    version: integer('version').notNull().default(1),
    ...rowTimestamps(),
  },
  (t) => [
    foreignKey({
      name: 'product_variants_product_id_fk',
      columns: [t.workspaceId, t.productId],
      foreignColumns: [products.workspaceId, products.id],
    }),
    unique('product_variants_key_0').on(t.workspaceId, t.id),
    unique('product_variants_catalog_price_key').on(
      t.workspaceId,
      t.productId,
      t.id,
      t.salePriceMinor
    ),
    uniqueIndex('product_variants_idx_0')
      .on(t.workspaceId, t.sku)
      .where(sql`sku is not null`),
    index('product_variants_idx_1').on(t.workspaceId, t.productId),
    check('product_variants_status_valid', inList('status', domain.CATALOG_STATUSES)),
    check(
      'product_variants_rule_0',
      sql.raw(`char_length("sku") between 1 and ${domain.SKU_MAX_LENGTH}`)
    ),
    check(
      'product_variants_rule_1',
      sql.raw(`char_length("label") between 1 and ${domain.ORDER_TEXT_MAX_LENGTH}`)
    ),
    check('product_variants_rule_2', sql.raw(`sale_price_minor between 0 and ${MAX}`)),
    check('product_variants_rule_3', sql.raw(`purchase_price_minor between 0 and ${MAX}`)),
    check(
      'product_variants_rule_4',
      sql.raw(`tax_basis_points between 0 and ${domain.BASIS_POINTS_MAX}`)
    ),
    check('product_variants_rule_5', sql`on_hand >= 0 and reserved >= 0 and reserved <= on_hand`),
    check('product_variants_rule_6', sql.raw(`on_hand <= ${MAX}`)),
  ]
).enableRLS();

/**
 * The durable record of one product create: which product an idempotency key made and a hash of the
 * request (workspace, acting member and canonical body) that made it. It keeps no body, member or
 * customer data, so a retry rebuilds its response from the product rows.
 */
export const productCreateRequests = pgTable(
  'product_create_requests',
  {
    workspaceId: tenantColumn(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    productId: uuid('product_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'product_create_requests_pk', columns: [t.workspaceId, t.idempotencyKey] }),
    foreignKey({
      name: 'product_create_requests_product_id_fk',
      columns: [t.workspaceId, t.productId],
      foreignColumns: [products.workspaceId, products.id],
    }),
    unique('product_create_requests_key_0').on(t.workspaceId, t.productId),
    check(
      'product_create_requests_rule_0',
      matches('idempotency_key', domain.IDEMPOTENCY_KEY_PATTERN)
    ),
    check('product_create_requests_rule_1', sql`request_hash ~ '^[0-9a-f]{64}$'`),
  ]
).enableRLS();

/** One counter row per workspace; `allocate_order_sequence` increments it atomically. */
export const orderCounters = pgTable(
  'order_counters',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id),
    nextSequence: integer('next_sequence').notNull().default(1),
    ...rowTimestamps(),
  },
  () => [check('order_counters_rule_0', sql`next_sequence >= 1`)]
).enableRLS();

/**
 * An order. Customer, totals, currency, number and shipping address are a snapshot fixed at
 * creation (a trigger refuses to change them), including the fulfilment method; only the four states and notes move afterwards.
 * `payment_status` is derived from the ledger: a deferred trigger requires it to equal the ledger at commit.
 */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    orderSequence: integer('order_sequence').notNull(),
    orderNumber: text('order_number').generatedAlwaysAs(
      sql`'ORD-' || case when order_sequence < 1000000 then lpad(order_sequence::text, 6, '0') else order_sequence::text end`
    ),
    customerId: uuid('customer_id').notNull(),
    conversationId: uuid('conversation_id'),
    currency: text('currency', { enum: domain.ORDER_CURRENCIES }).notNull(),
    status: text('status', { enum: domain.ORDER_STATUSES }).notNull().default('new'),
    // No default: the right initial value depends on the total (a zero-total order is paid), so the
    // inserter supplies it and a deferred trigger requires it to equal the ledger-derived status.
    paymentStatus: text('payment_status', { enum: domain.ORDER_PAYMENT_STATUSES }).notNull(),
    fulfilmentStatus: text('fulfilment_status', { enum: domain.ORDER_FULFILMENT_STATUSES })
      .notNull()
      .default('unfulfilled'),
    returnStatus: text('return_status', { enum: domain.ORDER_RETURN_STATUSES })
      .notNull()
      .default('none'),
    // How the order reaches the customer. The shipping-address columns below are filled exactly for the methods that need one.
    fulfilmentMethod: text('fulfilment_method', { enum: domain.FULFILMENT_METHODS })
      .notNull()
      .default(domain.DEFAULT_FULFILMENT_METHOD),
    subtotalMinor: integer('subtotal_minor').notNull(),
    discountMinor: integer('discount_minor').notNull(),
    taxMinor: integer('tax_minor').notNull(),
    shippingMinor: integer('shipping_minor').notNull(),
    totalMinor: integer('total_minor').notNull(),
    // The number of lines the order was created with; a deferred trigger keeps its lines equal to it, so none can be added later.
    lineCount: integer('line_count').notNull(),
    shipRecipientName: text('ship_recipient_name'),
    shipPhone: text('ship_phone'),
    shipLine1: text('ship_line1'),
    shipLine2: text('ship_line2'),
    shipCity: text('ship_city'),
    shipState: text('ship_state'),
    shipPostalCode: text('ship_postal_code'),
    shipCountry: text('ship_country'),
    notes: text('notes'),
    internalNote: text('internal_note'),
    // The creating member. A membership row is retained (and detached from its user) when a member leaves, so this stays valid.
    createdByMemberId: uuid('created_by_member_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    version: integer('version').notNull().default(1),
    ...rowTimestamps(),
  },
  (t) => [
    foreignKey({
      name: 'orders_customer_id_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }),
    foreignKey({
      name: 'orders_conversation_id_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }),
    foreignKey({
      name: 'orders_created_by_member_id_fk',
      columns: [t.workspaceId, t.createdByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('orders_key_0').on(t.workspaceId, t.id),
    unique('orders_key_1').on(t.workspaceId, t.orderSequence),
    unique('orders_key_2').on(t.workspaceId, t.idempotencyKey),
    unique('orders_key_3').on(t.workspaceId, t.orderNumber),
    index('orders_idx_0').on(t.workspaceId, t.status, t.createdAt.desc()),
    index('orders_idx_1').on(t.workspaceId, t.customerId, t.createdAt.desc()),
    check('orders_currency_valid', inList('currency', domain.ORDER_CURRENCIES)),
    check('orders_status_valid', inList('status', domain.ORDER_STATUSES)),
    check('orders_payment_status_valid', inList('payment_status', domain.ORDER_PAYMENT_STATUSES)),
    check(
      'orders_fulfilment_status_valid',
      inList('fulfilment_status', domain.ORDER_FULFILMENT_STATUSES)
    ),
    check('orders_return_status_valid', inList('return_status', domain.ORDER_RETURN_STATUSES)),
    check('orders_fulfilment_method_valid', inList('fulfilment_method', domain.FULFILMENT_METHODS)),
    // Courier and local delivery keep a full address snapshot; pickup and counter keep none, so no unneeded personal data is stored.
    check(
      'orders_address_by_method',
      sql`(fulfilment_method in ('courier', 'local_delivery')
          and ship_recipient_name is not null and ship_phone is not null and ship_line1 is not null
          and ship_city is not null and ship_state is not null and ship_postal_code is not null
          and ship_country is not null)
        or (fulfilment_method in ('pickup', 'counter')
          and ship_recipient_name is null and ship_phone is null and ship_line1 is null and ship_line2 is null
          and ship_city is null and ship_state is null and ship_postal_code is null and ship_country is null)`
    ),
    check('orders_rule_0', sql`order_sequence >= 1`),
    check(
      'orders_rule_1',
      sql.raw(
        `subtotal_minor between 0 and ${MAX} and discount_minor between 0 and ${MAX} and tax_minor between 0 and ${MAX} and shipping_minor between 0 and ${MAX} and total_minor between 0 and ${MAX}`
      )
    ),
    check(
      'orders_rule_2',
      sql`discount_minor <= subtotal_minor and total_minor = subtotal_minor - discount_minor + tax_minor + shipping_minor`
    ),
    check(
      'orders_rule_3',
      sql.raw(
        `char_length(ship_recipient_name) between 1 and ${domain.ADDRESS_NAME_MAX_LENGTH} and char_length(ship_line1) between 1 and ${domain.ORDER_TEXT_MAX_LENGTH} and char_length(ship_line2) between 1 and ${domain.ORDER_TEXT_MAX_LENGTH} and char_length(ship_city) between 1 and ${domain.ADDRESS_PART_MAX_LENGTH} and char_length(ship_state) between 1 and ${domain.ADDRESS_PART_MAX_LENGTH} and char_length(ship_postal_code) between 1 and ${domain.POSTAL_CODE_MAX_LENGTH}`
      )
    ),
    check('orders_rule_4', matches('ship_phone', domain.PHONE_E164_PATTERN)),
    check('orders_rule_5', matches('ship_country', domain.COUNTRY_CODE_PATTERN)),
    check(
      'orders_rule_6',
      sql.raw(
        `ship_country <> 'IN' or ship_postal_code ~ '${domain.INDIA_PIN_CODE_PATTERN.source}'`
      )
    ),
    check('orders_rule_7', sql.raw(`char_length(notes) <= ${domain.ORDER_NOTES_MAX_LENGTH}`)),
    check(
      'orders_rule_8',
      sql.raw(`char_length(internal_note) <= ${domain.ORDER_NOTES_MAX_LENGTH}`)
    ),
    check('orders_rule_9', matches('idempotency_key', domain.IDEMPOTENCY_KEY_PATTERN)),
    check('orders_rule_10', sql`request_hash ~ '^[0-9a-f]{64}$'`),
    check('orders_rule_11', sql.raw(`line_count between 1 and ${domain.ORDER_LINES_MAX}`)),
    // Mirrors the contract guards so a combination the services forbid can never be stored.
    check(
      'orders_state_combination',
      sql`(status = 'new' and fulfilment_status = 'unfulfilled')
        or (status = 'confirmed' and fulfilment_status in ('unfulfilled', 'packed'))
        or (status = 'processing' and fulfilment_status in ('unfulfilled', 'packed', 'shipped'))
        or (status = 'shipped' and fulfilment_status in ('shipped', 'delivered', 'rto'))
        or (status = 'delivered' and fulfilment_status = 'delivered')
        or (status = 'cancelled' and fulfilment_status = 'unfulfilled')
        or (status = 'returned' and fulfilment_status in ('delivered', 'rto') and return_status in ('received', 'closed'))`
    ),
    check(
      'orders_return_requires_parcel',
      sql`return_status = 'none' or fulfilment_status in ('delivered', 'rto')`
    ),
  ]
).enableRLS();

/** An immutable line snapshot: names, price, discount and tax as sold; catalog edits never rewrite it. */
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    orderId: uuid('order_id').notNull(),
    position: integer('position').notNull(),
    variantId: uuid('variant_id').notNull(),
    productName: text('product_name').notNull(),
    variantLabel: text('variant_label'),
    sku: text('sku'),
    quantity: integer('quantity').notNull(),
    unitPriceMinor: integer('unit_price_minor').notNull(),
    purchasePriceMinor: integer('purchase_price_minor'),
    taxBasisPoints: integer('tax_basis_points').notNull(),
    discountMinor: integer('discount_minor').notNull(),
    grossMinor: integer('gross_minor').notNull(),
    netMinor: integer('net_minor').notNull(),
    taxMinor: integer('tax_minor').notNull(),
    totalMinor: integer('total_minor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'order_items_order_id_fk',
      columns: [t.workspaceId, t.orderId],
      foreignColumns: [orders.workspaceId, orders.id],
    }),
    foreignKey({
      name: 'order_items_variant_id_fk',
      columns: [t.workspaceId, t.variantId],
      foreignColumns: [productVariants.workspaceId, productVariants.id],
    }),
    unique('order_items_key_0').on(t.workspaceId, t.id),
    unique('order_items_key_1').on(t.workspaceId, t.orderId, t.position),
    // Target of the stock movement foreign key, which pins a movement's variant to its line's variant.
    unique('order_items_key_2').on(t.workspaceId, t.id, t.variantId),
    index('order_items_idx_0').on(t.workspaceId, t.variantId),
    check('order_items_rule_0', sql.raw(`position between 1 and ${domain.ORDER_LINES_MAX}`)),
    check(
      'order_items_rule_1',
      sql.raw(`quantity between 1 and ${domain.ORDER_LINE_QUANTITY_MAX}`)
    ),
    check(
      'order_items_rule_2',
      sql.raw(
        `unit_price_minor between 0 and ${MAX} and discount_minor between 0 and ${MAX} and gross_minor between 0 and ${MAX} and net_minor between 0 and ${MAX} and tax_minor between 0 and ${MAX} and total_minor between 0 and ${MAX} and (purchase_price_minor is null or purchase_price_minor between 0 and ${MAX})`
      )
    ),
    check(
      'order_items_rule_3',
      sql.raw(`tax_basis_points between 0 and ${domain.BASIS_POINTS_MAX}`)
    ),
    // The server's canonical arithmetic, enforced in bigint so no intermediate value overflows.
    check(
      'order_items_rule_4',
      sql`gross_minor::bigint = unit_price_minor::bigint * quantity::bigint
        and discount_minor <= gross_minor
        and net_minor = gross_minor - discount_minor
        and tax_minor::bigint = (net_minor::bigint * tax_basis_points::bigint + 5000) / 10000
        and total_minor::bigint = net_minor::bigint + tax_minor::bigint`
    ),
    check(
      'order_items_rule_5',
      sql.raw(
        `char_length(product_name) between 1 and ${domain.ORDER_TEXT_MAX_LENGTH} and char_length(variant_label) between 1 and ${domain.ORDER_TEXT_MAX_LENGTH} and char_length(sku) between 1 and ${domain.ORDER_TEXT_MAX_LENGTH}`
      )
    ),
  ]
).enableRLS();

/**
 * Append-only stock history. A non-adjustment row is one reserve, release, deduct or restock for
 * one order line, applied exactly once; an adjustment is a signed count correction with a reason.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    variantId: uuid('variant_id').notNull(),
    orderItemId: uuid('order_item_id'),
    kind: text('kind', { enum: domain.STOCK_LEDGER_KINDS }).notNull(),
    quantity: integer('quantity').notNull(),
    inspected: boolean('inspected').notNull().default(false),
    reason: text('reason'),
    createdByMemberId: uuid('created_by_member_id'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'stock_movements_variant_id_fk',
      columns: [t.workspaceId, t.variantId],
      foreignColumns: [productVariants.workspaceId, productVariants.id],
    }),
    // Composite so a line's movement must name the line's own variant (MATCH SIMPLE: an adjustment has no line and skips it).
    foreignKey({
      name: 'stock_movements_order_item_variant_id_fk',
      columns: [t.workspaceId, t.orderItemId, t.variantId],
      foreignColumns: [orderItems.workspaceId, orderItems.id, orderItems.variantId],
    }),
    foreignKey({
      name: 'stock_movements_created_by_member_id_fk',
      columns: [t.workspaceId, t.createdByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    // Lets a request record point at a movement through a composite, tenant-safe foreign key.
    unique('stock_movements_key_0').on(t.workspaceId, t.id),
    uniqueIndex('stock_movements_idx_0')
      .on(t.workspaceId, t.orderItemId, t.kind)
      .where(sql`order_item_id is not null`),
    index('stock_movements_idx_1').on(t.workspaceId, t.variantId, t.createdAt.desc()),
    // Stock history keyset reads order by "created_at desc, id desc" (so NULLS FIRST). These two indexes match
    // that order exactly, for the whole workspace and for one variant; idx_1 is NULLS LAST and cannot serve it.
    index('stock_movements_idx_2').on(
      t.workspaceId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst()
    ),
    index('stock_movements_idx_3').on(
      t.workspaceId,
      t.variantId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst()
    ),
    check('stock_movements_kind_valid', inList('kind', domain.STOCK_LEDGER_KINDS)),
    check(
      'stock_movements_rule_0',
      sql.raw(
        `(kind = 'adjustment' and order_item_id is null and quantity <> 0 and abs(quantity) <= ${MAX}) or (kind <> 'adjustment' and order_item_id is not null and quantity between 1 and ${domain.ORDER_LINE_QUANTITY_MAX})`
      )
    ),
    check('stock_movements_rule_1', sql`kind <> 'restock' or inspected`),
    // An adjustment always carries a reason and every other movement never does.
    check('stock_movements_rule_2', sql`(kind = 'adjustment') = (reason is not null)`),
    // A reason, when present, is 1 to the maximum length and not only whitespace.
    check(
      'stock_movements_rule_3',
      sql.raw(
        `reason is null or (char_length(reason) between 1 and ${domain.STOCK_REASON_MAX_LENGTH} and reason ~ '[^[:space:]]')`
      )
    ),
  ]
).enableRLS();

/**
 * The durable record of one manual stock adjustment: which movement an idempotency key made and a hash
 * of the request (workspace, acting member, variant, quantity and reason) that made it. It keeps no
 * reason, member or customer data, so a retry rebuilds its response from the movement and variant rows.
 */
export const stockAdjustmentRequests = pgTable(
  'stock_adjustment_requests',
  {
    workspaceId: tenantColumn(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    movementId: uuid('movement_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'stock_adjustment_requests_pk',
      columns: [t.workspaceId, t.idempotencyKey],
    }),
    foreignKey({
      name: 'stock_adjustment_requests_movement_id_fk',
      columns: [t.workspaceId, t.movementId],
      foreignColumns: [stockMovements.workspaceId, stockMovements.id],
    }),
    unique('stock_adjustment_requests_key_0').on(t.workspaceId, t.movementId),
    check(
      'stock_adjustment_requests_rule_0',
      matches('idempotency_key', domain.IDEMPOTENCY_KEY_PATTERN)
    ),
    check('stock_adjustment_requests_rule_1', sql`request_hash ~ '^[0-9a-f]{64}$'`),
  ]
).enableRLS();

/**
 * Append-only money ledger: a payment or refund per row, never edited. A before-insert trigger
 * refuses an overpayment or a refund above the net paid; an after-insert trigger keeps
 * `orders.payment_status` in step with the rows that were actually inserted.
 */
export const orderPaymentEntries = pgTable(
  'order_payment_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: tenantColumn(),
    orderId: uuid('order_id').notNull(),
    kind: text('kind', { enum: domain.PAYMENT_LEDGER_KINDS }).notNull(),
    amountMinor: integer('amount_minor').notNull(),
    method: text('method', { enum: domain.PAYMENT_METHODS }).notNull(),
    reference: text('reference'),
    // The recording member; retained through member removal like orders.created_by_member_id.
    recordedByMemberId: uuid('recorded_by_member_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'order_payment_entries_order_id_fk',
      columns: [t.workspaceId, t.orderId],
      foreignColumns: [orders.workspaceId, orders.id],
    }),
    foreignKey({
      name: 'order_payment_entries_recorded_by_member_id_fk',
      columns: [t.workspaceId, t.recordedByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('order_payment_entries_key_0').on(t.workspaceId, t.idempotencyKey),
    index('order_payment_entries_idx_0').on(t.workspaceId, t.orderId, t.recordedAt),
    check('order_payment_entries_kind_valid', inList('kind', domain.PAYMENT_LEDGER_KINDS)),
    check('order_payment_entries_method_valid', inList('method', domain.PAYMENT_METHODS)),
    check('order_payment_entries_rule_0', sql.raw(`amount_minor between 1 and ${MAX}`)),
    check(
      'order_payment_entries_rule_1',
      sql.raw(`char_length(reference) between 1 and ${domain.PAYMENT_REFERENCE_MAX_LENGTH}`)
    ),
    check(
      'order_payment_entries_rule_2',
      matches('idempotency_key', domain.IDEMPOTENCY_KEY_PATTERN)
    ),
    check('order_payment_entries_rule_3', sql`request_hash ~ '^[0-9a-f]{64}$'`),
  ]
).enableRLS();
