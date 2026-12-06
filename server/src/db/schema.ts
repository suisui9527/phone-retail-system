import { bigint, boolean, date, integer, jsonb, numeric, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';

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
  role: varchar('role', { length: 32 }).notNull(), // 'super_admin' | 'tenant_admin' | 'store_admin'
  storeId: uuid('store_id'), // 仅 store_admin：绑定的门店（一账号一店）
  roleId: uuid('role_id'), // 绑定的自定义角色（第七批 roles 表）；空 = 不按角色矩阵收口
  extraStoreIds: text('extra_store_ids').default('').notNull(), // 额外授权门店 id 的 JSON 数组（第七批，门店账号多店授权）
  expiresAt: timestamp('expires_at', { withTimezone: true }), // 账号到期时间（第七批）；空 = 不到期
  active: boolean('active').default(true).notNull(), // 停用后不可登录、已有会话失效
  createdAt: createdAt(),
});

/* 自定义角色与权限矩阵（第七批）：permissions 为 JSON 文本
 * { modules: { <tabKey>: boolean }, ops: { checkout, void, refund, price, export } }。
 * 账号绑了角色才按矩阵收口；不绑保持原有行为。 */
export const roles = pgTable(
  'roles',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    name: varchar('name', { length: 64 }).notNull(),
    permissions: text('permissions').default('{}').notNull(),
    active: boolean('active').default(true).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('roles_tenant_name_unique').on(t.tenantId, t.name)],
);

/* 组织层级实体（第七批）：大区 kind='region'，小区 kind='district'（parent_id 指向所属大区）。 */
export const regions = pgTable('regions', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 128 }).notNull(),
  kind: varchar('kind', { length: 16 }).default('region').notNull(),
  parentId: uuid('parent_id'),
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
  region: varchar('region', { length: 255 }), // 大区（报表维度）
  district: varchar('district', { length: 255 }), // 小区（报表维度）
  regionId: uuid('region_id'), // 大区实体（第七批 regions 表）；保存时同步 region 文本，报表维度不变
  districtId: uuid('district_id'), // 小区实体（第七批）
  isWarehouse: boolean('is_warehouse').default(false).notNull(), // 总仓标记（第十四批）：每商户一个，系统自动建；不出现在 POS 开单与门店账号绑定里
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
  employeeNo: varchar('employee_no', { length: 64 }), // 工号（可选）
  recogCode: varchar('recog_code', { length: 64 }), // 识别码（商户内唯一，可空，不作登录账号）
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
    assessCostPrice: numeric('assess_cost_price', { precision: 12, scale: 2 }), // 考核成本价（第八批双成本第二步）；空 = 按实际成本考核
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

/* 门店级移动加权平均成本（第十七批）：非串码商品按门店维护。
 * 采购入库时按 (旧均价×旧库存 + 入库单价×入库数量) ÷ 入库后库存 更新；
 * 结账成本快照的非串码行改取此均价（串码行仍逐台取入库批次成本）。
 * 迁移 0017 用「同店最近批次 → 全商户最近批次 → 商品成本价」给存量库存播种。 */
export const storeAvgCosts = pgTable(
  'store_avg_costs',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    storeId: uuid('store_id').notNull().references(() => stores.id),
    productId: uuid('product_id').notNull().references(() => products.id),
    avgCost: numeric('avg_cost', { precision: 14, scale: 4 }).default('0').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique('store_avg_costs_store_product_unique').on(t.storeId, t.productId)],
);

/* 成本调整记录（第十八批）：价保单/成本调整单办理后落地的成本调减痕迹，可追溯。
 * kind='serial'：逐台串码调减（amount=该台实际调减额，结账串码成本=入库批次成本−该串码累计调减， floor 0）；
 * kind='avg'：非串码按在库数量调减门店均价（amount=总调减额，before/after 为调整前后均价）。
 * 实际成本口径 = 采购成本 − 供应商价保 − 成本调整；历史订单已快照成本不回溯。 */
export const costAdjustments = pgTable('cost_adjustments', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  kind: varchar('kind', { length: 16 }).default('serial').notNull(), // serial 逐台 | avg 均价
  serialId: uuid('serial_id'),
  serial: varchar('serial', { length: 255 }).default('').notNull(),
  docId: uuid('doc_id'), // 来源单据（pur_cashbacks.id）
  docNo: varchar('doc_no', { length: 32 }).default('').notNull(),
  bizType: varchar('biz_type', { length: 16 }).default('price').notNull(), // price 价保 | adjust 成本调整
  qty: integer('qty').default(1).notNull(),
  unitAmount: numeric('unit_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 单台/单件调减额（元）
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(), // 实际调减总额（元，成本触底时小于名义额）
  beforeCost: numeric('before_cost', { precision: 14, scale: 4 }), // 调整前单台成本/均价
  afterCost: numeric('after_cost', { precision: 14, scale: 4 }), // 调整后单台成本/均价
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

export const serials = pgTable(
  'serials',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    storeId: uuid('store_id').notNull().references(() => stores.id),
    productId: uuid('product_id').notNull().references(() => products.id),
    serial: varchar('serial', { length: 255 }).notNull(),
    status: varchar('status', { length: 32 }).default('in_stock').notNull(), // in_stock | sold | missing | returned
    // 业务状态细分（第十九批）：'' 无 | in_transit 在途（调拨/退库待确认） | returning 退货中（采购退货待确认）
    // | aftersales 售后中（售后单未完结） | scrapped 已报损（盘点盘亏确认，与 status=missing 同步置位）。
    // status 仍是库存账面状态（不改既有口径），biz_status 是叠加的业务态；有效状态标签见 common.serialStatusLabel。
    bizStatus: varchar('biz_status', { length: 32 }).default('').notNull(),
    // 机器类型（第二十一批）：sale 销售机 | display 陈列机 | spare 备用机，可经商户配置扩展；
    // 类型只由「转类型单」审核通过后变更，成本不变。陈列机禁售/禁调拨由商户开关控制（默认开）。
    unitType: varchar('unit_type', { length: 32 }).default('sale').notNull(),
    orderId: uuid('order_id'),
    purchaseId: uuid('purchase_id'),
    createdAt: createdAt(),
  },
  (t) => [unique('serials_tenant_serial_unique').on(t.tenantId, t.serial)],
);

/* 串码状态变更事件（第十九批）：biz_status 每次变更留一条，串码轨迹页合并展示。 */
export const serialStatusEvents = pgTable('serial_status_events', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  serialId: uuid('serial_id'),
  serial: varchar('serial', { length: 255 }).notNull(),
  fromLabel: varchar('from_label', { length: 32 }).default('').notNull(),
  toLabel: varchar('to_label', { length: 32 }).default('').notNull(),
  sourceType: varchar('source_type', { length: 32 }).default('').notNull(), // transfer|return_order|purchase_return|stocktake|aftersales
  sourceId: uuid('source_id'),
  remark: text('remark'),
  createdAt: createdAt(),
});

