/**
 * recycle.ts — 回收模块路由（v26 同步）。
 * 挂载后基址 /api/recycle（挂载由统筹在 routes.ts 做，本文件只导出 router）。
 * 约定（与规格书/部署总约定一致）：
 * - 金额出入参一律用“元”（number，2 位小数）；响应里沿用 artifact 的 `*_cents` 字段名，
 *   但值是元（÷100 换算后），trade_in_cents 例外：它对应 orders.trade_in_cents 列，单位仍是分。
 * - id 一律是部署的 uuid 字符串（artifact 的整数 id 在此不存在）。
 * - 记账统一走 postFlow（common.ts 占位实现：财务模块实现前调用会抛错，业务写操作随事务回滚）。
 * - 回收采购未付差额记供应商应付：写入 fin_bills（财务模块表，kind=payable、source=recycle_purchase），
 *   同时在 recycle_purchases.paid/unpaid 列留快照；供应商无往来档案时 partnerId 为空，以 partnerName 认供应商。
 */
import { ilike, inArray, or } from 'drizzle-orm';
import { assertStoreInTenant, requireAuth, requireSuper } from '../auth';
import {
  finBills,
  memberBalanceFlows,
  memberPointsFlows,
  members,
  orderItems,
  orders,
  products,
  purchaseItems,
  purchases,
  recycleCancelFeedbacks,
  recycleOrders,
  recyclePurchases,
  recycleResales,
  recycleReturns,
  recycleStock,
  recycleStocktakes,
  recycleTransfers,
  recycleValueAdds,
  serials,
  staff,
  stock,
  stockMovements,
  stores,
  tenants,
  tradeIns,
} from '../db/schema';
import {
  and,
  assertSerialFormat,
  assertSerialSellable,
  assertSerialsNotArchived,
  db,
  desc,
  eq,
  err,
  express,
  fail,
  gte,
  lte,
  msToDate,
  normalizeSerial,
  num,
  postFlow,
  round2,
  sql,
  tenant,
  wrap,
  writeOpLog,
} from './common';

export const recycleRouter = express.Router();
recycleRouter.use(requireAuth);

/* ---------------- 小帮手 ---------------- */

const s = (v: unknown): string => String(v ?? '').trim();
/** 门店筛选参数：'all'（全部门店）/空 → ''，表示不加门店条件；正常 uuid 才返回。 */
const qStoreId = (v: unknown): string => {
  const x = s(v);
  return x === 'all' ? '' : x;
};
const iso = (d: unknown): string => (d ? new Date(d as any).toISOString() : '');
const yuan = (v: unknown): number => round2(num(v));
const centsToYuan = (c: unknown): number => round2(num(c) / 100);

function docNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}${ymd}-${String(d.getTime()).slice(-6)}`;
}

function qInt(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : def;
}

async function storeNames(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function requireStore(tid: string, storeId: string): Promise<void> {
  if (!storeId) fail('请选择门店', 400);
  if (!(await assertStoreInTenant(storeId, tid))) fail('门店不属于当前商户', 403);
}

async function adjustStock(tx: any, tid: string, storeId: string, productId: string, delta: number): Promise<void> {
  const rows = await tx.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, productId))).limit(1);
  if (!rows.length) {
    if (delta < 0) fail('库存不足', 400);
    await tx.insert(stock).values({ tenantId: tid, storeId, productId, qty: delta });
    return;
  }
  const next = rows[0].qty + delta;
  if (next < 0) fail('库存不足', 400);
  await tx.update(stock).set({ qty: next }).where(eq(stock.id, rows[0].id));
}

/* 成本快照（第五批，与 routes.ts checkout 同口径）：串码取入库批次成本，非串码取最近入库批次成本，
 * 查不到回退商品当前成本价。以旧换新订单行也写快照，保证报表毛利口径统一。 */
async function lineCostSnapshotR(tx: any, tid: string, storeId: string, productId: string, qty: number, imei: string): Promise<number> {
  const prod = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
  const fallback = yuan(prod[0]?.costPrice);
  if (imei) {
    const sr = await tx.select().from(serials).where(and(eq(serials.tenantId, tid), eq(serials.serial, imei))).limit(1);
    if (sr.length && sr[0].purchaseId) {
      const pi = await tx
        .select()
        .from(purchaseItems)
        .where(and(eq(purchaseItems.purchaseId, sr[0].purchaseId), eq(purchaseItems.productId, productId)))
        .limit(1);
      if (pi.length) return yuan(pi[0].costPrice);
    }
    return fallback;
  }
  const rows = await tx
    .select({ c: purchaseItems.costPrice })
    .from(purchaseItems)
    .innerJoin(purchases, eq(purchaseItems.purchaseId, purchases.id))
    .where(and(eq(purchases.tenantId, tid), eq(purchaseItems.productId, productId)))
    .orderBy(desc(purchases.createdAt))
    .limit(1);
  return round2((rows.length ? yuan(rows[0].c) : fallback) * qty);
}

async function assertImeiNotInRecycleStock(tid: string, imei: string, tx?: any): Promise<void> {
  const q = tx || db;
  const rows = await q
    .select()
    .from(recycleStock)
    .where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.imei, imei), eq(recycleStock.status, 'in_stock')))
    .limit(1);
  if (rows.length) fail(`串号 ${imei} 已在回收库存中，不能重复回收`, 400);
}

async function getRecycleOrder(tid: string, id: string, tx?: any): Promise<any> {
  const q = tx || db;
  const rows = await q
    .select()
    .from(recycleOrders)
    .where(and(eq(recycleOrders.id, id), eq(recycleOrders.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('回收单不存在', 400);
  return rows[0];
}

async function requireRecycleUnit(tid: string, stockId: string, tx?: any): Promise<any> {
  const q = tx || db;
  const rows = await q
    .select()
    .from(recycleStock)
    .where(and(eq(recycleStock.id, stockId), eq(recycleStock.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('这台回收机不存在', 400);
  return rows[0];
}

function recycleOrderRow(r: any, names: Map<string, string>): any {
  let inspection: any[] = [];
  try {
    const v = JSON.parse(r.inspection || '[]');
    if (Array.isArray(v)) inspection = v;
  } catch { /* 脏数据按无检测项处理 */ }
  return {
    id: r.id, order_no: r.orderNo, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
    brand: r.brand, model: r.model, imei: r.imei, grade: r.grade, inspection,
    price_cents: yuan(r.price), customer_name: r.customerName, customer_phone: r.customerPhone,
    account_id: r.accountId, status: r.status, cancel_reason: r.cancelReason,
    source: r.source, source_id: r.sourceId, note: r.note, created_at: iso(r.createdAt),
  };
}

function recycleStockRow(r: any, names: Map<string, string>, orderNos: Map<string, string>): any {
  return {
    id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
    recycle_order_id: r.recycleOrderId,
    order_no: r.recycleOrderId ? (orderNos.get(r.recycleOrderId) ?? '') : '',
    brand: r.brand, model: r.model, imei: r.imei, grade: r.grade,
    cost_cents: yuan(r.cost), value_cents: yuan(r.value), status: r.status,
    product_id: r.productId, created_at: iso(r.createdAt),
  };
}

/** 回收单取消时自动生成一条待回访记录（同一张回收单只生成一条）；会员按客户手机号匹配。 */
async function ensureCancelFeedback(tx: any, order: any): Promise<void> {
  const ex = await tx.select().from(recycleCancelFeedbacks).where(eq(recycleCancelFeedbacks.recycleOrderId, order.id)).limit(1);
  if (ex.length) return;
  let memberId: string | null = null;
  let memberLevel = '';
  if (order.customerPhone) {
    const m = await tx
      .select()
      .from(members)
      .where(and(eq(members.tenantId, order.tenantId), eq(members.phone, order.customerPhone)))
      .limit(1);
    if (m.length) {
      memberId = m[0].id;
      memberLevel = m[0].tier || '';
    }
  }
  await tx.insert(recycleCancelFeedbacks).values({
    tenantId: order.tenantId, recycleOrderId: order.id, storeId: order.storeId,
    memberId, memberPhone: order.customerPhone || '', memberLevel,
    orderNo: order.orderNo, amount: String(yuan(order.price)), qty: 1, adderName: '',
    orderedAt: order.createdAt,
  });
}

/* ---------------- 回收单 ---------------- */

recycleRouter.post('/create-recycle-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  const model = s(b.model);
  const imei = normalizeSerial(b.imei);
  if (!model) return err(res, 400, '请填写型号');
  if (!imei) return err(res, 400, '请填写串号 IMEI');
  assertSerialFormat([imei]); // 全系统统一：串码恰好 15 位纯数字（回收新录入同样受管）
  const price = yuan(b.priceYuan);
  if (price < 0) return err(res, 400, '回收价不正确');
  await assertImeiNotInRecycleStock(tid, imei);
  const [row] = await db.insert(recycleOrders).values({
    tenantId: tid, storeId, orderNo: docNo('HS'),
    brand: s(b.brand), model, imei, grade: s(b.grade),
    inspection: JSON.stringify(Array.isArray(b.inspection) ? b.inspection : []),
    price: String(price), customerName: s(b.customerName), customerPhone: s(b.customerPhone),
    accountId: b.accountId ? s(b.accountId) : null, status: 'pending', source: 'direct', note: s(b.note),
  }).returning();
  const names = await storeNames(tid);
  return res.status(201).json({ order: recycleOrderRow(row, names) });
}));

recycleRouter.get('/list-recycle-orders', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(recycleOrders.tenantId, tid)];
  if (s(req.query.status)) conds.push(eq(recycleOrders.status, s(req.query.status)));
  if (qStoreId(req.query.storeId)) conds.push(eq(recycleOrders.storeId, qStoreId(req.query.storeId)));
  const kw = s(req.query.keyword);
  if (kw) {
    const k = `%${kw}%`;
    conds.push(or(ilike(recycleOrders.brand, k), ilike(recycleOrders.model, k), ilike(recycleOrders.imei, k), ilike(recycleOrders.customerName, k), ilike(recycleOrders.orderNo, k))!);
  }
  const rows = await db.select().from(recycleOrders).where(and(...conds)).orderBy(desc(recycleOrders.createdAt)).limit(qInt(req.query.limit, 100));
  const names = await storeNames(tid);
  return res.json({ orders: rows.map((r) => recycleOrderRow(r, names)) });
}));

recycleRouter.post('/confirm-recycle-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const order = await getRecycleOrder(tid, s(b.orderId));
  if (order.status !== 'pending') return err(res, 400, '只有待检测的回收单可以确认回收');
  await assertImeiNotInRecycleStock(tid, order.imei);
  const accountId = b.accountId ? s(b.accountId) : order.accountId;
  const price = yuan(order.price);
  await db.transaction(async (tx) => {
    await tx.update(recycleOrders).set({ status: 'recycled', accountId }).where(eq(recycleOrders.id, order.id));
    await tx.insert(recycleStock).values({
      tenantId: tid, storeId: order.storeId, recycleOrderId: order.id,
      brand: order.brand, model: order.model, imei: order.imei, grade: order.grade,
      cost: String(price), value: String(price), status: 'in_stock',
    });
    if (price > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: order.storeId, accountId,
        direction: 'out', amount: price, category: '回收付款',
        sourceType: 'recycle', sourceId: order.id,
        remark: `${order.brand} ${order.model} · 串号 ${order.imei}${order.customerName ? ` · 客户 ${order.customerName}` : ''}`,
      });
    }
  });
  return res.json({ ok: true });
}));

recycleRouter.post('/cancel-recycle-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const reason = s(b.reason);
  if (!reason) return err(res, 400, '请填写取消原因');
  const order = await getRecycleOrder(tid, s(b.orderId));
  if (order.status === 'cancelled') return err(res, 400, '这张回收单已经取消过了');
  if (order.status === 'resold') return err(res, 400, '这台机器已经转售，不能取消回收单');
  const wasRecycled = order.status === 'recycled';
  const price = yuan(order.price);
  await db.transaction(async (tx) => {
    if (wasRecycled) {
      const units = await tx.select().from(recycleStock).where(eq(recycleStock.recycleOrderId, order.id));
      for (const u of units) {
        if (u.status === 'converted') fail('这台机器已转为销售机，不能取消回收单', 400);
        if (u.status === 'in_stock') {
          await tx.update(recycleStock).set({ status: 'removed' }).where(eq(recycleStock.id, u.id));
        }
      }
    }
    await tx.update(recycleOrders).set({ status: 'cancelled', cancelReason: reason }).where(eq(recycleOrders.id, order.id));
    if (wasRecycled && price > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: order.storeId, accountId: order.accountId,
        direction: 'in', amount: price, category: '回收退款',
        sourceType: 'recycle', sourceId: order.id, remark: `取消回收冲回 · ${reason}`,
      });
    }
    await ensureCancelFeedback(tx, order);
  });
  return res.json({ ok: true });
}));

/* ---------------- 回收库存 / 调拨 / 盘点 ---------------- */

recycleRouter.get('/list-recycle-stock', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const status = s(req.query.status) || 'in_stock';
  const conds: any[] = [eq(recycleStock.tenantId, tid)];
  if (status) conds.push(eq(recycleStock.status, status));
  if (qStoreId(req.query.storeId)) conds.push(eq(recycleStock.storeId, qStoreId(req.query.storeId)));
  const kw = s(req.query.keyword);
  if (kw) {
    const k = `%${kw}%`;
    conds.push(or(ilike(recycleStock.brand, k), ilike(recycleStock.model, k), ilike(recycleStock.imei, k))!);
  }
  const rows = await db.select().from(recycleStock).where(and(...conds)).orderBy(desc(recycleStock.createdAt)).limit(qInt(req.query.limit, 200));
  const allInStock = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.status, 'in_stock')));
  const names = await storeNames(tid);
  const orderIds = [...new Set(rows.map((r) => r.recycleOrderId).filter((x): x is string => !!x))];
  const orderRows = orderIds.length
    ? await db.select().from(recycleOrders).where(inArray(recycleOrders.id, orderIds))
    : [];
  const orderNos = new Map(orderRows.map((o) => [o.id, o.orderNo]));
  return res.json({
    units: rows.map((r) => recycleStockRow(r, names, orderNos)),
    in_stock_count: allInStock.length,
    in_stock_value_cents: round2(allInStock.reduce((a, r) => a + yuan(r.value), 0)),
    in_stock_cost_cents: round2(allInStock.reduce((a, r) => a + yuan(r.cost), 0)),
  });
}));

recycleRouter.post('/transfer-recycle-stock', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const toStoreId = s(b.toStoreId);
  await requireStore(tid, toStoreId);
  const unit = await requireRecycleUnit(tid, s(b.stockId));
  if (unit.status !== 'in_stock') return err(res, 400, '只有在库的回收机可以调拨');
  if (unit.storeId === toStoreId) return err(res, 400, '目标门店就是当前门店，不用调拨');
  await db.transaction(async (tx) => {
    await tx.update(recycleStock).set({ storeId: toStoreId }).where(eq(recycleStock.id, unit.id));
    await tx.insert(recycleTransfers).values({
      tenantId: tid, stockId: unit.id, fromStoreId: unit.storeId, toStoreId, note: s(b.note),
    });
  });
  return res.json({ ok: true });
}));

recycleRouter.get('/list-recycle-transfers', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(recycleTransfers).where(eq(recycleTransfers.tenantId, tid)).orderBy(desc(recycleTransfers.createdAt)).limit(qInt(req.query.limit, 100));
  if (!rows.length) return res.json({ transfers: [] });
  const units = await db.select().from(recycleStock).where(inArray(recycleStock.id, [...new Set(rows.map((r) => r.stockId))]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const names = await storeNames(tid);
  return res.json({
    transfers: rows.map((r) => {
      const u = unitById.get(r.stockId);
      return {
        id: r.id, stock_id: r.stockId,
        label: u ? `${u.brand} ${u.model}`.trim() : '回收机',
        imei: u?.imei ?? '',
        from_store_name: names.get(r.fromStoreId) ?? '', to_store_name: names.get(r.toStoreId) ?? '',
        note: r.note, created_at: iso(r.createdAt),
      };
    }),
  });
}));

recycleRouter.post('/create-recycle-stocktake', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  const countedCount = Number(b.countedCount) || 0;
  if (!Number.isInteger(countedCount) || countedCount < 0) return err(res, 400, '实盘台数不正确');
  const missingImeis: string[] = Array.isArray(b.missingImeis) ? b.missingImeis.map((x: unknown) => s(x)).filter(Boolean) : [];
  const inStock = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.storeId, storeId), eq(recycleStock.status, 'in_stock')));
  const expected = inStock.length;
  const missing = inStock.filter((u) => missingImeis.includes(u.imei));
  const diffParts: string[] = [];
  if (s(b.note)) diffParts.push(s(b.note));
  if (missing.length > 0) diffParts.push(`盘亏 ${missing.length} 台：${missing.map((u) => u.imei).join('、')}`);
  if (countedCount !== expected - missing.length) diffParts.push(`账面 ${expected} 台，实盘 ${countedCount} 台，差异 ${countedCount - expected} 台`);
  await db.transaction(async (tx) => {
    await tx.insert(recycleStocktakes).values({
      tenantId: tid, storeId, expectedCount: expected, countedCount, diffNote: diffParts.join('；'),
    });
    for (const u of missing) {
      await tx.update(recycleStock).set({ status: 'removed' }).where(eq(recycleStock.id, u.id));
    }
  });
  return res.json({ ok: true, expected_count: expected, counted_count: countedCount, removed_count: missing.length });
}));

recycleRouter.get('/list-recycle-stocktakes', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(recycleStocktakes.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(recycleStocktakes.storeId, qStoreId(req.query.storeId)));
  const rows = await db.select().from(recycleStocktakes).where(and(...conds)).orderBy(desc(recycleStocktakes.createdAt)).limit(qInt(req.query.limit, 50));
  const names = await storeNames(tid);
  return res.json({
    stocktakes: rows.map((r) => ({
      id: r.id, store_name: names.get(r.storeId) ?? '',
      expected_count: r.expectedCount, counted_count: r.countedCount,
      diff_note: r.diffNote, created_at: iso(r.createdAt),
    })),
  });
}));

/* ---------------- 转销售机 / 增值 ---------------- */

recycleRouter.post('/convert-recycle-to-product', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const unit = await requireRecycleUnit(tid, s(b.stockId));
  if (unit.status !== 'in_stock') return err(res, 400, '只有在库的回收机可以转销售机');
  // 转销售机要新建 serials 档案：串码统一校验（格式 + 与已有档案验重）
  const imei = normalizeSerial(unit.imei);
  assertSerialFormat([imei]);
  await assertSerialsNotArchived(tid, [imei]);
  const price = yuan(b.priceYuan);
  if (price < 0) return err(res, 400, '定价不正确');
  const name = s(b.name) || `${unit.brand} ${unit.model}（二手）`.trim();
  const productId = await db.transaction(async (tx) => {
    const [product] = await tx.insert(products).values({
      tenantId: tid, name, barcode: null, brand: unit.brand, category: '二手机',
      spec: unit.grade ? `成色 ${unit.grade}` : '',
      costPrice: String(yuan(unit.cost)), retailPrice: String(price),
      serialManaged: true, active: true,
    }).returning();
    if (!product) fail('转销售机失败，请重试', 500);
    await adjustStock(tx, tid, unit.storeId, product.id, 1);
    await tx.insert(serials).values({
      tenantId: tid, storeId: unit.storeId, productId: product.id, serial: imei, status: 'in_stock',
    });
    await tx.insert(stockMovements).values({
      tenantId: tid, storeId: unit.storeId, productId: product.id,
      type: 'import', qtyChange: 1, serial: imei, refId: unit.id,
      remark: `回收机转销售机 · 串号 ${imei}`,
    });
    await tx.update(recycleStock).set({ status: 'converted', productId: product.id }).where(eq(recycleStock.id, unit.id));
    return product.id;
  });
  return res.json({ product_id: productId });
}));

recycleRouter.post('/add-recycle-value-add', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const unit = await requireRecycleUnit(tid, s(b.stockId));
  if (unit.status !== 'in_stock') return err(res, 400, '只有在库的回收机可以做增值处理');
  const kind = s(b.kind) || '维修';
  if (!['维修', '换件', '翻新', '其他'].includes(kind)) return err(res, 400, '增值类型不正确');
  const cost = yuan(b.costYuan);
  const partCost = b.partCostYuan != null ? yuan(b.partCostYuan) : 0;
  const newValue = b.newValueYuan != null ? yuan(b.newValueYuan) : yuan(unit.value);
  if (cost < 0 || partCost < 0 || newValue < 0) return err(res, 400, '金额不正确');
  const [row] = await db.insert(recycleValueAdds).values({
    tenantId: tid, stockId: unit.id, docNo: docNo('ZZ'), storeId: unit.storeId,
    status: 'pending', kind, cost: String(cost),
    recycleCost: String(yuan(unit.cost)), afterCost: String(round2(yuan(unit.cost) + cost)),
    newValue: String(newValue),
    partName: s(b.partName), partSerial: s(b.partSerial), partCost: String(partCost),
    accountId: b.accountId ? s(b.accountId) : null,
    submitterName: req.user?.username || '', note: s(b.note),
  }).returning();
  return res.json({ ok: true, id: row.id, doc_no: row.docNo });
}));

recycleRouter.post('/complete-recycle-value-add', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(recycleValueAdds).where(and(eq(recycleValueAdds.id, s(req.body?.id)), eq(recycleValueAdds.tenantId, tid))).limit(1);
  const doc = rows[0];
  if (!doc) return err(res, 400, '增值单不存在');
  if (doc.status === 'done') return err(res, 400, '这张增值单已经完成了');
  if (doc.status === 'void') return err(res, 400, '这张增值单已作废，不能完成');
  const unit = await requireRecycleUnit(tid, doc.stockId);
  if (unit.status !== 'in_stock') return err(res, 400, '这台回收机已不在库，不能完成增值');
  const cost = yuan(doc.cost);
  const afterCost = round2(yuan(unit.cost) + cost);
  await db.transaction(async (tx) => {
    await tx.update(recycleStock).set({ cost: String(afterCost), value: String(yuan(doc.newValue)) }).where(eq(recycleStock.id, unit.id));
    await tx.update(recycleValueAdds).set({
      status: 'done', recycleCost: String(yuan(unit.cost)), afterCost: String(afterCost),
      operatorName: req.user?.username || '', operatedAt: new Date(),
    }).where(eq(recycleValueAdds.id, doc.id));
    if (cost > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: unit.storeId, accountId: doc.accountId,
        direction: 'out', amount: cost, category: '回收增值支出',
        sourceType: 'recycle_valueadd', sourceId: doc.id,
        remark: `${doc.kind}${doc.docNo ? ` · ${doc.docNo}` : ''}${doc.note ? ` · ${doc.note}` : ''}`,
      });
    }
  });
  return res.json({ ok: true });
}));

recycleRouter.post('/void-recycle-value-add', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(recycleValueAdds).where(and(eq(recycleValueAdds.id, s(req.body?.id)), eq(recycleValueAdds.tenantId, tid))).limit(1);
  const doc = rows[0];
  if (!doc) return err(res, 400, '增值单不存在');
  if (doc.status === 'done') return err(res, 400, '已完成的增值单不能作废（成本已更新到库存台）');
  if (doc.status === 'void') return err(res, 400, '这张增值单已经作废过了');
  await db.update(recycleValueAdds).set({
    status: 'void', operatorName: req.user?.username || '', operatedAt: new Date(),
  }).where(eq(recycleValueAdds.id, doc.id));
  return res.json({ ok: true });
}));

recycleRouter.get('/list-recycle-value-adds', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(recycleValueAdds.tenantId, tid)];
  if (s(req.query.stockId)) conds.push(eq(recycleValueAdds.stockId, s(req.query.stockId)));
  if (s(req.query.status)) conds.push(eq(recycleValueAdds.status, s(req.query.status)));
  if (s(req.query.keyword)) conds.push(ilike(recycleValueAdds.docNo, `%${s(req.query.keyword)}%`));
  if (s(req.query.dateFrom)) conds.push(gte(recycleValueAdds.createdAt, new Date(`${s(req.query.dateFrom)}T00:00:00`)));
  if (s(req.query.dateTo)) conds.push(lte(recycleValueAdds.createdAt, new Date(new Date(`${s(req.query.dateTo)}T00:00:00`).getTime() + 86400000)));
  const rows = await db.select().from(recycleValueAdds).where(and(...conds)).orderBy(desc(recycleValueAdds.createdAt)).limit(qInt(req.query.limit, 100));
  if (!rows.length) return res.json({ records: [] });
  const units = await db.select().from(recycleStock).where(inArray(recycleStock.id, [...new Set(rows.map((r) => r.stockId))]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const names = await storeNames(tid);
  let records = rows.map((r) => {
    const u = unitById.get(r.stockId);
    const storeId = r.storeId ?? u?.storeId ?? '';
    const afterCost = yuan(r.afterCost) > 0 ? yuan(r.afterCost) : round2(yuan(r.recycleCost) + yuan(r.cost));
    return {
      id: r.id, stock_id: r.stockId,
      label: u ? `${u.brand} ${u.model}`.trim() : '回收机',
      imei: u?.imei ?? '', kind: r.kind,
      cost_cents: yuan(r.cost), new_value_cents: yuan(r.newValue),
      note: r.note, created_at: iso(r.createdAt),
      doc_no: r.docNo || `VA-${r.id}`, status: r.status,
      store_id: storeId, store_name: storeId ? (names.get(storeId) ?? '') : '', store_code: storeId || '',
      product_id: u?.productId ?? null,
      sku_id: u?.productId ?? '',
      product_name: u ? `${u.brand} ${u.model}`.trim() : '',
      spec: u?.grade ?? '',
      recycle_cost_cents: yuan(r.recycleCost), after_cost_cents: afterCost,
      part_name: r.partName, part_serial: r.partSerial, part_cost_cents: yuan(r.partCost),
      account_id: r.accountId,
      submitter_name: r.submitterName, operator_name: r.operatorName,
      operated_at: iso(r.operatedAt),
    };
  });
  if (qStoreId(req.query.storeId)) records = records.filter((r) => r.store_id === qStoreId(req.query.storeId));
  return res.json({ records });
}));

/* ---------------- 取消回访 ---------------- */

recycleRouter.get('/list-recycle-cancel-feedbacks', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(recycleCancelFeedbacks.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(recycleCancelFeedbacks.storeId, qStoreId(req.query.storeId)));
  const recovered = s(req.query.recovered);
  if (recovered === 'pending') conds.push(sql`${recycleCancelFeedbacks.recovered} IS NULL`);
  if (recovered === 'yes') conds.push(eq(recycleCancelFeedbacks.recovered, 1));
  if (recovered === 'no') conds.push(eq(recycleCancelFeedbacks.recovered, 0));
  if (s(req.query.dateFrom)) conds.push(gte(recycleCancelFeedbacks.orderedAt, new Date(`${s(req.query.dateFrom)}T00:00:00`)));
  if (s(req.query.dateTo)) conds.push(lte(recycleCancelFeedbacks.orderedAt, new Date(new Date(`${s(req.query.dateTo)}T00:00:00`).getTime() + 86400000)));
  const rows = await db.select().from(recycleCancelFeedbacks).where(and(...conds)).orderBy(desc(recycleCancelFeedbacks.createdAt)).limit(qInt(req.query.limit, 100));
  const names = await storeNames(tid);
  return res.json({
    records: rows.map((r) => ({
      id: r.id, recycle_order_id: r.recycleOrderId,
      member_id: r.memberId, member_no: r.memberId ?? '',
      member_phone: r.memberPhone, member_level: r.memberLevel,
      store_id: r.storeId, store_name: names.get(r.storeId) ?? '', store_code: r.storeId,
      order_no: r.orderNo, amount_cents: yuan(r.amount), qty: r.qty,
      adder_name: r.adderName, ordered_at: iso(r.orderedAt),
      feedback_at: iso(r.feedbackAt),
      recovered: r.recovered == null ? null : r.recovered === 1,
      status: r.feedbackAt ? 'done' : 'pending',
      feedback_note: r.feedbackNote, operator_name: r.operatorName,
      created_at: iso(r.createdAt),
    })),
  });
}));

recycleRouter.post('/register-recycle-cancel-feedback', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(recycleCancelFeedbacks).where(and(eq(recycleCancelFeedbacks.id, s(b.feedbackId)), eq(recycleCancelFeedbacks.tenantId, tid))).limit(1);
  const row = rows[0];
  if (!row) return err(res, 400, '回访记录不存在');
  let feedbackAt = new Date();
  if (s(b.feedbackDate)) {
    const d = new Date(`${s(b.feedbackDate)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return err(res, 400, '反馈日期不正确');
    feedbackAt = d;
  }
  await db.update(recycleCancelFeedbacks).set({
    recovered: b.recovered ? 1 : 0, feedbackAt,
    feedbackNote: s(b.note), operatorName: req.user?.username || '',
  }).where(eq(recycleCancelFeedbacks.id, row.id));
  return res.json({ ok: true });
}));

