/**
 * reports.ts — 报表模块（v26 同步，artifact §5 + 平台汇总 getPlatformReportStats）。
 * 挂载由统筹做（routes.ts），本文件只导出 reportsRouter。全部只读汇总，不写中间表。
 *
 * 金额约定：接口出入参一律用“元”（number，2 位小数）。为与规格书字段名保持一致，
 * 响应里仍沿用 artifact 的 *_cents 字段名（如 sales_cents、assess_gross_cents），
 * 但其值是“元”不是分（部署 numeric(12,2) 存元；artifact 的分在边界 ÷100 换算）。
 * 比率类字段（毛利比/转化率等）是 0–1 的小数，与 artifact 一致。
 * id 一律为 uuid 字符串（部署主键是 uuid，不是 artifact 的自增整数）。
 *
 * 考核毛利口径（DATA-PLAN / artifact 源码 getSalesReport，附录 D“优惠券抵扣另加”是错的，不用）：
 *   毛利 = 销售额 − 成本；销售额 = 已付款订单 total（实收）；
 *   成本（第五批起）= 订单行成本快照 order_items.cost_total（结账时结转：串码行逐台取
 *   入库批次成本；非串码行第十七批起取门店移动加权平均成本 store_avg_costs——采购入库按
 *   (旧均价×旧库存+入库单价×数量)÷入库后库存滚动更新，调拨入库按调出店均价加权、销售退货
 *   回库按退回行成本加权，出库不改均价）；实际成本口径（第十八批）= 采购成本 − 供应商价保
 *   − 成本调整：价保/成本调整单办理后调减在库成本（串码逐台留 cost_adjustments 痕迹、非串码
 *   调门店均价），结账快照按调减后成本结转，历史订单已快照成本不回溯；无快照的历史订单行回退为 数量 × 商品当前成本价（口径过渡，
 *   历史月份毛利仍会随成本价变动，待快照覆盖后自然消除）；
 *   部分退货（第五批）按订单归属期冲减：销售额减退货单 refund_total、成本减退回行
 *   成本快照、行数量/行金额按退回量净额计算（与财务 getFinReport 同口径）；
 *   考核毛利 = 毛利 − 赠品成本 − 订单优惠承担；
 *   订单优惠承担 = 整单优惠 discount（已含优惠券抵扣）＋ 积分抵现（pointsUsed，100 积分 = 1 元）；
 *   考核成本 = 成本 ＋ 赠品成本 ＋ 订单优惠承担；
 *   赠品成本 = 成交价 0 元行数量 × 成本（有快照读快照）。
 *   按商品行分组（品牌/品类/价位段）时优惠承担按行金额占比分摊（整单行金额为 0 时不分摊）。
 *   考核成本口径（第八批）：另行并列 eval 口径 = 收入 − 考核成本结转（order_items.assess_cost_total
 *   快照，商品考核成本价，空回退实际成本）− 赠品考核成本 − 优惠承担，原 assess 口径不动。
 * 分销口径单独定义：毛利 =（销售额 − 退货冲减）− 净销量成本；
 *   考核毛利 = 毛利 − 已给价保 − 已给返利；考核成本 = 成本 + 价保 + 返利（见 getDistReport）。
 *
 * 对比时间：getSalesReport 默认附带上一周期对比（与本期等长紧邻上一段），
 * 返回 comparison { from_ms, to_ms, summary, change_rate }，change_rate 为销售额变化率
 * （对比期销售额为 0 时为 null）。客户端也可自行二次查询对比区间，服务端已内置。
 *
 * 待其他模块表到位后才有真实数据的部分（均如实返回空/零 + note，不编造）：
 *   getSalesExtras.member_cards（需财务 fin_flows「会员充值」流水）、
 *   getInventoryReport.recycle_*（需回收模块 recycle_stock 等表）、
 *   getValueAddedReport 的连带回收数（需回收 trade_ins）、
 *   getRepairDetailReport / getInspectionReport（需售后 as_orders）、
 *   getDistReport（需分销 dist_orders 等表）、
 *   getPlatformReportStats.recycled_count（需回收模块）。
 * 另：部署 orders 表没有 coupon_cents / deposit_cents / 抢购记录表，
 *   任务式报表里 activityType=coupon/flash、orderSource=booking 目前匹配不到订单，
 *   待营销/国补模块补列后按同一口径接入（见 ENDPOINTS-reports.md）。
 */
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { requireAuth } from '../auth';
import { db } from '../db';
import {
  asOrders,
  carrierOrders,
  members,
  orderItems,
  orderReturnItems,
  orderReturns,
  orders,
  products,
  purchaseItems,
  purchases,
  recycleResales,
  recycleReturns,
  recycleStock,
  recycleTransfers,
  reportConfigs,
  reportGroups,
  reportStatItems,
  staff,
  stock,
  stockMovements,
  stores,
  tenants,
  tradeIns,
} from '../db/schema';
import { fail, num, parseRange, round2, tenant, wrap } from './common';

export const reportsRouter = express.Router();
reportsRouter.use(requireAuth);

const yuan = (v: unknown): number => round2(num(v));
const iso = (d: Date | null | undefined): string => (d ? d.toISOString() : '');
const s = (v: unknown, max = 255): string => String(v ?? '').trim().slice(0, max);
const qid = (v: unknown): string | null => {
  const t = String(v ?? '').trim();
  return t === '' || t === 'null' || t === 'undefined' || t === 'all' ? null : t;
};
const clampLimit = (v: unknown, def: number, max: number): number => {
  const n = Math.floor(num(v));
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
};
const ratio4 = (a: number, b: number): number => (b !== 0 ? Math.round((a / b) * 10000) / 10000 : 0);