/* 转类型单（第二十一批）：串码机器类型转换（销售机/陈列机/备用机），提交→审核通过才生效，成本不变。 */
export const serialTypeConversions = pgTable('serial_type_conversions', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  convNo: varchar('conv_no', { length: 32 }).notNull(),
  storeId: uuid('store_id').notNull(),
  fromType: varchar('from_type', { length: 32 }).default('').notNull(),
  toType: varchar('to_type', { length: 32 }).notNull(),
  serials: text('serials').notNull().default('[]'), // JSON 数组
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending | approved | rejected
  note: text('note'),
  createdBy: uuid('created_by'),
  auditedBy: uuid('audited_by'),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const purchases = pgTable('purchases', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  supplier: varchar('supplier', { length: 255 }),
  remark: text('remark'),
  totalCost: numeric('total_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  status: varchar('status', { length: 16 }).default('done').notNull(), // done 已入库 | pending 待审核（门店账号提交，第八批） | rejected 已驳回
  auditedBy: uuid('audited_by'),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  createdAt: createdAt(),
  createdBy: uuid('created_by'),
});

export const purchaseItems = pgTable('purchase_items', {
  id: id(),
  purchaseId: uuid('purchase_id').notNull().references(() => purchases.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: integer('qty').notNull(),
  costPrice: numeric('cost_price', { precision: 12, scale: 2 }).notNull(),
  serials: text('serials').default('').notNull(), // 串码 JSON 数组（第八批：待审核单先存明细，审核通过才建档入库）
});

export const orders = pgTable('orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  orderNo: varchar('order_no', { length: 64 }).notNull().unique(),
  memberId: uuid('member_id'),
  subtotal: numeric('subtotal', { precision: 12, scale: 2 }).default('0').notNull(),
  discount: numeric('discount', { precision: 12, scale: 2 }).default('0').notNull(),
  couponAmount: numeric('coupon_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 本单券抵扣（元，含在 discount 内单列）
  depositAmount: numeric('deposit_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 本单订金抵扣（元）
  pointsUsed: integer('points_used').default(0).notNull(),
  pointsEarned: integer('points_earned').default(0).notNull(),
  pointsRateOff: integer('points_rate_off'), // 本单积分抵扣比例快照（多少积分抵 1 元，第六批）；空 = 历史订单按 100
  total: numeric('total', { precision: 12, scale: 2 }).default('0').notNull(),
  payMethod: varchar('pay_method', { length: 64 }),
  status: varchar('status', { length: 32 }).default('paid').notNull(), // paid | voided
  tradeInCents: integer('trade_in_cents').default(0).notNull(), // 以旧换新抵扣（单位：分，与 artifact 一致）
  staffName: varchar('staff_name', { length: 255 }), // 收银当班店员姓名快照
  staffCode: varchar('staff_code', { length: 64 }), // 收银当班店员工号快照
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
  // 成本快照（第五批）：结账时按串码入库批次/最近入库批次结转的整行实际成本合计（元）；
  // 空 = 历史订单（无快照），报表回退按商品当前成本价计算并在口径注释中注明。
  costTotal: numeric('cost_total', { precision: 12, scale: 2 }),
  // 考核成本快照（第八批）：整行考核成本合计（元）= 数量 ×（商品考核成本价，空时回退实际单位成本）；空 = 历史订单。
  assessCostTotal: numeric('assess_cost_total', { precision: 12, scale: 2 }),
});

/* 退货单（第五批）：按订单行部分退货，建单即生效（无审批）。
 * refund_total = 对订单总额的冲减（含优惠/积分抵扣分摊，与报表、totalSpent 同口径）；
 * cash_refund = 实际退款金额（余额/现金退回顾客的钱）= refund_total 扣除订金抵扣占比后的部分，
 * 无订金订单两者相等。points_used_back / points_earned_back 为按比例冲回的积分（累计法计算，全退时恰好全额）。 */
export const orderReturns = pgTable('order_returns', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  returnNo: varchar('return_no', { length: 32 }).notNull(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  storeId: uuid('store_id').notNull(),
  memberId: uuid('member_id'),
  refundTotal: numeric('refund_total', { precision: 12, scale: 2 }).default('0').notNull(),
  cashRefund: numeric('cash_refund', { precision: 12, scale: 2 }).default('0').notNull(),
  pointsUsedBack: integer('points_used_back').default(0).notNull(),
  pointsEarnedBack: integer('points_earned_back').default(0).notNull(),
  reason: text('reason').notNull().default(''),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

export const orderReturnItems = pgTable('order_return_items', {
  id: id(),
  returnId: uuid('return_id').notNull().references(() => orderReturns.id),
  orderItemId: uuid('order_item_id').notNull(),
  productId: uuid('product_id').notNull(),
  qty: integer('qty').notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).notNull(), // 原订单行单价快照（元）
  lineAmount: numeric('line_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 本次退回部分的行金额（单价×退数，优惠前口径）
  refundAmount: numeric('refund_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 本行实际退款（按整单比例分摊优惠/积分抵扣后）
  serials: text('serials').notNull().default(''), // JSON 数组：本次退回的串码
  costTotal: numeric('cost_total', { precision: 12, scale: 2 }), // 本行退回部分的成本快照合计（元）
  assessCostTotal: numeric('assess_cost_total', { precision: 12, scale: 2 }), // 本行退回部分的考核成本快照合计（元，第八批）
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
    gender: varchar('gender', { length: 16 }).default('').notNull(), // 男/女/空（会员优化）
    birthday: varchar('birthday', { length: 10 }).default('').notNull(), // YYYY-MM-DD（会员优化）
    source: varchar('source', { length: 64 }).default('').notNull(), // 注册渠道（会员优化）
    address: text('address').default('').notNull(), // 收货地址（会员优化）
    tags: text('tags').default('').notNull(), // 标签，逗号分隔（会员优化）
    createdAt: createdAt(),
  },
  (t) => [unique('members_tenant_phone_unique').on(t.tenantId, t.phone)],
);

/* 会员等级配置（第六批）：成长值 = 累计消费 totalSpent；结账后自动升、只升不降。
 * points_multiplier = 赚分倍率（如 1.5 表示消费 1 元得 1.5 分，向下取整）。 */
export const memberTiers = pgTable(
  'member_tiers',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    name: varchar('name', { length: 64 }).notNull(),
    threshold: numeric('threshold', { precision: 12, scale: 2 }).default('0').notNull(), // 成长值门槛（累计消费达到即升入）
    pointsMultiplier: numeric('points_multiplier', { precision: 5, scale: 2 }).default('1').notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    active: boolean('active').default(true).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('member_tiers_tenant_name_unique').on(t.tenantId, t.name)],
);

/* 商户级键值配置（第六批起）：如 points_per_yuan_off（积分抵扣：多少积分抵 1 元）、
 * stale_days（库龄积压阈值天数，第八批）等。 */
export const tenantSettings = pgTable(
  'tenant_settings',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    key: varchar('key', { length: 64 }).notNull(),
    value: text('value').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [unique('tenant_settings_tenant_key_unique').on(t.tenantId, t.key)],
);

/* 储值充值赠送阶梯（第六批）：充值达到 threshold_amount 时赠送 gift_amount；
 * 多档命中时取赠送额最高的一档（不叠加）。 */
export const memberRechargeRules = pgTable('member_recharge_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  thresholdAmount: numeric('threshold_amount', { precision: 12, scale: 2 }).notNull(),
  giftAmount: numeric('gift_amount', { precision: 12, scale: 2 }).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

/* 倍率活动（第二十四批）：带起止日期的赚分倍率活动；结账赚分取 等级/会员日/活动 三者最高倍率。 */
export const memberMultiplierEvents = pgTable('member_multiplier_events', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 64 }).notNull(),
  multiplier: numeric('multiplier', { precision: 6, scale: 2 }).notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

/* 会员余额流水（第六批）：充值时本金/赠送分开记账；余额消费/退款也留痕。 */
export const memberBalanceFlows = pgTable('member_balance_flows', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  memberId: uuid('member_id').notNull(),
  delta: numeric('delta', { precision: 12, scale: 2 }).notNull(), // 余额变动（元，可负）
  principal: numeric('principal', { precision: 12, scale: 2 }).default('0').notNull(), // 其中本金部分（元）
  gift: numeric('gift', { precision: 12, scale: 2 }).default('0').notNull(), // 其中赠送部分（元）
  balanceAfter: numeric('balance_after', { precision: 12, scale: 2 }).notNull(),
  source: varchar('source', { length: 32 }).default('').notNull(), // recharge 充值 | consume 余额消费 | refund 退款回充 | adjust 调整
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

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

/* 调拨单（第四批）：发起只建单不挪库存；调入店确认后才执行挪库+流水。
 * 状态：pending 待确认 | confirmed 已确认（已生效）| rejected 已驳回 | cancelled 已撤销。
 * 历史调拨（本表上线前）都是直接生效、无单据，不回溯。 */
export const transferOrders = pgTable('transfer_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  transferNo: varchar('transfer_no', { length: 32 }).notNull(),
  fromStoreId: uuid('from_store_id').notNull(),
  toStoreId: uuid('to_store_id').notNull(),
  productId: uuid('product_id').notNull(),
  qty: integer('qty').default(0).notNull(), // 非串号商品数量；串号商品 = serials 数组长度
  serials: text('serials').notNull().default(''), // JSON 数组字符串（串号商品逐台）
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending|confirmed|rejected|cancelled
  createdBy: uuid('created_by'), // 发起人账号
  confirmedBy: uuid('confirmed_by'), // 处理人账号（确认/驳回/撤销时记录）
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }), // 处理时间
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

/* 退库单（第十四批）：门店把货退回总仓。发起只建单不挪货；商户管理员（代总仓）确认收货后
 * 复用调拨的 executeTransfer 过户（transfer_out/in 流水，refId = 退库单 id）；驳回/撤销不动库存。
 * 状态：pending 待确认 | confirmed 已确认 | rejected 已驳回 | cancelled 已撤销。 */
export const returnOrders = pgTable('return_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  returnNo: varchar('return_no', { length: 32 }).notNull(),
  fromStoreId: uuid('from_store_id').notNull(), // 退库门店
  toStoreId: uuid('to_store_id').notNull(), // 总仓
  productId: uuid('product_id').notNull(),
  qty: integer('qty').default(0).notNull(),
  serials: text('serials').notNull().default(''), // JSON 数组字符串
  status: varchar('status', { length: 32 }).default('pending').notNull(),
  createdBy: uuid('created_by'),
  confirmedBy: uuid('confirmed_by'),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

/* 采购退货单（第十四批，退供应商）：仅商户管理员。建单 pending，确认执行才出库：
 * 串码置 returned 并写 purchase_return 流水，数量商品扣库存写流水；
 * 核心采购模型没有逐单应付台账，财务只在建单指定退款账户时记一笔「采购退货退款」入账流水。 */
export const purchaseReturns = pgTable('purchase_returns', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  returnNo: varchar('return_no', { length: 32 }).notNull(),
  supplier: varchar('supplier', { length: 255 }),
  storeId: uuid('store_id').notNull(), // 出库门店（可为总仓）
  totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 退货总金额（元）
  accountId: uuid('account_id'), // 退款入账账户（可空；确认时按此记资金流水）
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending 待确认 | done 已执行 | cancelled 已撤销
  createdBy: uuid('created_by'),
  confirmedBy: uuid('confirmed_by'),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

export const purchaseReturnItems = pgTable('purchase_return_items', {
  id: id(),
  returnId: uuid('return_id').notNull().references(() => purchaseReturns.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  qty: integer('qty').notNull(),
  returnPrice: numeric('return_price', { precision: 12, scale: 2 }).notNull(), // 退货价（元，默认入库成本，可改）
  costPrice: numeric('cost_price', { precision: 12, scale: 2 }).default('0').notNull(), // 入库成本快照（元）
  serials: text('serials').notNull().default(''), // JSON 数组字符串
});

/* ===== v26 同步新增表（各模块按标记行接入，勿改他人标记）===== */
/* ===== 财务模块（v26 同步）：金额列一律 numeric(12,2)，单位：元 =====
 * 与 artifact 的分单位列名对应关系：opening_cents→opening、amount_cents→amount、
 * settled_cents→settled_amount、budget_cents→budget、tax_cents→tax、
 * credit_limit_cents→credit_limit、before/after_balance_cents→before/after_balance、
 * pay/recv_amount_cents→pay/recv_amount、amount_a/b_cents→amount_a/b、
 * amortized_cents→amortized、fee_cents→fee、debit/credit_cents→debit/credit。
 * API 层字段名仍按规格书保留 *_cents 后缀，但值一律为元（边界 ÷100 换算），见 ENDPOINTS-finance.md。
 * 摊销无独立表：expenses.amortize_months 与 fin_docs 摊销字段实时计算（与 artifact 一致）。
 */
export const finAccounts = pgTable('fin_accounts', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 40 }).notNull(),
  kind: varchar('kind', { length: 16 }).default('现金').notNull(), // 现金|微信|支付宝|银行卡|会员余额|其他
  opening: numeric('opening', { precision: 12, scale: 2 }).default('0').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const finFlows = pgTable('fin_flows', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  accountId: uuid('account_id'),
  direction: varchar('direction', { length: 8 }).notNull(), // in | out
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  category: varchar('category', { length: 32 }).notNull(),
  refType: varchar('ref_type', { length: 32 }).default('').notNull(),
  refId: uuid('ref_id'),
  refLabel: varchar('ref_label', { length: 255 }).default('').notNull(),
  note: text('note').default('').notNull(),
  settled: boolean('settled').default(true).notNull(), // 1=已到账 0=待结算
  settledAmount: numeric('settled_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  settleState: varchar('settle_state', { length: 16 }).default('').notNull(), // ''=按金额判定；none=无需结算
  anomaly: boolean('anomaly').default(false).notNull(), // 支付异常待处理
  anomalyNote: text('anomaly_note').default('').notNull(),
  createdAt: createdAt(),
});

/* fin_partners / fin_bills / fin_writeoffs / fin_deposits 四张共用表已由国补模块在
 * __TABLES_SUBSIDY__ 处先行定义（与附录 A 同构，金额 numeric(12,2) 元），此处不再重复定义；
 * 本模块直接 import 使用。 */

export const expenseCategories = pgTable('expense_categories', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 30 }).notNull(),
  createdAt: createdAt(),
});

export const expenses = pgTable('expenses', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  categoryId: uuid('category_id'),
  categoryName: varchar('category_name', { length: 30 }).default('').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  accountId: uuid('account_id'),
  expenseDate: varchar('expense_date', { length: 10 }).default('').notNull(), // YYYY-MM-DD
  amortizeMonths: integer('amortize_months').default(1).notNull(),
  note: text('note').default('').notNull(),
  ticketStatus: varchar('ticket_status', { length: 16 }).default('未收票').notNull(), // 未收票 | 已收票 | 不适用（第八批）
  status: varchar('status', { length: 16 }).default('active').notNull(), // active | voided
  createdAt: createdAt(),
});

export const expenseBudgets = pgTable('expense_budgets', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  categoryId: uuid('category_id'),
  categoryName: varchar('category_name', { length: 30 }).default('').notNull(),
  month: varchar('month', { length: 7 }).notNull(), // YYYY-MM
  budget: numeric('budget', { precision: 12, scale: 2 }).notNull(),
  createdAt: createdAt(),
});

export const invoiceProfiles = pgTable('invoice_profiles', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 80 }).notNull(),
  taxNo: varchar('tax_no', { length: 30 }).default('').notNull(),
  bankName: varchar('bank_name', { length: 60 }).default('').notNull(),
  bankAccount: varchar('bank_account', { length: 40 }).default('').notNull(),
  address: varchar('address', { length: 120 }).default('').notNull(),
  phone: varchar('phone', { length: 20 }).default('').notNull(),
  isDefault: boolean('is_default').default(false).notNull(),
  createdAt: createdAt(),
});

export const invoices = pgTable('invoices', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  direction: varchar('direction', { length: 8 }).notNull(), // out | in
  invoiceNo: varchar('invoice_no', { length: 40 }).default('').notNull(),
  title: varchar('title', { length: 80 }).notNull(),
  taxNo: varchar('tax_no', { length: 30 }).default('').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(),
  tax: numeric('tax', { precision: 12, scale: 2 }).default('0').notNull(),
  orderId: uuid('order_id'),
  purchaseId: uuid('purchase_id'),
  partnerName: varchar('partner_name', { length: 60 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('已开票').notNull(), // out: 已开票/已作废/已红冲；in: 未核销/已核销/已作废/已红冲
  issueDate: varchar('issue_date', { length: 10 }).default('').notNull(),
  note: text('note').default('').notNull(),
  redOfId: uuid('red_of_id'), // 本票是红冲票时，指向被红冲的原票 id（第五批）
  redInvoiceId: uuid('red_invoice_id'), // 原票被红冲后，指向生成的红冲负数票 id（第五批）
  createdAt: createdAt(),
});

export const finSubjects = pgTable('fin_subjects', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  code: varchar('code', { length: 20 }).notNull(),
  name: varchar('name', { length: 40 }).notNull(),
  parentCode: varchar('parent_code', { length: 20 }).default('').notNull(),
  kind: varchar('kind', { length: 16 }).default('资产').notNull(), // 资产|负债|收入|成本|费用
  createdAt: createdAt(),
});

export const vouchers = pgTable('vouchers', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  flowId: uuid('flow_id'),
  voucherNo: varchar('voucher_no', { length: 64 }).notNull(),
  subjectCode: varchar('subject_code', { length: 20 }).default('').notNull(),
  subjectName: varchar('subject_name', { length: 40 }).default('').notNull(),
  counterCode: varchar('counter_code', { length: 20 }).default('').notNull(),
  counterName: varchar('counter_name', { length: 40 }).default('').notNull(),
  summary: text('summary').default('').notNull(),
  debit: numeric('debit', { precision: 12, scale: 2 }).default('0').notNull(),
  credit: numeric('credit', { precision: 12, scale: 2 }).default('0').notNull(),
  createdAt: createdAt(),
});

