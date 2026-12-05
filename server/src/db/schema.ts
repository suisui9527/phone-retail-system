import { boolean, integer, numeric, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';

const id = () => uuid('id').defaultRandom().primaryKey();
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
const tenantId = () => uuid('tenant_id').notNull();

export const tenants = pgTable('tenants', {
  id: id(),
  name: varchar('name', { length: 255 }).notNull(),
  contact: varchar('contact', { length: 255 }),
  phone: varchar('phone', { length: 50 }),
  createdAt: createdAt(),
});

export const accounts = pgTable('accounts', {
  id: id(),
  tenantId: uuid('tenant_id'),
  username: varchar('username', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  role: varchar('role', { length: 32 }).notNull(), // 'super_admin' | 'tenant_admin'
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  id: id(),
  token: varchar('token', { length: 255 }).notNull().unique(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  role: varchar('role', { length: 32 }).notNull(),
  tenantId: uuid('tenant_id'),
  viewingTenantId: uuid('viewing_tenant_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const stores = pgTable('stores', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  address: varchar('address', { length: 500 }),
  phone: varchar('phone', { length: 50 }),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const staff = pgTable('staff', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').references(() => stores.id),
  name: varchar('name', { length: 255 }).notNull(),
  role: varchar('role', { length: 32 }).notNull(), // 'admin' | 'clerk'
  phone: varchar('phone', { length: 50 }),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const products = pgTable(
  'products',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    name: varchar('name', { length: 255 }).notNull(),
    spec: varchar('spec', { length: 500 }),
    barcode: varchar('barcode', { length: 255 }),
    brand: varchar('brand', { length: 255 }),
    category: varchar('category', { length: 32 }).notNull(), // 手机|平板|配件|穿戴设备|服务|其他
    costPrice: numeric('cost_price', { precision: 12, scale: 2 }).default('0').notNull(),
    retailPrice: numeric('retail_price', { precision: 12, scale: 2 }).default('0').notNull(),
    serialManaged: boolean('serial_managed').default(false).notNull(),
    active: boolean('active').default(true).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('products_tenant_barcode_unique').on(t.tenantId, t.barcode)],
);

export const stock = pgTable(
  'stock',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    storeId: uuid('store_id').notNull().references(() => stores.id),
    productId: uuid('product_id').notNull().references(() => products.id),
    qty: integer('qty').default(0).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('stock_store_product_unique').on(t.storeId, t.productId)],
);

export const serials = pgTable(
  'serials',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    storeId: uuid('store_id').notNull().references(() => stores.id),
    productId: uuid('product_id').notNull().references(() => products.id),
    serial: varchar('serial', { length: 255 }).notNull(),
    status: varchar('status', { length: 32 }).default('in_stock').notNull(), // in_stock | sold
    orderId: uuid('order_id'),
    purchaseId: uuid('purchase_id'),
    createdAt: createdAt(),
  },
  (t) => [unique('serials_tenant_serial_unique').on(t.tenantId, t.serial)],
);

export const purchases = pgTable('purchases', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  supplier: varchar('supplier', { length: 255 }),
  remark: text('remark'),
  totalCost: numeric('total_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  createdAt: createdAt(),
  createdBy: uuid('created_by'),
});

export const purchaseItems = pgTable('purchase_items', {
  id: id(),
  purchaseId: uuid('purchase_id').notNull().references(() => purchases.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: integer('qty').notNull(),
  costPrice: numeric('cost_price', { precision: 12, scale: 2 }).notNull(),
});

export const orders = pgTable('orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  orderNo: varchar('order_no', { length: 64 }).notNull().unique(),
  memberId: uuid('member_id'),
  subtotal: numeric('subtotal', { precision: 12, scale: 2 }).default('0').notNull(),
  discount: numeric('discount', { precision: 12, scale: 2 }).default('0').notNull(),
  pointsUsed: integer('points_used').default(0).notNull(),
  pointsEarned: integer('points_earned').default(0).notNull(),
  total: numeric('total', { precision: 12, scale: 2 }).default('0').notNull(),
  payMethod: varchar('pay_method', { length: 64 }),
  status: varchar('status', { length: 32 }).default('paid').notNull(), // paid | voided
  createdAt: createdAt(),
  createdBy: uuid('created_by'),
});

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: integer('qty').notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).notNull(),
  serial: varchar('serial', { length: 255 }),
});

export const members = pgTable(
  'members',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    name: varchar('name', { length: 255 }).notNull(),
    phone: varchar('phone', { length: 50 }).notNull(),
    tier: varchar('tier', { length: 32 }).default('普通会员').notNull(),
    points: integer('points').default(0).notNull(),
    balance: numeric('balance', { precision: 12, scale: 2 }).default('0').notNull(),
    totalSpent: numeric('total_spent', { precision: 12, scale: 2 }).default('0').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('members_tenant_phone_unique').on(t.tenantId, t.phone)],
);

export const stockMovements = pgTable('stock_movements', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  type: varchar('type', { length: 32 }).notNull(), // purchase|sale|void|stocktake|opening|transfer_out|transfer_in
  qtyChange: integer('qty_change').notNull(),
  serial: varchar('serial', { length: 255 }),
  refId: uuid('ref_id'),
  remark: text('remark'),
  createdAt: createdAt(),
});