/* ---------------- 回收采购 / 退货 / 转售 ---------------- */

recycleRouter.post('/create-recycle-purchase', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  const items: any[] = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return err(res, 400, '采购单至少要有一台机器');
  const imeis = items.map((i) => normalizeSerial(i.imei));
  if (imeis.some((v) => !v)) return err(res, 400, '请填写串号 IMEI');
  assertSerialFormat(imeis); // 全系统统一：串码恰好 15 位纯数字
  if (new Set(imeis).size !== imeis.length) return err(res, 400, '采购单里的串号有重复');
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (!s(it.model)) return err(res, 400, '请填写型号');
    if (yuan(it.priceYuan) < 0) return err(res, 400, '收购价不正确');
    await assertImeiNotInRecycleStock(tid, imeis[idx]);
  }
  const totalCost = round2(items.reduce((a, i) => a + yuan(i.priceYuan), 0));
  const paid = b.paidYuan == null ? totalCost : Math.min(yuan(b.paidYuan), totalCost);
  const unpaid = round2(totalCost - paid);
  const purchaseId = await db.transaction(async (tx) => {
    const [purchase] = await tx.insert(recyclePurchases).values({
      tenantId: tid, storeId, supplier: s(b.supplier),
      totalCost: String(totalCost), paid: String(paid), unpaid: String(unpaid),
      dueDate: s(b.dueDate), note: s(b.note),
    }).returning();
    if (!purchase) fail('回收采购失败，请重试', 500);
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const price = yuan(item.priceYuan);
      const [order] = await tx.insert(recycleOrders).values({
        tenantId: tid, storeId, orderNo: docNo('HS'),
        brand: s(item.brand), model: s(item.model), imei: imeis[idx], grade: s(item.grade),
        inspection: '[]', price: String(price),
        customerName: s(b.supplier), customerPhone: '',
        accountId: b.accountId ? s(b.accountId) : null,
        status: 'recycled', source: 'purchase', sourceId: purchase.id, note: s(b.note),
      }).returning();
      if (!order) fail('回收采购失败，请重试', 500);
      await tx.insert(recycleStock).values({
        tenantId: tid, storeId, recycleOrderId: order.id,
        brand: s(item.brand), model: s(item.model), imei: imeis[idx], grade: s(item.grade),
        cost: String(price), value: String(price), status: 'in_stock',
      });
    }
    if (paid > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId, accountId: b.accountId ? s(b.accountId) : null,
        direction: 'out', amount: paid, category: '回收付款',
        sourceType: 'recycle_purchase', sourceId: purchase.id,
        remark: s(b.supplier) ? `供应商 ${s(b.supplier)}` : '回收采购付款',
      });
    }
    // 未付差额记供应商应付（fin_bills，财务模块表）：供应商无往来档案时 partnerId 为空，以 partnerName 认供应商。
    if (unpaid > 0) {
      await tx.insert(finBills).values({
        tenantId: tid, storeId, partnerId: null, partnerName: s(b.supplier),
        kind: 'payable', amount: String(unpaid), settledAmount: '0',
        dueDate: s(b.dueDate), source: 'recycle_purchase', sourceId: purchase.id,
        note: `回收采购单 #${purchase.id} 未付部分`, status: 'open',
      });
    }
    return purchase.id;
  });
  return res.json({ purchase_id: purchaseId, total_cost_cents: totalCost });
}));