/** 本地日期 key（按查看者时区偏移分钟数，东八区 = 480）。 */
function repDayKey(ms: number, tzOff: number): string {
  const d = new Date(ms + tzOff * 60000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
/** 某天所在周的周一日期，作为周桶 key。 */
function repWeekKey(dayKey: string): string {
  const [y = 1970, m = 1, dd = 1] = dayKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, dd));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** 订单店员展示名：姓名（工号）；未记店员（含 2026-12-05 前的历史订单）归入「未记店员（门店团队）」。 */
function orderStaffLabel(o: { staffName: string | null; staffCode: string | null }): string {
  if (!o.staffName) return '未记店员（门店团队）';
  return o.staffCode ? `${o.staffName}（工号 ${o.staffCode}）` : o.staffName;
}
function staffKey(o: { staffName: string | null; staffCode: string | null }): string {
  if (o.staffCode) return `code-${o.staffCode}`;
  if (o.staffName) return `name-${o.staffName}`;
  return 'none';
}

/* ---------------- 销售汇总统一数据源 ---------------- */
type OrderRow = typeof orders.$inferSelect;
type OrderItemRow = typeof orderItems.$inferSelect;
type ProductRow = typeof products.$inferSelect;

type RetAgg = { qty: number; lineAmount: number; cost: number; assessCost: number };
type SalesBundle = {
  orders: OrderRow[];
  itemsByOrder: Map<string, OrderItemRow[]>;
  productById: Map<string, ProductRow>;
  storeById: Map<string, typeof stores.$inferSelect>;
  memberName: Map<string, string>;
  /** 部分退货冲减（第五批）：按订单汇总的退款额、按订单行汇总的退回量/行金额/成本。 */
  refundByOrder: Map<string, number>;
  retByItem: Map<string, RetAgg>;
};

async function loadSales(
  tid: string,
  storeId: string | null,
  fromMs: number,
  toMs: number,
): Promise<SalesBundle> {
  const conds: any[] = [
    eq(orders.tenantId, tid),
    eq(orders.status, 'paid'),
    gte(orders.createdAt, new Date(fromMs)),
    lte(orders.createdAt, new Date(toMs)),
  ];
  if (storeId) conds.push(eq(orders.storeId, storeId));
  const os = await db
    .select()
    .from(orders)
    .where(and(...conds))
    .orderBy(desc(orders.createdAt))
    .limit(20000);
  const items: OrderItemRow[] = os.length
    ? await db.select().from(orderItems).where(inArray(orderItems.orderId, os.map((o) => o.id)))
    : [];
  const itemsByOrder = new Map<string, OrderItemRow[]>();
  for (const i of items) {
    const arr = itemsByOrder.get(i.orderId) ?? [];
    arr.push(i);
    itemsByOrder.set(i.orderId, arr);
  }
  const prods = await db.select().from(products).where(eq(products.tenantId, tid));
  const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  const memberRows = await db.select().from(members).where(eq(members.tenantId, tid));
  // 部分退货（第五批）：按订单归属期冲减本期销售与成本
  const refundByOrder = new Map<string, number>();
  const retByItem = new Map<string, RetAgg>();
  if (os.length) {
    const rets = await db.select().from(orderReturns).where(inArray(orderReturns.orderId, os.map((o) => o.id)));
    for (const r of rets) refundByOrder.set(r.orderId, round2((refundByOrder.get(r.orderId) ?? 0) + num(r.refundTotal)));
    if (rets.length) {
      const rItems = await db.select().from(orderReturnItems).where(inArray(orderReturnItems.returnId, rets.map((r) => r.id)));
      for (const ri of rItems) {
        const e = retByItem.get(ri.orderItemId) ?? { qty: 0, lineAmount: 0, cost: 0, assessCost: 0 };
        e.qty += ri.qty;
        e.lineAmount = round2(e.lineAmount + num(ri.lineAmount));
        e.cost = round2(e.cost + num(ri.costTotal));
        e.assessCost = round2(e.assessCost + num(ri.assessCostTotal));
        retByItem.set(ri.orderItemId, e);
      }
    }
  }
  return {
    orders: os,
    itemsByOrder,
    productById: new Map(prods.map((p) => [p.id, p])),
    storeById: new Map(storeRows.map((st) => [st.id, st])),
    memberName: new Map(memberRows.map((m) => [m.id, m.name])),
    refundByOrder,
    retByItem,
  };
}

/** 订单行实际成本（净额）：优先读成本快照 cost_total，无快照回退 数量×当前成本价；再扣退回行成本快照。 */
function lineCostOf(b: SalesBundle, i: OrderItemRow): number {
  const base = i.costTotal != null ? num(i.costTotal) : i.qty * num(b.productById.get(i.productId)?.costPrice);
  return round2(base - (b.retByItem.get(i.id)?.cost ?? 0));
}
/** 订单行考核成本（净额，第八批）：读 assess_cost_total 快照（空回退实际成本口径），扣退回行考核成本。 */
function lineAssessCostOf(b: SalesBundle, i: OrderItemRow): number {
  const base =
    i.assessCostTotal != null
      ? num(i.assessCostTotal)
      : i.costTotal != null
        ? num(i.costTotal)
        : i.qty * num(b.productById.get(i.productId)?.costPrice);
  return round2(base - (b.retByItem.get(i.id)?.assessCost ?? 0));
}
/** 订单行净数量 / 净行金额（扣部分退货）。 */
function lineQtyEff(b: SalesBundle, i: OrderItemRow): number {
  return i.qty - (b.retByItem.get(i.id)?.qty ?? 0);
}
function lineSalesEff(b: SalesBundle, i: OrderItemRow): number {
  return round2(num(i.price) * i.qty - (b.retByItem.get(i.id)?.lineAmount ?? 0));
}
/** 订单净销售额 = 实收 − 部分退货退款。 */
function effOrderTotal(b: SalesBundle, o: OrderRow): number {
  return round2(num(o.total) - (b.refundByOrder.get(o.id) ?? 0));
}
/** 单张销售单的成本（行成本快照净额），与财务利润表同一口径。 */
function orderCost(b: SalesBundle, orderId: string): number {
  return round2((b.itemsByOrder.get(orderId) ?? []).reduce((sum, i) => sum + lineCostOf(b, i), 0));
}
/** 单张销售单的考核成本结转（第八批口径）。 */
function orderAssessCost(b: SalesBundle, orderId: string): number {
  return round2((b.itemsByOrder.get(orderId) ?? []).reduce((sum, i) => sum + lineAssessCostOf(b, i), 0));
}
function orderQty(b: SalesBundle, orderId: string): number {
  return (b.itemsByOrder.get(orderId) ?? []).reduce((sum, i) => sum + lineQtyEff(b, i), 0);
}
/** 赠品成本 = 成交价 0 元行成本（有快照读快照）。 */
function orderGiftCost(b: SalesBundle, orderId: string): number {
  return round2(
    (b.itemsByOrder.get(orderId) ?? []).reduce((sum, i) => sum + (num(i.price) === 0 ? lineCostOf(b, i) : 0), 0),
  );
}
/** 赠品考核成本（第八批口径）。 */
function orderGiftAssessCost(b: SalesBundle, orderId: string): number {
  return round2(
    (b.itemsByOrder.get(orderId) ?? []).reduce((sum, i) => sum + (num(i.price) === 0 ? lineAssessCostOf(b, i) : 0), 0),
  );
}
/** 订单优惠承担 = 整单优惠 discount（已含优惠券抵扣）＋ 积分抵现（按本单比例快照 points_rate_off，空回退 100 积分 = 1 元）。 */
function orderBurden(o: OrderRow): number {
  return round2(num(o.discount) + num(o.pointsUsed) / (o.pointsRateOff ?? 100));
}

type BucketAcc = { sales: number; orders: Set<string>; qty: number; gross: number; cost: number; gift: number; burden: number; evalCost: number; evalGift: number };
const newBucket = (): BucketAcc => ({ sales: 0, orders: new Set<string>(), qty: 0, gross: 0, cost: 0, gift: 0, burden: 0, evalCost: 0, evalGift: 0 });
function bucketOut(key: string, label: string, acc: BucketAcc) {
  const n = acc.orders.size;
  return {
    key,
    label,
    sales_cents: round2(acc.sales),
    order_count: n,
    qty: acc.qty,
    gross_cents: round2(acc.gross),
    avg_order_cents: n > 0 ? round2(acc.sales / n) : 0,
    cost_cents: round2(acc.cost),
    gift_cost_cents: round2(acc.gift),
    burden_cents: round2(acc.burden),
    assess_cost_cents: round2(acc.cost + acc.gift + acc.burden),
    assess_gross_cents: round2(acc.gross - acc.gift - acc.burden),
    // 考核成本口径（第八批并列）：考核毛利 = 销售额 − 考核成本结转 − 赠品考核成本 − 优惠承担
    eval_cost_cents: round2(acc.evalCost + acc.evalGift + acc.burden),
    eval_gross_cents: round2(acc.sales - acc.evalCost - acc.evalGift - acc.burden),
  };
}
/** 按订单整单口径分桶（销售额 = 订单实收净额，毛利 = 实收 − 成本快照净额）。 */
function bucketOrders(b: SalesBundle, keyOf: (o: OrderRow) => { key: string; label: string }) {
  const map = new Map<string, { label: string; acc: BucketAcc }>();
  for (const o of b.orders) {
    const { key, label } = keyOf(o);
    const e = map.get(key) ?? { label, acc: newBucket() };
    const cost = orderCost(b, o.id);
    const sales = effOrderTotal(b, o);
    e.acc.sales = round2(e.acc.sales + sales);
    e.acc.orders.add(o.id);
    e.acc.qty += orderQty(b, o.id);
    e.acc.gross = round2(e.acc.gross + sales - cost);
    e.acc.cost = round2(e.acc.cost + cost);
    e.acc.gift = round2(e.acc.gift + orderGiftCost(b, o.id));
    e.acc.burden = round2(e.acc.burden + orderBurden(o));
    e.acc.evalCost = round2(e.acc.evalCost + orderAssessCost(b, o.id));
    e.acc.evalGift = round2(e.acc.evalGift + orderGiftAssessCost(b, o.id));
    map.set(key, e);
  }
  return map;
}
/** 按商品行分组并带考核口径：订单优惠承担按该组行金额占整单行金额的比例分摊；行口径均为退货净额。 */
function groupItemsX(b: SalesBundle, nameOf: (p: ProductRow | undefined, i: OrderItemRow) => string) {
  const map = new Map<string, { qty: number; sales: number; gross: number; orders: Set<string>; cost: number; gift: number; burden: number; evalCost: number; evalGift: number }>();
  for (const o of b.orders) {
    const items = b.itemsByOrder.get(o.id) ?? [];
    const lineTotal = round2(items.reduce((sum, i) => sum + num(i.price) * i.qty, 0));
    const burden = orderBurden(o);
    for (const i of items) {
      const p = b.productById.get(i.productId);
      const name = nameOf(p, i);
      const e = map.get(name) ?? { qty: 0, sales: 0, gross: 0, orders: new Set<string>(), cost: 0, gift: 0, burden: 0, evalCost: 0, evalGift: 0 };
      const lineSales = lineSalesEff(b, i);
      const lineCost = lineCostOf(b, i);
      const lineEvalCost = lineAssessCostOf(b, i);
      const burdenShare = lineTotal > 0 && burden > 0 ? (burden * num(i.price) * i.qty) / lineTotal : 0;
      e.qty += lineQtyEff(b, i);
      e.sales = round2(e.sales + lineSales);
      e.cost = round2(e.cost + lineCost);
      e.gross = round2(e.gross + lineSales - lineCost);
      e.evalCost = round2(e.evalCost + lineEvalCost);
      if (num(i.price) === 0) {
        e.gift = round2(e.gift + lineCost);
        e.evalGift = round2(e.evalGift + lineEvalCost);
      }
      if (burdenShare > 0) e.burden = round2(e.burden + burdenShare);
      e.orders.add(o.id);
      map.set(name, e);
    }
  }
  return [...map.entries()]
    .map(([name, e]) => ({
      name,
      qty: e.qty,
      sales_cents: round2(e.sales),
      gross_cents: round2(e.gross),
      order_count: e.orders.size,
      cost_cents: round2(e.cost),
      gift_cost_cents: round2(e.gift),
      burden_cents: round2(e.burden),
      assess_cost_cents: round2(e.cost + e.gift + e.burden),
      assess_gross_cents: round2(e.gross - e.gift - e.burden),
      eval_cost_cents: round2(e.evalCost + e.evalGift + e.burden),
      eval_gross_cents: round2(e.sales - e.evalCost - e.evalGift - e.burden),
    }))
    .sort((a, c) => c.sales_cents - a.sales_cents);
}

/** GET 报表时间范围：fromMs/toMs（毫秒戳）；缺省为本月 1 日 0 点至今。 */
function reportRange(req: Request): { storeId: string | null; fromMs: number; toMs: number; tz: number } {
  const { from, to } = parseRange(req);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return {
    storeId: qid(req.query.storeId),
    fromMs: from ? from.getTime() : monthStart,
    toMs: to ? to.getTime() : now.getTime(),
    tz: num(req.query.tzOffsetMinutes) || 480,
  };
}
function summaryOf(b: SalesBundle) {
  let costTotal = 0;
  let qtyTotal = 0;
  let discountTotal = 0;
  let memberSales = 0;
  let giftTotal = 0;
  let burdenTotal = 0;
  let evalCostTotal = 0;
  let evalGiftTotal = 0;
  for (const o of b.orders) {
    costTotal = round2(costTotal + orderCost(b, o.id));
    qtyTotal += orderQty(b, o.id);
    discountTotal = round2(discountTotal + num(o.discount));
    giftTotal = round2(giftTotal + orderGiftCost(b, o.id));
    burdenTotal = round2(burdenTotal + orderBurden(o));
    evalCostTotal = round2(evalCostTotal + orderAssessCost(b, o.id));
    evalGiftTotal = round2(evalGiftTotal + orderGiftAssessCost(b, o.id));
    if (o.memberId != null) memberSales = round2(memberSales + effOrderTotal(b, o));
  }
  const salesTotal = round2(b.orders.reduce((sum, o) => sum + effOrderTotal(b, o), 0));
  return {
    sales_cents: salesTotal,
    order_count: b.orders.length,
    qty: qtyTotal,
    cost_cents: costTotal,
    gross_cents: round2(salesTotal - costTotal),
    avg_order_cents: b.orders.length > 0 ? round2(salesTotal / b.orders.length) : 0,
    discount_cents: discountTotal,
    member_sales_cents: memberSales,
    gift_cost_cents: giftTotal,
    burden_cents: burdenTotal,
    assess_cost_cents: round2(costTotal + giftTotal + burdenTotal),
    assess_gross_cents: round2(salesTotal - costTotal - giftTotal - burdenTotal),
    eval_cost_cents: round2(evalCostTotal + evalGiftTotal + burdenTotal),
    eval_gross_cents: round2(salesTotal - evalCostTotal - evalGiftTotal - burdenTotal),
    refund_cents: round2([...b.refundByOrder.values()].reduce((a, v) => a + v, 0)),
  };
}

/* ---------------- 销售报表 ---------------- */
reportsRouter.get(
  '/get-sales-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs, tz } = reportRange(req);
    const b = await loadSales(tid, storeId, fromMs, toMs);
    const summary = summaryOf(b);
    // 趋势：按本地日期逐日补齐（无销售的日子为 0）
    const dayMap = bucketOrders(b, (o) => {
      const k = repDayKey(new Date(o.createdAt).getTime(), tz);
      return { key: k, label: k };
    });
    const trend: ReturnType<typeof bucketOut>[] = [];
    const firstDay = repDayKey(fromMs, tz);
    const lastDay = repDayKey(Math.max(fromMs, toMs - 1), tz);
    const emptyBucket = (k: string) => ({
      key: k, label: k, sales_cents: 0, order_count: 0, qty: 0, gross_cents: 0, avg_order_cents: 0,
      cost_cents: 0, gift_cost_cents: 0, burden_cents: 0, assess_cost_cents: 0, assess_gross_cents: 0,
      eval_cost_cents: 0, eval_gross_cents: 0,
    });
    if (toMs - fromMs > 400 * 86400000) {
      trend.push(
        ...[...dayMap.entries()].sort((a, c) => (a[0] < c[0] ? -1 : 1)).map(([k, e]) => bucketOut(k, e.label, e.acc)),
      );
    } else {
      const [fy = 1970, fm = 1, fd = 1] = firstDay.split('-').map(Number);
      const cursor = new Date(Date.UTC(fy, fm - 1, fd));
      let guard = 0;
      for (;;) {
        const k = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}`;
        const e = dayMap.get(k);
        trend.push(e ? bucketOut(k, k, e.acc) : emptyBucket(k));
        if (k >= lastDay || guard++ > 400) break;
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
    }
    const weekMap = bucketOrders(b, (o) => {
      const wk = repWeekKey(repDayKey(new Date(o.createdAt).getTime(), tz));
      return { key: wk, label: `${wk} 当周` };
    });
    const monthMap = bucketOrders(b, (o) => {
      const k = repDayKey(new Date(o.createdAt).getTime(), tz).slice(0, 7);
      return { key: k, label: k };
    });
    const byStoreMap = bucketOrders(b, (o) => ({
      key: o.storeId,
      label: b.storeById.get(o.storeId)?.name ?? '门店',
    }));
    // 按店员汇总：用订单上的店员姓名/工号快照；未记店员的订单（含 2026-12-05 前的历史订单）归入「未记店员（门店团队）」
    const byStaffMap = bucketOrders(b, (o) => ({ key: staffKey(o), label: orderStaffLabel(o) }));
    // 热销商品：按商品汇总明细行
    const hotMap = new Map<string, { name: string; spec: string; brand: string; qty: number; sales: number; gross: number }>();
    for (const o of b.orders) {
      for (const i of b.itemsByOrder.get(o.id) ?? []) {
        const p = b.productById.get(i.productId);
        const e = hotMap.get(i.productId) ?? { name: p?.name ?? '商品', spec: p?.spec ?? '', brand: p?.brand ?? '', qty: 0, sales: 0, gross: 0 };
        e.qty += lineQtyEff(b, i);
        e.sales = round2(e.sales + lineSalesEff(b, i));
        e.gross = round2(e.gross + lineSalesEff(b, i) - lineCostOf(b, i));
        hotMap.set(i.productId, e);
      }
    }
    // 价位段：按商品行成交单价分档（元）
    const BANDS: { label: string; min: number; max: number }[] = [
      { label: '1000 元以下', min: 0, max: 1000 },
      { label: '1000–1999 元', min: 1000, max: 2000 },
      { label: '2000–2999 元', min: 2000, max: 3000 },
      { label: '3000–4999 元', min: 3000, max: 5000 },
      { label: '5000–7999 元', min: 5000, max: 8000 },
      { label: '8000 元以上', min: 8000, max: Number.MAX_SAFE_INTEGER },
    ];
    const bandAcc = BANDS.map(() => ({ qty: 0, sales: 0, orders: new Set<string>(), cost: 0, gift: 0, burden: 0 }));
    for (const o of b.orders) {
      const items = b.itemsByOrder.get(o.id) ?? [];
      const lineTotal = round2(items.reduce((sum, i) => sum + num(i.price) * i.qty, 0));
      const burden = orderBurden(o);
      for (const i of items) {
        const idx = BANDS.findIndex((bd) => num(i.price) >= bd.min && num(i.price) < bd.max);
        const acc = bandAcc[idx];
        if (!acc) continue;
        const lineCost = lineCostOf(b, i);
        acc.qty += lineQtyEff(b, i);
        acc.sales = round2(acc.sales + lineSalesEff(b, i));
        acc.cost = round2(acc.cost + lineCost);
        if (num(i.price) === 0) acc.gift = round2(acc.gift + lineCost);
        if (lineTotal > 0 && burden > 0) acc.burden = round2(acc.burden + (burden * num(i.price) * i.qty) / lineTotal);
        acc.orders.add(o.id);
      }
    }
    const asc = (m: Map<string, { label: string; acc: BucketAcc }>) =>
      [...m.entries()].sort((a, c) => (a[0] < c[0] ? -1 : 1)).map(([k, e]) => bucketOut(k, e.label, e.acc));
    // 对比时间：默认对比上一周期（与本期等长紧邻上一段）
    const span = toMs - fromMs;
    const prevB = span > 0 ? await loadSales(tid, storeId, fromMs - span, fromMs) : null;
    const prevSummary = prevB ? summaryOf(prevB) : null;
    const comparison =
      prevSummary != null
        ? {
            from_ms: fromMs - span,
            to_ms: fromMs,
            summary: prevSummary,
            change_rate: prevSummary.sales_cents > 0 ? ratio4(summary.sales_cents - prevSummary.sales_cents, prevSummary.sales_cents) : null,
          }
        : null;
    return res.json({
      summary,
      trend,
      periods: { day: asc(dayMap), week: asc(weekMap), month: asc(monthMap) },
      by_store: [...byStoreMap.entries()].map(([k, e]) => bucketOut(k, e.label, e.acc)).sort((a, c) => c.sales_cents - a.sales_cents),
      by_staff: [...byStaffMap.entries()].map(([k, e]) => bucketOut(k, e.label, e.acc)).sort((a, c) => c.sales_cents - a.sales_cents),
      by_brand: groupItemsX(b, (p) => (p?.brand?.trim() ? p.brand : '未填品牌')),
      by_category: groupItemsX(b, (p) => (p?.category?.trim() ? p.category : '未分类')),
      hot_products: [...hotMap.entries()]
        .map(([pid, e]) => ({ product_id: pid, name: e.name, spec: e.spec, brand: e.brand, qty: e.qty, sales_cents: round2(e.sales), gross_cents: round2(e.gross) }))
        .sort((a, c) => c.qty - a.qty || c.sales_cents - a.sales_cents)
        .slice(0, 50),
      price_bands: BANDS.map((bd, i) => {
        const acc = bandAcc[i]!;
        const cost = acc.cost;
        const gift = acc.gift;
        const burden = acc.burden;
        const sales = acc.sales;
        return {
          label: bd.label,
          qty: acc.qty,
          sales_cents: round2(sales),
          order_count: acc.orders.size,
          cost_cents: round2(cost),
          gross_cents: round2(sales - cost),
          gift_cost_cents: round2(gift),
          burden_cents: round2(burden),
          assess_cost_cents: round2(cost + gift + burden),
          assess_gross_cents: round2(sales - cost - gift - burden),
        };
      }),
      comparison,
      note: '考核毛利 = 毛利 − 赠品成本 − 订单优惠承担；订单优惠承担 = 整单优惠（已含优惠券抵扣）＋ 积分抵现（100 积分 = 1 元）。未记店员的订单（含 2026-12-05 前的历史订单）归入「未记店员（门店团队）」。',
    });
  }),
);

reportsRouter.get(
  '/get-sales-detail',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const limit = clampLimit(req.query.limit, 200, 500);
    const b = await loadSales(tid, storeId, fromMs, toMs);
    return res.json({
      total_count: b.orders.length,
      orders: b.orders.slice(0, limit).map((o) => {
        const cost = orderCost(b, o.id);
        const gift = orderGiftCost(b, o.id);
        const burden = orderBurden(o);
        // 部署 orders 表无 coupon_cents / deposit_cents / 抢购记录：活动类型目前只区分以旧换新与普通
        const activity = num(o.tradeInCents) > 0 ? '以旧换新' : '普通';
        return {
          id: o.id,
          order_no: o.orderNo,
          store_name: b.storeById.get(o.storeId)?.name ?? '',
          member_name: o.memberId ? b.memberName.get(o.memberId) ?? '' : '',
          total_cents: effOrderTotal(b, o),
          cost_cents: cost,
          gross_cents: round2(effOrderTotal(b, o) - cost),
          discount_cents: yuan(o.discount),
          trade_in_cents: round2(num(o.tradeInCents) / 100),
          pay_method: o.payMethod ?? '',
          gift_cost_cents: gift,
          burden_cents: burden,
          points_used: o.pointsUsed,
          coupon_cents: 0,
          assess_cost_cents: round2(cost + gift + burden),
          assess_gross_cents: round2(effOrderTotal(b, o) - cost - gift - burden),
          biz_type: '零售订单',
          activity_type: activity,
          created_at: iso(o.createdAt),
          items: (b.itemsByOrder.get(o.id) ?? []).map((i) => {
            const p = b.productById.get(i.productId);
            return { name: p?.name ?? '商品', spec: p?.spec ?? '', price_cents: yuan(i.price), qty: i.qty, imei: i.serial ?? '' };
          }),
        };
      }),
      note: '部署 orders 表暂无优惠券抵扣 / 订金 / 抢购标记字段，activity_type 目前只区分「以旧换新 / 普通」，coupon_cents 暂为 0；待营销模块补列后按同一口径接入。trade_in_cents 在部署库里以分为单位存，接口已换算为元。',
    });
  }),
);

reportsRouter.get(
  '/get-sales-extras',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const b = await loadSales(tid, storeId, fromMs, toMs);
    // 赠品 = 已付款订单里成交价为 0 的商品行
    const giftRows: Record<string, unknown>[] = [];
    let giftQty = 0;
    for (const o of b.orders) {
      for (const i of b.itemsByOrder.get(o.id) ?? []) {
        if (num(i.price) !== 0) continue;
        giftQty += i.qty;
        const p = b.productById.get(i.productId);
        giftRows.push({
          order_no: o.orderNo,
          store_name: b.storeById.get(o.storeId)?.name ?? '',
          member_name: o.memberId ? b.memberName.get(o.memberId) ?? '' : '',
          name: p?.name ?? '商品',
          spec: p?.spec ?? '',
          qty: i.qty,
          created_at: iso(o.createdAt),
        });
      }
    }
    // 服务 = 运营商业务单（办卡/套餐/宽带等服务类销售）
    const cConds: any[] = [
      eq(carrierOrders.tenantId, tid),
      eq(carrierOrders.status, 'active'),
      gte(carrierOrders.createdAt, new Date(fromMs)),
      lte(carrierOrders.createdAt, new Date(toMs)),
    ];
    if (storeId) cConds.push(eq(carrierOrders.storeId, storeId));
    const cOrders = await db
      .select()
      .from(carrierOrders)
      .where(and(...cConds))
      .orderBy(desc(carrierOrders.createdAt))
      .limit(20000);
    const grp = (nameOf: (o: typeof carrierOrders.$inferSelect) => string) => {
      const m = new Map<string, { qty: number; sales: number; gross: number; orders: Set<string> }>();
      for (const o of cOrders) {
        const name = nameOf(o) || '未填';
        const e = m.get(name) ?? { qty: 0, sales: 0, gross: 0, orders: new Set<string>() };
        e.qty += 1;
        e.sales = round2(e.sales + num(o.amount));
        e.gross = round2(e.gross + num(o.commission));
        e.orders.add(o.id);
        m.set(name, e);
      }
      return [...m.entries()]
        .map(([name, e]) => ({ name, qty: e.qty, sales_cents: round2(e.sales), gross_cents: round2(e.gross), order_count: e.orders.size }))
        .sort((a, c) => c.sales_cents - a.sales_cents);
    };
    return res.json({
      gifts: { row_count: giftRows.length, qty: giftQty, rows: giftRows.slice(0, 300) },
      member_cards: {
        count: 0,
        total_cents: 0,
        balance_used_cents: 0,
        rows: [],
        note: '会员卡售出数据源为财务流水 fin_flows「会员充值 / 会员余额消费」，财务模块尚未接入部署代码，暂返回 0；待财务模块落地后按同一口径实时汇总。',
      },
      services: {
        count: cOrders.length,
        amount_cents: round2(cOrders.reduce((sum, o) => sum + num(o.amount), 0)),
        commission_cents: round2(cOrders.reduce((sum, o) => sum + num(o.commission), 0)),
        by_operator: grp((o) => o.operatorName),
        by_biztype: grp((o) => o.bizType),
        rows: cOrders.slice(0, 300).map((o) => ({
          id: o.id,
          order_no: o.orderNo,
          store_id: o.storeId,
          store_name: b.storeById.get(o.storeId)?.name ?? '',
          operator_name: o.operatorName,
          biz_type: o.bizType,
          plan_name: o.planName,
          customer_name: o.customerName,
          customer_phone: o.customerPhone,
          worker_no: o.workerNo,
          amount_cents: yuan(o.amount),
          commission_cents: yuan(o.commission),
          commission_paid: o.commissionPaid,
          status: o.status,
          created_at: iso(o.createdAt),
        })),
      },
    });
  }),
);

/* ---------------- 进销存报表 ---------------- */
reportsRouter.get(
  '/get-inventory-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const dayFromMs = num(req.query.dayFromMs) || fromMs;
    const dayToMs = num(req.query.dayToMs) || toMs;
    const storeOk = (sid: string) => storeId == null || sid === storeId;
    const prods = await db.select().from(products).where(eq(products.tenantId, tid));
    const productById = new Map(prods.map((p) => [p.id, p]));
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeName = new Map(storeRows.map((st) => [st.id, st.name]));
    // ----- 库存日报：当前库存 − 日后流水 = 日末库存；再减当日流水 = 日初库存 -----
    const stockRows = await db.select().from(stock).where(eq(stock.tenantId, tid));
    const currentByKey = new Map<string, number>();
    for (const st of stockRows) currentByKey.set(`${st.storeId}:${st.productId}`, st.qty);
    const movements = await db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.tenantId, tid), gte(stockMovements.createdAt, new Date(dayFromMs))))
      .orderBy(desc(stockMovements.createdAt))
      .limit(50000);
    const dayMoves = movements.filter((m) => new Date(m.createdAt).getTime() < dayToMs);
    const afterMoves = movements.filter((m) => new Date(m.createdAt).getTime() >= dayToMs);
    const closeByKey = new Map<string, number>(currentByKey);
    for (const m of afterMoves) {
      const k = `${m.storeId}:${m.productId}`;
      closeByKey.set(k, (closeByKey.get(k) ?? 0) - m.qtyChange);
    }
    const dailyByStore = new Map<string, { open: number; inQ: number; outQ: number; close: number; closeVal: number }>();
    const storeIds = new Set<string>([...stockRows.map((st) => st.storeId), ...dayMoves.map((m) => m.storeId)]);
    for (const sid of storeIds) {
      if (!storeOk(sid)) continue;
      dailyByStore.set(sid, { open: 0, inQ: 0, outQ: 0, close: 0, closeVal: 0 });
    }
    for (const [k, closeQty] of closeByKey) {
      const [sid, pid] = k.split(':');
      const e = dailyByStore.get(sid!);
      if (!e) continue;
      e.close += closeQty;
      e.closeVal = round2(e.closeVal + closeQty * num(productById.get(pid!)?.costPrice));
    }
    for (const m of dayMoves) {
      const e = dailyByStore.get(m.storeId);
      if (!e) continue;
      if (m.qtyChange > 0) e.inQ += m.qtyChange;
      else e.outQ += -m.qtyChange;
    }
    for (const e of dailyByStore.values()) e.open = e.close - (e.inQ - e.outQ);
    const stockDaily = [...dailyByStore.entries()]
      .map(([sid, e]) => ({
        store_id: sid,
        store_name: storeName.get(sid) ?? '门店',
        open_qty: e.open,
        in_qty: e.inQ,
        out_qty: e.outQ,
        close_qty: e.close,
        close_value_cents: round2(e.closeVal),
      }))
      .sort((a, b2) => (a.store_name < b2.store_name ? -1 : 1));
    const stockDailyDetail = dayMoves
      .filter((m) => storeOk(m.storeId))
      .slice(0, 300)
      .map((m) => {
        const p = productById.get(m.productId);
        return {
          store_name: storeName.get(m.storeId) ?? '门店',
          product_name: p?.name ?? '商品',
          spec: p?.spec ?? '',
          type: m.type,
          qty_delta: m.qtyChange,
          note: m.remark ?? '',
          created_at: iso(m.createdAt),
        };
      });
    // ----- 门店库存销量对照（库存 = 当前时点，销量 = 所选期间） -----
    const b = await loadSales(tid, storeId, fromMs, toMs);
    const salesByStore = bucketOrders(b, (o) => ({ key: o.storeId, label: storeName.get(o.storeId) ?? '门店' }));
    const stockByStore = new Map<string, { qty: number; val: number }>();
    for (const st of stockRows) {
      if (!storeOk(st.storeId)) continue;
      const e = stockByStore.get(st.storeId) ?? { qty: 0, val: 0 };
      e.qty += st.qty;
      e.val = round2(e.val + st.qty * num(productById.get(st.productId)?.costPrice));
      stockByStore.set(st.storeId, e);
    }
    const allStoreIds = new Set<string>([...stockByStore.keys(), ...salesByStore.keys()]);
    const storeStockSales = [...allStoreIds]
      .map((sid) => {
        const st = stockByStore.get(sid) ?? { qty: 0, val: 0 };
        const sa = salesByStore.get(sid);
        return {
          store_id: sid,
          store_name: storeName.get(sid) ?? '门店',
          stock_qty: st.qty,
          stock_value_cents: round2(st.val),
          sales_qty: sa?.acc.qty ?? 0,
          sales_cents: sa ? round2(sa.acc.sales) : 0,
          order_count: sa?.acc.orders.size ?? 0,
        };
      })
      .sort((a, c) => (a.store_name < c.store_name ? -1 : 1));
    // ----- 采购统计与明细 -----
    const pConds: any[] = [
      eq(purchases.tenantId, tid),
      gte(purchases.createdAt, new Date(fromMs)),
      lte(purchases.createdAt, new Date(toMs)),
    ];
    if (storeId) pConds.push(eq(purchases.storeId, storeId));
    const purchaseRows = await db
      .select()
      .from(purchases)
      .where(and(...pConds))
      .orderBy(desc(purchases.createdAt))
      .limit(2000);
    const pItems = purchaseRows.length
      ? await db.select().from(purchaseItems).where(inArray(purchaseItems.purchaseId, purchaseRows.map((p) => p.id)))
      : [];
    const itemsByPurchase = new Map<string, typeof pItems>();
    for (const i of pItems) {
      const arr = itemsByPurchase.get(i.purchaseId) ?? [];
      arr.push(i);
      itemsByPurchase.set(i.purchaseId, arr);
    }
    const supMap = new Map<string, { qty: number; sales: number; orders: Set<string> }>();
    let pQty = 0;
    for (const p of purchaseRows) {
      const its = itemsByPurchase.get(p.id) ?? [];
      const q = its.reduce((sum, i) => sum + i.qty, 0);
      pQty += q;
      const name = (p.supplier ?? '').trim() ? p.supplier! : '未填供应商';
      const e = supMap.get(name) ?? { qty: 0, sales: 0, orders: new Set<string>() };
      e.qty += q;
      e.sales = round2(e.sales + num(p.totalCost));
      e.orders.add(p.id);
      supMap.set(name, e);
    }
    // ----- 回收库存日报（第二十九批接入）：数据源 recycle_stock / recycle_resales / recycle_returns / recycle_transfers -----
    // 口径：期末 = 区间末时点仍在库（createdAt < dayToMs 且当前 in_stock）+ 区间后才转售/退回的（按其出库记录回加）；
    // 入库 = 区间内新建回收库存 + 调入；出库 = 区间内转售 + 退回 + 调出 + 区间内新建且已转销售机/移除的（转销售机/移除无独立时间记录，以新建时间近似）；
    // 期初 = 期末 − 入库 + 出库。归属门店按回收库存当前门店（转售按转售单门店）。
    const rcStock = await db.select().from(recycleStock).where(eq(recycleStock.tenantId, tid));
    const rcResales = await db.select().from(recycleResales).where(eq(recycleResales.tenantId, tid));
    const rcReturns = await db.select().from(recycleReturns).where(eq(recycleReturns.tenantId, tid));
    const rcTransfers = await db.select().from(recycleTransfers).where(eq(recycleTransfers.tenantId, tid));
    const rcById = new Map(rcStock.map((u) => [u.id, u]));
    const inWin = (d: Date) => { const t = new Date(d).getTime(); return t >= dayFromMs && t < dayToMs; };
    const rcAgg = new Map<string, { open: number; inQ: number; outQ: number; close: number }>();
    const rcGet = (sid: string) => {
      let e = rcAgg.get(sid);
      if (!e) { e = { open: 0, inQ: 0, outQ: 0, close: 0 }; rcAgg.set(sid, e); }
      return e;
    };
    const rcDetail: any[] = [];
    for (const u of rcStock) {
      const ct = new Date(u.createdAt).getTime();
      if (ct < dayToMs && u.status === 'in_stock') rcGet(u.storeId).close += 1;
      if (inWin(u.createdAt)) {
        rcGet(u.storeId).inQ += 1;
        rcDetail.push({ store_name: storeName.get(u.storeId) ?? '门店', product_name: `${u.brand} ${u.model}`.trim() || '回收机', spec: u.grade ?? '', type: 'recycle_in', qty_delta: 1, note: `回收入库 · 串号 ${u.imei}`, created_at: iso(u.createdAt) });
        if (u.status === 'converted' || u.status === 'removed') rcGet(u.storeId).outQ += 1;
      }
    }
    for (const r of rcResales) {
      const rt = new Date(r.createdAt).getTime();
      const unit = rcById.get(r.stockId);
      if (rt >= dayToMs && unit && new Date(unit.createdAt).getTime() < dayToMs) rcGet(r.storeId).close += 1;
      if (inWin(r.createdAt)) {
        rcGet(r.storeId).outQ += 1;
        rcDetail.push({ store_name: storeName.get(r.storeId) ?? '门店', product_name: unit ? `${unit.brand} ${unit.model}`.trim() || '回收机' : '回收机', spec: unit?.grade ?? '', type: 'recycle_resale', qty_delta: -1, note: `回收机转售 · 串号 ${unit?.imei ?? ''}`, created_at: iso(r.createdAt) });
      }
    }
    for (const r of rcReturns) {
      const unit = rcById.get(r.stockId);
      if (!unit) continue;
      const rt = new Date(r.createdAt).getTime();
      if (rt >= dayToMs && new Date(unit.createdAt).getTime() < dayToMs) rcGet(unit.storeId).close += 1;
      if (inWin(r.createdAt)) {
        rcGet(unit.storeId).outQ += 1;
        rcDetail.push({ store_name: storeName.get(unit.storeId) ?? '门店', product_name: `${unit.brand} ${unit.model}`.trim() || '回收机', spec: unit.grade ?? '', type: 'recycle_return', qty_delta: -1, note: `回收退回 · 串号 ${unit.imei}`, created_at: iso(r.createdAt) });
      }
    }
    for (const t of rcTransfers) {
      if (!inWin(t.createdAt)) continue;
      rcGet(t.toStoreId).inQ += 1;
      rcGet(t.fromStoreId).outQ += 1;
      const unit = rcById.get(t.stockId);
      rcDetail.push({ store_name: storeName.get(t.toStoreId) ?? '门店', product_name: unit ? `${unit.brand} ${unit.model}`.trim() || '回收机' : '回收机', spec: unit?.grade ?? '', type: 'recycle_transfer', qty_delta: 1, note: `回收调拨入 · 串号 ${unit?.imei ?? ''}`, created_at: iso(t.createdAt) });
    }
    for (const e of rcAgg.values()) e.open = e.close - (e.inQ - e.outQ);
    const recycleDaily = [...rcAgg.entries()]
      .filter(([sid]) => storeOk(sid))
      .map(([sid, e]) => ({
        store_id: sid,
        store_name: storeName.get(sid) ?? '门店',
        open_qty: e.open,
        in_qty: e.inQ,
        out_qty: e.outQ,
        close_qty: e.close,
      }))
      .sort((a, b2) => (a.store_name < b2.store_name ? -1 : 1));
    const recycleDailyDetail = rcDetail
      .sort((a, b2) => (a.created_at < b2.created_at ? 1 : -1))
      .slice(0, 300);
    return res.json({
      stock_daily: stockDaily,
      stock_daily_detail: stockDailyDetail,
      recycle_daily: recycleDaily,
      recycle_daily_detail: recycleDailyDetail,
      recycle_note: '口径：回收库存日报已接入回收模块（recycle_stock / recycle_resales / recycle_returns / recycle_transfers）。期末 = 区间末仍在库台数；入库 = 区间内回收入库 + 调入；出库 = 区间内转售 + 退回 + 调出（转销售机/移除无独立时间记录，以其回收入库时间近似计入同期出库）；期初 = 期末 − 入库 + 出库。',
      store_stock_sales: storeStockSales,
      purchase_stats: {
        count: purchaseRows.length,
        qty: pQty,
        total_cost_cents: round2(purchaseRows.reduce((sum, p) => sum + num(p.totalCost), 0)),
        by_supplier: [...supMap.entries()]
          .map(([name, e]) => ({ name, qty: e.qty, sales_cents: round2(e.sales), gross_cents: 0, order_count: e.orders.size }))
          .sort((a, c) => c.sales_cents - a.sales_cents),
        detail: purchaseRows.slice(0, 100).map((p) => {
          const its = itemsByPurchase.get(p.id) ?? [];
          return {
            id: p.id,
            store_name: storeName.get(p.storeId) ?? '门店',
            supplier: p.supplier ?? '',
            total_cost_cents: yuan(p.totalCost),
            qty: its.reduce((sum, i) => sum + i.qty, 0),
            created_at: iso(p.createdAt),
            items: its.map((i) => {
              const prod = productById.get(i.productId);
              return { name: prod?.name ?? '商品', spec: prod?.spec ?? '', qty: i.qty, cost_cents: yuan(i.costPrice) };
            }),
          };
        }),
      },
    });
  }),
);

/* ---------------- 自定义报表配置（旧版维度+指标） ---------------- */
reportsRouter.get(
  '/list-report-configs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(reportConfigs).where(eq(reportConfigs.tenantId, tid)).orderBy(desc(reportConfigs.createdAt));
    return res.json({
      configs: rows.map((r) => ({
        id: r.id,
        name: r.name,
        dimension: r.dimension,
        metrics: r.metrics.split(',').map((x) => x.trim()).filter(Boolean),
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

const REPORT_DIMENSIONS = ['store', 'day', 'week', 'month', 'brand', 'category', 'staff'] as const;
const REPORT_METRICS = ['sales', 'qty', 'gross', 'avg'] as const;

reportsRouter.post(
  '/save-report-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 40);
    if (!name) fail('请填写配置名称');
    const dimension = s(b.dimension, 32);
    if (!(REPORT_DIMENSIONS as readonly string[]).includes(dimension)) fail('维度不正确');
    const metrics: string[] = Array.isArray(b.metrics) ? b.metrics.map((x: unknown) => String(x)) : [];
    if (metrics.length < 1 || metrics.length > 4) fail('至少选一个指标，最多四个');
    if (metrics.some((m) => !(REPORT_METRICS as readonly string[]).includes(m))) fail('指标不正确');
    const [r] = await db
      .insert(reportConfigs)
      .values({ tenantId: tid, name, dimension, metrics: metrics.join(',') })
      .returning();
    if (!r) fail('保存失败，请重试');
    return res.json({ id: r.id });
  }),
);

reportsRouter.post(
  '/delete-report-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.body?.id) fail('请选择要删除的配置');
    await db.delete(reportConfigs).where(and(eq(reportConfigs.id, req.body.id), eq(reportConfigs.tenantId, tid)));
    return res.json({ ok: true });
  }),
);

reportsRouter.post(
  '/run-custom-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const dimension = s(b.dimension, 32);
    if (!(REPORT_DIMENSIONS as readonly string[]).includes(dimension)) fail('维度不正确');
    const storeId = qid(b.storeId);
    const fromMs = num(b.fromMs) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const toMs = num(b.toMs) || Date.now();
    const tz = num(b.tzOffsetMinutes) || 480;
    const bundle = await loadSales(tid, storeId, fromMs, toMs);
    if (dimension === 'staff') {
      const staffMap = bucketOrders(bundle, (o) => ({ key: staffKey(o), label: orderStaffLabel(o) }));
      const rows = [...staffMap.entries()]
        .map(([k, e]) => bucketOut(k, e.label, e.acc))
        .sort((a, c) => c.sales_cents - a.sales_cents);
      return res.json({
        rows,
        note: '按店员汇总用订单上记录的经办店员（姓名＋工号）；未记店员的订单归入「未记店员（门店团队）」，其中 2026-12-05 前开立的历史订单没有店员记录。',
      });
    }
    if (dimension === 'brand' || dimension === 'category') {
      const groups = groupItemsX(bundle, (p) =>
        dimension === 'brand' ? (p?.brand?.trim() ? p.brand : '未填品牌') : (p?.category?.trim() ? p.category : '未分类'),
      );
      return res.json({
        rows: groups.map((g) => ({
          key: g.name,
          label: g.name,
          sales_cents: g.sales_cents,
          order_count: g.order_count,
          qty: g.qty,
          gross_cents: g.gross_cents,
          avg_order_cents: g.order_count > 0 ? round2(g.sales_cents / g.order_count) : 0,
          cost_cents: g.cost_cents,
          gift_cost_cents: g.gift_cost_cents,
          burden_cents: g.burden_cents,
          assess_cost_cents: g.assess_cost_cents,
          assess_gross_cents: g.assess_gross_cents,
        })),
        note: '品牌/品类维度按商品行金额汇总，订单优惠承担按行金额占比分摊。',
      });
    }
    const keyOf = (o: OrderRow): { key: string; label: string } => {
      if (dimension === 'store') return { key: o.storeId, label: bundle.storeById.get(o.storeId)?.name ?? '门店' };
      const dk = repDayKey(new Date(o.createdAt).getTime(), tz);
      if (dimension === 'day') return { key: dk, label: dk };
      if (dimension === 'week') {
        const wk = repWeekKey(dk);
        return { key: wk, label: `${wk} 当周` };
      }
      const mk = dk.slice(0, 7);
      return { key: mk, label: mk };
    };
    const map = bucketOrders(bundle, keyOf);
    const rows = [...map.entries()].map(([k, e]) => bucketOut(k, e.label, e.acc));
    rows.sort((a, c) => (dimension === 'store' ? c.sales_cents - a.sales_cents : a.key < c.key ? -1 : 1));
    return res.json({ rows, note: '' });
  }),
);

/* ---------------- 任务式报表：统计项 ---------------- */
const REP_METRIC_KEYS = [
  'sales', 'qty', 'gross', 'assess_gross', 'gross_ratio', 'assess_ratio',
  'svc_gross', 'svc_ratio', 'avg_assess', 'avg_gross', 'conversion',
  'gross_ex_gift', 'qty_ratio',
] as const;
const REP_METRIC_LABELS: Record<string, string> = {
  sales: '销售额', qty: '商品销量', gross: '毛利', assess_gross: '考核毛利',
  gross_ratio: '毛利比', assess_ratio: '考核毛利比', svc_gross: '自营服务毛利',
  svc_ratio: '自营服务毛利比', avg_assess: '平均考核毛利', avg_gross: '平均毛利',
  conversion: '转化率', gross_ex_gift: '剔除赠品成本后毛利', qty_ratio: '销量配比',
};

reportsRouter.get(
  '/list-report-stat-items',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(reportStatItems).where(eq(reportStatItems.tenantId, tid)).orderBy(desc(reportStatItems.createdAt));
    const groups = await db.select().from(reportGroups).where(eq(reportGroups.tenantId, tid));
    return res.json({
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        metric: r.metric,
        metric_label: REP_METRIC_LABELS[r.metric] ?? r.metric,
        sync_to_task: r.syncToTask,
        task_id: r.taskId,
        order_source: r.orderSource,
        activity_type: r.activityType,
        product_type: r.productType,
        exclude_staff: r.excludeStaff,
        exclude_points_only: r.excludePointsOnly,
        exclude_coupon: r.excludeCoupon,
        exclude_refund: r.excludeRefund,
        stat_tag: r.statTag,
        category: r.category,
        brand: r.brand,
        product_ids: r.productIds,
        sku_ids: r.skuIds,
        exclude_product_ids: r.excludeProductIds,
        exclude_sku_ids: r.excludeSkuIds,
        linked_report_names: groups
          .filter((g) => g.statItemIds.split(',').map((x) => x.trim()).includes(r.id))
          .map((g) => g.name),
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

reportsRouter.post(
  '/save-report-stat-item',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 100);
    if (!name) fail('请填写统计项名称');
    const metric = s(b.metric, 32);
    if (!(REP_METRIC_KEYS as readonly string[]).includes(metric)) fail('统计指标不正确');
    const syncToTask = b.syncToTask === true;
    const values = {
      tenantId: tid,
      name,
      metric,
      syncToTask,
      orderSource: s(b.orderSource, 20),
      activityType: s(b.activityType, 20),
      productType: s(b.productType, 20),
      excludeStaff: b.excludeStaff === true,
      excludePointsOnly: b.excludePointsOnly === true,
      excludeCoupon: b.excludeCoupon === true,
      excludeRefund: b.excludeRefund === true,
      statTag: s(b.statTag, 40),
      category: s(b.category, 40),
      brand: s(b.brand, 40),
      productIds: s(b.productIds, 500),
      skuIds: s(b.skuIds, 500),
      excludeProductIds: s(b.excludeProductIds, 500),
      excludeSkuIds: s(b.excludeSkuIds, 500),
    };
    let row: typeof reportStatItems.$inferSelect | undefined;
    if (b.id) {
      const [r] = await db
        .update(reportStatItems)
        .set(values)
        .where(and(eq(reportStatItems.id, b.id), eq(reportStatItems.tenantId, tid)))
        .returning();
      row = r;
      if (!row) fail('这条统计项配置不存在');
    } else {
      const [r] = await db.insert(reportStatItems).values(values).returning();
      row = r;
      if (!row) fail('保存失败，请重试');
    }
    // 同步至任务项：写入口在运营模块（ops_tasks 表未建）。本模块只保存 sync_to_task 标记，
    // task_id 暂留空；运营模块提供契约接口后，在此处补一次调用即可回填 task_id（见 ENDPOINTS-reports.md）。
    return res.json({
      id: row.id,
      task_id: row.taskId ?? null,
      ...(syncToTask
        ? { task_sync_note: '已保存同步标记；运营模块任务写入口尚未提供，task_id 暂为空，待运营模块落地后自动回填。' }
        : {}),
    });
  }),
);

reportsRouter.post(
  '/delete-report-stat-item',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.body?.id) fail('请选择要删除的统计项');
    const id: string = req.body.id;
    await db.delete(reportStatItems).where(and(eq(reportStatItems.id, id), eq(reportStatItems.tenantId, tid)));
    const groups = await db.select().from(reportGroups).where(eq(reportGroups.tenantId, tid));
    for (const g of groups) {
      const ids = g.statItemIds.split(',').map((x) => x.trim()).filter((x) => x && x !== id);
      if (ids.join(',') !== g.statItemIds) {
        await db.update(reportGroups).set({ statItemIds: ids.join(',') }).where(eq(reportGroups.id, g.id));
      }
    }
    return res.json({ ok: true });
  }),
);

/* ---------------- 任务式报表：报表配置 ---------------- */
reportsRouter.get(
  '/list-report-groups',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(reportGroups).where(eq(reportGroups.tenantId, tid)).orderBy(desc(reportGroups.createdAt));
    const items = await db.select().from(reportStatItems).where(eq(reportStatItems.tenantId, tid));
    const nameById = new Map(items.map((i) => [i.id, i.name]));
    return res.json({
      groups: rows.map((g) => {
        const ids = g.statItemIds.split(',').map((x) => x.trim()).filter(Boolean);
        return {
          id: g.id,
          name: g.name,
          active: g.active,
          stat_item_ids: ids,
          stat_item_names: ids.map((id) => nameById.get(id) ?? `统计项 ${id}`),
          created_at: iso(g.createdAt),
        };
      }),
    });
  }),
);

reportsRouter.post(
  '/save-report-group',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 100);
    if (!name) fail('请填写报表名称');
    const statItemIds: string[] = Array.isArray(b.statItemIds) ? b.statItemIds.map((x: unknown) => String(x)) : [];
    if (statItemIds.length > 30) fail('关联统计项最多 30 个');
    const values = { tenantId: tid, name, active: b.active !== false, statItemIds: statItemIds.join(',') };
    let row: typeof reportGroups.$inferSelect | undefined;
    if (b.id) {
      const [r] = await db
        .update(reportGroups)
        .set(values)
        .where(and(eq(reportGroups.id, b.id), eq(reportGroups.tenantId, tid)))
        .returning();
      row = r;
      if (!row) fail('这条报表配置不存在');
    } else {
      const [r] = await db.insert(reportGroups).values(values).returning();
      row = r;
      if (!row) fail('保存失败，请重试');
    }
    return res.json({ id: row.id });
  }),
);

reportsRouter.post(
  '/delete-report-group',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.body?.id) fail('请选择要删除的报表配置');
    await db.delete(reportGroups).where(and(eq(reportGroups.id, req.body.id), eq(reportGroups.tenantId, tid)));
    return res.json({ ok: true });
  }),
);

/* ---------------- 任务式报表生成 ---------------- */
reportsRouter.post(
  '/run-task-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const groupId = qid(b.groupId);
    if (!groupId) fail('请选择报表配置');
    const dimension = s(b.dimension, 32);
    if (!['region', 'sub_region', 'store', 'staff'].includes(dimension)) fail('维度不正确');
    const storeId = qid(b.storeId);
    const fromMs = num(b.fromMs) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const toMs = num(b.toMs) || Date.now();
    const gRows = await db
      .select()
      .from(reportGroups)
      .where(and(eq(reportGroups.id, groupId), eq(reportGroups.tenantId, tid)))
      .limit(1);
    const group = gRows[0];
    if (!group) fail('报表配置不存在');
    const itemIds = group.statItemIds.split(',').map((x) => x.trim()).filter(Boolean);
    const allItems = await db.select().from(reportStatItems).where(eq(reportStatItems.tenantId, tid));
    const cfgs = itemIds.map((id) => allItems.find((i) => i.id === id)).filter((x): x is NonNullable<typeof x> => x != null);
    const columns = cfgs.map((cf) => ({ item_id: cf.id, name: cf.name, metric: cf.metric }));
    // 载入期间订单（已付款 + 已作废，作废单按统计项配置决定剔除或负数冲减）
    const conds: any[] = [
      eq(orders.tenantId, tid),
      gte(orders.createdAt, new Date(fromMs)),
      lte(orders.createdAt, new Date(toMs)),
    ];
    if (storeId) conds.push(eq(orders.storeId, storeId));
    const os = await db.select().from(orders).where(and(...conds)).limit(20000);
    const items: OrderItemRow[] = os.length
      ? await db.select().from(orderItems).where(inArray(orderItems.orderId, os.map((o) => o.id)))
      : [];
    const itemsByOrder = new Map<string, OrderItemRow[]>();
    for (const i of items) {
      const arr = itemsByOrder.get(i.orderId) ?? [];
      arr.push(i);
      itemsByOrder.set(i.orderId, arr);
    }
    const prods = await db.select().from(products).where(eq(products.tenantId, tid));
    const productById = new Map(prods.map((p) => [p.id, p]));
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeById = new Map(storeRows.map((st) => [st.id, st]));
    const memberIds = [...new Set(os.map((o) => o.memberId).filter((x): x is string => x != null))];
    const memberRows = memberIds.length
      ? await db.select().from(members).where(inArray(members.id, memberIds))
      : [];
    const memberPhone = new Map(memberRows.map((m) => [m.id, m.phone]));
    const staffRows = await db
      .select()
      .from(staff)
      .where(and(eq(staff.tenantId, tid), eq(staff.active, true)));
    const staffPhones = new Set(staffRows.map((x) => x.phone).filter((p) => (p ?? '').trim() !== ''));
    // 部署无抢购记录表：activityType=flash 的统计项目前匹配不到订单（待营销模块补表后接入）
    const flashIds = new Set<string>();
    // 自营服务（运营商业务）佣金按门店预聚合，供 svc 类指标按维度取数
    const cConds: any[] = [
      eq(carrierOrders.tenantId, tid),
      eq(carrierOrders.status, 'active'),
      gte(carrierOrders.createdAt, new Date(fromMs)),
      lte(carrierOrders.createdAt, new Date(toMs)),
    ];
    if (storeId) cConds.push(eq(carrierOrders.storeId, storeId));
    const cOrders = await db.select().from(carrierOrders).where(and(...cConds)).limit(20000);
    const dimOfStore = (sid: string): { key: string; label: string } => {
      const st = storeById.get(sid);
      if (dimension === 'region') {
        const r = (st?.region ?? '').trim();
        return { key: `region:${r}`, label: r || '未分组' };
      }
      if (dimension === 'sub_region') {
        const r = (st?.district ?? '').trim();
        return { key: `sub:${r}`, label: r || '未分组' };
      }
      return { key: `store:${sid}`, label: st?.name ?? '门店' };
    };
    const dimOfOrder = (o: OrderRow): { key: string; label: string } => {
      if (dimension === 'staff') return { key: staffKey(o), label: orderStaffLabel(o) };
      return dimOfStore(o.storeId);
    };
    type Agg = { sales: number; qty: number; cost: number; gift: number; burden: number; orders: number; attach: number; svc: number };
    const newAgg = (): Agg => ({ sales: 0, qty: 0, cost: 0, gift: 0, burden: 0, orders: 0, attach: 0, svc: 0 });
    const idSet = (str: string) => new Set(str.split(',').map((x) => x.trim()).filter(Boolean));
    const rowsByItem = cfgs.map((cf) => {
      const includeIds = new Set<string>([...idSet(cf.productIds), ...idSet(cf.skuIds)]);
      const excludeIds = new Set<string>([...idSet(cf.excludeProductIds), ...idSet(cf.excludeSkuIds)]);
      const hasItemFilter =
        includeIds.size > 0 ||
        excludeIds.size > 0 ||
        cf.category.trim() !== '' ||
        cf.brand.trim() !== '' ||
        cf.statTag.trim() !== '' ||
        cf.productType !== '';
      const groups = new Map<string, { label: string; agg: Agg }>();
      const getGroup = (sid: string) => {
        const d = dimOfStore(sid);
        const e = groups.get(d.key) ?? { label: d.label, agg: newAgg() };
        groups.set(d.key, e);
        return e;
      };
      const getOrderGroup = (o: OrderRow) => {
        const d = dimOfOrder(o);
        const e = groups.get(d.key) ?? { label: d.label, agg: newAgg() };
        groups.set(d.key, e);
        return e;
      };
      for (const o of os) {
        const voided = o.status === 'voided';
        if (voided && cf.excludeRefund) continue;
        if (!voided && o.status !== 'paid') continue;
        const sign = voided ? -1 : 1;
        // 订单限制（部署 orders 表无 coupon_cents / deposit_cents：activityType=coupon 与 orderSource=booking 目前匹配不到订单）
        if (cf.orderSource === 'member' && o.memberId == null) continue;
        if (cf.orderSource === 'guest' && o.memberId != null) continue;
        if (cf.orderSource === 'tradein' && num(o.tradeInCents) <= 0) continue;
        if (cf.orderSource === 'booking') continue;
        if (cf.activityType === 'flash' && !flashIds.has(o.id)) continue;
        if (cf.activityType === 'coupon') continue;
        if (cf.activityType === 'none' && (flashIds.has(o.id) || num(o.tradeInCents) > 0)) continue;
        if (cf.excludeStaff && o.memberId != null && staffPhones.has(memberPhone.get(o.memberId) ?? '')) continue;
        if (cf.excludePointsOnly && num(o.total) === 0 && o.pointsUsed > 0) continue;
        if (cf.excludeCoupon) {
          // 部署无优惠券抵扣字段，暂无可剔除的订单
        }
        const oItems = itemsByOrder.get(o.id) ?? [];
        const burden = orderBurden(o);
        const e = getOrderGroup(o).agg;
        if (!hasItemFilter) {
          e.sales = round2(e.sales + sign * num(o.total));
          e.orders += sign;
          let hasAttach = false;
          for (const i of oItems) {
            const p = productById.get(i.productId);
            const lineCost = i.costTotal != null ? num(i.costTotal) : round2(i.qty * num(p?.costPrice));
            e.qty += sign * i.qty;
            e.cost = round2(e.cost + sign * lineCost);
            if (num(i.price) === 0) e.gift = round2(e.gift + sign * lineCost);
            const isMain = p?.serialManaged === true || (p?.category ?? '').includes('手机');
            if (!isMain) hasAttach = true;
          }
          e.burden = round2(e.burden + sign * burden);
          if (hasAttach) e.attach += sign;
        } else {
          // 关联商品口径：只统计命中的商品行；订单优惠承担按命中行金额占整单行金额比例分摊
          const lineTotal = round2(oItems.reduce((sum, i) => sum + num(i.price) * i.qty, 0));
          let matchedSales = 0;
          let matched = false;
          let hasAttach = false;
          for (const i of oItems) {
            const p = productById.get(i.productId);
            if (includeIds.size > 0 && !includeIds.has(i.productId)) continue;
            if (excludeIds.has(i.productId)) continue;
            if (cf.category.trim() !== '' && (p?.category ?? '') !== cf.category.trim()) continue;
            if (cf.brand.trim() !== '' && (p?.brand ?? '') !== cf.brand.trim()) continue;
            if (cf.statTag.trim() !== '' && !((p?.category ?? '').includes(cf.statTag.trim()) || (p?.brand ?? '').includes(cf.statTag.trim()))) continue;
            if (cf.productType === 'serial' && p?.serialManaged !== true) continue;
            if (cf.productType === 'normal' && p?.serialManaged === true) continue;
            matched = true;
            const lineSales = round2(num(i.price) * i.qty);
            const lineCost = i.costTotal != null ? num(i.costTotal) : round2(i.qty * num(p?.costPrice));
            matchedSales = round2(matchedSales + lineSales);
            e.qty += sign * i.qty;
            e.cost = round2(e.cost + sign * lineCost);
            if (num(i.price) === 0) e.gift = round2(e.gift + sign * lineCost);
            const isMain = p?.serialManaged === true || (p?.category ?? '').includes('手机');
            if (!isMain) hasAttach = true;
          }
          if (!matched) continue;
          e.sales = round2(e.sales + sign * matchedSales);
          e.burden = round2(e.burden + sign * (lineTotal > 0 ? (burden * matchedSales) / lineTotal : 0));
          e.orders += sign;
          if (hasAttach) e.attach += sign;
        }
      }
      // 自营服务佣金记在运营商业务单的门店上，没有经办店员字段：员工维度下不归集到任何店员
      if (dimension !== 'staff') {
        for (const co of cOrders) {
          getGroup(co.storeId).agg.svc = round2(getGroup(co.storeId).agg.svc + num(co.commission));
        }
      }
      return groups;
    });
    // 合并各统计项的维度行
    const allKeys = new Map<string, string>();
    for (const gm of rowsByItem) for (const [k, v] of gm) allKeys.set(k, v.label);
    const totalQtyByItem = rowsByItem.map((gm) => [...gm.values()].reduce((sum, v) => sum + v.agg.qty, 0));
    const metricValue = (metric: string, a: Agg, totalQty: number): number => {
      const gross = round2(a.sales - a.cost);
      const assess = round2(gross - a.gift - a.burden);
      switch (metric) {
        case 'qty': return a.qty;
        case 'gross': return gross;
        case 'assess_gross': return assess;
        case 'gross_ratio': return ratio4(gross, a.sales);
        case 'assess_ratio': return ratio4(assess, a.sales);
        case 'svc_gross': return round2(a.svc);
        case 'svc_ratio': return ratio4(a.svc, a.sales);
        case 'avg_assess': return a.orders > 0 ? round2(assess / a.orders) : 0;
        case 'avg_gross': return a.orders > 0 ? round2(gross / a.orders) : 0;
        case 'conversion': return ratio4(a.attach, a.orders);
        case 'gross_ex_gift': return round2(gross - a.gift);
        case 'qty_ratio': return ratio4(a.qty, totalQty);
        default: return round2(a.sales);
      }
    };
    const rows = [...allKeys.entries()].map(([k, label]) => ({
      key: k,
      label,
      values: cfgs.map((cf, ci) => {
        const gm = rowsByItem[ci];
        const entry = gm?.get(k);
        return entry ? metricValue(cf.metric, entry.agg, totalQtyByItem[ci] ?? 0) : 0;
      }),
    }));
    rows.sort((a, b2) => (a.label < b2.label ? -1 : 1));
    const notes: string[] = [];
    if (dimension === 'region' || dimension === 'sub_region') {
      notes.push('门店的大区/小区归属在「管理 → 门店管理」里维护；未填写归属的门店归入「未分组」。');
    }
    if (dimension === 'staff') {
      notes.push('员工维度按订单上记录的经办店员（姓名＋工号）汇总；未记店员的订单归入「未记店员（门店团队）」，其中 2026-12-05 前开立的历史订单没有店员记录；自营服务毛利（运营商佣金）没有经办店员，员工维度下不计入。');
    }
    notes.push('自营服务毛利 = 运营商业务单佣金（本系统服务类销售只有运营商业务）；转化率 = 搭售订单占比。');
    return res.json({ group_name: group.name, columns, rows, note: notes.join(' ') });
  }),
);

/* ---------------- 增值业务分析 ---------------- */
reportsRouter.get(
  '/get-value-added-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const b = await loadSales(tid, storeId, fromMs, toMs);
    type VA = {
      product_id: string; name: string; qty: number; mainSales: number; mainGross: number;
      selfSvc: number; officialSvc: number; accGross: number; caseGross: number; filmGross: number; annualGross: number;
      selfSvcOrders: Set<string>; officialSvcOrders: Set<string>; accOrders: Set<string>;
      orders: Set<string>; naked: number;
      attachGross: number; attachAssess: number; attachOrders: number;
      attachSales: number; recycleQty: number;
    };
    const map = new Map<string, VA>();
    const getVA = (pid: string, name: string): VA => {
      const e = map.get(pid) ?? {
        product_id: pid, name, qty: 0, mainSales: 0, mainGross: 0,
        selfSvc: 0, officialSvc: 0, accGross: 0, caseGross: 0, filmGross: 0, annualGross: 0,
        selfSvcOrders: new Set<string>(), officialSvcOrders: new Set<string>(), accOrders: new Set<string>(),
        orders: new Set<string>(), naked: 0,
        attachGross: 0, attachAssess: 0, attachOrders: 0,
        attachSales: 0, recycleQty: 0,
      };
      map.set(pid, e);
      return e;
    };
    const tiRows = await db.select().from(tradeIns).where(eq(tradeIns.tenantId, tid));
    const tiCountByOrder = new Map<string, number>();
    for (const t of tiRows) tiCountByOrder.set(t.orderId, (tiCountByOrder.get(t.orderId) ?? 0) + 1);
    for (const o of b.orders) {
      const items = b.itemsByOrder.get(o.id) ?? [];
      const mains = items.filter((i) => {
        const p = b.productById.get(i.productId);
        return p?.serialManaged === true || (p?.category ?? '').includes('手机');
      });
      if (mains.length === 0) continue;
      // 搭售归属：归到本单金额最大的主商品（避免多主商品重复归属）
      const primary = [...mains].sort((x, y) => num(y.price) * y.qty - num(x.price) * x.qty)[0]!;
      const attach = items.filter((i) => !mains.includes(i));
      const orderCostTotal = orderCost(b, o.id);
      const orderGross = round2(effOrderTotal(b, o) - orderCostTotal);
      const orderAssess = round2(orderGross - orderGiftCost(b, o.id) - orderBurden(o));
      for (const m of mains) {
        const p = b.productById.get(m.productId);
        const e = getVA(m.productId, `${p?.name ?? '商品'}${p?.spec ? ` ${p.spec}` : ''}`);
        e.qty += lineQtyEff(b, m);
        e.mainSales = round2(e.mainSales + lineSalesEff(b, m));
        e.mainGross = round2(e.mainGross + lineSalesEff(b, m) - lineCostOf(b, m));
        e.orders.add(o.id);
        if (m.productId === primary.productId) {
          e.recycleQty += tiCountByOrder.get(o.id) ?? 0;
          if (attach.length === 0) {
            e.naked += 1;
          } else {
            e.attachOrders += 1;
            e.attachGross = round2(e.attachGross + orderGross);
            e.attachAssess = round2(e.attachAssess + orderAssess);
            for (const a of attach) {
              const ap = b.productById.get(a.productId);
              e.attachSales = round2(e.attachSales + lineSalesEff(b, a));
              const cat = ap?.category ?? '';
              const nm = `${ap?.name ?? ''} ${cat}`;
              const aGross = round2(lineSalesEff(b, a) - lineCostOf(b, a));
              if (nm.includes('年包')) {
                e.annualGross = round2(e.annualGross + aGross);
              } else if (nm.includes('官方')) {
                e.officialSvc = round2(e.officialSvc + num(a.price) * a.qty);
                e.officialSvcOrders.add(o.id);
              } else if (cat.includes('服务')) {
                e.selfSvc = round2(e.selfSvc + num(a.price) * a.qty);
                e.selfSvcOrders.add(o.id);
              } else if (cat.includes('配件') || nm.includes('壳') || nm.includes('膜')) {
                e.accGross = round2(e.accGross + aGross);
                e.accOrders.add(o.id);
                if (nm.includes('壳')) e.caseGross = round2(e.caseGross + aGross);
                if (nm.includes('膜')) e.filmGross = round2(e.filmGross + aGross);
              }
            }
          }
        }
      }
    }
    const rows = [...map.values()]
      .map((e) => {
        const totalOrders = e.orders.size;
        return {
          product_id: e.product_id,
          name: e.name,
          qty: e.qty,
          main_sales_cents: round2(e.mainSales),
          attach_cents: round2(e.attachSales),
          attach_ratio_pct: totalOrders > 0 ? round2((e.attachOrders / totalOrders) * 100) : 0,
          avg_gross_cents: e.qty > 0 ? round2(e.mainGross / e.qty) : 0,
          self_service_cents: round2(e.selfSvc),
          official_service_cents: round2(e.officialSvc),
          accessory_gross_cents: round2(e.accGross),
          paid_recycle_qty: e.recycleQty,
          total_recycle_qty: e.recycleQty,
          total_orders: totalOrders,
          naked_orders: e.naked,
          naked_rate: ratio4(e.naked, totalOrders),
          self_service_ratio: ratio4(e.selfSvcOrders.size, totalOrders),
          official_service_ratio: ratio4(e.officialSvcOrders.size, totalOrders),
          accessory_gross_ratio: ratio4(e.accGross, e.mainSales),
          case_gross_ratio: ratio4(e.caseGross, e.mainSales),
          film_gross_ratio: ratio4(e.filmGross, e.mainSales),
          annual_gross_ratio: ratio4(e.annualGross, e.mainSales),
          recycle_avg_gross_cents: 0,
          attach_avg_gross_cents: e.attachOrders > 0 ? round2(e.attachGross / e.attachOrders) : 0,
          attach_avg_assess_cents: e.attachOrders > 0 ? round2(e.attachAssess / e.attachOrders) : 0,
        };
      })
      .sort((a, c) => c.qty - a.qty);
    return res.json({
      rows,
      note: '口径：主商品 = 串号管理商品或分类含「手机」的商品；搭售 = 同一订单内主商品之外的商品行（分类含「服务」为自营服务、名称/分类含「官方」为官方服务、分类含「配件」或名称含壳/膜为配件，年包单独计）；裸单 = 只买主商品、未搭售任何服务/配件的订单。搭售归属到本单金额最大的主商品。搭售占比 = 搭售订单数 ÷ 主商品订单总数 ×100%。连带回收已接入回收模块 trade_ins：以旧换新记录按其销售订单归属到该单主商品（paid 与 total 同值，trade_ins 均为已成交抵扣记录）；回收均毛利暂为 0（抵扣额不是毛利口径，无成本基础）。',
    });
  }),
);

/* ---------------- 维修业务明细统计（第二十九批接入售后单实算） ---------------- */
reportsRouter.get(
  '/get-repair-detail-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeName = new Map(storeRows.map((st) => [st.id, st.name]));
    const rows = (await db.select().from(asOrders).where(eq(asOrders.tenantId, tid)))
      .filter((o) => o.kind === 'repair')
      .filter((o) => storeId == null || o.storeId === storeId)
      .filter((o) => { const t = new Date(o.createdAt).getTime(); return t >= fromMs && t <= toMs; })
      .sort((a, b2) => new Date(b2.createdAt).getTime() - new Date(a.createdAt).getTime());
    const done = rows.filter((o) => o.status === 'done');
    const sumY = (arr: any[], f: (x: any) => number) => round2(arr.reduce((a, x) => a + f(x), 0));
    return res.json({
      total_count: rows.length,
      total_fee_cents: sumY(done, (o) => yuan(o.fee)),
      total_parts_cost_cents: sumY(done, (o) => yuan(o.partsCost)),
      total_gross_cents: sumY(done, (o) => yuan(o.fee) - yuan(o.partsCost)),
      rows: rows.slice(0, 500).map((o) => ({
        order_no: o.orderNo,
        store_id: o.storeId,
        store_name: storeName.get(o.storeId) ?? '门店',
        product_name: o.productName,
        imei: o.imei,
        customer_name: o.customerName,
        fault_type: o.faultType,
        status: o.status,
        fee_cents: yuan(o.fee),
        parts_cost_cents: yuan(o.partsCost),
        gross_cents: round2(yuan(o.fee) - yuan(o.partsCost)),
        created_at: iso(o.createdAt),
      })),
      note: '口径：维修总毛利 = 维修费用 − 配件成本（未扣人工），汇总只计已完成（done）的维修单；明细含全部状态。本系统维修单未逐项登记人工费拆分，人工成本不在此口径内。',
    });
  }),
);

/* ---------------- 电子验机明细（第二十九批接入售后单实算） ---------------- */
reportsRouter.get(
  '/get-inspection-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, fromMs, toMs } = reportRange(req);
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeName = new Map(storeRows.map((st) => [st.id, st.name]));
    const rows = (await db.select().from(asOrders).where(eq(asOrders.tenantId, tid)))
      .filter((o) => storeId == null || o.storeId === storeId)
      .filter((o) => { const t = new Date(o.createdAt).getTime(); return t >= fromMs && t <= toMs; });
    const byStore = new Map<string, { should: number; done: number }>();
    for (const o of rows) {
      const e = byStore.get(o.storeId) ?? { should: 0, done: 0 };
      e.should += 1;
      if (o.status === 'done') e.done += 1;
      byStore.set(o.storeId, e);
    }
    const out = [...byStore.entries()].map(([sid, e]) => ({
      store_id: sid,
      store_name: storeName.get(sid) ?? '门店',
      should: e.should,
      done: e.done,
      pending: e.should - e.done,
    })).sort((a, b2) => (a.store_name < b2.store_name ? -1 : 1));
    return res.json({
      rows: out,
      total_should: rows.length,
      total_done: rows.filter((o) => o.status === 'done').length,
      total_pending: rows.filter((o) => o.status !== 'done').length,
      note: '口径：售后接件即产生一条应验机记录；售后单已完成（done）计已验机，其余计未验机。商品 id 与 sku_id 相同（本系统无独立 SKU）。',
    });
  }),
);

/* ---------------- 年包 / 切膜（本系统无该类业务记录） ---------------- */
reportsRouter.get(
  '/get-service-gap-reports',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    return res.json({
      exchange_rows: [],
      exchange_note: '暂无数据：本系统没有会员卡/年包服务的兑换记录（会员模块只有等级、积分与余额，没有年包服务台账）。办理过年包兑换后需先有对应记录，这里才会出现明细。',
      pkg_sale_rows: [],
      pkg_sale_note: '暂无数据：本系统没有会员卡/年包服务的销售记录（会员充值流水是余额充值，不是年包服务销售）。',
      cut_film_rows: [],
      cut_film_note: '暂无数据：本系统没有切膜业务记录（贴膜作为普通商品销售时计入销售报表，不单独记切膜台账）。',
    });
  }),
);

/* ---------------- 分销报表 ---------------- */
reportsRouter.get(
  '/get-dist-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    // 分销口径（待分销模块落地后按此口径实时汇总）：
    // 毛利 =（销售额 − 退货冲减）− 净销量成本；考核毛利 = 毛利 − 已给价保 − 已给返利；考核成本 = 成本 + 价保 + 返利。
    return res.json({
      order_count: 0,
      qty: 0,
      sales_cents: 0,
      paid_cents: 0,
      due_cents: 0,
      returned_cents: 0,
      rebate_cents: 0,
      protection_cents: 0,
      cost_cents: 0,
      gross_cents: 0,
      assess_cost_cents: 0,
      assess_gross_cents: 0,
      by_distributor: [],
      by_product: [],
      detail: [],
      note: '分销单据表（dist_orders / dist_order_items / dist_returns / dist_rebates / dist_price_protections）属于分销模块，尚未接入部署代码，暂返回零值；待分销模块落地后本接口改为实时汇总，口径：毛利 =（销售额 − 退货冲减）− 净销量成本；考核毛利 = 毛利 − 已给价保 − 已给返利；考核成本 = 成本 + 价保 + 返利。',
    });
  }),
);

/* ---------------- 全平台报表汇总（仅超级管理员） ---------------- */
reportsRouter.get(
  '/get-platform-report-stats',
  wrap(async (req, res) => {
    if (!req.user || req.user.role !== 'super_admin') return res.status(403).json({ error: '仅超级管理员可查看' });
    const monthStartMs = num(req.query.monthStartMs) || new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const nowMs = Date.now();
    const tenantRows = await db.select().from(tenants).orderBy(tenants.id);
    const out: Record<string, unknown>[] = [];
    for (const t of tenantRows) {
      const b = await loadSales(t.id, null, monthStartMs, nowMs);
      let cost = 0;
      for (const o of b.orders) cost = round2(cost + orderCost(b, o.id));
      const sales = round2(b.orders.reduce((sum, o) => sum + effOrderTotal(b, o), 0));
      const car = await db
        .select()
        .from(carrierOrders)
        .where(and(eq(carrierOrders.tenantId, t.id), eq(carrierOrders.status, 'active'), gte(carrierOrders.createdAt, new Date(monthStartMs))));
      out.push({
        id: t.id,
        name: t.name,
        sales_cents: sales,
        order_count: b.orders.length,
        gross_cents: round2(sales - cost),
        recycled_count: 0,
        carrier_count: car.length,
      });
    }
    return res.json({
      total_sales_cents: round2(out.reduce((sum, t) => sum + num(t.sales_cents), 0)),
      total_orders: out.reduce((sum, t) => sum + num(t.order_count), 0),
      total_gross_cents: round2(out.reduce((sum, t) => sum + num(t.gross_cents), 0)),
      tenants: out,
      note: 'recycled_count 暂为 0：回收台数数据源为回收模块（recycle_orders），尚未接入部署代码。',
    });
  }),
);
