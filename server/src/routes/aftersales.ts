/**
 * aftersales.ts — 售后模块路由（v26 同步）。
 * 挂载后基址 /api/aftersales（挂载由统筹在 routes.ts 做，本文件只导出 router）。
 * 约定与回收模块一致：金额出入参用“元”（2 位小数）；响应沿用 artifact 的 `*_cents` 字段名但值是元；
 * id 一律是部署的 uuid 字符串；记账统一走 postFlow（common.ts 占位实现，财务模块实现前调用会抛错）。
 * 按用户决定不同步：uploadAsQuoteImage / clearAsQuoteImage 未实现，as_quotes.image_key/image_url 留空，
 * 报价查询与接件带入逻辑照常。
 */
import { ilike, inArray, or } from 'drizzle-orm';
import { assertStoreInTenant, requireAuth, requireSuper } from '../auth';
import {
  asDiscountRules,
  asFactoryOrders,
  asOldPartSales,
  asOldParts,
  asOrders,
  asPricePayouts,
  asPriceRules,
  asQuotes,
  asTransfers,
  members,
  orderItems,
  orderReturns,
  orders,
  products,
  recycleStock,
  serials,
  serialStatusEvents,
  stock,
  stockMovements,
  stores,
  tenants,
} from '../db/schema';
import {
  and,
  assertNoActiveSubsidyOrder,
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
  setSerialBizStatus,
  sql,
  tenant,
  wrap,
  writeOpLog,
} from './common';

export const aftersalesRouter = express.Router();
aftersalesRouter.use(requireAuth);

/* ---------------- 小帮手 ---------------- */

const s = (v: unknown): string => String(v ?? '').trim();
/** 门店筛选参数：'all'（全部门店）/空 → ''，表示不加门店条件；正常 uuid 才返回。 */
const qStoreId = (v: unknown): string => {
  const x = s(v);
  return x === 'all' ? '' : x;
};
const iso = (d: unknown): string => (d ? new Date(d as any).toISOString() : '');
const yuan = (v: unknown): number => round2(num(v));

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

async function productNames(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(products).where(eq(products.tenantId, tid));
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

async function getAsOrder(tid: string, id: string, tx?: any): Promise<any> {
  const q = tx || db;
  const rows = await q.select().from(asOrders).where(and(eq(asOrders.id, id), eq(asOrders.tenantId, tid))).limit(1);
  if (!rows.length) fail('售后单不存在', 400);
  return rows[0];
}

function asOrderRow(r: any, names: Map<string, string>): any {
  return {
    id: r.id, order_no: r.orderNo, kind: r.kind,
    store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
    customer_name: r.customerName, customer_phone: r.customerPhone, member_id: r.memberId,
    sales_order_id: r.salesOrderId, sales_order_no: r.salesOrderNo,
    product_id: r.productId, product_name: r.productName, imei: r.imei,
    fault_type: r.faultType, fault_desc: r.faultDesc, inspection_result: r.inspectionResult,
    quote_cents: yuan(r.quote), fee_cents: yuan(r.fee), parts_cost_cents: yuan(r.partsCost),
    account_id: r.accountId, fee_posted: !!r.feePosted, parts_posted: !!r.partsPosted,
    refund_cents: yuan(r.refund), rule_id: r.ruleId, rule_name: r.ruleName,
    exchange_product_id: r.exchangeProductId, exchange_product_name: r.exchangeProductName,
    exchange_imei: r.exchangeImei, exchange_diff_cents: yuan(r.exchangeDiff),
    reversed: !!r.reversed,
    buyout: !!r.buyout, buyout_factory: r.buyoutFactory, buyout_cents: yuan(r.buyoutAmount),
    warranty: r.warranty, transfer_pending: !!r.transferPending,
    location_label: r.locationLabel, converted_to: r.convertedTo, converted_id: r.convertedId,
    status: r.status, note: r.note, created_at: iso(r.createdAt),
  };
}

function asFactoryRow(r: any, names: Map<string, string>, pNames: Map<string, string>): any {
  return {
    id: r.id, store_id: r.storeId, store_code: r.storeId, store_name: names.get(r.storeId) ?? '',
    as_order_id: r.asOrderId, as_order_no: r.asOrderNo,
    factory_name: r.factoryName, factory_no: r.factoryNo, channel: r.channel, warranty: r.warranty,
    sent_date: r.sentDate, express_no: r.expressNo,
    reason: r.reason, status: r.status, return_date: r.returnDate,
    part_name: r.partName, part_spec: r.partSpec, barcode: r.barcode,
    product_id: r.productId, product_name: r.productId ? (pNames.get(r.productId) ?? '') : '',
    part_cost_cents: yuan(r.partCost), part_fee_cents: yuan(r.partFee), qty: r.qty,
    receiver_name: r.receiverName, repairer_name: r.repairerName,
    buyout_status: r.buyoutStatus, buyout_cents: yuan(r.buyoutAmount),
    buyout_at: iso(r.buyoutAt),
    note: r.note, created_at: iso(r.createdAt),
  };
}

/** 售后单完成时的财务记账：维修费 →「维修收款」入账；配件成本 →「维修配件支出」出账。各只记一次。 */
async function postAsOrderFinance(tx: any, order: any): Promise<void> {
  const updates: any = {};
  if (order.kind === 'repair' && yuan(order.fee) > 0 && !order.feePosted) {
    await postFlow(tx, {
      tenantId: order.tenantId, storeId: order.storeId, accountId: order.accountId ?? null,
      direction: 'in', amount: yuan(order.fee), category: '维修收款',
      sourceType: 'aftersales', sourceId: order.id,
      remark: order.productName ? `维修 ${order.productName}` : '维修收费',
    });
    updates.feePosted = true;
  }
  if (yuan(order.partsCost) > 0 && !order.partsPosted) {
    await postFlow(tx, {
      tenantId: order.tenantId, storeId: order.storeId, accountId: order.accountId ?? null,
      direction: 'out', amount: yuan(order.partsCost), category: '维修配件支出',
      sourceType: 'aftersales', sourceId: order.id,
      remark: order.productName ? `维修配件 ${order.productName}` : '维修配件成本',
    });
    updates.partsPosted = true;
  }
  if (Object.keys(updates).length) {
    await tx.update(asOrders).set(updates).where(eq(asOrders.id, order.id));
  }
}

/** 退换单完成时冲减原订单：退回商品回本店库存（串号回 in_stock），退款/差价走财务流水，会员累计消费冲回。 */
async function reverseAsReturnExchange(tx: any, order: any): Promise<void> {
  const tid = order.tenantId;
  if (order.kind === 'exchange' && order.exchangeProductId) {
    const chk = await tx.select().from(stock).where(and(eq(stock.storeId, order.storeId), eq(stock.productId, order.exchangeProductId))).limit(1);
    if (!chk.length || chk[0].qty < 1) fail('换货的新商品在本店没有库存，无法完成换货', 400);
    if (order.exchangeImei) {
      const sr = await tx.select().from(serials).where(and(
        eq(serials.tenantId, tid), eq(serials.serial, order.exchangeImei), eq(serials.productId, order.exchangeProductId),
      )).limit(1);
      if (!sr.length) fail('换货串号不在本店库存中', 400);
      if (sr[0].status !== 'in_stock') fail('换货串号已售出，不能再换出', 400);
      // 可售校验（P3）：与 POS 同口径，业务态隔离/陈列机禁售的串码不能换出
      await assertSerialSellable(tx, tid, sr[0]);
    }
  }
  if (order.productId) {
    await adjustStock(tx, tid, order.storeId, order.productId, 1);
    await tx.insert(stockMovements).values({
      tenantId: tid, storeId: order.storeId, productId: order.productId,
      type: 'void', qtyChange: 1, serial: order.imei || null, refId: order.id,
      remark: `${order.kind === 'return' ? '售后退货' : '售后换货退回'}回库 · ${order.orderNo}${order.imei ? ` · 串号 ${order.imei}` : ''}`,
    });
    if (order.imei) {
      const sr = await tx.select().from(serials).where(and(
        eq(serials.tenantId, tid), eq(serials.serial, order.imei), eq(serials.productId, order.productId),
      )).limit(1);
      if (sr.length) {
        if (sr[0].status === 'sold') {
          await tx.update(serials).set({ status: 'in_stock', orderId: null, storeId: order.storeId }).where(eq(serials.id, sr[0].id));
        }
      } else {
        // 档案缺失才补建（串码是已售机器的存量数据，不做格式追溯校验）；
        // 但若同串码已挂在其他商品名下，给出中文提示，不让唯一约束抛英文错误。
        const anyRow = await tx.select().from(serials).where(and(
          eq(serials.tenantId, tid), eq(serials.serial, order.imei),
        )).limit(1);
        if (anyRow.length) fail(`串码 ${order.imei} 已有档案（属于其他商品），无法自动回库，请核对后处理`, 400);
        await tx.insert(serials).values({
          tenantId: tid, storeId: order.storeId, productId: order.productId, serial: order.imei, status: 'in_stock',
        });
      }
    }
  }
  if (order.kind === 'exchange' && order.exchangeProductId) {
    await adjustStock(tx, tid, order.storeId, order.exchangeProductId, -1);
    await tx.insert(stockMovements).values({
      tenantId: tid, storeId: order.storeId, productId: order.exchangeProductId,
      type: 'sale', qtyChange: -1, serial: order.exchangeImei || null, refId: order.id,
      remark: `售后换货出库 · ${order.orderNo}${order.exchangeImei ? ` · 串号 ${order.exchangeImei}` : ''}`,
    });
    if (order.exchangeImei) {
      const sr = await tx.select().from(serials).where(and(
        eq(serials.tenantId, tid), eq(serials.serial, order.exchangeImei), eq(serials.productId, order.exchangeProductId),
      )).limit(1);
      if (!sr.length) fail('换货串号不在本店库存中', 400);
      if (sr[0].status !== 'in_stock') fail('换货串号已售出，不能再换出', 400);
      // 可售校验（P3）：实际换出前再验一次，业务态隔离/陈列机禁售的串码不能换出
      await assertSerialSellable(tx, tid, sr[0]);
      await tx.update(serials).set({ status: 'sold', orderId: order.salesOrderId ?? null }).where(eq(serials.id, sr[0].id));
    }
  }
  if (order.kind === 'return' && yuan(order.refund) > 0) {
    await postFlow(tx, {
      tenantId: tid, storeId: order.storeId, accountId: order.accountId ?? null,
      direction: 'out', amount: yuan(order.refund), category: '退款',
      sourceType: 'order', sourceId: order.salesOrderId ?? null,
      remark: `售后退货退款 · ${order.orderNo}${order.ruleName ? ` · 折退规则 ${order.ruleName}` : ''}`,
    });
  }
  if (order.kind === 'exchange' && yuan(order.exchangeDiff) !== 0) {
    if (yuan(order.exchangeDiff) > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: order.storeId, accountId: order.accountId ?? null,
        direction: 'in', amount: yuan(order.exchangeDiff), category: '销售收款',
        sourceType: 'aftersales', sourceId: order.id, remark: '售后换货补差价',
      });
    } else {
      await postFlow(tx, {
        tenantId: tid, storeId: order.storeId, accountId: order.accountId ?? null,
        direction: 'out', amount: -yuan(order.exchangeDiff), category: '退款',
        sourceType: 'order', sourceId: order.salesOrderId ?? null,
        remark: `售后换货退差价 · ${order.orderNo}`,
      });
    }
  }
  const memberCut = order.kind === 'return'
    ? yuan(order.refund)
    : (yuan(order.exchangeDiff) < 0 ? -yuan(order.exchangeDiff) : 0);
  if (memberCut > 0) {
    let memberId = order.memberId;
    if (!memberId && order.salesOrderId) {
      const o = await tx.select().from(orders).where(eq(orders.id, order.salesOrderId)).limit(1);
      memberId = o[0]?.memberId ?? null;
    }
    if (memberId) {
      const m = await tx.select().from(members).where(eq(members.id, memberId)).limit(1);
      if (m.length) {
        await tx.update(members).set({ totalSpent: String(Math.max(0, round2(yuan(m[0].totalSpent) - memberCut))) }).where(eq(members.id, memberId));
      }
    }
  }
  await tx.update(asOrders).set({ reversed: true }).where(eq(asOrders.id, order.id));
}