recycleRouter.get('/list-recycle-purchases', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(recyclePurchases).where(eq(recyclePurchases.tenantId, tid)).orderBy(desc(recyclePurchases.createdAt)).limit(qInt(req.query.limit, 50));
  if (!rows.length) return res.json({ purchases: [] });
  const ordersList = await db.select().from(recycleOrders).where(and(
    eq(recycleOrders.tenantId, tid),
    eq(recycleOrders.source, 'purchase'),
    inArray(recycleOrders.sourceId, rows.map((r) => r.id)),
  ));
  const units = ordersList.length
    ? await db.select().from(recycleStock).where(inArray(recycleStock.recycleOrderId, ordersList.map((o) => o.id)))
    : [];
  const unitByOrder = new Map(units.map((u) => [u.recycleOrderId, u]));
  const names = await storeNames(tid);
  return res.json({
    purchases: rows.map((p) => ({
      id: p.id, store_name: names.get(p.storeId) ?? '', supplier: p.supplier,
      total_cost_cents: yuan(p.totalCost), paid_cents: yuan(p.paid), unpaid_cents: yuan(p.unpaid),
      note: p.note, created_at: iso(p.createdAt),
      items: ordersList.filter((o) => o.sourceId === p.id).map((o) => ({
        order_id: o.id, brand: o.brand, model: o.model, imei: o.imei, grade: o.grade,
        price_cents: yuan(o.price), order_status: o.status,
        stock_status: unitByOrder.get(o.id)?.status ?? '',
      })),
    })),
  });
}));