export const finDocs = pgTable('fin_docs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  docType: varchar('doc_type', { length: 16 }).notNull(), // receipt | payment | transfer | adjust | expense | hedge
  docNo: varchar('doc_no', { length: 64 }).default('').notNull(),
  title: varchar('title', { length: 80 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('draft').notNull(), // draft | pending | approved | posted | red
  printed: boolean('printed').default(false).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(),
  fee: numeric('fee', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  partnerType: varchar('partner_type', { length: 20 }).default('').notNull(),
  partnerId: uuid('partner_id'),
  partnerName: varchar('partner_name', { length: 60 }).default('').notNull(),
  profitLossType: varchar('profit_loss_type', { length: 30 }).default('').notNull(),
  cashFlowItem: varchar('cash_flow_item', { length: 40 }).default('').notNull(),
  subjectCode: varchar('subject_code', { length: 20 }).default('').notNull(),
  subjectName: varchar('subject_name', { length: 60 }).default('').notNull(),
  bizType: varchar('biz_type', { length: 30 }).default('').notNull(),
  bizNo: varchar('biz_no', { length: 40 }).default('').notNull(),
  submitDept: varchar('submit_dept', { length: 60 }).default('').notNull(),
  belongDept: varchar('belong_dept', { length: 60 }).default('').notNull(),
  note: text('note').default('').notNull(),
  payeeName: varchar('payee_name', { length: 40 }).default('').notNull(),
  payeeBankCard: varchar('payee_bank_card', { length: 40 }).default('').notNull(),
  payeeBank: varchar('payee_bank', { length: 60 }).default('').notNull(),
  payNote: varchar('pay_note', { length: 120 }).default('').notNull(),
  fromAccountId: uuid('from_account_id'),
  toAccountId: uuid('to_account_id'),
  payAmount: numeric('pay_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  recvAmount: numeric('recv_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  category: varchar('category', { length: 30 }).default('').notNull(),
  adjustType: varchar('adjust_type', { length: 20 }).default('').notNull(), // 调增应收/调减应收/调增应付/调减应付
  debitSubject: varchar('debit_subject', { length: 60 }).default('').notNull(),
  creditSubject: varchar('credit_subject', { length: 60 }).default('').notNull(),
  beforeBalance: numeric('before_balance', { precision: 12, scale: 2 }).default('0').notNull(),
  afterBalance: numeric('after_balance', { precision: 12, scale: 2 }).default('0').notNull(),
  expenseCategory: varchar('expense_category', { length: 40 }).default('').notNull(),
  amortizeType: varchar('amortize_type', { length: 20 }).default('').notNull(),
  amortizeMonths: integer('amortize_months').default(1).notNull(),
  amortized: numeric('amortized', { precision: 12, scale: 2 }).default('0').notNull(),
  stopAmortize: boolean('stop_amortize').default(false).notNull(),
  payeeMethod: varchar('payee_method', { length: 30 }).default('').notNull(),
  payeeBankBranch: varchar('payee_bank_branch', { length: 60 }).default('').notNull(),
  payeeAccountNo: varchar('payee_account_no', { length: 40 }).default('').notNull(),
  payeeAccountName: varchar('payee_account_name', { length: 40 }).default('').notNull(),
  paymentDocNo: varchar('payment_doc_no', { length: 40 }).default('').notNull(),
  hedgeType: varchar('hedge_type', { length: 20 }).default('').notNull(), // 应收冲应付 | 应收冲应收 | 应付冲应付
  partnerAType: varchar('partner_a_type', { length: 20 }).default('').notNull(),
  partnerAId: uuid('partner_a_id'),
  partnerAName: varchar('partner_a_name', { length: 60 }).default('').notNull(),
  amountA: numeric('amount_a', { precision: 12, scale: 2 }).default('0').notNull(),
  partnerBType: varchar('partner_b_type', { length: 20 }).default('').notNull(),
  partnerBId: uuid('partner_b_id'),
  partnerBName: varchar('partner_b_name', { length: 60 }).default('').notNull(),
  amountB: numeric('amount_b', { precision: 12, scale: 2 }).default('0').notNull(),
  submitterName: varchar('submitter_name', { length: 60 }).default('').notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  auditorName: varchar('auditor_name', { length: 60 }).default('').notNull(),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  rejectReason: text('reject_reason').default('').notNull(),
  posterName: varchar('poster_name', { length: 60 }).default('').notNull(),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  redderName: varchar('redder_name', { length: 60 }).default('').notNull(),
  redAt: timestamp('red_at', { withTimezone: true }),
  currentApprover: varchar('current_approver', { length: 60 }).default('').notNull(),
  flowIds: text('flow_ids').default('').notNull(), // JSON 数组：记账生成的流水 id（uuid）
  postingJson: text('posting_json').default('').notNull(), // JSON：记账对 fin_bills 的冲减明细（红冲回滚用）
  ticketStatus: varchar('ticket_status', { length: 16 }).default('未收票').notNull(), // 未收票 | 已收票 | 不适用（第八批）
  createdAt: createdAt(),
});

/* 盘点单（第八批）：先录盘点结果 → 提交 → 审核确认后才调账。
 * status: draft 草稿 | pending 待审核 | confirmed 已确认调账 | rejected 已驳回 */
export const stocktakeOrders = pgTable('stocktake_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  stocktakeNo: varchar('stocktake_no', { length: 64 }).notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  status: varchar('status', { length: 16 }).default('draft').notNull(),
  createdBy: uuid('created_by'),
  auditedBy: uuid('audited_by'),
  auditedAt: timestamp('audited_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const stocktakeItems = pgTable('stocktake_items', {
  id: id(),
  stocktakeId: uuid('stocktake_id').notNull().references(() => stocktakeOrders.id),
  productId: uuid('product_id').notNull().references(() => products.id),
  systemQty: integer('system_qty').default(0).notNull(), // 建单时系统库存快照
  countedQty: integer('counted_qty'), // 实盘数量（数量商品）；串码商品按 counted_serials 数量
  serials: text('serials').default('').notNull(), // 应盘串码 JSON（建单时该店在库串码）
  countedSerials: text('counted_serials').default('').notNull(), // 实盘点到的串码 JSON
});

export const finSettlements = pgTable('fin_settlements', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  flowId: uuid('flow_id').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  fee: numeric('fee', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  operatorName: varchar('operator_name', { length: 60 }).default('').notNull(),
  note: text('note').default('').notNull(),
  status: varchar('status', { length: 16 }).default('active').notNull(), // active | reversed
  createdAt: createdAt(),
});

export const finAnomalies = pgTable('fin_anomalies', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  flowId: uuid('flow_id'),
  docNo: varchar('doc_no', { length: 40 }).default('').notNull(),
  refundCategory: varchar('refund_category', { length: 30 }).default('').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(),
  submitterName: varchar('submitter_name', { length: 60 }).default('').notNull(),
  auditorName: varchar('auditor_name', { length: 60 }).default('').notNull(),
  refundMethod: varchar('refund_method', { length: 30 }).default('').notNull(),
  refundAt: timestamp('refund_at', { withTimezone: true }),
  anomalyNote: text('anomaly_note').default('').notNull(),
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending | done
  handlerName: varchar('handler_name', { length: 60 }).default('').notNull(),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  handleNote: text('handle_note').default('').notNull(),
  createdAt: createdAt(),
});
// __TABLES_RECYCLE__
/* 回收模块（v26 同步）：金额 numeric(12,2) 单位元；id 均为 uuid；accountId 为资金账户 uuid（fin_accounts 表由财务模块移植，暂不设外键）。 */
export const recycleOrders = pgTable('recycle_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderNo: varchar('order_no', { length: 64 }).notNull(),
  brand: varchar('brand', { length: 30 }).default('').notNull(),
  model: varchar('model', { length: 60 }).notNull(),
  imei: varchar('imei', { length: 30 }).notNull(),
  grade: varchar('grade', { length: 20 }).default('').notNull(),
  inspection: text('inspection').default('[]').notNull(), // 检测项目 JSON [{item, result}]
  price: numeric('price', { precision: 12, scale: 2 }).default('0').notNull(), // 回收价（元）
  customerName: varchar('customer_name', { length: 30 }).default('').notNull(),
  customerPhone: varchar('customer_phone', { length: 20 }).default('').notNull(),
  accountId: uuid('account_id'),
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending|recycled|cancelled|resold
  cancelReason: varchar('cancel_reason', { length: 120 }).default('').notNull(),
  source: varchar('source', { length: 32 }).default('direct').notNull(), // direct|tradein|purchase
  sourceId: uuid('source_id'),
  note: varchar('note', { length: 120 }).default('').notNull(),
  createdAt: createdAt(),
});

export const recycleStock = pgTable('recycle_stock', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  recycleOrderId: uuid('recycle_order_id'),
  brand: varchar('brand', { length: 30 }).default('').notNull(),
  model: varchar('model', { length: 60 }).default('').notNull(),
  imei: varchar('imei', { length: 30 }).notNull(),
  grade: varchar('grade', { length: 20 }).default('').notNull(),
  cost: numeric('cost', { precision: 12, scale: 2 }).default('0').notNull(), // 回收成本（含增值累计，元）
  value: numeric('value', { precision: 12, scale: 2 }).default('0').notNull(), // 当前估值（元）
  status: varchar('status', { length: 32 }).default('in_stock').notNull(), // in_stock|resold|converted|returned|removed
  productId: uuid('product_id'), // 转销售机后对应的商品 id
  createdAt: createdAt(),
});

export const recycleTransfers = pgTable('recycle_transfers', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  stockId: uuid('stock_id').notNull(),
  fromStoreId: uuid('from_store_id').notNull(),
  toStoreId: uuid('to_store_id').notNull(),
  note: varchar('note', { length: 120 }).default('').notNull(),
  createdAt: createdAt(),
});

export const recycleStocktakes = pgTable('recycle_stocktakes', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  expectedCount: integer('expected_count').default(0).notNull(),
  countedCount: integer('counted_count').default(0).notNull(),
  diffNote: text('diff_note').default('').notNull(),
  createdAt: createdAt(),
});

export const recycleValueAdds = pgTable('recycle_value_adds', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  stockId: uuid('stock_id').notNull(),
  docNo: varchar('doc_no', { length: 64 }).default('').notNull(),
  storeId: uuid('store_id'),
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending|done|void
  kind: varchar('kind', { length: 20 }).default('维修').notNull(), // 维修|换件|翻新|其他
  cost: numeric('cost', { precision: 12, scale: 2 }).default('0').notNull(), // 维修成本（元）
  recycleCost: numeric('recycle_cost', { precision: 12, scale: 2 }).default('0').notNull(), // 回收成本快照（元）
  afterCost: numeric('after_cost', { precision: 12, scale: 2 }).default('0').notNull(), // 增值后成本（元）
  newValue: numeric('new_value', { precision: 12, scale: 2 }).default('0').notNull(), // 增值后估值（元）
  partName: varchar('part_name', { length: 60 }).default('').notNull(),
  partSerial: varchar('part_serial', { length: 40 }).default('').notNull(),
  partCost: numeric('part_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  submitterName: varchar('submitter_name', { length: 64 }).default('').notNull(),
  operatorName: varchar('operator_name', { length: 64 }).default('').notNull(),
  operatedAt: timestamp('operated_at', { withTimezone: true }),
  note: varchar('note', { length: 120 }).default('').notNull(),
  createdAt: createdAt(),
});

export const recycleCancelFeedbacks = pgTable('recycle_cancel_feedbacks', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  recycleOrderId: uuid('recycle_order_id').notNull(),
  storeId: uuid('store_id').notNull(),
  memberId: uuid('member_id'),
  memberPhone: varchar('member_phone', { length: 50 }).default('').notNull(),
  memberLevel: varchar('member_level', { length: 32 }).default('').notNull(),
  orderNo: varchar('order_no', { length: 64 }).default('').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(), // 回收金额快照（元）
  qty: integer('qty').default(1).notNull(),
  adderName: varchar('adder_name', { length: 64 }).default('').notNull(),
  orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull(),
  feedbackAt: timestamp('feedback_at', { withTimezone: true }),
  recovered: integer('recovered'), // null=待回访，1=最终回收，0=未回收
  feedbackNote: varchar('feedback_note', { length: 200 }).default('').notNull(),
  operatorName: varchar('operator_name', { length: 64 }).default('').notNull(),
  createdAt: createdAt(),
});

export const recyclePurchases = pgTable('recycle_purchases', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  totalCost: numeric('total_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  paid: numeric('paid', { precision: 12, scale: 2 }).default('0').notNull(), // 本次已付（元）；未付差额 = totalCost - paid，待财务模块 fin_bills 移植后记供应商应付
  unpaid: numeric('unpaid', { precision: 12, scale: 2 }).default('0').notNull(),
  dueDate: varchar('due_date', { length: 10 }).default('').notNull(),
  note: varchar('note', { length: 120 }).default('').notNull(),
  createdAt: createdAt(),
});

export const recycleResales = pgTable('recycle_resales', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  stockId: uuid('stock_id').notNull(),
  buyerName: varchar('buyer_name', { length: 30 }).default('').notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  createdAt: createdAt(),
});

export const recycleReturns = pgTable('recycle_returns', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  stockId: uuid('stock_id').notNull(),
  reason: varchar('reason', { length: 120 }).default('').notNull(),
  refund: numeric('refund', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  createdAt: createdAt(),
});