/* ---------------- 售后单 ---------------- */

aftersalesRouter.get('/list-after-sales-orders', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asOrders.tenantId, tid)];
  const kind = s(req.query.kind);
  if (kind && kind !== 'all') conds.push(eq(asOrders.kind, kind));
  if (s(req.query.status)) conds.push(eq(asOrders.status, s(req.query.status)));
  if (qStoreId(req.query.storeId)) conds.push(eq(asOrders.storeId, qStoreId(req.query.storeId)));
  if (req.query.buyoutOnly === 'true') conds.push(eq(asOrders.buyout, true));
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  if (from) conds.push(gte(asOrders.createdAt, from));
  if (to) conds.push(lte(asOrders.createdAt, to));
  const kw = s(req.query.keyword);
  if (kw) {
    const k = `%${kw}%`;
    conds.push(or(ilike(asOrders.orderNo, k), ilike(asOrders.customerName, k), ilike(asOrders.customerPhone, k), ilike(asOrders.productName, k), ilike(asOrders.imei, k))!);
  }
  const rows = await db.select().from(asOrders).where(and(...conds)).orderBy(desc(asOrders.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  return res.json({ orders: rows.map((r) => asOrderRow(r, names)) });
}));

aftersalesRouter.post('/create-after-sales-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  const kind = s(b.kind) || 'repair';
  if (!['repair', 'return', 'exchange'].includes(kind)) return err(res, 400, '售后类型不正确');
  if (!s(b.customerName)) return err(res, 400, '请填写客户姓名');
  let memberId: string | null = null;
  if (b.memberId) {
    const m = await db.select().from(members).where(and(eq(members.id, s(b.memberId)), eq(members.tenantId, tid))).limit(1);
    if (!m.length) return err(res, 400, '会员不存在');
    memberId = m[0].id;
  }
  let salesOrderNo = '';
  let salesOrder: any = null;
  if (b.salesOrderId) {
    const o = await db.select().from(orders).where(and(eq(orders.id, s(b.salesOrderId)), eq(orders.tenantId, tid))).limit(1);
    if (!o.length) return err(res, 403, '销售订单不属于当前商户');
    salesOrder = o[0];
    salesOrderNo = o[0].orderNo;
    // 国补硬限制（第三十批）：国补订单不能退货/换货，建售后退换单时即拦截
    if (kind === 'return' || kind === 'exchange') {
      await assertNoActiveSubsidyOrder(db, tid, salesOrder.id, kind === 'return' ? '退货' : '换货');
    }
  }
  if (b.productId) {
    const p = await db.select().from(products).where(and(eq(products.id, s(b.productId)), eq(products.tenantId, tid))).limit(1);
    if (!p.length) return err(res, 403, '商品不属于当前商户');
  }
  let exchangeProductName = '';
  if (b.exchangeProductId) {
    const p = await db.select().from(products).where(and(eq(products.id, s(b.exchangeProductId)), eq(products.tenantId, tid))).limit(1);
    if (!p.length) return err(res, 403, '换货商品不属于当前商户');
    exchangeProductName = p[0].name;
  }
  // 折退规则：按原价比例带出建议退款额（购买 days_limit 天内、原价 × rate）
  let ruleName = '';
  let suggestedRefund = 0;
  if (b.ruleId) {
    const r = await db.select().from(asDiscountRules).where(and(eq(asDiscountRules.id, s(b.ruleId)), eq(asDiscountRules.tenantId, tid))).limit(1);
    if (!r.length) return err(res, 400, '折退规则不存在');
    ruleName = r[0].name;
    if (salesOrder && b.productId && r[0].active) {
      const ageDays = (Date.now() - new Date(salesOrder.createdAt).getTime()) / 86400000;
      if (r[0].daysLimit === 0 || ageDays <= r[0].daysLimit) {
        const items = await db.select().from(orderItems).where(and(eq(orderItems.orderId, salesOrder.id), eq(orderItems.productId, s(b.productId)))).limit(1);
        if (items.length) suggestedRefund = round2(yuan(items[0].price) * items[0].qty * (r[0].rateBp / 10000));
      }
    }
  }
  const refund = b.refundYuan != null ? yuan(b.refundYuan) : 0;
  const [row] = await db.insert(asOrders).values({
    tenantId: tid, storeId, orderNo: docNo('SH'), kind,
    customerName: s(b.customerName), customerPhone: s(b.customerPhone),
    memberId, salesOrderId: b.salesOrderId ? s(b.salesOrderId) : null, salesOrderNo,
    productId: b.productId ? s(b.productId) : null, productName: s(b.productName),
    imei: s(b.imei), faultType: s(b.faultType), faultDesc: s(b.faultDesc),
    warranty: s(b.warranty), quote: String(yuan(b.quoteYuan)), refund: String(refund),
    ruleId: b.ruleId ? s(b.ruleId) : null, ruleName,
    exchangeProductId: b.exchangeProductId ? s(b.exchangeProductId) : null,
    exchangeProductName, exchangeImei: s(b.exchangeImei),
    exchangeDiff: String(yuan(b.exchangeDiffYuan)),
    status: 'pending_check', note: s(b.note),
  }).returning();
  // 接件未完结期间串码置「售后中」（第十九批；串码未在本系统建档时自动跳过）
  if (row.imei) {
    await setSerialBizStatus(db, tid, row.imei, 'aftersales', { sourceType: 'aftersales', sourceId: row.id, remark: `售后单 ${row.orderNo} 接件` });
  }
  return res.status(201).json({ id: row.id, order_no: row.orderNo, suggested_refund_cents: suggestedRefund });
}));