recycleRouter.post('/return-recycle-stock', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const reason = s(b.reason);
  if (!reason) return err(res, 400, '请填写退货原因');
  const unit = await requireRecycleUnit(tid, s(b.stockId));
  if (unit.status !== 'in_stock') return err(res, 400, '只有在库的回收机可以退货');
  const refund = yuan(b.refundYuan);
  if (refund < 0) return err(res, 400, '退款金额不正确');
  await db.transaction(async (tx) => {
    await tx.insert(recycleReturns).values({
      tenantId: tid, stockId: unit.id, reason, refund: String(refund),
      accountId: b.accountId ? s(b.accountId) : null,
    });
    await tx.update(recycleStock).set({ status: 'returned' }).where(eq(recycleStock.id, unit.id));
    if (refund > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: unit.storeId, accountId: b.accountId ? s(b.accountId) : null,
        direction: 'in', amount: refund, category: '回收退货退款',
        sourceType: 'recycle_return', sourceId: unit.id,
        remark: `退货 · ${reason}`,
      });
    }
  });
  return res.json({ ok: true });
}));

recycleRouter.post('/create-recycle-resale', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const unit = await requireRecycleUnit(tid, s(b.stockId));
  if (unit.status !== 'in_stock') return err(res, 400, '只有在库的回收机可以转售');
  const price = yuan(b.priceYuan);
  if (price < 0) return err(res, 400, '转售价不正确');
  const resaleId = await db.transaction(async (tx) => {
    const [resale] = await tx.insert(recycleResales).values({
      tenantId: tid, storeId: unit.storeId, stockId: unit.id,
      buyerName: s(b.buyerName), price: String(price),
      accountId: b.accountId ? s(b.accountId) : null,
    }).returning();
    if (!resale) fail('转售失败，请重试', 500);
    await tx.update(recycleStock).set({ status: 'resold' }).where(eq(recycleStock.id, unit.id));
    if (unit.recycleOrderId) {
      await tx.update(recycleOrders).set({ status: 'resold' }).where(eq(recycleOrders.id, unit.recycleOrderId));
    }
    if (price > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: unit.storeId, accountId: b.accountId ? s(b.accountId) : null,
        direction: 'in', amount: price, category: '回收转售收款',
        sourceType: 'recycle_resale', sourceId: resale.id,
        remark: `串号 ${unit.imei}${s(b.buyerName) ? ` · 买家 ${s(b.buyerName)}` : ''} · 成本 ${yuan(unit.cost)}`,
      });
    }
    return resale.id;
  });
  return res.json({ resale_id: resaleId });
}));

recycleRouter.get('/list-recycle-resales', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(recycleResales.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(recycleResales.storeId, qStoreId(req.query.storeId)));
  const rows = await db.select().from(recycleResales).where(and(...conds)).orderBy(desc(recycleResales.createdAt)).limit(qInt(req.query.limit, 100));
  if (!rows.length) return res.json({ resales: [] });
  const units = await db.select().from(recycleStock).where(inArray(recycleStock.id, [...new Set(rows.map((r) => r.stockId))]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const names = await storeNames(tid);
  return res.json({
    resales: rows.map((r) => {
      const u = unitById.get(r.stockId);
      const price = yuan(r.price);
      const cost = u ? yuan(u.cost) : 0;
      return {
        id: r.id, store_name: names.get(r.storeId) ?? '',
        label: u ? `${u.brand} ${u.model}`.trim() : '回收机',
        imei: u?.imei ?? '', grade: u?.grade ?? '',
        buyer_name: r.buyerName, cost_cents: cost, price_cents: price,
        gross_cents: round2(price - cost), created_at: iso(r.createdAt),
      };
    }),
  });
}));

/* ---------------- 以旧换新 ---------------- */