export const tradeIns = pgTable('trade_ins', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderId: uuid('order_id').notNull(),
  recycleOrderId: uuid('recycle_order_id').notNull(),
  tradeValue: numeric('trade_value', { precision: 12, scale: 2 }).default('0').notNull(), // 抵扣金额（元）
  customerName: varchar('customer_name', { length: 30 }).default('').notNull(),
  createdAt: createdAt(),
});
// __TABLES_CARRIER__
export const carrierConfigs = pgTable('carrier_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  kind: varchar('kind', { length: 32 }).notNull(), // operator | biztype
  name: varchar('name', { length: 255 }).notNull(),
  estDeductionRate: numeric('est_deduction_rate', { precision: 5, scale: 2 }), // 预估核质量折损率%（仅 kind=operator 行用；空 = 未设，结算前预估用）
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierPlans = pgTable('carrier_plans', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  bizType: varchar('biz_type', { length: 255 }).notNull().default(''),
  name: varchar('name', { length: 255 }).notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierChannels = pgTable('carrier_channels', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  name: varchar('name', { length: 255 }).notNull(),
  contact: varchar('contact', { length: 255 }).notNull().default(''),
  phone: varchar('phone', { length: 50 }).notNull().default(''),
  settleMethod: varchar('settle_method', { length: 255 }).notNull().default(''),
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierWorkerNos = pgTable('carrier_worker_nos', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  workerNo: varchar('worker_no', { length: 64 }).notNull(),
  staffName: varchar('staff_name', { length: 255 }).notNull().default(''),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierOrders = pgTable('carrier_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderNo: varchar('order_no', { length: 64 }).notNull(),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  bizType: varchar('biz_type', { length: 255 }).notNull().default(''),
  planName: varchar('plan_name', { length: 255 }).notNull().default(''),
  planId: uuid('plan_id'),
  memberId: uuid('member_id'),
  customerName: varchar('customer_name', { length: 255 }).notNull().default(''),
  customerPhone: varchar('customer_phone', { length: 50 }).notNull().default(''),
  idCard: varchar('id_card', { length: 50 }).notNull().default(''),
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  commission: numeric('commission', { precision: 12, scale: 2 }).default('0').notNull(), // 元（预估佣金）
  actualCommission: numeric('actual_commission', { precision: 12, scale: 2 }), // 实际佣金（第十批逐单对账导入；空 = 未对账）
  commissionRuleId: uuid('commission_rule_id'),
  commissionPaid: boolean('commission_paid').default(false).notNull(),
  schemeId: uuid('scheme_id'),
  linkedOrderId: uuid('linked_order_id'), // 关联销售订单（合约机手机仍走销售单出库）
  accountId: uuid('account_id'), // 收款资金账户（财务模块 fin_accounts 未接入前仅存 id）
  status: varchar('status', { length: 32 }).default('active').notNull(), // active | refunded
  refundNote: text('refund_note').notNull().default(''),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

export const carrierRuleCategories = pgTable('carrier_rule_categories', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(), // 停用后规则表单不再可选（第二十六批）
  createdAt: createdAt(),
});

export const carrierSchemes = pgTable('carrier_schemes', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  scope: varchar('scope', { length: 32 }).default('all').notNull(), // all | store | worker（旧字段，保留兼容；门店范围以 scope_store_ids 为准）
  storeId: uuid('store_id'),
  scopeStoreIds: jsonb('scope_store_ids').$type<string[]>(), // 使用范围：门店 id 数组（第十二批）；空/未设 = 全部门店通用
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierCommissionRules = pgTable('carrier_commission_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  categoryId: uuid('category_id'),
  categoryName: varchar('category_name', { length: 255 }).notNull().default(''),
  schemeId: uuid('scheme_id'), // 空 = 通用规则
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  bizType: varchar('biz_type', { length: 255 }).notNull().default(''),
  planName: varchar('plan_name', { length: 255 }).notNull().default(''),
  mode: varchar('mode', { length: 32 }).default('percent').notNull(), // percent | fixed
  rateBp: integer('rate_bp').default(0).notNull(), // 万分比（ratePct × 100）
  fixedAmount: numeric('fixed_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  scopeStoreIds: jsonb('scope_store_ids').$type<string[]>(), // 使用范围：门店 id 数组（第十二批）；空/未设 = 全部门店通用
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierTargets = pgTable('carrier_targets', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  month: varchar('month', { length: 16 }).notNull(), // YYYY-MM
  storeId: uuid('store_id'),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''), // 空 = 全部运营商（第十三批：任务可叠加运营商维度）
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  metric: varchar('metric', { length: 32 }).default('count').notNull(), // count 单量 | amount 金额 | prepaid_deduct 预存款扣减额（第十批）
  targetCount: integer('target_count').default(0).notNull(),
  targetAmount: numeric('target_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  reward: numeric('reward', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

export const carrierRewards = pgTable('carrier_rewards', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  targetId: uuid('target_id').notNull(),
  month: varchar('month', { length: 16 }).notNull(),
  storeId: uuid('store_id'),
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  achievedCount: integer('achieved_count').default(0).notNull(),
  achievedAmount: numeric('achieved_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  reward: numeric('reward', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  actualReward: numeric('actual_reward', { precision: 12, scale: 2 }), // 实际奖励（第三十批达量对账导入；空 = 未对账，与逐单对账 actual_commission 同模式）
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending | paid
  accountId: uuid('account_id'),
  createdAt: createdAt(),
});

export const carrierPlanUsers = pgTable('carrier_plan_users', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  planName: varchar('plan_name', { length: 255 }).notNull().default(''),
  customerName: varchar('customer_name', { length: 255 }).notNull().default(''),
  phone: varchar('phone', { length: 50 }).notNull().default(''),
  idCard: varchar('id_card', { length: 50 }).notNull().default(''),
  storeId: uuid('store_id'),
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

/* ---------------- 运营商月度结算（第三批） ---------------- */

export const carrierRentRules = pgTable('carrier_rent_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''), // 空 = 全部运营商
  storeId: uuid('store_id'), // 空 = 全部门店
  monthlyAmount: numeric('monthly_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 房补月额（元）
  thresholdCount: integer('threshold_count'), // 达量门槛（指标=count 时）：当月该店该运营商业务单量 ≥ N 才发；空 = 无门槛
  thresholdMetric: varchar('threshold_metric', { length: 32 }).default('count').notNull(), // 门槛指标：count 月业务单量 | commission 月佣金金额 | prepaid_deduct 月预存款扣减额（与达量任务指标对齐）
  thresholdAmount: numeric('threshold_amount', { precision: 12, scale: 2 }), // 金额类指标门槛（元，commission / prepaid_deduct 时用）；空 = 无门槛
  effectiveFrom: varchar('effective_from', { length: 16 }).notNull().default(''), // 生效起月 YYYY-MM
  effectiveTo: varchar('effective_to', { length: 16 }), // 生效止月 YYYY-MM；空 = 长期有效
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierSettlements = pgTable(
  'carrier_settlements',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
    storeId: uuid('store_id').notNull(),
    month: varchar('month', { length: 16 }).notNull(), // YYYY-MM
    orderCount: integer('order_count').default(0).notNull(), // 生成时该月业务单量快照
    calcCommission: numeric('calc_commission', { precision: 12, scale: 2 }).default('0').notNull(), // 计算酬金（系统按 carrier_orders.commission 汇总，元）
    estRatePct: numeric('est_rate_pct', { precision: 5, scale: 2 }), // 生成时预估折损率%快照（来自运营商配置）
    estAmount: numeric('est_amount', { precision: 12, scale: 2 }), // 预估核发 = 计算酬金 × (1 - 折损率)
    actualCommission: numeric('actual_commission', { precision: 12, scale: 2 }), // 实际核发酬金（按账单人工录入；空 = 未录入）。核质量折损 = 计算 - 核发（读时算）
    rentSubsidy: numeric('rent_subsidy', { precision: 12, scale: 2 }).default('0').notNull(), // 房补（按规则自动带出，可人工改，元）
    rentRuleId: uuid('rent_rule_id'), // 自动带出时命中的房补规则
    expectedAmount: numeric('expected_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 应到账 = 核发(未录入按 0) + 房补 + 激励合计（保存时重算）
    receivedAmount: numeric('received_amount', { precision: 12, scale: 2 }), // 实到账金额
    receivedDate: varchar('received_date', { length: 16 }), // 到账日期 YYYY-MM-DD
    status: varchar('status', { length: 32 }).default('pending').notNull(), // pending 待录入 | confirmed 已确认 | received 已到账
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [unique('carrier_settlements_dim_unique').on(t.tenantId, t.operatorName, t.storeId, t.month)],
);

export const carrierSettlementLines = pgTable('carrier_settlement_lines', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  settlementId: uuid('settlement_id').notNull().references(() => carrierSettlements.id),
  name: varchar('name', { length: 255 }).notNull().default(''), // 激励名称
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(), // 金额（元，可负 = 扣减）
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

/* ---------------- 运营商逐单对账 + 预存款台账（第十批） ---------------- */

export const carrierReconImports = pgTable('carrier_recon_imports', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  month: varchar('month', { length: 16 }).notNull(), // 账期 YYYY-MM
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  fileName: varchar('file_name', { length: 255 }).notNull().default(''),
  totalRows: integer('total_rows').default(0).notNull(),
  matchedRows: integer('matched_rows').default(0).notNull(),
  unmatchedRows: integer('unmatched_rows').default(0).notNull(), // 导入了但系统无此单
  createdAt: createdAt(),
});

export const carrierReconLines = pgTable('carrier_recon_lines', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  importId: uuid('import_id').notNull().references(() => carrierReconImports.id),
  rawOrderNo: varchar('raw_order_no', { length: 128 }).notNull().default(''), // 账单里的单号原文
  actualCommission: numeric('actual_commission', { precision: 12, scale: 2 }).default('0').notNull(), // 元
  matchedOrderId: uuid('matched_order_id'), // 匹配到的 carrier_orders.id；空 = 无此单
  status: varchar('status', { length: 32 }).default('no_order').notNull(), // matched | no_order
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

export const carrierPrepaidFlows = pgTable('carrier_prepaid_flows', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  storeId: uuid('store_id').notNull(),
  kind: varchar('kind', { length: 16 }).notNull(), // recharge 充值 | deduct 扣减
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(), // 元（正数）
  note: text('note').notNull().default(''),
  createdAt: createdAt(),
});

/* ---------------- 提成标准 / 提成明细 / 工资明细（第十二批） ---------------- */

export const carrierCommissionStandards = pgTable('carrier_commission_standards', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  storeIds: jsonb('store_ids').$type<string[]>(), // 门店范围（多选）；空/未设 = 全部门店
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''), // 空 = 全部运营商
  bizType: varchar('biz_type', { length: 255 }).notNull().default(''), // 空 = 全部业务类型
  mode: varchar('mode', { length: 32 }).default('percent').notNull(), // fixed_per_order 按单固定 | percent 按佣金比例 | tiered 按单量阶梯
  rateBp: integer('rate_bp').default(0).notNull(), // percent 模式：万分比（ratePct × 100），基数 = 订单佣金
  fixedAmount: numeric('fixed_amount', { precision: 12, scale: 2 }).default('0').notNull(), // fixed_per_order 模式：每单提成（元）
  tiers: jsonb('tiers').$type<{ minCount: number; perOrder: number }[]>(), // tiered 模式：[{minCount 达档单量, perOrder 每单提成元}]，取满足的最高档
  effectiveFrom: varchar('effective_from', { length: 16 }).notNull().default(''), // 生效起月 YYYY-MM
  effectiveTo: varchar('effective_to', { length: 16 }), // 生效止月 YYYY-MM；空 = 长期有效
  note: text('note').notNull().default(''),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const carrierCommissionDetails = pgTable('carrier_commission_details', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  month: varchar('month', { length: 16 }).notNull(), // YYYY-MM
  storeId: uuid('store_id').notNull(),
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  staffName: varchar('staff_name', { length: 255 }).notNull().default(''),
  operatorName: varchar('operator_name', { length: 255 }).notNull().default(''),
  standardId: uuid('standard_id'), // 命中的提成标准；空 = 未匹配到标准（提成 0，单独成行不漏人）
  standardName: varchar('standard_name', { length: 255 }).notNull().default(''),
  orderCount: integer('order_count').default(0).notNull(),
  commissionTotal: numeric('commission_total', { precision: 12, scale: 2 }).default('0').notNull(), // 该组订单佣金合计（元）
  basis: varchar('basis', { length: 16 }).default('estimate').notNull(), // actual 下账口径（按结算单 actual÷calc 折算） | estimate 预估
  ratio: numeric('ratio', { precision: 8, scale: 4 }).default('1').notNull(), // 折算比（预估 = 1）
  payable: numeric('payable', { precision: 12, scale: 2 }).default('0').notNull(), // 提成额（元，已折算）
  createdAt: createdAt(),
});

export const carrierPayrolls = pgTable(
  'carrier_payrolls',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    month: varchar('month', { length: 16 }).notNull(), // YYYY-MM
    storeId: uuid('store_id').notNull(),
    status: varchar('status', { length: 32 }).default('draft').notNull(), // draft 草稿 | confirmed 已确认
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [unique('carrier_payrolls_dim_unique').on(t.tenantId, t.month, t.storeId)],
);

export const carrierPayrollLines = pgTable('carrier_payroll_lines', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  payrollId: uuid('payroll_id').notNull().references(() => carrierPayrolls.id),
  workerNo: varchar('worker_no', { length: 64 }).notNull().default(''),
  staffName: varchar('staff_name', { length: 255 }).notNull().default(''),
  commissionAmount: numeric('commission_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 运营商提成（来自提成明细汇总，元）
  rewardAmount: numeric('reward_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 当月达量奖励（按工号归属，元）
  baseSalary: numeric('base_salary', { precision: 12, scale: 2 }).default('0').notNull(), // 基本工资（手工，元）
  allowance: numeric('allowance', { precision: 12, scale: 2 }).default('0').notNull(), // 补贴（手工，元）
  deduction: numeric('deduction', { precision: 12, scale: 2 }).default('0').notNull(), // 扣款（手工，元）
  createdAt: createdAt(),
});

/* ---------------- 操作日志（第十一批：单据编辑/删除/作废留痕） ---------------- */

export const opLogs = pgTable('op_logs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  accountId: uuid('account_id'),
  action: varchar('action', { length: 32 }).notNull(), // edit | delete | void | cancel
  targetType: varchar('target_type', { length: 64 }).notNull(), // purchase | carrier_order | recycle_resale | ...
  targetId: uuid('target_id'),
  summary: text('summary').notNull().default(''),
  createdAt: createdAt(),
});
// __TABLES_REPORTS__
export const reportConfigs = pgTable('report_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  dimension: varchar('dimension', { length: 32 }).default('store').notNull(), // store|day|week|month|brand|category|staff
  metrics: text('metrics').notNull().default('sales,qty,gross,avg'), // 逗号分隔：sales,qty,gross,avg
  createdAt: createdAt(),
});

export const reportStatItems = pgTable('report_stat_items', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  metric: varchar('metric', { length: 32 }).default('sales').notNull(), // 13 指标之一
  syncToTask: boolean('sync_to_task').default(false).notNull(),
  orderSource: varchar('order_source', { length: 32 }).notNull().default(''), // '' 不限 | member | guest | tradein | booking
  activityType: varchar('activity_type', { length: 32 }).notNull().default(''), // '' 不限 | flash | coupon | none
  productType: varchar('product_type', { length: 32 }).notNull().default(''), // '' 不限 | serial | normal
  excludeStaff: boolean('exclude_staff').default(false).notNull(),
  excludePointsOnly: boolean('exclude_points_only').default(false).notNull(),
  excludeCoupon: boolean('exclude_coupon').default(false).notNull(),
  excludeRefund: boolean('exclude_refund').default(false).notNull(),
  statTag: varchar('stat_tag', { length: 255 }).notNull().default(''),
  category: varchar('category', { length: 255 }).notNull().default(''),
  brand: varchar('brand', { length: 255 }).notNull().default(''),
  productIds: text('product_ids').notNull().default(''), // 逗号分隔的商品 id（uuid 字符串）
  skuIds: text('sku_ids').notNull().default(''), // 本系统无独立 SKU，sku_id 即商品 id
  excludeProductIds: text('exclude_product_ids').notNull().default(''),
  excludeSkuIds: text('exclude_sku_ids').notNull().default(''),
  taskId: uuid('task_id'), // 运营模块 ops_tasks 的任务 id（运营模块提供写入口后回填，见 ENDPOINTS-reports.md）
  createdAt: createdAt(),
});

export const reportGroups = pgTable('report_groups', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  active: boolean('active').default(true).notNull(),
  statItemIds: text('stat_item_ids').notNull().default(''), // 逗号分隔的统计项 id（uuid 字符串）
  createdAt: createdAt(),
});
// __TABLES_SUBSIDY__

/* ===== 国补模块（v26 同步）=====
 * 金额一律 numeric(12,2) 元；artifact 里的 *_cents（分）在边界 ÷100 换算。
 * 下列 fin_* 四张表是财务模块共用表（附录 A），由本批次先行定义以供
 * 国补/分销/营销使用；财务模块接入时请勿重复定义，以此处为准。 */
export const finPartners = pgTable('fin_partners', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  kind: varchar('kind', { length: 32 }).default('supplier').notNull(), // supplier | customer
  contact: varchar('contact', { length: 255 }).default('').notNull(),
  phone: varchar('phone', { length: 50 }).default('').notNull(),
  note: text('note').default('').notNull(),
  creditLimit: numeric('credit_limit', { precision: 12, scale: 2 }).default('0').notNull(),
  creditDays: integer('credit_days').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const finBills = pgTable('fin_bills', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  partnerId: uuid('partner_id'),
  partnerName: varchar('partner_name', { length: 255 }).default('').notNull(),
  kind: varchar('kind', { length: 32 }).notNull(), // payable | receivable
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  settledAmount: numeric('settled_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  dueDate: varchar('due_date', { length: 10 }).default('').notNull(),
  source: varchar('source', { length: 32 }).default('manual').notNull(), // manual | purchase | order | subsidy | dist
  sourceId: uuid('source_id'),
  note: text('note').default('').notNull(),
  status: varchar('status', { length: 32 }).default('open').notNull(), // open | settled | voided
  createdAt: createdAt(),
});

export const finWriteoffs = pgTable('fin_writeoffs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  billId: uuid('bill_id').notNull(),
  accountId: uuid('account_id'),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const finDeposits = pgTable('fin_deposits', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  customerName: varchar('customer_name', { length: 255 }).notNull(),
  phone: varchar('phone', { length: 50 }).default('').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  accountId: uuid('account_id'),
  status: varchar('status', { length: 32 }).default('held').notNull(), // held | applied | refunded
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const subsidyPolicies = pgTable('subsidy_policies', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  subsidyType: varchar('subsidy_type', { length: 64 }).default('').notNull(),
  mode: varchar('mode', { length: 16 }).default('percent').notNull(), // percent | fixed
  rateBp: integer('rate_bp').default(0).notNull(), // 万分比，ratePercent × 100
  fixedAmount: numeric('fixed_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  capAmount: numeric('cap_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 0 = 不限上限
  categories: varchar('categories', { length: 500 }).default('').notNull(), // 逗号分隔，空 = 全部类别
  validFrom: varchar('valid_from', { length: 10 }).default('').notNull(),
  validTo: varchar('valid_to', { length: 10 }).default('').notNull(),
  perCustomerLimit: integer('per_customer_limit').default(0).notNull(), // 0 = 不限购
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const subsidyOrders = pgTable('subsidy_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderNo: varchar('order_no', { length: 64 }).notNull(),
  customerName: varchar('customer_name', { length: 255 }).notNull(),
  idCard: varchar('id_card', { length: 64 }).default('').notNull(),
  phone: varchar('phone', { length: 50 }).default('').notNull(),
  productId: uuid('product_id'),
  productName: varchar('product_name', { length: 255 }).default('').notNull(),
  imei: varchar('imei', { length: 64 }).default('').notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).default('0').notNull(),
  subsidyAmount: numeric('subsidy_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  paidAmount: numeric('paid_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 客户实付 = 原价 − 补贴
  subsidyType: varchar('subsidy_type', { length: 64 }).default('').notNull(),
  policyId: uuid('policy_id'),
  policyName: varchar('policy_name', { length: 255 }).default('').notNull(),
  linkedOrderId: uuid('linked_order_id'),
  cashierMethodId: uuid('cashier_method_id'),
  cashierMethodName: varchar('cashier_method_name', { length: 255 }).default('').notNull(),
  cashierType: varchar('cashier_type', { length: 64 }).default('').notNull(),
  settleStatus: varchar('settle_status', { length: 32 }).default('unsettled').notNull(), // unsettled | settling | settled
  declareStatus: varchar('declare_status', { length: 32 }).default('undeclared').notNull(), // undeclared | declared | passed | failed
  address: varchar('address', { length: 500 }).default('').notNull(),
  staffName: varchar('staff_name', { length: 255 }).default('').notNull(),
  status: varchar('status', { length: 32 }).default('draft').notNull(), // draft | submitted | approved | received | rejected
  rejectReason: text('reject_reason').default('').notNull(),
  billId: uuid('bill_id'),
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const subsidyCashierMethods = pgTable('subsidy_cashier_methods', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  cashierType: varchar('cashier_type', { length: 64 }).default('').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  invoiceProfileName: varchar('invoice_profile_name', { length: 255 }).default('').notNull(),
  barcodeCheck: boolean('barcode_check').default(false).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const subsidyRules = pgTable('subsidy_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  attachCheck: boolean('attach_check').default(true).notNull(),
  snCheck: boolean('sn_check').default(true).notNull(),
  noPremium: boolean('no_premium').default(true).notNull(),
  addressRequired: boolean('address_required').default(true).notNull(),
  priceDiffRefund: boolean('price_diff_refund').default(true).notNull(),
  discountRefund: boolean('discount_refund').default(true).notNull(),
  watermarkCamera: boolean('watermark_camera').default(false).notNull(),
  anomalyHours: integer('anomaly_hours').default(24).notNull(),
  attachNote: varchar('attach_note', { length: 500 }).default('附件需要设备SN码+客户姓名+身份证正反面+手机号码').notNull(),
  createdAt: createdAt(),
});

export const subsidyProductConfigs = pgTable('subsidy_product_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  region: varchar('region', { length: 255 }).default('').notNull(),
  validFrom: varchar('valid_from', { length: 10 }).default('').notNull(),
  validTo: varchar('valid_to', { length: 10 }).default('').notNull(),
  dimension: varchar('dimension', { length: 16 }).default('category').notNull(), // category | sku
  targets: text('targets').default('').notNull(), // 分类名或商品 id，逗号分隔
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const subsidyAutoInvoiceConfigs = pgTable('subsidy_auto_invoice_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  templateName: varchar('template_name', { length: 255 }).notNull(),
  autoMode: varchar('auto_mode', { length: 16 }).default('none').notNull(), // auto | none
  invoiceType: varchar('invoice_type', { length: 64 }).default('').notNull(),
  invoiceTemplate: varchar('invoice_template', { length: 500 }).default('').notNull(),
  cashierMethodId: uuid('cashier_method_id'),
  cashierMethodName: varchar('cashier_method_name', { length: 255 }).default('').notNull(),
  productCategory: varchar('product_category', { length: 255 }).default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const subsidyAttachments = pgTable('subsidy_attachments', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  orderId: uuid('order_id').notNull(),
  kind: varchar('kind', { length: 64 }).default('其他').notNull(), // 发票照片 | 身份证照片 | 旧机回收证明 | 其他
  blobKey: text('blob_key').notNull(), // 对象存储 key（本次不同步上传入口，只保留记录结构）
  fileName: varchar('file_name', { length: 255 }).default('').notNull(),
  reviewStatus: varchar('review_status', { length: 32 }).default('pending').notNull(), // pending | approved | rejected
  reviewNote: text('review_note').default('').notNull(),
  createdAt: createdAt(),
});
// __TABLES_DISTRIBUTION__

/* ===== 分销模块（v26 同步）===== 金额一律 numeric(12,2) 元。 */
export const distributors = pgTable('distributors', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  contact: varchar('contact', { length: 255 }).default('').notNull(),
  phone: varchar('phone', { length: 50 }).default('').notNull(),
  region: varchar('region', { length: 255 }).default('').notNull(),
  level: varchar('level', { length: 64 }).default('').notNull(),
  settleMode: varchar('settle_mode', { length: 16 }).default('cash').notNull(), // cash 现结 | credit 账期
  creditDays: integer('credit_days').default(0).notNull(),
  partnerId: uuid('partner_id'), // 对应财务往来单位 fin_partners
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const distOrders = pgTable('dist_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderNo: varchar('order_no', { length: 64 }).notNull(),
  distributorId: uuid('distributor_id').notNull(),
  distributorName: varchar('distributor_name', { length: 255 }).default('').notNull(),
  totalAmount: numeric('total_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  paidAmount: numeric('paid_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  returnedAmount: numeric('returned_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  settleMode: varchar('settle_mode', { length: 16 }).default('cash').notNull(),
  dueDate: varchar('due_date', { length: 10 }).default('').notNull(),
  billId: uuid('bill_id'), // 应收余额 > 0 时对应的 fin_bills 应收单
  status: varchar('status', { length: 32 }).default('active').notNull(), // active | voided
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const distOrderItems = pgTable('dist_order_items', {
  id: id(),
  orderId: uuid('order_id').notNull(),
  productId: uuid('product_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  spec: varchar('spec', { length: 500 }).default('').notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).notNull(), // 分销价（单价）
  qty: integer('qty').notNull(),
  imeis: text('imeis').default('[]').notNull(), // JSON 数组字符串
});

export const distReturns = pgTable('dist_returns', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderId: uuid('order_id').notNull(),
  distributorId: uuid('distributor_id').notNull(),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 255 }).default('').notNull(),
  qty: integer('qty').notNull(),
  imeis: text('imeis').default('[]').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).default('0').notNull(), // 按原分销价
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const distExchanges = pgTable('dist_exchanges', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderId: uuid('order_id').notNull(),
  distributorId: uuid('distributor_id').notNull(),
  outProductId: uuid('out_product_id'),
  outName: varchar('out_name', { length: 255 }).default('').notNull(),
  outImei: varchar('out_imei', { length: 64 }).default('').notNull(),
  outPrice: numeric('out_price', { precision: 12, scale: 2 }).default('0').notNull(), // 换出新机分销价（第二十九批补列，历史单为 0）
  inProductId: uuid('in_product_id'),
  inName: varchar('in_name', { length: 255 }).default('').notNull(),
  inImei: varchar('in_imei', { length: 64 }).default('').notNull(),
  diffAmount: numeric('diff_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 新价 − 旧价
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const distPriceProtections = pgTable('dist_price_protections', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  distributorId: uuid('distributor_id').notNull(),
  distributorName: varchar('distributor_name', { length: 255 }).default('').notNull(),
  productId: uuid('product_id'),
  productName: varchar('product_name', { length: 255 }).default('').notNull(),
  qty: integer('qty').default(0).notNull(),
  oldPrice: numeric('old_price', { precision: 12, scale: 2 }).default('0').notNull(),
  newPrice: numeric('new_price', { precision: 12, scale: 2 }).default('0').notNull(),
  diffAmount: numeric('diff_amount', { precision: 12, scale: 2 }).default('0').notNull(), // (原价 − 现价) × 数量
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending | applied | paid
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const distRebateRules = pgTable('dist_rebate_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  distributorId: uuid('distributor_id'), // null = 全部分销商
  basis: varchar('basis', { length: 16 }).default('amount').notNull(), // amount 按销售额 | qty 按销量
  mode: varchar('mode', { length: 16 }).default('percent').notNull(), // percent | fixed
  rateBp: integer('rate_bp').default(0).notNull(),
  fixedAmount: numeric('fixed_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  thresholdAmount: numeric('threshold_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  thresholdQty: integer('threshold_qty').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const distRebates = pgTable('dist_rebates', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  distributorId: uuid('distributor_id').notNull(),
  distributorName: varchar('distributor_name', { length: 255 }).default('').notNull(),
  ruleId: uuid('rule_id'),
  ruleName: varchar('rule_name', { length: 255 }).default('').notNull(),
  periodFrom: varchar('period_from', { length: 10 }).default('').notNull(),
  periodTo: varchar('period_to', { length: 10 }).default('').notNull(),
  salesAmount: numeric('sales_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 统计期销售额（已扣退货）
  qty: integer('qty').default(0).notNull(),
  rebateAmount: numeric('rebate_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending | applied | paid
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});
// __TABLES_MARKETING__

/* ===== 营销模块（v26 同步）===== 金额一律 numeric(12,2) 元；时间戳 ms 用 bigint。
 * 表名以规格书附录 A 为准（mkt_* 前缀）。 */
export const mktCoupons = pgTable('mkt_coupons', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  ruleCode: varchar('rule_code', { length: 64 }).default('').notNull(), // 新建时按创建时间生成 YYMMDDHHmmss
  kind: varchar('kind', { length: 16 }).default('full').notNull(), // full 满减 | cash 代金 | discount 折扣
  valueAmount: numeric('value_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 满减/代金面额
  rateBp: integer('rate_bp').default(0).notNull(), // 折扣券折扣（万分比，如 8500 = 85 折）
  thresholdAmount: numeric('threshold_amount', { precision: 12, scale: 2 }).default('0').notNull(), // 使用门槛，0 = 无门槛
  scope: varchar('scope', { length: 16 }).default('all').notNull(), // all | product | category | brand（第十六批加 brand）
  productId: uuid('product_id'),
  productIds: text('product_ids').default('').notNull(), // 指定商品多选（第十六批）：JSON 数组字符串；空 = 回退 productId 单选
  brand: varchar('brand', { length: 255 }).default('').notNull(), // 指定品牌（第十六批，scope=brand 时用）
  category: varchar('category', { length: 64 }).default('').notNull(),
  totalQty: integer('total_qty').default(0).notNull(), // 0 = 不限总量
  perMemberLimit: integer('per_member_limit').default(0).notNull(), // 0 = 不限每人
  validFrom: varchar('valid_from', { length: 10 }).default('').notNull(),
  validTo: varchar('valid_to', { length: 10 }).default('').notNull(),
  claimable: boolean('claimable').default(false).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktMemberCoupons = pgTable('mkt_member_coupons', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  couponId: uuid('coupon_id').notNull(),
  memberId: uuid('member_id').notNull(),
  status: varchar('status', { length: 32 }).default('unused').notNull(), // unused | used | disabled（过期按券有效期实时判定）
  // 使用产品限制快照（第十六批）：发放时从券模板快照，改模板不影响已发券；scopeSnap 为空 = 存量券，回退模板现值
  scopeSnap: varchar('scope_snap', { length: 16 }).default('').notNull(),
  productIdsSnap: text('product_ids_snap').default('').notNull(),
  categorySnap: varchar('category_snap', { length: 64 }).default('').notNull(),
  brandSnap: varchar('brand_snap', { length: 255 }).default('').notNull(),
  source: varchar('source', { length: 32 }).default('manual').notNull(), // manual | level | claim | gift | newmember | referral | lottery
  sourceLabel: varchar('source_label', { length: 255 }).default('').notNull(),
  grantedBy: varchar('granted_by', { length: 255 }).default('').notNull(),
  usedOrderId: uuid('used_order_id'),
  grantOrderId: uuid('grant_order_id'), // 买即赠券来源销售单（作废时回收未用赠券用）
  usedAt: bigint('used_at', { mode: 'number' }),
  disabledAt: bigint('disabled_at', { mode: 'number' }),
  disabledBy: varchar('disabled_by', { length: 255 }).default('').notNull(),
  createdAt: createdAt(),
});

export const mktFlashSales = pgTable('mkt_flash_sales', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  productId: uuid('product_id').notNull(),
  flashPrice: numeric('flash_price', { precision: 12, scale: 2 }).notNull(),
  startAt: bigint('start_at', { mode: 'number' }).notNull(), // 毫秒时间戳
  endAt: bigint('end_at', { mode: 'number' }).notNull(),
  totalQty: integer('total_qty').default(0).notNull(), // 0 = 不限量
  soldQty: integer('sold_qty').default(0).notNull(),
  perMemberLimit: integer('per_member_limit').default(0).notNull(), // 0 = 不限每人
  // 是否允许积分抵扣（第三十批，对齐九讯云限时购表单开关）：默认否——关时抢购行金额不进积分抵扣基数，结账服务端强校验
  allowPoints: boolean('allow_points').default(false).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktFlashRecords = pgTable('mkt_flash_records', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  flashId: uuid('flash_id').notNull(),
  orderId: uuid('order_id').notNull(),
  memberId: uuid('member_id'),
  qty: integer('qty').default(0).notNull(),
  createdAt: createdAt(),
});

export const mktGiftRules = pgTable('mkt_gift_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  triggerType: varchar('trigger_type', { length: 16 }).default('amount').notNull(), // product | amount
  productId: uuid('product_id'),
  thresholdAmount: numeric('threshold_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  couponId: uuid('coupon_id').notNull(),
  giftQty: integer('gift_qty').default(1).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktBookings = pgTable('mkt_bookings', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  bookingNo: varchar('booking_no', { length: 64 }).notNull(),
  memberId: uuid('member_id'),
  customerName: varchar('customer_name', { length: 255 }).default('').notNull(),
  phone: varchar('phone', { length: 50 }).default('').notNull(),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 255 }).default('').notNull(),
  qty: integer('qty').default(1).notNull(),
  unitPrice: numeric('unit_price', { precision: 12, scale: 2 }).default('0').notNull(),
  depositAmount: numeric('deposit_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  depositId: uuid('deposit_id'), // fin_deposits 台账 id
  accountId: uuid('account_id'),
  status: varchar('status', { length: 32 }).default('booked').notNull(), // booked | picked | refunded
  orderId: uuid('order_id'), // 提货销售单
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const mktLotteries = pgTable('mkt_lotteries', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  startAt: bigint('start_at', { mode: 'number' }).notNull(),
  endAt: bigint('end_at', { mode: 'number' }).notNull(),
  perMemberLimit: integer('per_member_limit').default(0).notNull(), // 0 = 不限参与次数
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktLotteryPrizes = pgTable('mkt_lottery_prizes', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  lotteryId: uuid('lottery_id').notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  prizeType: varchar('prize_type', { length: 16 }).default('points').notNull(), // coupon | product | points | none
  couponId: uuid('coupon_id'),
  productId: uuid('product_id'),
  points: integer('points').default(0).notNull(),
  probabilityBp: integer('probability_bp').default(0).notNull(), // 万分比
  stockQty: integer('stock_qty').default(0).notNull(), // 0 = 不限库存
  awardedQty: integer('awarded_qty').default(0).notNull(),
  createdAt: createdAt(),
});

export const mktLotteryDraws = pgTable('mkt_lottery_draws', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  lotteryId: uuid('lottery_id').notNull(),
  memberId: uuid('member_id').notNull(),
  prizeId: uuid('prize_id'),
  prizeName: varchar('prize_name', { length: 255 }).default('').notNull(),
  prizeType: varchar('prize_type', { length: 16 }).default('none').notNull(),
  detail: text('detail').default('').notNull(),
  createdAt: createdAt(),
});

export const mktNewMemberRules = pgTable('mkt_new_member_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  rewardType: varchar('reward_type', { length: 16 }).default('coupon').notNull(), // coupon | points
  couponId: uuid('coupon_id'),
  couponQty: integer('coupon_qty').default(1).notNull(),
  points: integer('points').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktReferralRules = pgTable('mkt_referral_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 255 }).notNull(),
  referrerRewardType: varchar('referrer_reward_type', { length: 16 }).default('points').notNull(), // coupon | points | none
  referrerCouponId: uuid('referrer_coupon_id'),
  referrerPoints: integer('referrer_points').default(0).notNull(),
  newRewardType: varchar('new_reward_type', { length: 16 }).default('points').notNull(), // coupon | points | none
  newCouponId: uuid('new_coupon_id'),
  newPoints: integer('new_points').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const mktReferrals = pgTable('mkt_referrals', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  referrerMemberId: uuid('referrer_member_id').notNull(),
  newMemberId: uuid('new_member_id').notNull(),
  referrerRewardLabel: varchar('referrer_reward_label', { length: 500 }).default('').notNull(),
  newRewardLabel: varchar('new_reward_label', { length: 500 }).default('').notNull(),
  createdAt: createdAt(),
});
/* ===== 运营模块（v26 同步）===== */
export const opsComplaints = pgTable('ops_complaints', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  memberId: uuid('member_id'),
  customerName: varchar('customer_name', { length: 40 }).default('').notNull(),
  customerPhone: varchar('customer_phone', { length: 20 }).default('').notNull(),
  orderId: uuid('order_id'),
  orderNo: varchar('order_no', { length: 64 }).default('').notNull(),
  type: varchar('type', { length: 20 }).default('其他').notNull(),
  content: text('content').default('').notNull(),
  handlerName: varchar('handler_name', { length: 40 }).default('').notNull(),
  result: text('result').default('').notNull(),
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|processing|resolved
  classification: varchar('classification', { length: 16 }).default('').notNull(), // '' 未定性|valid 有效|invalid 无效
  respArea: varchar('resp_area', { length: 16 }).default('store').notNull(), // store 门店|region 大区
  deductionPoints: numeric('deduction_points', { precision: 12, scale: 2 }).default('0').notNull(), // 扣分值（分），仅有效投诉计入排行
  createdAt: createdAt(),
});

export const opsRankConfigs = pgTable('ops_rank_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  defaultDeductionPoints: numeric('default_deduction_points', { precision: 12, scale: 2 }).default('1').notNull(),
  createdAt: createdAt(),
});

export const opsReviewTags = pgTable('ops_review_tags', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 20 }).notNull(),
  sentiment: varchar('sentiment', { length: 16 }).default('positive').notNull(), // positive|negative
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsReviews = pgTable('ops_reviews', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  memberId: uuid('member_id'),
  customerName: varchar('customer_name', { length: 40 }).default('').notNull(),
  orderId: uuid('order_id'),
  orderNo: varchar('order_no', { length: 64 }).default('').notNull(),
  rating: integer('rating').default(5).notNull(), // 1-5 星
  content: text('content').default('').notNull(),
  tags: text('tags').default('[]').notNull(), // 标签名 JSON 数组
  createdAt: createdAt(),
});

export const opsCheckItems = pgTable('ops_check_items', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 40 }).notNull(),
  maxScore: integer('max_score').default(10).notNull(),
  kind: varchar('kind', { length: 16 }).default('both').notNull(), // both|inspect|self
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsInspections = pgTable('ops_inspections', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  kind: varchar('kind', { length: 16 }).default('inspect').notNull(), // inspect 巡店|self 自检
  inspectorName: varchar('inspector_name', { length: 40 }).default('').notNull(),
  items: text('items').default('[]').notNull(), // [{item, score, max, note}] JSON
  totalScore: integer('total_score').default(0).notNull(),
  maxScore: integer('max_score').default(0).notNull(),
  issues: text('issues').default('').notNull(),
  reviewerName: varchar('reviewer_name', { length: 40 }).default('').notNull(),
  reviewedAt: bigint('reviewed_at', { mode: 'number' }), // 毫秒时间戳，可空
  reviewResult: varchar('review_result', { length: 16 }).default('').notNull(), // '' 未复核|pass|fail
  createdAt: createdAt(),
});

export const opsRectifications = pgTable('ops_rectifications', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  inspectionId: uuid('inspection_id').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  problem: text('problem').default('').notNull(),
  assigneeName: varchar('assignee_name', { length: 40 }).default('').notNull(),
  dueAt: bigint('due_at', { mode: 'number' }), // 整改期限（毫秒时间戳），可空
  submittedAt: bigint('submitted_at', { mode: 'number' }), // 整改提交时间，可空
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|doing|review|done
  acceptorName: varchar('acceptor_name', { length: 40 }).default('').notNull(),
  acceptedAt: bigint('accepted_at', { mode: 'number' }), // 验收时间，可空
  acceptResult: varchar('accept_result', { length: 16 }).default('').notNull(), // '' 未验收|pass|fail
  createdAt: createdAt(),
});

export const opsIncentivePlans = pgTable('ops_incentive_plans', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 40 }).notNull(),
  basis: varchar('basis', { length: 16 }).default('sales').notNull(), // sales|qty
  mode: varchar('mode', { length: 16 }).default('flat').notNull(), // flat|percent|perunit
  thresholdYuan: numeric('threshold_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 销售额门槛（元）
  thresholdQty: integer('threshold_qty').default(0).notNull(),
  rewardYuan: numeric('reward_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 固定额/件奖励（元）
  rateBp: integer('rate_bp').default(0).notNull(), // 万分比
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsIncentivePayouts = pgTable('ops_incentive_payouts', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  planId: uuid('plan_id').notNull(),
  planName: varchar('plan_name', { length: 40 }).default('').notNull(),
  storeId: uuid('store_id'),
  staffName: varchar('staff_name', { length: 40 }).default('').notNull(),
  period: varchar('period', { length: 7 }).default('').notNull(), // YYYY-MM
  metricYuan: numeric('metric_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 生成时销售额快照（元）
  metricQty: integer('metric_qty').default(0).notNull(),
  amountYuan: numeric('amount_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const opsPeakConfigs = pgTable('ops_peak_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  startTime: varchar('start_time', { length: 8 }).default('').notNull(), // HH:MM
  endTime: varchar('end_time', { length: 8 }).default('').notNull(),
  thresholdCount: integer('threshold_count').default(0).notNull(),
  note: text('note').default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsLeaves = pgTable('ops_leaves', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  staffName: varchar('staff_name', { length: 40 }).default('').notNull(),
  reason: text('reason').default('').notNull(),
  startAt: bigint('start_at', { mode: 'number' }).notNull(), // 毫秒时间戳
  endAt: bigint('end_at', { mode: 'number' }), // 空 = 暂离中
  createdAt: createdAt(),
});

export const opsCheckins = pgTable('ops_checkins', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  staffName: varchar('staff_name', { length: 40 }).default('').notNull(),
  place: varchar('place', { length: 100 }).notNull(),
  purpose: varchar('purpose', { length: 100 }).default('').notNull(),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const opsDisplayItems = pgTable('ops_display_items', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 60 }).notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  note: text('note').default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsDisplayChecks = pgTable('ops_display_checks', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  checkerName: varchar('checker_name', { length: 40 }).default('').notNull(),
  results: text('results').default('[]').notNull(), // [{item_id, item_name, ok, note}] JSON
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const opsDonations = pgTable('ops_donations', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'),
  direction: varchar('direction', { length: 8 }).default('in').notNull(), // in 捐入|out 支出
  personName: varchar('person_name', { length: 40 }).default('').notNull(),
  amountYuan: numeric('amount_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  reason: text('reason').default('').notNull(),
  createdAt: createdAt(),
});

export const opsTasks = pgTable('ops_tasks', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  title: varchar('title', { length: 80 }).notNull(),
  detail: text('detail').default('').notNull(),
  assigneeName: varchar('assignee_name', { length: 40 }).default('').notNull(),
  storeId: uuid('store_id'),
  dueAt: bigint('due_at', { mode: 'number' }), // 毫秒时间戳，可空
  status: varchar('status', { length: 16 }).default('todo').notNull(), // todo|doing|done
  completedAt: bigint('completed_at', { mode: 'number' }), // 完成时刻，可空
  completeNote: text('complete_note').default('').notNull(),
  createdAt: createdAt(),
});

export const opsPtActivities = pgTable('ops_pt_activities', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  title: varchar('title', { length: 80 }).notNull(),
  storeId: uuid('store_id'),
  workDate: varchar('work_date', { length: 10 }).default('').notNull(), // YYYY-MM-DD
  headcount: integer('headcount').default(0).notNull(),
  payNote: varchar('pay_note', { length: 100 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('recruiting').notNull(), // recruiting|ongoing|done
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const opsParttimers = pgTable('ops_parttimers', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 40 }).notNull(),
  phone: varchar('phone', { length: 20 }).default('').notNull(),
  skills: varchar('skills', { length: 200 }).default('').notNull(),
  availableTime: varchar('available_time', { length: 200 }).default('').notNull(),
  note: text('note').default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsThirdMerchants = pgTable('ops_third_merchants', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 60 }).notNull(),
  channel: varchar('channel', { length: 40 }).default('').notNull(),
  contact: varchar('contact', { length: 40 }).default('').notNull(),
  phone: varchar('phone', { length: 20 }).default('').notNull(),
  note: text('note').default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const opsThirdOrders = pgTable('ops_third_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  merchantId: uuid('merchant_id').notNull(),
  merchantName: varchar('merchant_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id'),
  externalNo: varchar('external_no', { length: 60 }).default('').notNull(),
  customerName: varchar('customer_name', { length: 40 }).default('').notNull(),
  customerPhone: varchar('customer_phone', { length: 20 }).default('').notNull(),
  productDesc: varchar('product_desc', { length: 200 }).default('').notNull(),
  amountYuan: numeric('amount_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|done|cancelled
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});
/* ===== 资产模块（v26 同步）===== */
export const assetProducts = pgTable('asset_products', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  kind: varchar('kind', { length: 16 }).default('fixed').notNull(), // fixed|office
  name: varchar('name', { length: 60 }).notNull(),
  category: varchar('category', { length: 30 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  unit: varchar('unit', { length: 10 }).default('台').notNull(),
  refPriceYuan: numeric('ref_price_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const fixedAssets = pgTable('fixed_assets', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  productId: uuid('product_id'),
  name: varchar('name', { length: 60 }).notNull(),
  category: varchar('category', { length: 30 }).default('').notNull(),
  purchaseDate: varchar('purchase_date', { length: 10 }).default('').notNull(), // YYYY-MM-DD
  originalYuan: numeric('original_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  lifeYears: integer('life_years').default(5).notNull(),
  residualBp: integer('residual_bp').default(500).notNull(), // 残值率万分比，默认 5%
  storeId: uuid('store_id').notNull().references(() => stores.id),
  custodianName: varchar('custodian_name', { length: 40 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('in_use').notNull(), // in_use|idle|repair|scrapped|sold
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const assetDepreciations = pgTable('asset_depreciations', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  assetId: uuid('asset_id').notNull(),
  assetName: varchar('asset_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id'),
  period: varchar('period', { length: 7 }).default('').notNull(), // YYYY-MM
  amountYuan: numeric('amount_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  createdAt: createdAt(),
});

export const assetChanges = pgTable('asset_changes', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  assetId: uuid('asset_id').notNull(),
  assetName: varchar('asset_name', { length: 60 }).default('').notNull(),
  type: varchar('type', { length: 16 }).default('status').notNull(), // purchase|transfer|repair|repair_done|scrap|sale|status
  fromStoreId: uuid('from_store_id'),
  toStoreId: uuid('to_store_id'),
  detail: text('detail').default('').notNull(),
  amountYuan: numeric('amount_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 维修费/报废净值等
  createdAt: createdAt(),
});

export const assetSales = pgTable('asset_sales', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  assetId: uuid('asset_id').notNull(),
  assetName: varchar('asset_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id'),
  saleDate: varchar('sale_date', { length: 10 }).default('').notNull(), // YYYY-MM-DD
  priceYuan: numeric('price_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  bookValueYuan: numeric('book_value_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 出售时净值
  buyer: varchar('buyer', { length: 60 }).default('').notNull(),
  accountId: uuid('account_id'),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const officeSupplies = pgTable('office_supplies', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  productId: uuid('product_id'),
  name: varchar('name', { length: 60 }).notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  qty: integer('qty').default(0).notNull(),
  priceYuan: numeric('price_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 单价
  createdAt: createdAt(),
});

export const officeUsages = pgTable('office_usages', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  supplyId: uuid('supply_id').notNull(),
  supplyName: varchar('supply_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  userName: varchar('user_name', { length: 40 }).default('').notNull(),
  qty: integer('qty').default(0).notNull(),
  useDate: varchar('use_date', { length: 10 }).default('').notNull(), // YYYY-MM-DD
  purpose: varchar('purpose', { length: 200 }).default('').notNull(),
  createdAt: createdAt(),
});

export const officeMovements = pgTable('office_movements', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  supplyId: uuid('supply_id').notNull(),
  supplyName: varchar('supply_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  type: varchar('type', { length: 16 }).default('in').notNull(), // in|usage|stocktake|loss
  qtyDelta: integer('qty_delta').default(0).notNull(), // 带符号变动量
  qtyAfter: integer('qty_after').default(0).notNull(), // 变动后库存
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});
// __TABLES_AS__
/* 售后模块（v26 同步）：金额 numeric(12,2) 单位元；id 均为 uuid；accountId 为资金账户 uuid（fin_accounts 表由财务模块移植，暂不设外键）。
 * 注意：as_quotes 的图片字段（imageKey/imageUrl）本次留空——维修报价图片上传（uploadAsQuoteImage/clearAsQuoteImage）按用户决定不同步。 */
export const asOrders = pgTable('as_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  orderNo: varchar('order_no', { length: 64 }).notNull(),
  kind: varchar('kind', { length: 32 }).default('repair').notNull(), // repair|return|exchange
  customerName: varchar('customer_name', { length: 40 }).default('').notNull(),
  customerPhone: varchar('customer_phone', { length: 30 }).default('').notNull(),
  memberId: uuid('member_id'),
  salesOrderId: uuid('sales_order_id'),
  salesOrderNo: varchar('sales_order_no', { length: 64 }).default('').notNull(),
  productId: uuid('product_id'),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  imei: varchar('imei', { length: 40 }).default('').notNull(),
  faultType: varchar('fault_type', { length: 40 }).default('').notNull(),
  faultDesc: varchar('fault_desc', { length: 300 }).default('').notNull(),
  inspectionResult: varchar('inspection_result', { length: 300 }).default('').notNull(),
  quote: numeric('quote', { precision: 12, scale: 2 }).default('0').notNull(), // 维修报价（元）
  fee: numeric('fee', { precision: 12, scale: 2 }).default('0').notNull(), // 维修费用（实收，元）
  partsCost: numeric('parts_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  accountId: uuid('account_id'),
  feePosted: boolean('fee_posted').default(false).notNull(),
  partsPosted: boolean('parts_posted').default(false).notNull(),
  refund: numeric('refund', { precision: 12, scale: 2 }).default('0').notNull(),
  ruleId: uuid('rule_id'),
  ruleName: varchar('rule_name', { length: 60 }).default('').notNull(),
  exchangeProductId: uuid('exchange_product_id'),
  exchangeProductName: varchar('exchange_product_name', { length: 80 }).default('').notNull(),
  exchangeImei: varchar('exchange_imei', { length: 40 }).default('').notNull(),
  exchangeDiff: numeric('exchange_diff', { precision: 12, scale: 2 }).default('0').notNull(), // 正=客户补差，负=退客户
  reversed: boolean('reversed').default(false).notNull(), // 退换单完成时已冲减原订单并回库
  buyout: boolean('buyout').default(false).notNull(), // 厂家买断标记
  buyoutFactory: varchar('buyout_factory', { length: 60 }).default('').notNull(),
  buyoutAmount: numeric('buyout_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  warranty: varchar('warranty', { length: 10 }).default('').notNull(),
  transferPending: boolean('transfer_pending').default(false).notNull(),
  locationLabel: varchar('location_label', { length: 80 }).default('').notNull(),
  convertedTo: varchar('converted_to', { length: 32 }).default('').notNull(), // ''|sales|recycle
  convertedId: uuid('converted_id'),
  status: varchar('status', { length: 32 }).default('pending_check').notNull(), // pending_check|pending_quote|pending_repair|repairing|pending_pickup|done|cancelled
  note: varchar('note', { length: 200 }).default('').notNull(),
  createdAt: createdAt(),
});

export const asFactoryOrders = pgTable('as_factory_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  asOrderId: uuid('as_order_id'),
  asOrderNo: varchar('as_order_no', { length: 64 }).default('').notNull(),
  factoryName: varchar('factory_name', { length: 60 }).default('').notNull(),
  factoryNo: varchar('factory_no', { length: 60 }).default('').notNull(),
  channel: varchar('channel', { length: 40 }).default('').notNull(),
  warranty: varchar('warranty', { length: 10 }).default('').notNull(),
  sentDate: varchar('sent_date', { length: 10 }).default('').notNull(),
  expressNo: varchar('express_no', { length: 60 }).default('').notNull(),
  reason: varchar('reason', { length: 300 }).default('').notNull(),
  status: varchar('status', { length: 32 }).default('sent').notNull(), // sent|repairing|returned
  returnDate: varchar('return_date', { length: 10 }).default('').notNull(),
  partName: varchar('part_name', { length: 60 }).default('').notNull(),
  partSpec: varchar('part_spec', { length: 60 }).default('').notNull(),
  barcode: varchar('barcode', { length: 60 }).default('').notNull(),
  productId: uuid('product_id'),
  partCost: numeric('part_cost', { precision: 12, scale: 2 }).default('0').notNull(),
  partFee: numeric('part_fee', { precision: 12, scale: 2 }).default('0').notNull(),
  qty: integer('qty').default(1).notNull(),
  receiverName: varchar('receiver_name', { length: 40 }).default('').notNull(),
  repairerName: varchar('repairer_name', { length: 40 }).default('').notNull(),
  buyoutStatus: varchar('buyout_status', { length: 32 }).default('pending').notNull(), // pending|bought
  buyoutAmount: numeric('buyout_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  buyoutAt: timestamp('buyout_at', { withTimezone: true }),
  buyoutPosted: boolean('buyout_posted').default(false).notNull(),
  note: varchar('note', { length: 200 }).default('').notNull(),
  createdAt: createdAt(),
});

export const asQuotes = pgTable('as_quotes', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id'), // 适用门店，null=全部门店通用
  model: varchar('model', { length: 60 }).default('').notNull(),
  faultType: varchar('fault_type', { length: 40 }).default('').notNull(),
  productId: uuid('product_id'),
  partName: varchar('part_name', { length: 60 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  category: varchar('category', { length: 40 }).default('').notNull(),
  quote: numeric('quote', { precision: 12, scale: 2 }).default('0').notNull(),
  parts: numeric('parts', { precision: 12, scale: 2 }).default('0').notNull(),
  labor: numeric('labor', { precision: 12, scale: 2 }).default('0').notNull(),
  imageKey: varchar('image_key', { length: 255 }).default('').notNull(), // 本次不同步上传，留空
  imageUrl: varchar('image_url', { length: 500 }).default('').notNull(), // 本次不同步上传，留空
  note: varchar('note', { length: 200 }).default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const asTransfers = pgTable('as_transfers', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  asOrderId: uuid('as_order_id').notNull(),
  asOrderNo: varchar('as_order_no', { length: 64 }).default('').notNull(),
  fromStoreId: uuid('from_store_id'),
  toStoreId: uuid('to_store_id'),
  toLabel: varchar('to_label', { length: 80 }).default('').notNull(),
  status: varchar('status', { length: 32 }).default('received').notNull(), // pending|received|cancelled
  warranty: varchar('warranty', { length: 10 }).default('').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  productSpec: varchar('product_spec', { length: 60 }).default('').notNull(),
  productType: varchar('product_type', { length: 40 }).default('').notNull(),
  serial: varchar('serial', { length: 40 }).default('').notNull(),
  submittedBy: varchar('submitted_by', { length: 64 }).default('').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  note: varchar('note', { length: 200 }).default('').notNull(),
  createdAt: createdAt(),
});

export const asOldParts = pgTable('as_old_parts', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull(),
  asOrderId: uuid('as_order_id'),
  asOrderNo: varchar('as_order_no', { length: 64 }).default('').notNull(),
  name: varchar('name', { length: 60 }).notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  productId: uuid('product_id'),
  serial: varchar('serial', { length: 60 }).default('').notNull(),
  cost: numeric('cost', { precision: 12, scale: 2 }).default('0').notNull(),
  warranty: varchar('warranty', { length: 10 }).default('').notNull(),
  collector: varchar('collector', { length: 40 }).default('').notNull(),
  qty: integer('qty').default(1).notNull(),
  status: varchar('status', { length: 32 }).default('in_stock').notNull(), // in_stock|sold|scrapped|used
  note: varchar('note', { length: 200 }).default('').notNull(),
  createdAt: createdAt(),
});

export const asOldPartSales = pgTable('as_old_part_sales', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  partId: uuid('part_id').notNull(),
  partName: varchar('part_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id'),
  qty: integer('qty').default(1).notNull(),
  price: numeric('price', { precision: 12, scale: 2 }).default('0').notNull(),
  buyer: varchar('buyer', { length: 40 }).default('').notNull(),
  channel: varchar('channel', { length: 40 }).default('').notNull(),
  operatorName: varchar('operator_name', { length: 64 }).default('').notNull(),
  accountId: uuid('account_id'),
  saleDate: varchar('sale_date', { length: 10 }).default('').notNull(),
  createdAt: createdAt(),
});

export const asDiscountRules = pgTable('as_discount_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 60 }).default('').notNull(),
  category: varchar('category', { length: 40 }).default('').notNull(),
  daysLimit: integer('days_limit').default(0).notNull(),
  rateBp: integer('rate_bp').default(0).notNull(), // 折价率万分比（ratePercent×100）
  note: varchar('note', { length: 200 }).default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const asPriceRules = pgTable('as_price_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 60 }).default('').notNull(),
  days: integer('days').default(0).notNull(),
  category: varchar('category', { length: 40 }).default('').notNull(),
  note: varchar('note', { length: 200 }).default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const asPricePayouts = pgTable('as_price_payouts', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  ruleId: uuid('rule_id').notNull(),
  ruleName: varchar('rule_name', { length: 60 }).default('').notNull(),
  storeId: uuid('store_id').notNull(),
  salesOrderId: uuid('sales_order_id').notNull(),
  salesOrderNo: varchar('sales_order_no', { length: 64 }).default('').notNull(),
  orderItemId: uuid('order_item_id').notNull(),
  customerName: varchar('customer_name', { length: 40 }).default('').notNull(),
  customerPhone: varchar('customer_phone', { length: 30 }).default('').notNull(),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  buyPrice: numeric('buy_price', { precision: 12, scale: 2 }).default('0').notNull(),
  currentPrice: numeric('current_price', { precision: 12, scale: 2 }).default('0').notNull(),
  payout: numeric('payout', { precision: 12, scale: 2 }).default('0').notNull(), // 补差（元）
  accountId: uuid('account_id'),
  status: varchar('status', { length: 32 }).default('pending').notNull(), // pending|paid|cancelled
  createdAt: createdAt(),
});
/* ===== 采购优化模块（v26 同步）===== */
export const purPolicies = pgTable('pur_policies', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  policyNo: varchar('policy_no', { length: 32 }).default('').notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  statSupplier: varchar('stat_supplier', { length: 60 }).default('').notNull(),
  policyType: varchar('policy_type', { length: 8 }).default('ST').notNull(), // ST|SO
  kind: varchar('kind', { length: 16 }).default('rebate').notNull(), // rebate 返利|price 价保
  mode: varchar('mode', { length: 16 }).default('fixed').notNull(), // fixed 固定|target 达量
  storeId: uuid('store_id'), // null = 全商户
  effectiveFrom: varchar('effective_from', { length: 10 }).default('').notNull(),
  effectiveTo: varchar('effective_to', { length: 10 }).default('').notNull(),
  scopeType: varchar('scope_type', { length: 16 }).default('product').notNull(), // product|category
  scopeValue: text('scope_value').default('').notNull(), // 商品 id 逗号分隔 / 分类名逗号分隔（空=全部）
  productType: varchar('product_type', { length: 30 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('active').notNull(), // active|done|voided
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const purCashbacks = pgTable('pur_cashbacks', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  docNo: varchar('doc_no', { length: 32 }).default('').notNull(),
  policyId: uuid('policy_id'),
  title: varchar('title', { length: 80 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  bizType: varchar('biz_type', { length: 16 }).default('rebate').notNull(), // rebate|price
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  productType: varchar('product_type', { length: 30 }).default('').notNull(),
  productId: uuid('product_id'),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(), // 本系统无独立 SKU，sku 即商品 id 文本快照
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  brand: varchar('brand', { length: 40 }).default('').notNull(),
  serialNo: text('serial_no').default('').notNull(), // 序列号，逗号分隔
  unitAdjYuan: numeric('unit_adj_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 单台调减金额（元）
  qty: integer('qty').default(1).notNull(),
  totalAdjYuan: numeric('total_adj_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 总调减 = 单台 × 数量
  hangYuan: numeric('hang_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 预挂金额（元）
  status: varchar('status', { length: 16 }).default('draft').notNull(), // draft|pending|approved|processed
  billId: uuid('bill_id'), // 办理时生成的财务应收单（财务模块 fin_bills 未接入前恒为 null）
  flowNote: text('flow_note').default('').notNull(),
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  submittedAt: bigint('submitted_at', { mode: 'number' }).default(0).notNull(),
  auditedAt: bigint('audited_at', { mode: 'number' }).default(0).notNull(),
  processedAt: bigint('processed_at', { mode: 'number' }).default(0).notNull(),
  createdAt: createdAt(),
});

export const purHangItems = pgTable('pur_hang_items', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  cashbackId: uuid('cashback_id').notNull(),
  docNo: varchar('doc_no', { length: 32 }).default('').notNull(),
  title: varchar('title', { length: 80 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  bizType: varchar('biz_type', { length: 16 }).default('rebate').notNull(),
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  productType: varchar('product_type', { length: 30 }).default('').notNull(),
  productId: uuid('product_id'),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  brand: varchar('brand', { length: 40 }).default('').notNull(),
  serialId: uuid('serial_id'), // 命中的在库串号行
  imei: varchar('imei', { length: 64 }).default('').notNull(),
  qty: integer('qty').default(1).notNull(),
  hangYuan: numeric('hang_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  confirmedYuan: numeric('confirmed_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 累计已确认
  closeDiffYuan: numeric('close_diff_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 完结差额
  status: varchar('status', { length: 16 }).default('open').notNull(), // open|done
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  processedAt: bigint('processed_at', { mode: 'number' }).default(0).notNull(),
  createdAt: createdAt(),
});

export const purHangConfirms = pgTable('pur_hang_confirms', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  confirmNo: varchar('confirm_no', { length: 32 }).default('').notNull(),
  hangItemId: uuid('hang_item_id').notNull(),
  cashbackId: uuid('cashback_id').notNull(),
  docNo: varchar('doc_no', { length: 32 }).default('').notNull(),
  title: varchar('title', { length: 80 }).default('').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  bizType: varchar('biz_type', { length: 16 }).default('rebate').notNull(),
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(),
  qty: integer('qty').default(1).notNull(),
  imei: varchar('imei', { length: 64 }).default('').notNull(),
  hangYuan: numeric('hang_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  confirmYuan: numeric('confirm_yuan', { precision: 12, scale: 2 }).default('0').notNull(), // 本次确认金额
  processedAt: bigint('processed_at', { mode: 'number' }).default(0).notNull(),
  operator: varchar('operator', { length: 40 }).default('').notNull(),
  flowId: uuid('flow_id'), // 确认生成的财务流水（财务模块未接入前恒为 null）
  createdAt: createdAt(),
});

export const purStoreRequests = pgTable('pur_store_requests', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(),
  statTag: varchar('stat_tag', { length: 40 }).default('').notNull(),
  stockSnapshot: integer('stock_snapshot').default(0).notNull(), // 提交时现有库存
  lockedQty: integer('locked_qty').default(0).notNull(), // 订单锁定量：本系统恒为 0
  requestQty: integer('request_qty').default(1).notNull(),
  approvedQty: integer('approved_qty'), // null = 未审核
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|approved|rejected
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  auditor: varchar('auditor', { length: 40 }).default('').notNull(),
  auditedAt: bigint('audited_at', { mode: 'number' }).default(0).notNull(),
  reason: text('reason').default('').notNull(),
  auditNote: text('audit_note').default('').notNull(),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const purPrepareItems = pgTable('pur_prepare_items', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  requestId: uuid('request_id').notNull(),
  storeId: uuid('store_id').notNull().references(() => stores.id), // 要货门店
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(),
  productType: varchar('product_type', { length: 30 }).default('').notNull(),
  orderType: varchar('order_type', { length: 16 }).default('门店要货').notNull(),
  statTag: varchar('stat_tag', { length: 40 }).default('').notNull(),
  demandQty: integer('demand_qty').default(0).notNull(),
  processedQty: integer('processed_qty').default(0).notNull(),
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|done
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  note: text('note').default('').notNull(),
  reason: text('reason').default('').notNull(),
  auditNote: text('audit_note').default('').notNull(),
  createdAt: createdAt(),
});
/* ===== 库存优化模块（v26 同步）===== */
export const invPriorityRules = pgTable('inv_priority_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  title: varchar('title', { length: 60 }).notNull(),
  category: varchar('category', { length: 30 }).default('').notNull(),
  brand: varchar('brand', { length: 30 }).default('').notNull(),
  productId: uuid('product_id'), // null = 不限商品
  skuId: varchar('sku_id', { length: 20 }).default('').notNull(),
  imei: varchar('imei', { length: 30 }).default('').notNull(), // 指定单台串号
  storeId: uuid('store_id'), // null = 全部门店
  supplier: varchar('supplier', { length: 60 }).default('').notNull(),
  costRatioBp: integer('cost_ratio_bp'), // 成本比例万分比，null = 不限
  ageOp: varchar('age_op', { length: 8 }).default('').notNull(), // '' 不限|gt 大于|lt 小于
  ageDays: integer('age_days').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

// 优出标记落点：部署版 serials 表为 Phase 1 表（不改），标记记在此表；list-serials 据此返回 priority
export const invPriorityMarks = pgTable(
  'inv_priority_marks',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id),
    ruleId: uuid('rule_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('inv_priority_marks_rule_serial_unique').on(t.ruleId, t.serialId)],
);

export const safetyStockConfigs = pgTable('safety_stock_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  storeId: uuid('store_id').notNull().references(() => stores.id),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  skuId: varchar('sku_id', { length: 64 }).default('').notNull(),
  safetyQty: integer('safety_qty').default(0).notNull(),
  note: varchar('note', { length: 120 }).default('').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).default(0).notNull(),
  createdAt: createdAt(),
});

export const safetyStockHistory = pgTable('safety_stock_history', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  configId: uuid('config_id'),
  storeId: uuid('store_id').notNull(),
  productId: uuid('product_id').notNull(),
  productName: varchar('product_name', { length: 80 }).default('').notNull(),
  spec: varchar('spec', { length: 60 }).default('').notNull(),
  action: varchar('action', { length: 16 }).default('create').notNull(), // create|update|delete|import
  safetyQty: integer('safety_qty').default(0).notNull(),
  note: text('note').default('').notNull(),
  operator: varchar('operator', { length: 40 }).default('').notNull(),
  createdAt: createdAt(),
});

export const logisticsOrders = pgTable('logistics_orders', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  no: varchar('no', { length: 32 }).default('').notNull(), // 物流单号 WL+日期+随机
  kind: varchar('kind', { length: 16 }).default('custom').notNull(), // custom|transfer
  bizNo: varchar('biz_no', { length: 60 }).default('').notNull(), // 业务单号（调拨单号/订单号）
  fromStoreId: uuid('from_store_id'),
  toStoreId: uuid('to_store_id'),
  fromStoreName: varchar('from_store_name', { length: 60 }).default('').notNull(),
  toStoreName: varchar('to_store_name', { length: 60 }).default('').notNull(),
  sender: varchar('sender', { length: 30 }).default('').notNull(),
  receiver: varchar('receiver', { length: 30 }).default('').notNull(),
  receiverPhone: varchar('receiver_phone', { length: 20 }).default('').notNull(),
  receiverAddress: varchar('receiver_address', { length: 120 }).default('').notNull(),
  method: varchar('method', { length: 30 }).default('').notNull(),
  trackingNo: varchar('tracking_no', { length: 40 }).default('').notNull(),
  feeYuan: numeric('fee_yuan', { precision: 12, scale: 2 }).default('0').notNull(),
  settleStatus: varchar('settle_status', { length: 16 }).default('unsettled').notNull(), // unsettled|settled
  expressStatus: varchar('express_status', { length: 30 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|shipped|signed|cancelled
  submitter: varchar('submitter', { length: 40 }).default('').notNull(),
  flowId: uuid('flow_id'), // 结算生成的财务流水（财务模块未接入前恒为 null）
  shippedAt: bigint('shipped_at', { mode: 'number' }).default(0).notNull(),
  signedAt: bigint('signed_at', { mode: 'number' }).default(0).notNull(),
  settledAt: bigint('settled_at', { mode: 'number' }).default(0).notNull(),
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});
/* ===== 会员优化模块（v26 同步）===== */
export const memberPointsFlows = pgTable('member_points_flows', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  memberId: uuid('member_id').notNull(),
  delta: integer('delta').notNull(), // 积分变动（可正可负）
  balanceAfter: integer('balance_after').notNull(), // 变动后余额
  source: varchar('source', { length: 32 }).default('').notNull(), // 如 任务奖励
  note: text('note').default('').notNull(),
  createdAt: createdAt(),
});

export const memberTaskDefs = pgTable('member_task_defs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  code: varchar('code', { length: 32 }).notNull(), // profile|address|firstbuy|browse|quiz|flash
  name: varchar('name', { length: 60 }).notNull(),
  category: varchar('category', { length: 16 }).default('basic').notNull(), // basic|daily|advanced
  conditionText: text('condition_text').default('').notNull(),
  rewardPoints: integer('reward_points').default(0).notNull(),
  active: boolean('active').default(true).notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: createdAt(),
});

export const memberTaskRecords = pgTable('member_task_records', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  memberId: uuid('member_id').notNull(),
  taskDefId: uuid('task_def_id').notNull(),
  taskName: varchar('task_name', { length: 60 }).default('').notNull(),
  category: varchar('category', { length: 16 }).default('').notNull(),
  rewardPoints: integer('reward_points').default(0).notNull(),
  dayKey: varchar('day_key', { length: 10 }).default('').notNull(), // 完成当日（查看者本地日期）
  createdAt: createdAt(),
});

export const rvConfigs = pgTable('rv_configs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  kind: varchar('kind', { length: 16 }).default('source').notNull(), // source|script|tag_type|tag
  name: varchar('name', { length: 60 }).notNull(),
  note: text('note').default('').notNull(), // tag 的 note 存所属标签类型名
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const rvScheduleRules = pgTable('rv_schedule_rules', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 60 }).notNull(),
  cycleText: varchar('cycle_text', { length: 60 }).default('').notNull(),
  sourceName: varchar('source_name', { length: 60 }).default('').notNull(),
  scriptName: varchar('script_name', { length: 60 }).default('').notNull(),
  note: text('note').default('').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: createdAt(),
});

export const rvTasks = pgTable('rv_tasks', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  name: varchar('name', { length: 80 }).notNull(),
  type: varchar('type', { length: 16 }).default('intent').notNull(), // intent|scheduled
  sourceName: varchar('source_name', { length: 60 }).default('').notNull(),
  scriptName: varchar('script_name', { length: 60 }).default('').notNull(),
  validFrom: varchar('valid_from', { length: 10 }).default('').notNull(),
  validTo: varchar('valid_to', { length: 10 }).default('').notNull(),
  status: varchar('status', { length: 16 }).default('active').notNull(), // active|deleted 软删除
  createdAt: createdAt(),
});

export const rvDetails = pgTable('rv_details', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  taskId: uuid('task_id').notNull(),
  memberId: uuid('member_id'),
  memberName: varchar('member_name', { length: 40 }).default('').notNull(),
  phone: varchar('phone', { length: 20 }).default('').notNull(),
  storeId: uuid('store_id'),
  storeName: varchar('store_name', { length: 60 }).default('').notNull(),
  visitor: varchar('visitor', { length: 30 }).default('').notNull(),
  visitedAt: bigint('visited_at', { mode: 'number' }).default(0).notNull(), // 0 = 尚未回访
  result: text('result').default('').notNull(),
  converted: boolean('converted').default(false).notNull(),
  intentLevel: varchar('intent_level', { length: 30 }).default('').notNull(),
  tags: varchar('tags', { length: 200 }).default('').notNull(),
  visitCount: integer('visit_count').default(0).notNull(),
  createdAt: createdAt(),
});

export const memberCerts = pgTable('member_certs', {
  id: id(),
  tenantId: tenantId().references(() => tenants.id),
  memberId: uuid('member_id').notNull(),
  kind: varchar('kind', { length: 16 }).default('student').notNull(), // student|corporate
  schoolName: varchar('school_name', { length: 80 }).default('').notNull(),
  certNo: varchar('cert_no', { length: 40 }).default('').notNull(),
  enrollDate: varchar('enroll_date', { length: 10 }).default('').notNull(),
  gradDate: varchar('grad_date', { length: 10 }).default('').notNull(),
  education: varchar('education', { length: 20 }).default('').notNull(),
  companyName: varchar('company_name', { length: 80 }).default('').notNull(),
  employeeNo: varchar('employee_no', { length: 40 }).default('').notNull(),
  certDate: varchar('cert_date', { length: 10 }).default('').notNull(),
  expireDate: varchar('expire_date', { length: 10 }).default('').notNull(),
  photoKey: varchar('photo_key', { length: 255 }).default('').notNull(), // 本次不同步上传，恒为空
  photoUrl: varchar('photo_url', { length: 500 }).default('').notNull(), // 本次不同步上传，恒为空
  status: varchar('status', { length: 16 }).default('pending').notNull(), // pending|approved|rejected
  rejectReason: text('reject_reason').default('').notNull(),
  reviewer: varchar('reviewer', { length: 40 }).default('').notNull(),
  reviewedAt: bigint('reviewed_at', { mode: 'number' }).default(0).notNull(),
  createdAt: createdAt(),
});