aftersalesRouter.post('/update-after-sales-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const order = await getAsOrder(tid, s(b.id));
  if (order.status === 'done') return err(res, 400, '售后单已完成，不能再修改');
  if (order.status === 'cancelled') return err(res, 400, '售后单已取消，不能再修改');
  const set: any = {};
  if (b.inspectionResult != null) set.inspectionResult = s(b.inspectionResult);
  if (b.faultType != null) set.faultType = s(b.faultType);
  if (b.warranty != null) set.warranty = s(b.warranty);
  if (b.quoteYuan != null) set.quote = String(yuan(b.quoteYuan));
  if (b.feeYuan != null) {
    if (order.feePosted) return err(res, 400, '维修费已记账，不可再改');
    set.fee = String(yuan(b.feeYuan));
  }
  if (b.partsCostYuan != null) {
    if (order.partsPosted) return err(res, 400, '配件成本已记账，不可再改');
    set.partsCost = String(yuan(b.partsCostYuan));
  }
  if (b.accountId != null) set.accountId = b.accountId ? s(b.accountId) : null;
  if (b.refundYuan != null) set.refund = String(yuan(b.refundYuan));
  if (b.exchangeDiffYuan != null) set.exchangeDiff = String(yuan(b.exchangeDiffYuan));
  if (b.buyout != null) set.buyout = !!b.buyout;
  if (b.buyoutFactory != null) set.buyoutFactory = s(b.buyoutFactory);
  if (b.buyoutYuan != null) set.buyoutAmount = String(yuan(b.buyoutYuan));
  if (b.note != null) set.note = s(b.note);
  if (!Object.keys(set).length) return res.json({ ok: true });
  await db.update(asOrders).set(set).where(eq(asOrders.id, order.id));
  return res.json({ ok: true });
}));

aftersalesRouter.post('/set-after-sales-status', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const status = s(b.status);
  const allowed = ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup', 'done', 'cancelled'];
  if (!allowed.includes(status)) return err(res, 400, '状态不正确');
  const order = await getAsOrder(tid, s(b.id));
  if (order.status === 'done') return err(res, 400, '售后单已完成，状态不能再变');
  if (order.status === 'cancelled') return err(res, 400, '售后单已取消，状态不能再变');
  await db.transaction(async (tx) => {
    if (status === 'done') {
      if (order.kind === 'repair') {
        await tx.update(asOrders).set({ status: 'done' }).where(eq(asOrders.id, order.id));
        await postAsOrderFinance(tx, { ...order, status: 'done' });
      } else {
        // 国补硬限制兜底（第三十批）：售后单建立后才补挂国补申报的情形，完成退换前再拦一次
        if (order.salesOrderId) {
          await assertNoActiveSubsidyOrder(tx, tid, order.salesOrderId, order.kind === 'return' ? '退货' : '换货');
        }
        await reverseAsReturnExchange(tx, order);
        await tx.update(asOrders).set({ status: 'done' }).where(eq(asOrders.id, order.id));
        if (yuan(order.partsCost) > 0) await postAsOrderFinance(tx, { ...order, status: 'done' });
      }
    } else {
      await tx.update(asOrders).set({ status }).where(eq(asOrders.id, order.id));
    }
    // 售后完结/取消后清除「售后中」（第十九批）：同一串码还有其他未完结售后单时保持
    if ((status === 'done' || status === 'cancelled') && order.imei) {
      const others = await tx
        .select()
        .from(asOrders)
        .where(and(eq(asOrders.tenantId, tid), eq(asOrders.imei, order.imei)));
      const stillOpen = others.some((o) => o.id !== order.id && o.status !== 'done' && o.status !== 'cancelled');
      if (!stillOpen) {
        await setSerialBizStatus(tx, tid, order.imei, '', { sourceType: 'aftersales', sourceId: order.id, remark: `售后单 ${order.orderNo} ${status === 'done' ? '已完成' : '已取消'}` });
      }
    }
  });
  return res.json({ ok: true });
}));

/* ---------------- 转地区 ---------------- */

aftersalesRouter.post('/transfer-after-sales', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const order = await getAsOrder(tid, s(b.id));
  if (order.status === 'done' || order.status === 'cancelled') return err(res, 400, '已完成/已取消的售后单不能转地区');
  if (order.transferPending) return err(res, 400, '该维修单已转出待接收，请先在转地区记录里接收或撤销');
  const toStoreId = b.toStoreId ? s(b.toStoreId) : null;
  let toLabel = s(b.toLabel);
  if (!toStoreId && !toLabel) return err(res, 400, '请选择目标门店或填写地区维修中心名称');
  if (toStoreId) {
    if (toStoreId === order.storeId && !order.locationLabel) return err(res, 400, '目标门店就是当前门店，无需转单');
    await requireStore(tid, toStoreId);
    const st = await db.select().from(stores).where(eq(stores.id, toStoreId)).limit(1);
    toLabel = st[0]?.name ?? toLabel;
  }
  let productSpec = '';
  let productType = '';
  if (order.productId) {
    const p = await db.select().from(products).where(and(eq(products.id, order.productId), eq(products.tenantId, tid))).limit(1);
    if (p.length) {
      productSpec = p[0].spec || '';
      productType = p[0].category || '';
    }
  }
  await db.transaction(async (tx) => {
    await tx.insert(asTransfers).values({
      tenantId: tid, asOrderId: order.id, asOrderNo: order.orderNo,
      fromStoreId: order.storeId, toStoreId, toLabel, note: s(b.note),
      status: 'pending', warranty: order.warranty, productName: order.productName,
      productSpec, productType, serial: order.imei,
      submittedBy: req.user?.username || '',
    });
    await tx.update(asOrders).set({ transferPending: true }).where(eq(asOrders.id, order.id));
  });
  return res.json({ ok: true });
}));

aftersalesRouter.post('/receive-as-transfer', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(asTransfers).where(and(eq(asTransfers.id, s(req.body?.id)), eq(asTransfers.tenantId, tid))).limit(1);
  const t = rows[0];
  if (!t) return err(res, 400, '转地区记录不存在');
  if (t.status !== 'pending') return err(res, 400, '这条转单不是待接收状态，不能重复接收');
  const order = await getAsOrder(tid, t.asOrderId);
  await db.transaction(async (tx) => {
    await tx.update(asTransfers).set({ status: 'received', receivedAt: new Date() }).where(eq(asTransfers.id, t.id));
    await tx.update(asOrders).set({
      transferPending: false,
      storeId: t.toStoreId ?? order.storeId,
      locationLabel: t.toStoreId ? '' : t.toLabel,
    }).where(eq(asOrders.id, order.id));
  });
  return res.json({ ok: true });
}));