recycleRouter.post('/create-trade-in-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  const items: any[] = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return err(res, 400, '请先选新机');
  const oldModel = s(b.oldModel);
  const oldImei = normalizeSerial(b.oldImei);
  if (!oldModel) return err(res, 400, '请填写旧机型号');
  if (!oldImei) return err(res, 400, '请填写旧机串号');
  assertSerialFormat([oldImei]); // 全系统统一：串码恰好 15 位纯数字（旧机进入回收库存同样受管）
  const tradeInYuan = yuan(b.tradeInYuan);
  if (tradeInYuan < 0) return err(res, 400, '旧机抵扣金额不正确');
  await assertImeiNotInRecycleStock(tid, oldImei);
  const payMethod = s(b.payMethod) || '现金';
  // 当班店员（可选）：须是本商户员工且归属本门店（管理员归属全店也可）
  let cashier: any = null;
  if (b.staffId) {
    const st = await db.select().from(staff).where(and(eq(staff.id, s(b.staffId)), eq(staff.tenantId, tid))).limit(1);
    if (!st.length) return err(res, 403, '店员不属于当前商户');
    if (st[0].storeId !== storeId && st[0].role !== 'admin') return err(res, 403, '店员不属于本门店');
    if (!st[0].active) return err(res, 400, '该店员已离职');
    cashier = st[0];
  }
  // 新机校验：商品归属、库存、串号
  const productIds = [...new Set(items.map((i) => s(i.productId)))];
  const prods = await db.select().from(products).where(and(eq(products.tenantId, tid), inArray(products.id, productIds)));
  const productById = new Map(prods.map((p) => [p.id, p]));
  const qtyByProduct = new Map<string, number>();
  for (const item of items) {
    const p = productById.get(s(item.productId));
    if (!p) return err(res, 403, '订单里有不属于当前商户的商品');
    if (!Number.isInteger(item.qty) || item.qty <= 0) return err(res, 400, '订单明细不正确');
    qtyByProduct.set(p.id, (qtyByProduct.get(p.id) ?? 0) + item.qty);
    if (p.serialManaged && (item.qty !== 1 || !s(item.imei))) {
      return err(res, 400, `「${p.name}」是串号商品，请逐台选择串号出售`);
    }
  }
  for (const [pid, qty] of qtyByProduct) {
    const st = await db.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, pid))).limit(1);
    if (!st.length || st[0].qty < qty) return err(res, 400, `「${productById.get(pid)?.name ?? '商品'}」库存不足`);
  }
  const imeis = items.filter((i) => s(i.imei)).map((i) => s(i.imei));
  let serialRows: any[] = [];
  if (imeis.length > 0 && new Set(imeis).size !== imeis.length) {
    return err(res, 400, '同一台机器不能卖两次，请检查串号');
  }
  const priceYuanOf = (it: any): number => (it.priceCents != null ? centsToYuan(it.priceCents) : yuan(it.price));
  const subtotal = round2(items.reduce((a, i) => a + priceYuanOf(i) * i.qty, 0));
  const discountYuan = centsToYuan(b.discountCents);
  const totalDiscount = round2(discountYuan + tradeInYuan);
  const afterDiscount = round2(subtotal - totalDiscount);
  if (afterDiscount < 0) return err(res, 400, '优惠与旧机抵扣合计不能大于新机金额');
  let member: any = null;
  if (b.memberId) {
    const m = await db.select().from(members).where(and(eq(members.id, s(b.memberId)), eq(members.tenantId, tid))).limit(1);
    if (!m.length) return err(res, 400, '会员不存在');
    member = m[0];
  }
  const pointsToUse = member ? Math.min(Number(b.pointsToUse) || 0, member.points) : 0;
  if ((Number(b.pointsToUse) || 0) > 0 && !member) return err(res, 400, '散客不能使用积分抵现');
  const pointsValue = round2(pointsToUse / 100);
  if (pointsValue > afterDiscount) return err(res, 400, '积分抵现金额不能大于应付金额');
  const payable = round2(afterDiscount - pointsValue);
  const isBalance = payMethod === '会员余额';
  let balanceUsed = 0;
  if (isBalance) {
    if (!member) return err(res, 400, '用会员余额付款必须先挂会员');
    if (yuan(member.balance) < payable) return err(res, 400, '会员余额不足');
    balanceUsed = payable;
  }
  const pointsEarned = Math.floor(payable);
  const customerName = s(b.customerName) || member?.name || '';
  const orderNo = docNo('XS');
  const tradeInCents = Math.round(tradeInYuan * 100);
  const result = await db.transaction(async (tx) => {
    // 串码查询 + 可售校验移入事务（P2）：避免事务外查到的状态在下单前被其他通道改掉
    if (imeis.length > 0) {
      serialRows = await tx.select().from(serials).where(and(
        eq(serials.tenantId, tid), eq(serials.storeId, storeId), eq(serials.status, 'in_stock'), inArray(serials.serial, imeis),
      ));
      if (serialRows.length !== imeis.length) fail('有串号不在本店库存中，请重新选择', 400);
      // 可售校验：与 POS 同口径，业务态隔离/陈列机禁售的串码不能以旧换新售出
      for (const sr of serialRows) await assertSerialSellable(tx, tid, sr);
    }
    const [recycleOrder] = await tx.insert(recycleOrders).values({
      tenantId: tid, storeId, orderNo: docNo('HS'),
      brand: s(b.oldBrand), model: oldModel, imei: oldImei, grade: s(b.oldGrade),
      inspection: '[]', price: String(tradeInYuan),
      customerName, customerPhone: s(b.customerPhone),
      accountId: null, status: 'recycled', source: 'tradein',
      note: `以旧换新 · 新机单 ${orderNo}`,
    }).returning();
    if (!recycleOrder) fail('以旧换新失败，请重试', 500);
    const [order] = await tx.insert(orders).values({
      tenantId: tid, storeId, orderNo,
      memberId: member ? member.id : null,
      subtotal: String(subtotal), discount: String(totalDiscount),
      pointsUsed: pointsToUse, pointsEarned, total: String(payable),
      payMethod, status: 'paid', tradeInCents,
      staffName: cashier?.name ?? null, staffCode: cashier?.employeeNo ?? null,
      createdBy: req.user!.accountId,
    }).returning();
    if (!order) fail('以旧换新失败，请重试', 500);
    for (const item of items) {
      const p = productById.get(s(item.productId))!;
      const itemCost = await lineCostSnapshotR(tx, tid, storeId, p.id, item.qty, s(item.imei));
      // 考核成本（第八批）：设了考核价按 考核价 × 数量，未设与实际一致（此处行数即台数，串码机 qty=1）
      const itemAssess = p.assessCostPrice == null ? itemCost : round2(yuan(p.assessCostPrice) * item.qty);
      await tx.insert(orderItems).values({
        orderId: order.id, productId: p.id, qty: item.qty,
        price: String(priceYuanOf(item)), serial: s(item.imei) || null,
        costTotal: String(itemCost), assessCostTotal: String(itemAssess),
      });
    }
    for (const [pid, qty] of qtyByProduct) {
      const p = productById.get(pid)!;
      await adjustStock(tx, tid, storeId, pid, -qty);
      await tx.insert(stockMovements).values({
        tenantId: tid, storeId, productId: pid, type: 'sale', qtyChange: -qty,
        serial: null, refId: order.id, remark: `以旧换新单 ${orderNo} · ${p.name}`,
      });
    }
    for (const sr of serialRows) {
      // 条件置 sold：仍须在库且业务态为空，抢不到说明状态已被其他通道改掉，整单回滚
      const upd = await tx.update(serials).set({ status: 'sold', orderId: order.id }).where(and(
        eq(serials.id, sr.id), eq(serials.status, 'in_stock'), eq(serials.bizStatus, ''),
      )).returning();
      if (!upd.length) fail(`串码 ${sr.serial} 已不在库或状态已变化，以旧换新已取消，请重新选择`, 400);
    }
    if (member) {
      await tx.update(members).set({
        points: Math.max(0, member.points - pointsToUse + pointsEarned),
        balance: String(round2(yuan(member.balance) - balanceUsed)),
        totalSpent: String(round2(yuan(member.totalSpent) + payable)),
      }).where(eq(members.id, member.id));
      // 积分/储值流水（第二十八批补齐）：以旧换新此前只改会员行不留痕
      if (pointsToUse > 0) {
        await tx.insert(memberPointsFlows).values({
          tenantId: tid, memberId: member.id, delta: -pointsToUse,
          balanceAfter: member.points - pointsToUse, source: '消费抵扣', note: `以旧换新抵扣 · 订单 ${orderNo}`,
        });
      }
      if (pointsEarned > 0) {
        await tx.insert(memberPointsFlows).values({
          tenantId: tid, memberId: member.id, delta: pointsEarned,
          balanceAfter: Math.max(0, member.points - pointsToUse + pointsEarned), source: '消费赠送', note: `以旧换新赠送积分 · 订单 ${orderNo}`,
        });
      }
      if (balanceUsed > 0) {
        await tx.insert(memberBalanceFlows).values({
          tenantId: tid, memberId: member.id, delta: String(round2(-balanceUsed)),
          principal: String(round2(-balanceUsed)), gift: '0',
          balanceAfter: String(round2(yuan(member.balance) - balanceUsed)), source: 'consume', note: `以旧换新余额消费 · 订单 ${orderNo}`,
        });
      }
    }
    await tx.insert(recycleStock).values({
      tenantId: tid, storeId, recycleOrderId: recycleOrder.id,
      brand: s(b.oldBrand), model: oldModel, imei: oldImei, grade: s(b.oldGrade),
      cost: String(tradeInYuan), value: String(tradeInYuan), status: 'in_stock',
    });
    await tx.insert(tradeIns).values({
      tenantId: tid, storeId, orderId: order.id,
      recycleOrderId: recycleOrder.id, tradeValue: String(tradeInYuan), customerName,
    });
    if (payable > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId, accountId: null,
        direction: 'in', amount: payable,
        category: isBalance ? '会员余额消费' : '销售收款',
        sourceType: 'order', sourceId: order.id,
        remark: `${payMethod}收款 · 以旧换新抵扣 ${tradeInYuan}（旧机 ${s(b.oldBrand)} ${oldModel} 已入回收库存）`,
      });
    }
    return { orderId: order.id, recycleOrderId: recycleOrder.id };
  });
  return res.json({
    order_id: result.orderId, order_no: orderNo, total_cents: payable,
    points_earned: pointsEarned, recycle_order_id: result.recycleOrderId,
    trade_in_cents: tradeInCents,
  });
}));