aftersalesRouter.post('/cancel-as-transfer', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(asTransfers).where(and(eq(asTransfers.id, s(req.body?.id)), eq(asTransfers.tenantId, tid))).limit(1);
  const t = rows[0];
  if (!t) return err(res, 400, '转地区记录不存在');
  if (t.status !== 'pending') return err(res, 400, '只有待接收的转单可以撤销');
  await db.transaction(async (tx) => {
    await tx.update(asTransfers).set({ status: 'cancelled' }).where(eq(asTransfers.id, t.id));
    await tx.update(asOrders).set({ transferPending: false }).where(eq(asOrders.id, t.asOrderId));
  });
  return res.json({ ok: true });
}));

aftersalesRouter.get('/list-after-sales-transfers', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asTransfers.tenantId, tid)];
  if (s(req.query.asOrderId)) conds.push(eq(asTransfers.asOrderId, s(req.query.asOrderId)));
  if (s(req.query.fromStoreId)) conds.push(eq(asTransfers.fromStoreId, s(req.query.fromStoreId)));
  if (s(req.query.toStoreId)) conds.push(eq(asTransfers.toStoreId, s(req.query.toStoreId)));
  if (s(req.query.status)) conds.push(eq(asTransfers.status, s(req.query.status)));
  if (s(req.query.warranty)) conds.push(eq(asTransfers.warranty, s(req.query.warranty)));
  if (s(req.query.productType)) conds.push(ilike(asTransfers.productType, `%${s(req.query.productType)}%`));
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  if (from) conds.push(gte(asTransfers.createdAt, from));
  if (to) conds.push(lte(asTransfers.createdAt, to));
  const rows = await db.select().from(asTransfers).where(and(...conds)).orderBy(desc(asTransfers.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  return res.json({
    transfers: rows.map((r) => ({
      id: r.id, as_order_id: r.asOrderId, as_order_no: r.asOrderNo,
      from_store_id: r.fromStoreId, from_store_name: r.fromStoreId ? (names.get(r.fromStoreId) ?? '') : '',
      to_store_id: r.toStoreId, to_store_name: r.toStoreId ? (names.get(r.toStoreId) ?? '') : '',
      to_label: r.toLabel, status: r.status, warranty: r.warranty,
      product_name: r.productName, product_spec: r.productSpec, product_type: r.productType,
      serial: r.serial, submitted_by: r.submittedBy, received_at: iso(r.receivedAt),
      note: r.note, created_at: iso(r.createdAt),
    })),
  });
}));

/* ---------------- 售后转库存 ---------------- */

aftersalesRouter.post('/convert-after-sales-to-stock', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const order = await getAsOrder(tid, s(b.id));
  if (order.status !== 'done') return err(res, 400, '只有已完成的售后单可以转库存');
  if (order.convertedTo) return err(res, 400, '这台机器已经转过库存了');
  if (!order.productId && !order.productName) return err(res, 400, '售后单没有商品信息，无法转库存');
  const target = s(b.target);
  if (!['sales', 'recycle'].includes(target)) return err(res, 400, '转库存目标不正确');
  const price = yuan(b.priceYuan);
  const cost = yuan(b.costYuan);
  if (target === 'sales') {
    // 转销售库存要新建 serials 档案：有串码时先做统一校验（格式 + 与已有档案验重）
    const imei = normalizeSerial(order.imei);
    if (imei) {
      assertSerialFormat([imei]);
      await assertSerialsNotArchived(tid, [imei]);
    }
    const name = s(b.name) || `${order.productName}（二手）`.trim();
    const convertedId = await db.transaction(async (tx) => {
      const [product] = await tx.insert(products).values({
        tenantId: tid, name, barcode: null, brand: '', category: '二手机',
        spec: '售后回流', costPrice: String(cost), retailPrice: String(price),
        serialManaged: !!imei, active: true,
      }).returning();
      if (!product) fail('转销售库存失败，请重试', 500);
      await adjustStock(tx, tid, order.storeId, product.id, 1);
      await tx.insert(stockMovements).values({
        tenantId: tid, storeId: order.storeId, productId: product.id,
        type: 'import', qtyChange: 1, serial: imei || null, refId: order.id,
        remark: `售后转销售库存 · ${order.orderNo}${imei ? ` · 串号 ${imei}` : ''}`,
      });
      if (imei) {
        await tx.insert(serials).values({
          tenantId: tid, storeId: order.storeId, productId: product.id, serial: imei, status: 'in_stock',
        });
      }
      await tx.update(asOrders).set({ convertedTo: 'sales', convertedId: product.id }).where(eq(asOrders.id, order.id));
      return product.id;
    });
    return res.json({ converted_id: convertedId });
  }
  const [unit] = await db.insert(recycleStock).values({
    tenantId: tid, storeId: order.storeId, recycleOrderId: null,
    brand: '', model: order.productName, imei: order.imei || `SH-${order.id}`,
    grade: '售后回流', cost: String(cost), value: String(price), status: 'in_stock',
  }).returning();
  await db.update(asOrders).set({ convertedTo: 'recycle', convertedId: unit.id }).where(eq(asOrders.id, order.id));
  return res.json({ converted_id: unit.id });
}));

/* ---------------- 厂家单 ---------------- */

aftersalesRouter.get('/list-factory-orders', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asFactoryOrders.tenantId, tid)];
  if (s(req.query.status)) conds.push(eq(asFactoryOrders.status, s(req.query.status)));
  if (qStoreId(req.query.storeId)) conds.push(eq(asFactoryOrders.storeId, qStoreId(req.query.storeId)));
  const kw = s(req.query.keyword);
  if (kw) {
    const k = `%${kw}%`;
    conds.push(or(ilike(asFactoryOrders.factoryName, k), ilike(asFactoryOrders.factoryNo, k), ilike(asFactoryOrders.expressNo, k), ilike(asFactoryOrders.asOrderNo, k), ilike(asFactoryOrders.reason, k))!);
  }
  const rows = await db.select().from(asFactoryOrders).where(and(...conds)).orderBy(desc(asFactoryOrders.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  const pNames = await productNames(tid);
  return res.json({ factory_orders: rows.map((r) => asFactoryRow(r, names, pNames)) });
}));

aftersalesRouter.post('/create-factory-order', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  if (!s(b.factoryName)) return err(res, 400, '请填写厂家名称');
  let asOrderNo = '';
  if (b.asOrderId) {
    const o = await getAsOrder(tid, s(b.asOrderId));
    asOrderNo = o.orderNo;
  }
  if (b.productId) {
    const p = await db.select().from(products).where(and(eq(products.id, s(b.productId)), eq(products.tenantId, tid))).limit(1);
    if (!p.length) return err(res, 400, '配件商品不存在');
  }
  const [row] = await db.insert(asFactoryOrders).values({
    tenantId: tid, storeId,
    asOrderId: b.asOrderId ? s(b.asOrderId) : null, asOrderNo,
    factoryName: s(b.factoryName), factoryNo: s(b.factoryNo),
    channel: s(b.channel), warranty: s(b.warranty),
    sentDate: s(b.sentDate), expressNo: s(b.expressNo),
    reason: s(b.reason), note: s(b.note),
    partName: s(b.partName), partSpec: s(b.partSpec), barcode: s(b.barcode),
    productId: b.productId ? s(b.productId) : null,
    partCost: String(yuan(b.partCostYuan)), partFee: String(yuan(b.partFeeYuan)),
    qty: Number(b.qty) || 1, receiverName: s(b.receiverName), repairerName: s(b.repairerName),
  }).returning();
  return res.status(201).json({ id: row.id });
}));

aftersalesRouter.get('/list-factory-buyouts', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asFactoryOrders.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(asFactoryOrders.storeId, qStoreId(req.query.storeId)));
  if (s(req.query.factoryNo)) {
    const k = `%${s(req.query.factoryNo)}%`;
    conds.push(or(ilike(asFactoryOrders.factoryNo, k), ilike(asFactoryOrders.factoryName, k))!);
  }
  if (s(req.query.buyoutStatus)) conds.push(eq(asFactoryOrders.buyoutStatus, s(req.query.buyoutStatus)));
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  if (from) conds.push(gte(asFactoryOrders.createdAt, from));
  if (to) conds.push(lte(asFactoryOrders.createdAt, to));
  const rows = await db.select().from(asFactoryOrders).where(and(...conds)).orderBy(desc(asFactoryOrders.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  const pNames = await productNames(tid);
  return res.json({ buyouts: rows.map((r) => asFactoryRow(r, names, pNames)) });
}));

aftersalesRouter.post('/buyout-factory-orders', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const items: any[] = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return err(res, 400, '请至少选择一条厂家单');
  let buyoutAt = new Date();
  if (s(b.buyoutDate)) {
    const d = new Date(`${s(b.buyoutDate)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return err(res, 400, '买断日期不正确');
    buyoutAt = d;
  }
  let bought = 0;
  let total = 0;
  await db.transaction(async (tx) => {
    for (const item of items) {
      const rows = await tx.select().from(asFactoryOrders).where(and(eq(asFactoryOrders.id, s(item.id)), eq(asFactoryOrders.tenantId, tid))).limit(1);
      const fo = rows[0];
      if (!fo) fail(`厂家单 #${s(item.id)} 不存在`, 400);
      if (fo.buyoutStatus === 'bought') fail(`厂家单 ${fo.factoryNo || fo.factoryName} 已买断，不能重复买断`, 400);
      const amount = yuan(item.buyoutYuan);
      await tx.update(asFactoryOrders).set({
        buyoutStatus: 'bought', buyoutAmount: String(amount), buyoutAt,
        buyoutPosted: amount > 0 ? true : fo.buyoutPosted,
      }).where(eq(asFactoryOrders.id, fo.id));
      if (amount > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: fo.storeId, accountId: null,
          direction: 'in', amount, category: '厂家买断结算',
          sourceType: 'factory_order', sourceId: fo.id,
          remark: `厂家买断${fo.asOrderNo ? ` · 维修单 ${fo.asOrderNo}` : ''}（应收待结算）`,
        });
      }
      if (fo.asOrderId) {
        const oRows = await tx.select().from(asOrders).where(and(eq(asOrders.id, fo.asOrderId), eq(asOrders.tenantId, tid))).limit(1);
        if (oRows.length) {
          await tx.update(asOrders).set({
            buyout: true,
            buyoutAmount: String(round2(yuan(oRows[0].buyoutAmount) + amount)),
            buyoutFactory: oRows[0].buyoutFactory || fo.factoryName,
          }).where(eq(asOrders.id, fo.asOrderId));
        }
      }
      bought += 1;
      total = round2(total + amount);
    }
  });
  return res.json({ bought, total_cents: total });
}));

aftersalesRouter.post('/set-factory-order-status', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const status = s(b.status);
  if (!['sent', 'repairing', 'returned'].includes(status)) return err(res, 400, '状态不正确');
  const rows = await db.select().from(asFactoryOrders).where(and(eq(asFactoryOrders.id, s(b.id)), eq(asFactoryOrders.tenantId, tid))).limit(1);
  if (!rows.length) return err(res, 400, '厂家单不存在');
  const set: any = { status };
  if (status === 'returned' && s(b.returnDate)) set.returnDate = s(b.returnDate);
  await db.update(asFactoryOrders).set(set).where(eq(asFactoryOrders.id, rows[0].id));
  return res.json({ ok: true });
}));

/* ---------------- 维修报价 ---------------- */

aftersalesRouter.get('/list-as-quotes', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const storeId = qStoreId(req.query.storeId);
  const conds: any[] = [eq(asQuotes.tenantId, tid)];
  if (req.query.includeInactive !== 'true') conds.push(eq(asQuotes.active, true));
  if (storeId) conds.push(or(eq(asQuotes.storeId, storeId), sql`${asQuotes.storeId} IS NULL`)!);
  if (s(req.query.model)) conds.push(ilike(asQuotes.model, `%${s(req.query.model)}%`));
  if (s(req.query.faultType)) conds.push(ilike(asQuotes.faultType, `%${s(req.query.faultType)}%`));
  if (s(req.query.partName)) conds.push(ilike(asQuotes.partName, `%${s(req.query.partName)}%`));
  if (s(req.query.category)) conds.push(ilike(asQuotes.category, `%${s(req.query.category)}%`));
  const rows = await db.select().from(asQuotes).where(and(...conds)).orderBy(desc(asQuotes.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  const pNames = await productNames(tid);
  const stockRows = await db.select().from(stock).where(eq(stock.tenantId, tid));
  const stockByProduct = new Map<string, number>();
  for (const st of stockRows) {
    stockByProduct.set(st.productId, (stockByProduct.get(st.productId) ?? 0) + st.qty);
  }
  const stockByProductStore = new Map<string, number>();
  for (const st of stockRows) {
    stockByProductStore.set(`${st.productId}|${st.storeId}`, (stockByProductStore.get(`${st.productId}|${st.storeId}`) ?? 0) + st.qty);
  }
  return res.json({
    quotes: rows.map((r) => {
      let stockQty = 0;
      if (r.productId) {
        if (r.storeId) stockQty = stockByProductStore.get(`${r.productId}|${r.storeId}`) ?? 0;
        else if (storeId) stockQty = stockByProductStore.get(`${r.productId}|${storeId}`) ?? 0;
        else stockQty = stockByProduct.get(r.productId) ?? 0;
      }
      return {
        id: r.id, store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        model: r.model, fault_type: r.faultType,
        product_id: r.productId, product_name: r.productId ? (pNames.get(r.productId) ?? '') : '',
        part_name: r.partName, spec: r.spec, category: r.category,
        quote_cents: yuan(r.quote), parts_cents: yuan(r.parts), labor_cents: yuan(r.labor),
        stock_qty: stockQty, image_url: r.imageUrl || '',
        note: r.note, active: !!r.active, created_at: iso(r.createdAt),
      };
    }),
  });
}));

aftersalesRouter.post('/save-as-quote', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  if (!s(b.model)) return err(res, 400, '请填写机型');
  if (!s(b.faultType)) return err(res, 400, '请填写故障类型');
  if (b.storeId) await requireStore(tid, s(b.storeId));
  if (b.productId) {
    const p = await db.select().from(products).where(and(eq(products.id, s(b.productId)), eq(products.tenantId, tid))).limit(1);
    if (!p.length) return err(res, 403, '配件商品不属于当前商户');
  }
  const values: any = {
    storeId: b.storeId ? s(b.storeId) : null,
    model: s(b.model), faultType: s(b.faultType),
    productId: b.productId ? s(b.productId) : null,
    partName: s(b.partName), spec: s(b.spec), category: s(b.category),
    quote: String(yuan(b.quoteYuan)), parts: String(yuan(b.partsYuan)), labor: String(yuan(b.laborYuan)),
    note: s(b.note),
  };
  if (b.id) {
    const rows = await db.select().from(asQuotes).where(and(eq(asQuotes.id, s(b.id)), eq(asQuotes.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 400, '维修报价不存在');
    await db.update(asQuotes).set(values).where(eq(asQuotes.id, rows[0].id));
    return res.json({ id: rows[0].id });
  }
  const [row] = await db.insert(asQuotes).values({ tenantId: tid, ...values }).returning();
  return res.json({ id: row.id });
}));

aftersalesRouter.post('/set-as-quote-active', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(asQuotes).where(and(eq(asQuotes.id, s(b.id)), eq(asQuotes.tenantId, tid))).limit(1);
  if (!rows.length) return err(res, 400, '维修报价不存在');
  await db.update(asQuotes).set({ active: !!b.active }).where(eq(asQuotes.id, rows[0].id));
  return res.json({ ok: true });
}));

/* ---------------- 旧件 ---------------- */