recycleRouter.get('/list-trade-ins', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(tradeIns.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(tradeIns.storeId, qStoreId(req.query.storeId)));
  const rows = await db.select().from(tradeIns).where(and(...conds)).orderBy(desc(tradeIns.createdAt)).limit(qInt(req.query.limit, 100));
  if (!rows.length) return res.json({ trade_ins: [] });
  const orderRows = await db.select().from(orders).where(inArray(orders.id, [...new Set(rows.map((r) => r.orderId))]));
  const orderById = new Map(orderRows.map((o) => [o.id, o]));
  const recRows = await db.select().from(recycleOrders).where(inArray(recycleOrders.id, [...new Set(rows.map((r) => r.recycleOrderId))]));
  const recById = new Map(recRows.map((o) => [o.id, o]));
  const names = await storeNames(tid);
  return res.json({
    trade_ins: rows.map((r) => {
      const o = orderById.get(r.orderId);
      const ro = recById.get(r.recycleOrderId);
      return {
        id: r.id, store_name: names.get(r.storeId) ?? '', customer_name: r.customerName,
        order_id: r.orderId, order_no: o?.orderNo ?? '', order_total_cents: o ? yuan(o.total) : 0,
        order_status: o?.status ?? '',
        recycle_order_id: r.recycleOrderId, recycle_order_no: ro?.orderNo ?? '',
        old_label: ro ? `${ro.brand} ${ro.model}`.trim() : '旧机',
        old_imei: ro?.imei ?? '', old_grade: ro?.grade ?? '',
        trade_value_cents: yuan(r.tradeValue), created_at: iso(r.createdAt),
      };
    }),
  });
}));

/* ---------------- 统计 / 报表 / 平台汇总 ---------------- */

recycleRouter.get('/get-recycle-stats', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  const storeFilter = qStoreId(req.query.storeId);
  const inRange = (d: unknown) => {
    const t = new Date(d as any).getTime();
    return (!from || t >= from.getTime()) && (!to || t <= to.getTime());
  };
  const storeOk = (sid: string) => !storeFilter || sid === storeFilter;
  const orderRows = await db.select().from(recycleOrders).where(eq(recycleOrders.tenantId, tid));
  const recycled = orderRows.filter((o) => (o.status === 'recycled' || o.status === 'resold') && storeOk(o.storeId) && inRange(o.createdAt));
  const resaleRows = await db.select().from(recycleResales).where(eq(recycleResales.tenantId, tid));
  const resold = resaleRows.filter((r) => storeOk(r.storeId) && inRange(r.createdAt));
  const resoldUnits = resold.length
    ? await db.select().from(recycleStock).where(inArray(recycleStock.id, resold.map((r) => r.stockId)))
    : [];
  const costByUnit = new Map(resoldUnits.map((u) => [u.id, yuan(u.cost)]));
  const tiRows = await db.select().from(tradeIns).where(eq(tradeIns.tenantId, tid));
  const tradeins = tiRows.filter((t) => storeOk(t.storeId) && inRange(t.createdAt));
  const stockRows = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.status, 'in_stock')));
  const stockFiltered = stockRows.filter((u) => storeOk(u.storeId));
  const names = await storeNames(tid);
  const storeIds = [...new Set([...recycled.map((o) => o.storeId), ...resold.map((r) => r.storeId), ...stockFiltered.map((u) => u.storeId)])];
  const sum = (arr: any[], f: (x: any) => number) => round2(arr.reduce((a, x) => a + f(x), 0));
  return res.json({
    recycled_count: recycled.length,
    recycled_cents: sum(recycled, (o) => yuan(o.price)),
    resold_count: resold.length,
    resold_cents: sum(resold, (r) => yuan(r.price)),
    resold_cost_cents: sum(resold, (r) => costByUnit.get(r.stockId) ?? 0),
    tradein_count: tradeins.length,
    tradein_cents: sum(tradeins, (t) => yuan(t.tradeValue)),
    stock_count: stockFiltered.length,
    stock_value_cents: sum(stockFiltered, (u) => yuan(u.value)),
    stock_cost_cents: sum(stockFiltered, (u) => yuan(u.cost)),
    by_store: storeIds.map((sid) => ({
      store_id: sid, store_name: names.get(sid) ?? '',
      recycled_count: recycled.filter((o) => o.storeId === sid).length,
      recycled_cents: sum(recycled.filter((o) => o.storeId === sid), (o) => yuan(o.price)),
      resold_count: resold.filter((r) => r.storeId === sid).length,
      resold_cents: sum(resold.filter((r) => r.storeId === sid), (r) => yuan(r.price)),
      stock_count: stockFiltered.filter((u) => u.storeId === sid).length,
      stock_value_cents: sum(stockFiltered.filter((u) => u.storeId === sid), (u) => yuan(u.value)),
    })),
  });
}));

recycleRouter.get('/get-recycle-report', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  const storeFilter = qStoreId(req.query.storeId);
  const inRange = (d: unknown) => {
    const t = new Date(d as any).getTime();
    return (!from || t >= from.getTime()) && (!to || t <= to.getTime());
  };
  const storeOk = (sid: string) => !storeFilter || sid === storeFilter;
  const sum = (arr: any[], f: (x: any) => number) => round2(arr.reduce((a, x) => a + f(x), 0));
  const orderRows = await db.select().from(recycleOrders).where(eq(recycleOrders.tenantId, tid));
  const recycled = orderRows.filter((o) => (o.status === 'recycled' || o.status === 'resold') && storeOk(o.storeId) && inRange(o.createdAt));
  const names = await storeNames(tid);
  const byStore: Record<string, { count: number; cents: number }> = {};
  const byBrand: Record<string, { count: number; cents: number }> = {};
  for (const o of recycled) {
    const sk = names.get(o.storeId) ?? o.storeId;
    byStore[sk] = byStore[sk] || { count: 0, cents: 0 };
    byStore[sk].count += 1;
    byStore[sk].cents = round2(byStore[sk].cents + yuan(o.price));
    const bk = o.brand || '未填品牌';
    byBrand[bk] = byBrand[bk] || { count: 0, cents: 0 };
    byBrand[bk].count += 1;
    byBrand[bk].cents = round2(byBrand[bk].cents + yuan(o.price));
  }
  const resaleRows = await db.select().from(recycleResales).where(eq(recycleResales.tenantId, tid));
  const resold = resaleRows.filter((r) => storeOk(r.storeId) && inRange(r.createdAt));
  const resoldUnits = resold.length
    ? await db.select().from(recycleStock).where(inArray(recycleStock.id, resold.map((r) => r.stockId)))
    : [];
  const costByUnit = new Map(resoldUnits.map((u) => [u.id, yuan(u.cost)]));
  const resoldCost = sum(resold, (r) => costByUnit.get(r.stockId) ?? 0);
  const resoldCents = sum(resold, (r) => yuan(r.price));
  // 已转销售机后经销售单售出的回收机
  const converted = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.status, 'converted')));
  const convertedProductIds = converted.map((u) => u.productId).filter((x): x is string => !!x);
  const costByProduct = new Map(converted.map((u) => [u.productId as string, yuan(u.cost)]));
  let soldRows: any[] = [];
  if (convertedProductIds.length) {
    const items = await db.select().from(orderItems).where(inArray(orderItems.productId, convertedProductIds));
    const orderIds = [...new Set(items.map((i) => i.orderId))];
    const ords = orderIds.length
      ? await db.select().from(orders).where(inArray(orders.id, orderIds))
      : [];
    const ordById = new Map(ords.map((o) => [o.id, o]));
    const prodRows = await db.select().from(products).where(inArray(products.id, convertedProductIds));
    const prodById = new Map(prodRows.map((p) => [p.id, p]));
    soldRows = items
      .filter((i) => {
        const o = ordById.get(i.orderId);
        return o && o.status === 'paid' && storeOk(o.storeId) && inRange(o.createdAt);
      })
      .map((i) => {
        const price = round2(yuan(i.price) * i.qty);
        const cost = round2((costByProduct.get(i.productId) ?? 0) * i.qty);
        return {
          order_id: i.orderId, order_no: ordById.get(i.orderId)?.orderNo ?? '',
          product_id: i.productId, product_name: prodById.get(i.productId)?.name ?? '',
          qty: i.qty, price_cents: price, cost_cents: cost, gross_cents: round2(price - cost),
        };
      });
  }
  const soldCents = sum(soldRows, (r) => r.price_cents);
  const soldCost = sum(soldRows, (r) => r.cost_cents);
  const stockRows = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, tid), eq(recycleStock.status, 'in_stock')));
  const stockFiltered = stockRows.filter((u) => storeOk(u.storeId));
  return res.json({
    recycled: { count: recycled.length, cents: sum(recycled, (o) => yuan(o.price)), by_store: byStore, by_brand: byBrand },
    resales: { count: resold.length, cents: resoldCents, cost_cents: resoldCost, gross_cents: round2(resoldCents - resoldCost) },
    sold: { count: soldRows.length, cents: soldCents, cost_cents: soldCost, gross_cents: round2(soldCents - soldCost), rows: soldRows },
    stock_count: stockFiltered.length,
    stock_value_cents: sum(stockFiltered, (u) => yuan(u.value)),
  });
}));