aftersalesRouter.get('/list-old-parts', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asOldParts.tenantId, tid)];
  if (s(req.query.status)) conds.push(eq(asOldParts.status, s(req.query.status)));
  if (qStoreId(req.query.storeId)) conds.push(eq(asOldParts.storeId, qStoreId(req.query.storeId)));
  if (s(req.query.warranty)) conds.push(eq(asOldParts.warranty, s(req.query.warranty)));
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  if (from) conds.push(gte(asOldParts.createdAt, from));
  if (to) conds.push(lte(asOldParts.createdAt, to));
  const kw = s(req.query.keyword);
  if (kw) {
    const k = `%${kw}%`;
    conds.push(or(ilike(asOldParts.name, k), ilike(asOldParts.spec, k), ilike(asOldParts.serial, k))!);
  }
  const rows = await db.select().from(asOldParts).where(and(...conds)).orderBy(desc(asOldParts.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  return res.json({
    parts: rows.map((r) => ({
      id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
      as_order_id: r.asOrderId, as_order_no: r.asOrderNo,
      name: r.name, spec: r.spec, product_id: r.productId, serial: r.serial,
      cost_cents: yuan(r.cost), warranty: r.warranty, collector: r.collector,
      qty: r.qty, status: r.status, note: r.note, created_at: iso(r.createdAt),
    })),
  });
}));

aftersalesRouter.post('/create-old-part', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const storeId = s(b.storeId);
  await requireStore(tid, storeId);
  if (!s(b.name)) return err(res, 400, '请填写旧件名称');
  let asOrderNo = '';
  if (b.asOrderId) {
    const o = await getAsOrder(tid, s(b.asOrderId));
    asOrderNo = o.orderNo;
  }
  if (b.productId) {
    const p = await db.select().from(products).where(and(eq(products.id, s(b.productId)), eq(products.tenantId, tid))).limit(1);
    if (!p.length) return err(res, 403, '商品不属于当前商户');
  }
  const [row] = await db.insert(asOldParts).values({
    tenantId: tid, storeId,
    asOrderId: b.asOrderId ? s(b.asOrderId) : null, asOrderNo,
    name: s(b.name), spec: s(b.spec),
    productId: b.productId ? s(b.productId) : null, serial: s(b.serial),
    cost: String(yuan(b.costYuan)), warranty: s(b.warranty), collector: s(b.collector),
    qty: Number(b.qty) || 1, status: 'in_stock', note: s(b.note),
  }).returning();
  return res.status(201).json({ id: row.id });
}));

aftersalesRouter.post('/set-old-part-status', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const status = s(b.status);
  if (!['in_stock', 'scrapped', 'used'].includes(status)) return err(res, 400, '状态不正确（报废/再利用/在库；售罄由转售自动置位）');
  const rows = await db.select().from(asOldParts).where(and(eq(asOldParts.id, s(b.id)), eq(asOldParts.tenantId, tid))).limit(1);
  if (!rows.length) return err(res, 400, '旧件不存在');
  await db.update(asOldParts).set({ status }).where(eq(asOldParts.id, rows[0].id));
  return res.json({ ok: true });
}));

aftersalesRouter.get('/list-old-part-sales', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asOldPartSales.tenantId, tid)];
  if (qStoreId(req.query.storeId)) conds.push(eq(asOldPartSales.storeId, qStoreId(req.query.storeId)));
  if (s(req.query.keyword)) conds.push(ilike(asOldPartSales.partName, `%${s(req.query.keyword)}%`));
  if (s(req.query.channel)) conds.push(eq(asOldPartSales.channel, s(req.query.channel)));
  if (s(req.query.accountId)) conds.push(eq(asOldPartSales.accountId, s(req.query.accountId)));
  const from = msToDate(req.query.fromMs);
  const to = msToDate(req.query.toMs);
  if (from) conds.push(gte(asOldPartSales.createdAt, from));
  if (to) conds.push(lte(asOldPartSales.createdAt, to));
  const rows = await db.select().from(asOldPartSales).where(and(...conds)).orderBy(desc(asOldPartSales.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  const inStock = await db.select().from(asOldParts).where(and(eq(asOldParts.tenantId, tid), eq(asOldParts.status, 'in_stock')));
  let partInfo = new Map<string, any>();
  if (rows.length) {
    const parts = await db.select().from(asOldParts).where(inArray(asOldParts.id, [...new Set(rows.map((r) => r.partId))]));
    partInfo = new Map(parts.map((p) => [p.id, p]));
  }
  return res.json({
    sales: rows.map((r) => {
      const p = partInfo.get(r.partId);
      return {
        id: r.id, part_id: r.partId, part_name: r.partName,
        product_id: p?.productId ?? null, serial: p?.serial ?? '', as_order_no: p?.asOrderNo ?? '',
        store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        qty: r.qty, price_cents: yuan(r.price), buyer: r.buyer,
        channel: r.channel, operator_name: r.operatorName,
        cost_cents: p ? yuan(p.cost) : 0, part_status: p?.status ?? '',
        warranty: p?.warranty ?? '', collector: p?.collector ?? '',
        recovered_at: p ? iso(p.createdAt) : '',
        account_id: r.accountId, sale_date: r.saleDate, created_at: iso(r.createdAt),
      };
    }),
    total_stock_qty: inStock.reduce((a, p) => a + p.qty, 0),
    total_stock_cost_cents: round2(inStock.reduce((a, p) => a + yuan(p.cost) * p.qty, 0)),
  });
}));

aftersalesRouter.post('/sell-old-part', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(asOldParts).where(and(eq(asOldParts.id, s(b.partId)), eq(asOldParts.tenantId, tid))).limit(1);
  const part = rows[0];
  if (!part) return err(res, 400, '旧件不存在');
  if (part.status !== 'in_stock') return err(res, 400, '只有在库旧件可以转售');
  const qty = Number(b.qty) || 1;
  if (!Number.isInteger(qty) || qty < 1) return err(res, 400, '数量不正确');
  if (qty > part.qty) return err(res, 400, `在库数量只有 ${part.qty} 件，不能卖 ${qty} 件`);
  const price = yuan(b.priceYuan);
  if (price < 0) return err(res, 400, '转售金额不正确');
  const left = part.qty - qty;
  const saleId = await db.transaction(async (tx) => {
    const [sale] = await tx.insert(asOldPartSales).values({
      tenantId: tid, partId: part.id, partName: part.name,
      storeId: part.storeId, qty, price: String(price),
      buyer: s(b.buyer), channel: s(b.channel), operatorName: req.user?.username || '',
      accountId: b.accountId ? s(b.accountId) : null, saleDate: s(b.saleDate),
    }).returning();
    if (!sale) fail('旧件转售失败，请重试', 500);
    await tx.update(asOldParts).set({ qty: left, status: left === 0 ? 'sold' : 'in_stock' }).where(eq(asOldParts.id, part.id));
    if (price > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: part.storeId, accountId: b.accountId ? s(b.accountId) : null,
        direction: 'in', amount: price, category: '旧件转售收入',
        sourceType: 'oldpart', sourceId: sale.id,
        remark: `旧件转售 ×${qty}${s(b.channel) ? ` · 渠道 ${s(b.channel)}` : ''}${s(b.buyer) ? ` · 买家 ${s(b.buyer)}` : ''}`,
      });
    }
    return sale.id;
  });
  return res.json({ id: saleId });
}));

/* ---------------- 折退规则 / 价格保护 ---------------- */

aftersalesRouter.get('/list-discount-rules', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asDiscountRules.tenantId, tid)];
  if (req.query.includeInactive !== 'true') conds.push(eq(asDiscountRules.active, true));
  const rows = await db.select().from(asDiscountRules).where(and(...conds)).orderBy(desc(asDiscountRules.createdAt));
  return res.json({
    rules: rows.map((r) => ({
      id: r.id, name: r.name, category: r.category, days_limit: r.daysLimit,
      rate_bp: r.rateBp, note: r.note, active: !!r.active, created_at: iso(r.createdAt),
    })),
  });
}));

aftersalesRouter.post('/save-discount-rule', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  if (!s(b.name)) return err(res, 400, '请填写规则名称');
  const ratePercent = num(b.ratePercent);
  if (ratePercent < 0 || ratePercent > 100) return err(res, 400, '折价率不正确');
  const values: any = {
    name: s(b.name), category: s(b.category),
    daysLimit: Number(b.daysLimit) || 0,
    rateBp: Math.round(ratePercent * 100), note: s(b.note),
  };
  if (b.id) {
    const rows = await db.select().from(asDiscountRules).where(and(eq(asDiscountRules.id, s(b.id)), eq(asDiscountRules.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 400, '折退规则不存在');
    await db.update(asDiscountRules).set(values).where(eq(asDiscountRules.id, rows[0].id));
    return res.json({ id: rows[0].id });
  }
  const [row] = await db.insert(asDiscountRules).values({ tenantId: tid, ...values }).returning();
  return res.json({ id: row.id });
}));

aftersalesRouter.post('/set-discount-rule-active', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(asDiscountRules).where(and(eq(asDiscountRules.id, s(b.id)), eq(asDiscountRules.tenantId, tid))).limit(1);
  if (!rows.length) return err(res, 400, '折退规则不存在');
  await db.update(asDiscountRules).set({ active: !!b.active }).where(eq(asDiscountRules.id, rows[0].id));
  return res.json({ ok: true });
}));

aftersalesRouter.get('/list-price-rules', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asPriceRules.tenantId, tid)];
  if (req.query.includeInactive !== 'true') conds.push(eq(asPriceRules.active, true));
  const rows = await db.select().from(asPriceRules).where(and(...conds)).orderBy(desc(asPriceRules.createdAt));
  return res.json({
    rules: rows.map((r) => ({
      id: r.id, name: r.name, days: r.days, category: r.category,
      note: r.note, active: !!r.active, created_at: iso(r.createdAt),
    })),
  });
}));

aftersalesRouter.post('/save-price-rule', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  if (!s(b.name)) return err(res, 400, '请填写规则名称');
  const days = Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return err(res, 400, '购机天数不正确');
  const values: any = { name: s(b.name), days, category: s(b.category), note: s(b.note) };
  if (b.id) {
    const rows = await db.select().from(asPriceRules).where(and(eq(asPriceRules.id, s(b.id)), eq(asPriceRules.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 400, '价格保护规则不存在');
    await db.update(asPriceRules).set(values).where(eq(asPriceRules.id, rows[0].id));
    return res.json({ id: rows[0].id });
  }
  const [row] = await db.insert(asPriceRules).values({ tenantId: tid, ...values }).returning();
  return res.json({ id: row.id });
}));

aftersalesRouter.post('/set-price-rule-active', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(asPriceRules).where(and(eq(asPriceRules.id, s(b.id)), eq(asPriceRules.tenantId, tid))).limit(1);
  if (!rows.length) return err(res, 400, '价格保护规则不存在');
  await db.update(asPriceRules).set({ active: !!b.active }).where(eq(asPriceRules.id, rows[0].id));
  return res.json({ ok: true });
}));

aftersalesRouter.post('/generate-price-payouts', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rRows = await db.select().from(asPriceRules).where(and(eq(asPriceRules.id, s(req.body?.ruleId)), eq(asPriceRules.tenantId, tid))).limit(1);
  const rule = rRows[0];
  if (!rule) return err(res, 400, '价格保护规则不存在');
  if (!rule.active) return err(res, 400, '这条规则已停用，不能生成补差');
  const since = new Date(Date.now() - rule.days * 86400000);
  const ords = await db.select().from(orders).where(and(
    eq(orders.tenantId, tid), eq(orders.status, 'paid'), gte(orders.createdAt, since),
  )).orderBy(desc(orders.createdAt)).limit(5000);
  if (!ords.length) return res.json({ created: 0 });
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, ords.map((o) => o.id)));
  const productIds = [...new Set(items.map((i) => i.productId))];
  const prods = productIds.length
    ? await db.select().from(products).where(inArray(products.id, productIds))
    : [];
  const productById = new Map(prods.map((p) => [p.id, p]));
  const existing = await db.select().from(asPricePayouts).where(and(eq(asPricePayouts.tenantId, tid), eq(asPricePayouts.ruleId, rule.id)));
  const taken = new Set(existing.filter((p) => p.status !== 'cancelled').map((p) => p.orderItemId));
  const memberIds = [...new Set(ords.map((o) => o.memberId).filter((x): x is string => !!x))];
  const mems = memberIds.length
    ? await db.select().from(members).where(inArray(members.id, memberIds))
    : [];
  const memberById = new Map(mems.map((m) => [m.id, m]));
  const orderById = new Map(ords.map((o) => [o.id, o]));
  let created = 0;
  for (const item of items) {
    if (taken.has(item.id)) continue;
    const product = productById.get(item.productId);
    if (!product) continue;
    if (rule.category && product.category !== rule.category) continue;
    const buyPrice = yuan(item.price);
    const currentPrice = yuan(product.retailPrice);
    if (currentPrice >= buyPrice) continue;
    const order = orderById.get(item.orderId);
    if (!order) continue;
    const member = order.memberId ? memberById.get(order.memberId) : undefined;
    const [row] = await db.insert(asPricePayouts).values({
      tenantId: tid, ruleId: rule.id, ruleName: rule.name,
      storeId: order.storeId, salesOrderId: order.id, salesOrderNo: order.orderNo,
      orderItemId: item.id,
      customerName: member?.name ?? '', customerPhone: member?.phone ?? '',
      productId: item.productId, productName: product.name,
      buyPrice: String(buyPrice), currentPrice: String(currentPrice),
      payout: String(round2((buyPrice - currentPrice) * item.qty)),
    }).returning();
    if (row) created += 1;
  }
  return res.json({ created });
}));

aftersalesRouter.get('/list-price-payouts', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const conds: any[] = [eq(asPricePayouts.tenantId, tid)];
  if (s(req.query.status)) conds.push(eq(asPricePayouts.status, s(req.query.status)));
  if (qStoreId(req.query.storeId)) conds.push(eq(asPricePayouts.storeId, qStoreId(req.query.storeId)));
  const rows = await db.select().from(asPricePayouts).where(and(...conds)).orderBy(desc(asPricePayouts.createdAt)).limit(qInt(req.query.limit, 200));
  const names = await storeNames(tid);
  return res.json({
    payouts: rows.map((r) => ({
      id: r.id, rule_id: r.ruleId, rule_name: r.ruleName,
      store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
      sales_order_id: r.salesOrderId, sales_order_no: r.salesOrderNo, order_item_id: r.orderItemId,
      customer_name: r.customerName, customer_phone: r.customerPhone,
      product_id: r.productId, product_name: r.productName,
      buy_price_cents: yuan(r.buyPrice), current_price_cents: yuan(r.currentPrice),
      payout_cents: yuan(r.payout), account_id: r.accountId,
      status: r.status, created_at: iso(r.createdAt),
    })),
  });
}));

aftersalesRouter.post('/pay-price-payout', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const b = req.body || {};
  const rows = await db.select().from(asPricePayouts).where(and(eq(asPricePayouts.id, s(b.id)), eq(asPricePayouts.tenantId, tid))).limit(1);
  const p = rows[0];
  if (!p) return err(res, 400, '补差记录不存在');
  if (p.status !== 'pending') return err(res, 400, '这条补差记录已处理，不能重复发放');
  const amount = yuan(p.payout);
  await db.transaction(async (tx) => {
    await tx.update(asPricePayouts).set({ status: 'paid', accountId: b.accountId ? s(b.accountId) : null }).where(eq(asPricePayouts.id, p.id));
    if (amount > 0) {
      await postFlow(tx, {
        tenantId: tid, storeId: p.storeId, accountId: b.accountId ? s(b.accountId) : null,
        direction: 'out', amount, category: '价格保护支出',
        sourceType: 'price_payout', sourceId: p.id,
        remark: `价格保护补差 · ${p.salesOrderNo} · ${p.productName}`,
      });
    }
  });
  return res.json({ ok: true });
}));

aftersalesRouter.post('/cancel-price-payout', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const rows = await db.select().from(asPricePayouts).where(and(eq(asPricePayouts.id, s(req.body?.id)), eq(asPricePayouts.tenantId, tid))).limit(1);
  const p = rows[0];
  if (!p) return err(res, 400, '补差记录不存在');
  if (p.status !== 'pending') return err(res, 400, '只有待发放的补差记录可以取消');
  await db.update(asPricePayouts).set({ status: 'cancelled' }).where(eq(asPricePayouts.id, p.id));
  return res.json({ ok: true });
}));

/* ---------------- 统计 / 平台汇总 ---------------- */