recycleRouter.get('/platform-recycle-stats', requireSuper, wrap(async (_req, res) => {
  const tenantRows = await db.select().from(tenants).orderBy(tenants.createdAt);
  const out: any[] = [];
  for (const t of tenantRows) {
    const ords = await db.select().from(recycleOrders).where(and(eq(recycleOrders.tenantId, t.id), or(eq(recycleOrders.status, 'recycled'), eq(recycleOrders.status, 'resold'))!));
    const resales = await db.select().from(recycleResales).where(eq(recycleResales.tenantId, t.id));
    const st = await db.select().from(recycleStock).where(and(eq(recycleStock.tenantId, t.id), eq(recycleStock.status, 'in_stock')));
    out.push({
      id: t.id, name: t.name,
      recycled_count: ords.length,
      recycled_cents: round2(ords.reduce((a, o) => a + yuan(o.price), 0)),
      resold_count: resales.length,
      resold_cents: round2(resales.reduce((a, r) => a + yuan(r.price), 0)),
      stock_count: st.length,
      stock_value_cents: round2(st.reduce((a, u) => a + yuan(u.value), 0)),
    });
  }
  const tot = (f: (x: any) => number) => round2(out.reduce((a, x) => a + f(x), 0));
  return res.json({
    total_recycled_count: out.reduce((a, x) => a + x.recycled_count, 0),
    total_recycled_cents: tot((x) => x.recycled_cents),
    total_resold_count: out.reduce((a, x) => a + x.resold_count, 0),
    total_resold_cents: tot((x) => x.resold_cents),
    total_stock_count: out.reduce((a, x) => a + x.stock_count, 0),
    total_stock_value_cents: tot((x) => x.stock_value_cents),
    tenants: out,
  });
}));

/* ---------------- 单据编辑/作废（第十一批） ---------------- */

function recycleStoreScope(req: any, storeId: string): boolean {
  const u = req.user;
  if (!u || u.role !== 'store_admin') return true;
  const allowed = new Set<string>([u.storeId, ...((u.extraStoreIds as string[] | undefined) ?? [])].filter(Boolean) as string[]);
  return allowed.has(storeId);
}

recycleRouter.post('/update-recycle-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const order = await getRecycleOrder(tid, s(b.orderId ?? b.id));
  if (!recycleStoreScope(req, order.storeId)) return err(res, 403, '门店账号只能编辑本店或授权门店的回收单');
  if (order.status === 'cancelled') return err(res, 400, '回收单已取消，不能再编辑');
  const set: any = {};
  if (b.customerName != null) set.customerName = s(b.customerName);
  if (b.customerPhone != null) set.customerPhone = s(b.customerPhone);
  if (b.note != null) set.note = s(b.note);
  if (b.priceYuan != null) {
    if (order.status !== 'pending') {
      return err(res, 400, '回收单已确认入库，回收价不能再改；如需调整请取消回收单后重新开单');
    }
    const price = yuan(b.priceYuan);
    if (!(price >= 0)) return err(res, 400, '回收价不正确');
    set.price = String(price);
  }
  if (!Object.keys(set).length) return err(res, 400, '没有要修改的字段');
  await db.update(recycleOrders).set(set).where(eq(recycleOrders.id, order.id));
  await writeOpLog(db, {
    tenantId: tid,
    accountId: req.user?.accountId ?? null,
    action: 'edit',
    targetType: 'recycle_order',
    targetId: order.id,
    summary: `编辑回收单 ${order.orderNo}：${Object.keys(set).join('、')}`,
  });
  return res.json({ ok: true });
}));

recycleRouter.post('/void-recycle-resale', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const resaleId = s(b.resaleId ?? b.id);
  const rows = await db.select().from(recycleResales).where(and(eq(recycleResales.id, resaleId), eq(recycleResales.tenantId, tid)));
  if (!rows.length) return err(res, 404, '转售记录不存在');
  const resale = rows[0];
  if (!recycleStoreScope(req, resale.storeId)) return err(res, 403, '门店账号只能撤销本店或授权门店的转售');
  const unit = await requireRecycleUnit(tid, resale.stockId);
  if (unit.status !== 'resold') return err(res, 400, '该回收机当前不是已转售状态，无法撤销转售');
  await db.transaction(async (tx) => {
    await tx.update(recycleStock).set({ status: 'in_stock' }).where(eq(recycleStock.id, unit.id));
    if (unit.recycleOrderId) {
      await tx.update(recycleOrders).set({ status: 'recycled' }).where(and(eq(recycleOrders.id, unit.recycleOrderId), eq(recycleOrders.status, 'resold')));
    }
    const price = yuan(resale.price);
    if (price > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: resale.storeId, accountId: resale.accountId,
        direction: 'out', amount: price, category: '回收转售退款',
        sourceType: 'recycle_resale', sourceId: resale.id,
        remark: `撤销转售冲回 · 串号 ${unit.imei}`,
      });
    }
    await tx.delete(recycleResales).where(eq(recycleResales.id, resale.id));
    await writeOpLog(tx, {
      tenantId: tid,
      accountId: req.user?.accountId ?? null,
      action: 'void',
      targetType: 'recycle_resale',
      targetId: resale.id,
      summary: `撤销回收转售（串号 ${unit.imei}，金额 ${price} 元），回收机回到在库`,
    });
  });
  return res.json({ ok: true });
}));

recycleRouter.post('/void-recycle-purchase', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const purchaseId = s(b.purchaseId ?? b.id);
  const rows = await db.select().from(recyclePurchases).where(and(eq(recyclePurchases.id, purchaseId), eq(recyclePurchases.tenantId, tid)));
  if (!rows.length) return err(res, 404, '回收采购单不存在');
  const purchase = rows[0];
  if (!recycleStoreScope(req, purchase.storeId)) return err(res, 403, '门店账号只能作废本店或授权门店的回收采购单');
  // 回收采购的机器通过 recycle_orders(source='purchase', sourceId=purchase.id) 关联
  const linkedOrders = await db.select().from(recycleOrders).where(and(eq(recycleOrders.tenantId, tid), eq(recycleOrders.source, 'purchase'), eq(recycleOrders.sourceId, purchase.id)));
  const linkedUnits = linkedOrders.length
    ? await db.select().from(recycleStock).where(inArray(recycleStock.recycleOrderId, linkedOrders.map((o: any) => o.id)))
    : [];
  for (const u of linkedUnits) {
    if (u.status !== 'in_stock') return err(res, 400, '该采购单已有机器被转售/转出/退货，不能整单作废；请逐台处理');
  }
  await db.transaction(async (tx) => {
    for (const u of linkedUnits) {
      await tx.update(recycleStock).set({ status: 'removed' }).where(eq(recycleStock.id, u.id));
    }
    for (const o of linkedOrders) {
      await tx.update(recycleOrders).set({ status: 'cancelled', cancelReason: '回收采购作废' }).where(eq(recycleOrders.id, o.id));
    }
    const paid = yuan(purchase.paid);
    if (paid > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: purchase.storeId, accountId: null,
        direction: 'in', amount: paid, category: '回收退款',
        sourceType: 'recycle_purchase', sourceId: purchase.id,
        remark: '回收采购作废冲回已付款',
      });
    }
    await tx.delete(recyclePurchases).where(eq(recyclePurchases.id, purchase.id));
    await writeOpLog(tx, {
      tenantId: tid,
      accountId: req.user?.accountId ?? null,
      action: 'void',
      targetType: 'recycle_purchase',
      targetId: purchase.id,
      summary: `作废回收采购单（供应商 ${purchase.supplier}，总成本 ${yuan(purchase.totalCost)} 元，已付 ${paid} 元已冲回）`,
    });
  });
  return res.json({ ok: true });
}));