aftersalesRouter.get('/get-after-sales-stats', wrap(async (req, res) => {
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
  const ords = await db.select().from(asOrders).where(eq(asOrders.tenantId, tid));
  const scoped = ords.filter((o) => storeOk(o.storeId) && inRange(o.createdAt));
  const done = scoped.filter((o) => o.status === 'done');
  const doneRepair = done.filter((o) => o.kind === 'repair');
  const doneReturnEx = done.filter((o) => o.kind === 'return' || o.kind === 'exchange');
  const pending = scoped.filter((o) => ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup'].includes(o.status));
  const factoryRows = await db.select().from(asFactoryOrders).where(eq(asFactoryOrders.tenantId, tid));
  const factoryOpen = factoryRows.filter((f) => storeOk(f.storeId) && f.status !== 'returned');
  const sales = await db.select().from(asOldPartSales).where(eq(asOldPartSales.tenantId, tid));
  const salesScoped = sales.filter((x) => (!x.storeId || storeOk(x.storeId)) && inRange(x.createdAt));
  const payouts = await db.select().from(asPricePayouts).where(eq(asPricePayouts.tenantId, tid));
  const payoutsPaid = payouts.filter((p) => p.status === 'paid' && storeOk(p.storeId) && inRange(p.createdAt));
  const names = await storeNames(tid);
  const storeIds = [...new Set(scoped.map((o) => o.storeId))];
  return res.json({
    total_count: scoped.length,
    repair_count: scoped.filter((o) => o.kind === 'repair').length,
    repair_income_cents: sum(doneRepair, (o) => yuan(o.fee)),
    parts_cost_cents: sum(done, (o) => yuan(o.partsCost)),
    return_exchange_count: scoped.filter((o) => o.kind === 'return' || o.kind === 'exchange').length,
    refund_cents: sum(doneReturnEx, (o) => yuan(o.refund)),
    pending_count: pending.length,
    done_count: done.length,
    buyout_count: scoped.filter((o) => o.buyout).length,
    buyout_cents: sum(done.filter((o) => o.buyout), (o) => yuan(o.buyoutAmount)),
    factory_open_count: factoryOpen.length,
    old_part_sale_cents: sum(salesScoped, (x) => yuan(x.price)),
    price_payout_cents: sum(payoutsPaid, (p) => yuan(p.payout)),
    stores: storeIds.map((sid) => {
      const so = scoped.filter((o) => o.storeId === sid);
      const sd = so.filter((o) => o.status === 'done');
      return {
        store_id: sid, store_name: names.get(sid) ?? '',
        total_count: so.length,
        repair_income_cents: sum(sd.filter((o) => o.kind === 'repair'), (o) => yuan(o.fee)),
        return_exchange_count: so.filter((o) => o.kind === 'return' || o.kind === 'exchange').length,
        refund_cents: sum(sd.filter((o) => o.kind === 'return' || o.kind === 'exchange'), (o) => yuan(o.refund)),
        pending_count: so.filter((o) => ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup'].includes(o.status)).length,
        done_count: sd.length,
      };
    }),
  });
}));

aftersalesRouter.get('/platform-after-sales-stats', requireSuper, wrap(async (_req, res) => {
  const tenantRows = await db.select().from(tenants).orderBy(tenants.createdAt);
  const out: any[] = [];
  for (const t of tenantRows) {
    const ords = await db.select().from(asOrders).where(eq(asOrders.tenantId, t.id));
    const doneRepair = ords.filter((o) => o.status === 'done' && o.kind === 'repair');
    const pending = ords.filter((o) => ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup'].includes(o.status));
    out.push({
      id: t.id, name: t.name,
      total_count: ords.length,
      total_income_cents: round2(doneRepair.reduce((a, o) => a + yuan(o.fee), 0)),
      return_exchange_count: ords.filter((o) => o.kind === 'return' || o.kind === 'exchange').length,
      total_pending: pending.length,
    });
  }
  return res.json({
    total_count: out.reduce((a, x) => a + x.total_count, 0),
    total_income_cents: round2(out.reduce((a, x) => a + x.total_income_cents, 0)),
    total_pending: out.reduce((a, x) => a + x.total_pending, 0),
    tenants: out,
  });
}));

/* ---------------- 退货机转库存（第二十七批） ----------------
 * 销售退货回库的串码带 biz_status='aftersales' 隔离（routes.ts 部分退货置位）：
 * 数量已在库，但不可配串、不可销售；经此处确认「转库存」后清业务态恢复可售。
 * 判别口径：候选 = status='in_stock' 且 biz_status='aftersales'，且最近一条业务态事件
 * 来源为 order_return（排除普通售后接件占用的同名业务态，避免维修机混入）。 */

aftersalesRouter.get('/list-returned-serials', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const storeFilter = qStoreId(req.query.storeId);
  const rows = await db
    .select()
    .from(serials)
    .where(and(eq(serials.tenantId, tid), eq(serials.status, 'in_stock'), eq(serials.bizStatus, 'aftersales')))
    .orderBy(desc(serials.createdAt));
  const candidates = rows.filter((r) => !storeFilter || r.storeId === storeFilter);
  if (!candidates.length) return res.json({ serials: [] });
  const events = await db
    .select()
    .from(serialStatusEvents)
    .where(and(eq(serialStatusEvents.tenantId, tid), inArray(serialStatusEvents.serialId, candidates.map((r) => r.id))))
    .orderBy(desc(serialStatusEvents.createdAt));
  const latestBySerial = new Map<string, (typeof events)[number]>();
  for (const ev of events) {
    if (ev.serialId && !latestBySerial.has(ev.serialId)) latestBySerial.set(ev.serialId, ev);
  }
  const returned = candidates.filter((r) => latestBySerial.get(r.id)?.sourceType === 'order_return');
  const retIds = [...new Set(returned.map((r) => latestBySerial.get(r.id)?.sourceId).filter(Boolean))] as string[];
  const retRows = retIds.length ? await db.select().from(orderReturns).where(inArray(orderReturns.id, retIds)) : [];
  const retNoById = new Map(retRows.map((r) => [r.id, r.returnNo]));
  const pNames = await productNames(tid);
  const sNames = await storeNames(tid);
  return res.json({
    serials: returned.map((r) => {
      const ev = latestBySerial.get(r.id);
      return {
        id: r.id,
        serial: r.serial,
        product_id: r.productId,
        product_name: pNames.get(r.productId) ?? '',
        store_id: r.storeId,
        store_name: sNames.get(r.storeId) ?? '',
        return_id: ev?.sourceId ?? null,
        return_no: ev?.sourceId ? (retNoById.get(ev.sourceId) ?? '') : '',
        returned_at: ev ? iso(ev.createdAt) : '',
      };
    }),
  });
}));

aftersalesRouter.post('/release-returned-serials', wrap(async (req, res) => {
  const tid = tenant(req, res);
  if (!tid) return;
  const list = [...new Set(((req.body || {}).serials as unknown[] | undefined ?? []).map((x) => normalizeSerial(x)).filter(Boolean))];
  if (!list.length) return err(res, 400, '请选择要转库存的退货机串码');
  const result = await db.transaction(async (tx) => {
    let released = 0;
    for (const s of list) {
      const rows = await tx
        .select()
        .from(serials)
        .where(and(eq(serials.tenantId, tid), eq(serials.serial, s)))
        .limit(1);
      if (!rows.length) fail(`串码 ${s} 不存在`, 400);
      const rec = rows[0];
      if (rec.status !== 'in_stock' || (rec.bizStatus ?? '') !== 'aftersales') {
        fail(`串码 ${s} 不是待转库存的退货机（当前状态不符），请刷新列表后重试`, 400);
      }
      await setSerialBizStatus(tx, tid, s, '', { sourceType: 'return_to_stock', remark: '退货机确认转库存，恢复可售' });
      // 只清业务态恢复可售，数量在退货时已回库——流水 qtyChange 0，不重复加库存
      await tx.insert(stockMovements).values({
        tenantId: tid, storeId: rec.storeId, productId: rec.productId,
        type: 'return_to_stock', qtyChange: 0, serial: s, refId: null,
        remark: '退货机转库存确认',
      });
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: (req.user as any)?.accountId ?? null,
        action: 'return_to_stock',
        targetType: 'serial',
        targetId: rec.id,
        summary: `退货机转库存确认：串码 ${s} 清除售后隔离态，恢复可售`,
      });
      released++;
    }
    return released;
  });
  return res.json({ ok: true, released: result });
}));
