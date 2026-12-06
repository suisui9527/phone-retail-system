/**
 * purchase.ts — 采购优化模块（v26 同步，23 个接口）。
 * 挂载方式（由统筹在 routes.ts 做）：app.use('/api', purchaseRouter)，本文件内路径已含 /purchase 前缀。
 * 金额单位：出入参一律用元（number，保留 2 位小数）；规格书中 *_cents 命名的响应字段值也为元，
 * 与 artifact 的“分”单位不同（边界已 ÷100 换算），见 ENDPOINTS-purchase.md。
 * 恒为 0 的量（附录 F 疑点 5）：采购中 / 调拨中 / 订单锁定量——本系统采购入库与调拨即时到账、
 * 无在途单据、无订单锁定状态，接口如实返回 0，不编造在途单据。
 * 财务依赖说明：办理时生成的供应商应收（fin_bills）由本文件直接写入（财务模块已落地）；
 * 确认核销属财务模块，见 ENDPOINTS-purchase.md。
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { assertStoreInTenant, num, requireAuth, round2, scopeStoreIds } from '../auth';
import { db } from '../db';
import {
  costAdjustments,
  finBills,
  orderItems,
  orders,
  products,
  purchaseItems,
  purchases,
  purCashbacks,
  purHangConfirms,
  purHangItems,
  purPolicies,
  purPrepareItems,
  purStoreRequests,
  serials,
  stock,
  stockMovements,
  storeAvgCosts,
  stores,
} from '../db/schema';
import {
  assertSerialFormat,
  assertSerialNoDupInBatch,
  assertSerialsNotArchived,
  displayNoTransfer,
  fail,
  lockedSerialSetCommon,
  normalizeSerial,
  postFlow,
  tenant,
  wrap,
  writeOpLog,
} from './common';

export const purchaseRouter = express.Router();
purchaseRouter.use(requireAuth);

const s = (v: any): string => String(v ?? '').trim();
const iso = (d: any): string => (d ? new Date(d).toISOString() : '');
const yuan = (v: any): number => round2(num(v));
const moneyStr = (v: any): string => String(round2(num(v)));
function limitOf(req: Request, def: number, max: number): number {
  const n = Number(req.query.limit ?? (req.body || {}).limit ?? def);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
}
function docNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}${ymd}-${String(Math.floor(1000 + Math.random() * 9000))}`;
}
async function storeNames(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}
async function needStore(tid: string, storeId: any): Promise<void> {
  if (!storeId) return;
  if (!(await assertStoreInTenant(String(storeId), tid))) fail('门店不属于当前商户', 403);
}
async function needProduct(tid: string, productId: any): Promise<any | null> {
  if (!productId) return null;
  const rows = await db
    .select()
    .from(products)
    .where(and(eq(products.id, String(productId)), eq(products.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('商品不存在或不属于当前商户', 403);
  return rows[0];
}
/** 7 天销量（件）：按已付款订单明细统计。 */
async function sevenDayQty(tid: string, productId: string): Promise<number> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const os = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.tenantId, tid), eq(orders.status, 'paid'), sql`${orders.createdAt} >= ${since}`));
  if (!os.length) return 0;
  const items = await db
    .select()
    .from(orderItems)
    .where(and(inArray(orderItems.orderId, os.map((o) => o.id)), eq(orderItems.productId, productId)));
  return items.reduce((a, i) => a + i.qty, 0);
}
async function stockOf(tid: string, storeId: string, productId: string): Promise<number> {
  const rows = await db
    .select()
    .from(stock)
    .where(and(eq(stock.tenantId, tid), eq(stock.storeId, storeId), eq(stock.productId, productId)))
    .limit(1);
  return rows.length ? rows[0].qty : 0;
}
async function totalStockOf(tid: string, productId: string): Promise<number> {
  const rows = await db.select().from(stock).where(and(eq(stock.tenantId, tid), eq(stock.productId, productId)));
  return rows.reduce((a, r) => a + r.qty, 0);
}
/** 调整某门店某商品库存（delta 可正负），并写一条库存流水；须在事务内调用。 */
async function adjustStock(tx: any, tid: string, storeId: string, productId: string, delta: number, type: string, refId: string | null, remark: string) {
  const rows = await tx
    .select()
    .from(stock)
    .where(and(eq(stock.tenantId, tid), eq(stock.storeId, storeId), eq(stock.productId, productId)))
    .limit(1);
  if (rows.length) {
    await tx.update(stock).set({ qty: rows[0].qty + delta }).where(eq(stock.id, rows[0].id));
  } else {
    await tx.insert(stock).values({ tenantId: tid, storeId, productId, qty: delta });
  }
  await tx.insert(stockMovements).values({
    tenantId: tid, storeId, productId, type, qtyChange: delta,
    serial: null, refId, remark,
  });
}

/* 移动加权平均成本（第十七批，与 routes.ts 同口径）：带成本入库后调用（库存已是入库后数量），
 * 新均价 = (旧均价×旧库存 + 入库单价×入库数量) ÷ 入库后库存；旧库存 ≤ 0 取入库单价。 */
async function bumpAvgCost(tx: any, tid: string, storeId: string, productId: string, qtyIn: number, unitCost: number) {
  if (!Number.isFinite(qtyIn) || qtyIn <= 0) return;
  const st = await tx
    .select()
    .from(stock)
    .where(and(eq(stock.tenantId, tid), eq(stock.storeId, storeId), eq(stock.productId, productId)))
    .limit(1);
  const newQty = st.length ? st[0].qty : qtyIn;
  const oldQty = newQty - qtyIn;
  const rows = await tx
    .select()
    .from(storeAvgCosts)
    .where(and(eq(storeAvgCosts.storeId, storeId), eq(storeAvgCosts.productId, productId)))
    .limit(1);
  let oldAvg: number;
  if (rows.length) {
    oldAvg = num(rows[0].avgCost);
  } else {
    const prod = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
    oldAvg = num(prod[0]?.costPrice);
  }
  const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
  const next = oldQty <= 0 ? r4(unitCost) : r4((oldAvg * oldQty + unitCost * qtyIn) / newQty);
  if (rows.length) {
    await tx.update(storeAvgCosts).set({ avgCost: String(next), updatedAt: new Date() }).where(eq(storeAvgCosts.id, rows[0].id));
  } else {
    await tx.insert(storeAvgCosts).values({ tenantId: tid, storeId, productId, avgCost: String(next) });
  }
}

async function getAvgCost(tx: any, storeId: string, productId: string): Promise<number | null> {
  const rows = await tx
    .select()
    .from(storeAvgCosts)
    .where(and(eq(storeAvgCosts.storeId, storeId), eq(storeAvgCosts.productId, productId)))
    .limit(1);
  return rows.length ? num(rows[0].avgCost) : null;
}

function policyRow(r: any, counts: Map<string, number>) {
  return {
    id: r.id, policy_no: r.policyNo, name: r.name, supplier: r.supplier,
    stat_supplier: r.statSupplier, policy_type: r.policyType, kind: r.kind, mode: r.mode,
    store_id: r.storeId, effective_from: r.effectiveFrom, effective_to: r.effectiveTo,
    scope_type: r.scopeType, scope_value: r.scopeValue, product_type: r.productType,
    status: r.status, submitter: r.submitter, note: r.note,
    cashback_count: counts.get(r.id) ?? 0, created_at: iso(r.createdAt),
  };
}
function cashbackRow(r: any, names: Map<string, string>) {
  return {
    id: r.id, doc_no: r.docNo, policy_id: r.policyId, title: r.title,
    store_id: r.storeId, store_name: names.get(r.storeId) ?? '', biz_type: r.bizType,
    supplier: r.supplier, product_type: r.productType, product_id: r.productId,
    sku_id: r.skuId, product_name: r.productName, spec: r.spec, brand: r.brand,
    serial_no: r.serialNo, unit_adj_cents: yuan(r.unitAdjYuan), qty: r.qty,
    total_adj_cents: yuan(r.totalAdjYuan), hang_cents: yuan(r.hangYuan), status: r.status,
    bill_id: r.billId, flow_note: r.flowNote, submitter: r.submitter,
    submitted_at: r.submittedAt || 0, audited_at: r.auditedAt || 0, processed_at: r.processedAt || 0,
    created_at: iso(r.createdAt),
  };
}

/* ---------------- 采购入库单列表（Phase 1 表只读） ---------------- */
purchaseRouter.get(
  '/purchase/list-purchases',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(purchases.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purchases.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(purchases)
      .where(and(...conds))
      .orderBy(desc(purchases.createdAt))
      .limit(limitOf(req, 30, 100));
    const names = await storeNames(tid);
    const items = rows.length
      ? await db.select().from(purchaseItems).where(inArray(purchaseItems.purchaseId, rows.map((r) => r.id)))
      : [];
    return res.json({
      purchases: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        supplier: r.supplier, remark: r.remark, total_cents: yuan(r.totalCost),
        items: items
          .filter((i) => i.purchaseId === r.id)
          .map((i) => ({ product_id: i.productId, qty: i.qty, cost_cents: yuan(i.costPrice) })),
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 价保返利政策 ---------------- */
purchaseRouter.get(
  '/purchase/list-pur-policies',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(purPolicies.tenantId, tid)];
    if (s(req.query.status)) conds.push(eq(purPolicies.status, s(req.query.status)));
    if (s(req.query.kind)) conds.push(eq(purPolicies.kind, s(req.query.kind)));
    const rows = await db
      .select()
      .from(purPolicies)
      .where(and(...conds))
      .orderBy(desc(purPolicies.createdAt))
      .limit(limitOf(req, 100, 200));
    const cbs = await db.select().from(purCashbacks).where(eq(purCashbacks.tenantId, tid));
    const counts = new Map<string, number>();
    for (const c of cbs) if (c.policyId) counts.set(c.policyId, (counts.get(c.policyId) ?? 0) + 1);
    return res.json({ policies: rows.map((r) => policyRow(r, counts)) });
  }),
);

purchaseRouter.post(
  '/purchase/save-pur-policy',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写政策名称');
    if (!['ST', 'SO'].includes(s(b.policyType) || 'ST')) fail('政策类型应为 ST 或 SO');
    if (!['rebate', 'price'].includes(s(b.kind) || 'rebate')) fail('业务类型应为 rebate 或 price');
    if (!['fixed', 'target'].includes(s(b.mode) || 'fixed')) fail('模式应为 fixed 或 target');
    if (b.storeId) await needStore(tid, b.storeId);
    const values: any = {
      tenantId: tid, name: s(b.name), supplier: s(b.supplier), statSupplier: s(b.statSupplier),
      policyType: s(b.policyType) || 'ST', kind: s(b.kind) || 'rebate', mode: s(b.mode) || 'fixed',
      storeId: b.storeId ? String(b.storeId) : null,
      effectiveFrom: s(b.effectiveFrom), effectiveTo: s(b.effectiveTo),
      scopeType: s(b.scopeType) || 'product', scopeValue: s(b.scopeValue),
      productType: s(b.productType), status: 'active', note: s(b.note),
    };
    let row: any;
    if (b.id) {
      const cur = await db
        .select()
        .from(purPolicies)
        .where(and(eq(purPolicies.id, String(b.id)), eq(purPolicies.tenantId, tid)))
        .limit(1);
      if (!cur.length) fail('政策不存在', 404);
      if (cur[0].status === 'voided') fail('已作废政策不可编辑');
      const updated = await db.update(purPolicies).set(values).where(eq(purPolicies.id, cur[0].id)).returning();
      row = updated[0];
    } else {
      row = (
        await db.insert(purPolicies).values({ ...values, policyNo: docNo('ZB'), submitter: req.user?.username ?? '' }).returning()
      )[0];
    }
    return res.json(policyRow(row, new Map()));
  }),
);

purchaseRouter.post(
  '/purchase/set-pur-policy-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少政策');
    if (!['active', 'done', 'voided'].includes(s(b.status))) fail('状态应为 active/done/voided');
    const updated = await db
      .update(purPolicies)
      .set({ status: s(b.status) })
      .where(and(eq(purPolicies.id, String(b.id)), eq(purPolicies.tenantId, tid)))
      .returning();
    if (!updated.length) fail('政策不存在', 404);
    return res.json(policyRow(updated[0], new Map()));
  }),
);

purchaseRouter.post(
  '/purchase/copy-pur-policy',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少政策');
    const cur = await db
      .select()
      .from(purPolicies)
      .where(and(eq(purPolicies.id, String(b.id)), eq(purPolicies.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('政策不存在', 404);
    const r = cur[0];
    const row = (
      await db
        .insert(purPolicies)
        .values({
          tenantId: tid, policyNo: docNo('ZB'), name: `${r.name}（复制）`, supplier: r.supplier,
          statSupplier: r.statSupplier, policyType: r.policyType, kind: r.kind, mode: r.mode,
          storeId: r.storeId, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo,
          scopeType: r.scopeType, scopeValue: r.scopeValue, productType: r.productType,
          status: 'active', submitter: req.user?.username ?? '', note: r.note,
        })
        .returning()
    )[0];
    return res.json(policyRow(row, new Map()));
  }),
);

purchaseRouter.get(
  '/purchase/list-pur-policy-products',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.query.policyId) fail('缺少政策');
    const cur = await db
      .select()
      .from(purPolicies)
      .where(and(eq(purPolicies.id, String(req.query.policyId)), eq(purPolicies.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('政策不存在', 404);
    const p = cur[0];
    const all = await db.select().from(products).where(eq(products.tenantId, tid));
    let list = all;
    if (p.scopeType === 'product' && s(p.scopeValue)) {
      const ids = new Set(s(p.scopeValue).split(/[,，]/).map((x) => x.trim()).filter(Boolean));
      list = all.filter((x) => ids.has(x.id));
    } else if (p.scopeType === 'category' && s(p.scopeValue)) {
      const cats = new Set(s(p.scopeValue).split(/[,，]/).map((x) => x.trim()).filter(Boolean));
      list = all.filter((x) => cats.has(x.category));
    }
    return res.json({
      products: list.map((x) => ({
        id: x.id, name: x.name, spec: x.spec, barcode: x.barcode, brand: x.brand,
        category: x.category, cost_cents: yuan(x.costPrice), retail_cents: yuan(x.retailPrice),
        serial_managed: x.serialManaged,
      })),
    });
  }),
);

/* ---------------- 返利价保单 ---------------- */
purchaseRouter.get(
  '/purchase/list-pur-cashbacks',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(purCashbacks.tenantId, tid)];
    if (s(req.query.status)) conds.push(eq(purCashbacks.status, s(req.query.status)));
    if (s(req.query.bizType)) conds.push(eq(purCashbacks.bizType, s(req.query.bizType)));
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purCashbacks.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(purCashbacks)
      .where(and(...conds))
      .orderBy(desc(purCashbacks.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    return res.json({ cashbacks: rows.map((r) => cashbackRow(r, names)) });
  }),
);

purchaseRouter.post(
  '/purchase/save-pur-cashback',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择门店');
    if (!['rebate', 'price', 'adjust'].includes(s(b.bizType) || 'rebate')) fail('业务类型应为 rebate、price 或 adjust');
    const qty = Number(b.qty) || 1;
    if (!Number.isInteger(qty) || qty < 1) fail('数量应为正整数');
    const unitAdj = round2(num(b.unitAdjYuan));
    if (unitAdj < 0) fail('调减金额不能为负');
    await needStore(tid, b.storeId);
    const product = await needProduct(tid, b.productId);
    if (b.policyId) {
      const p = await db
        .select()
        .from(purPolicies)
        .where(and(eq(purPolicies.id, String(b.policyId)), eq(purPolicies.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('政策不存在或不属于当前商户', 403);
    }
    const totalAdj = round2(unitAdj * qty);
    const hang = b.hangYuan != null && b.hangYuan !== '' ? round2(num(b.hangYuan)) : totalAdj;
    const values: any = {
      tenantId: tid, policyId: b.policyId ? String(b.policyId) : null, title: s(b.title),
      storeId: String(b.storeId), bizType: s(b.bizType) || 'rebate', supplier: s(b.supplier),
      productType: s(b.productType), productId: b.productId ? String(b.productId) : null,
      skuId: b.productId ? String(b.productId) : '', productName: s(b.productName) || product?.name || '',
      spec: s(b.spec) || product?.spec || '', brand: s(b.brand) || product?.brand || '',
      serialNo: s(b.serialNo), unitAdjYuan: moneyStr(unitAdj), qty,
      totalAdjYuan: moneyStr(totalAdj), hangYuan: moneyStr(hang),
    };
    let row: any;
    if (b.id) {
      const cur = await db
        .select()
        .from(purCashbacks)
        .where(and(eq(purCashbacks.id, String(b.id)), eq(purCashbacks.tenantId, tid)))
        .limit(1);
      if (!cur.length) fail('单据不存在', 404);
      if (cur[0].status !== 'draft') fail('仅草稿可编辑');
      const updated = await db.update(purCashbacks).set(values).where(eq(purCashbacks.id, cur[0].id)).returning();
      row = updated[0];
    } else {
      row = (
        await db
          .insert(purCashbacks)
          .values({ ...values, docNo: docNo('FB'), status: 'draft', submitter: req.user?.username ?? '' })
          .returning()
      )[0];
    }
    const names = await storeNames(tid);
    return res.json(cashbackRow(row, names));
  }),
);

purchaseRouter.post(
  '/purchase/set-pur-cashback-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少单据');
    if (!['submit', 'approve', 'reject'].includes(s(b.action))) fail('操作应为 submit/approve/reject');
    const cur = await db
      .select()
      .from(purCashbacks)
      .where(and(eq(purCashbacks.id, String(b.id)), eq(purCashbacks.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('单据不存在', 404);
    const r = cur[0];
    let next: string;
    const patch: any = {};
    if (s(b.action) === 'submit') {
      if (r.status !== 'draft') fail('只有草稿可以提交');
      next = 'pending';
      patch.submittedAt = Date.now();
    } else if (s(b.action) === 'approve') {
      if (r.status !== 'pending') fail('只有待审核的单据可以审核通过');
      next = 'approved';
      patch.auditedAt = Date.now();
    } else {
      if (r.status !== 'pending') fail('只有待审核的单据可以驳回');
      next = 'draft';
    }
    const updated = await db
      .update(purCashbacks)
      .set({ ...patch, status: next })
      .where(eq(purCashbacks.id, r.id))
      .returning();
    const names = await storeNames(tid);
    return res.json(cashbackRow(updated[0], names));
  }),
);

purchaseRouter.post(
  '/purchase/generate-pur-cashback-from-policy',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.policyId) fail('缺少政策');
    if (!b.storeId) fail('请选择门店');
    await needStore(tid, b.storeId);
    const cur = await db
      .select()
      .from(purPolicies)
      .where(and(eq(purPolicies.id, String(b.policyId)), eq(purPolicies.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('政策不存在', 404);
    const p = cur[0];
    const all = await db.select().from(products).where(eq(products.tenantId, tid));
    let list = all;
    if (p.scopeType === 'product' && s(p.scopeValue)) {
      const ids = new Set(s(p.scopeValue).split(/[,，]/).map((x) => x.trim()).filter(Boolean));
      list = all.filter((x) => ids.has(x.id));
    } else if (p.scopeType === 'category' && s(p.scopeValue)) {
      const cats = new Set(s(p.scopeValue).split(/[,，]/).map((x) => x.trim()).filter(Boolean));
      list = all.filter((x) => cats.has(x.category));
    }
    const existing = await db
      .select()
      .from(purCashbacks)
      .where(and(eq(purCashbacks.tenantId, tid), eq(purCashbacks.policyId, p.id), eq(purCashbacks.status, 'draft')));
    const existingPids = new Set(existing.map((x) => x.productId));
    let created = 0;
    let skipped = 0;
    for (const prod of list) {
      if (existingPids.has(prod.id)) {
        skipped += 1;
        continue;
      }
      await db.insert(purCashbacks).values({
        tenantId: tid, docNo: docNo('FB'), policyId: p.id, title: `${p.name} · ${prod.name}`,
        storeId: String(b.storeId), bizType: p.kind, supplier: p.supplier, productType: p.productType,
        productId: prod.id, skuId: prod.id, productName: prod.name, spec: prod.spec || '',
        brand: prod.brand || '', serialNo: '', unitAdjYuan: '0', qty: 1,
        totalAdjYuan: '0', hangYuan: '0', status: 'draft', submitter: req.user?.username ?? '',
      });
      created += 1;
    }
    return res.json({ ok: true, created, skipped });
  }),
);

purchaseRouter.post(
  '/purchase/process-pur-cashback',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少单据');
    const cur = await db
      .select()
      .from(purCashbacks)
      .where(and(eq(purCashbacks.id, String(b.id)), eq(purCashbacks.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('单据不存在', 404);
    const row = cur[0];
    if (row.status !== 'approved') fail('只有已审核的单据可以办理');
    const hang = yuan(row.hangYuan);
    if (hang <= 0) fail('预挂金额为 0，请先编辑单据填写调减金额/预挂金额再办理');
    const now = Date.now();
    const serialList = s(row.serialNo).split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
    const perSerial = serialList.length > 0 && serialList.length === row.qty;
    let serialRows: any[] = [];
    if (perSerial && row.productId) {
      serialRows = await db
        .select()
        .from(serials)
        .where(
          and(
            eq(serials.tenantId, tid), eq(serials.storeId, row.storeId),
            eq(serials.productId, row.productId), eq(serials.status, 'in_stock'),
            inArray(serials.serial, serialList),
          ),
        );
    }
    const serialByImei = new Map(serialRows.map((x) => [x.serial, x]));
    const base: any = {
      tenantId: tid, cashbackId: row.id, docNo: row.docNo, title: row.title,
      storeId: row.storeId, bizType: row.bizType, supplier: row.supplier,
      productType: row.productType, productId: row.productId, skuId: row.skuId,
      productName: row.productName, spec: row.spec, brand: row.brand,
      submitter: row.submitter, processedAt: now,
    };
    let hangCount = 0;
    let billId: string | null = null;
    let costAdj: any = null;
    await db.transaction(async (tx) => {
      if (perSerial) {
        const each = Math.floor((hang * 100) / serialList.length) / 100;
        let assigned = 0;
        for (let i = 0; i < serialList.length; i++) {
          const imei = serialList[i];
          const amt = i === serialList.length - 1 ? round2(hang - assigned) : each;
          assigned = round2(assigned + amt);
          await tx.insert(purHangItems).values({
            ...base, serialId: serialByImei.get(imei)?.id ?? null, imei, qty: 1,
            hangYuan: moneyStr(amt),
          });
          hangCount += 1;
        }
      } else {
        await tx.insert(purHangItems).values({
          ...base, serialId: null, imei: serialList.join(','), qty: row.qty,
          hangYuan: moneyStr(hang),
        });
        hangCount = 1;
      }
      // 供应商应收：按预挂金额生成一张 fin_bills 应收单（口径同分销 syncDistBill）
      const [bill] = await tx
        .insert(finBills)
        .values({
          tenantId: tid,
          storeId: row.storeId,
          partnerId: null,
          partnerName: row.supplier || '',
          kind: 'receivable',
          amount: hang.toFixed(2),
          dueDate: '',
          source: 'purchase',
          sourceId: row.id,
          note: `采购返利/价保 ${row.docNo} · ${row.title}`,
        })
        .returning();
      billId = bill ? bill.id : null;
      // 成本调减（第十八批）：价保/成本调整单办理后调减在库实际成本并留痕；返利单不调成本
      // （返利是达量返还收入，不对应单台成本下降；口径：实际成本 = 采购成本 − 价保 − 成本调整）。
      // 已售出串码/已出库数量不调（历史订单成本快照不回溯），只调当前在库部分。
      if ((row.bizType === 'price' || row.bizType === 'adjust') && row.productId) {
        let unitAdj = yuan(row.unitAdjYuan);
        if (unitAdj <= 0 && hang > 0 && row.qty > 0) unitAdj = round2(hang / row.qty);
        if (unitAdj > 0) {
          const prodRows = await tx.select().from(products).where(eq(products.id, row.productId)).limit(1);
          const prod = prodRows[0];
          if (prod?.serialManaged) {
            // 目标串码：单据列明的优先；未列明时取该店该商品在库最早入库的 qty 台
            let targets: any[] = [];
            if (serialList.length) {
              targets = await tx
                .select()
                .from(serials)
                .where(
                  and(
                    eq(serials.tenantId, tid), eq(serials.storeId, row.storeId),
                    eq(serials.productId, row.productId), eq(serials.status, 'in_stock'),
                    inArray(serials.serial, serialList),
                  ),
                );
            } else {
              targets = await tx
                .select()
                .from(serials)
                .where(
                  and(
                    eq(serials.tenantId, tid), eq(serials.storeId, row.storeId),
                    eq(serials.productId, row.productId), eq(serials.status, 'in_stock'),
                  ),
                )
                .orderBy(serials.createdAt)
                .limit(row.qty);
            }
            let appliedTotal = 0;
            for (const sr of targets) {
              let base = yuan(prod.costPrice);
              if (sr.purchaseId) {
                const pi = await tx
                  .select()
                  .from(purchaseItems)
                  .where(and(eq(purchaseItems.purchaseId, sr.purchaseId), eq(purchaseItems.productId, row.productId)))
                  .limit(1);
                if (pi.length) base = yuan(pi[0].costPrice);
              }
              const prior = await tx
                .select({ a: costAdjustments.amount })
                .from(costAdjustments)
                .where(and(eq(costAdjustments.tenantId, tid), eq(costAdjustments.kind, 'serial'), eq(costAdjustments.serial, sr.serial)));
              const priorSum = prior.reduce((a: number, r: any) => a + num(r.a), 0);
              const before = Math.max(0, round2(base - priorSum));
              const applied = Math.min(unitAdj, before);
              await tx.insert(costAdjustments).values({
                tenantId: tid, storeId: row.storeId, productId: row.productId, kind: 'serial',
                serialId: sr.id, serial: sr.serial, docId: row.id, docNo: row.docNo, bizType: row.bizType,
                qty: 1, unitAmount: moneyStr(applied), amount: moneyStr(applied),
                beforeCost: String(before), afterCost: String(round2(before - applied)),
                createdBy: req.user?.accountId ?? null,
              });
              appliedTotal = round2(appliedTotal + applied);
            }
            costAdj = { mode: 'serial', serials: targets.length, amount: appliedTotal };
          } else if (prod) {
            const stRows = await tx
              .select()
              .from(stock)
              .where(and(eq(stock.tenantId, tid), eq(stock.storeId, row.storeId), eq(stock.productId, row.productId)))
              .limit(1);
            const stockQty = stRows.length ? stRows[0].qty : 0;
            const units = Math.min(row.qty, stockQty);
            if (units > 0) {
              const avg = (await getAvgCost(tx, row.storeId, row.productId)) ?? yuan(prod.costPrice);
              const adjTotal = round2(unitAdj * units);
              const newAvg = Math.max(0, Math.round(((avg * stockQty - adjTotal) / stockQty + Number.EPSILON) * 10000) / 10000);
              const avgRows = await tx
                .select()
                .from(storeAvgCosts)
                .where(and(eq(storeAvgCosts.storeId, row.storeId), eq(storeAvgCosts.productId, row.productId)))
                .limit(1);
              if (avgRows.length) {
                await tx.update(storeAvgCosts).set({ avgCost: String(newAvg), updatedAt: new Date() }).where(eq(storeAvgCosts.id, avgRows[0].id));
              } else {
                await tx.insert(storeAvgCosts).values({ tenantId: tid, storeId: row.storeId, productId: row.productId, avgCost: String(newAvg) });
              }
              await tx.insert(costAdjustments).values({
                tenantId: tid, storeId: row.storeId, productId: row.productId, kind: 'avg',
                serialId: null, serial: '', docId: row.id, docNo: row.docNo, bizType: row.bizType,
                qty: units, unitAmount: moneyStr(unitAdj), amount: moneyStr(adjTotal),
                beforeCost: String(avg), afterCost: String(newAvg),
                createdBy: req.user?.accountId ?? null,
              });
              costAdj = { mode: 'avg', qty: units, amount: adjTotal, avg_from: avg, avg_to: newAvg };
            } else {
              costAdj = { mode: 'avg', qty: 0, amount: 0, note: '该店该商品已无在库数量，未调减成本' };
            }
          }
          if (costAdj) {
            await writeOpLog(tx, {
              tenantId: tid,
              accountId: req.user?.accountId ?? null,
              action: 'cost_adjust',
              targetType: 'pur_cashback',
              targetId: row.id,
              summary: `${row.bizType === 'price' ? '价保单' : '成本调整单'} ${row.docNo} 办理调减成本 ${costAdj.amount ?? 0} 元（${costAdj.mode === 'serial' ? `串码 ${costAdj.serials} 台` : `均价 ${costAdj.avg_from ?? '-'} → ${costAdj.avg_to ?? '-'}`}）`,
            });
          }
        }
      }
      await tx.update(purCashbacks).set({ status: 'processed', processedAt: now, billId }).where(eq(purCashbacks.id, row.id));
    });
    return res.json({ ok: true, hang_items: hangCount, bill_id: billId, cost_adjusted: costAdj });
  }),
);

/* 成本调整记录（第十八批）：价保/成本调整单办理后落地的调减痕迹，可按商品/串码/门店追溯。 */
purchaseRouter.get(
  '/purchase/list-cost-adjustments',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(costAdjustments.tenantId, tid)];
    if (req.query.storeId) conds.push(eq(costAdjustments.storeId, String(req.query.storeId)));
    if (req.query.productId) conds.push(eq(costAdjustments.productId, String(req.query.productId)));
    if (req.query.serial) conds.push(eq(costAdjustments.serial, String(req.query.serial)));
    if (req.query.docId) conds.push(eq(costAdjustments.docId, String(req.query.docId)));
    const rows = await db
      .select()
      .from(costAdjustments)
      .where(and(...conds))
      .orderBy(desc(costAdjustments.createdAt))
      .limit(limitOf(req, 200, 500));
    const names = await storeNames(tid);
    return res.json({
      adjustments: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        product_id: r.productId, kind: r.kind, serial: r.serial,
        doc_no: r.docNo, biz_type: r.bizType, qty: r.qty,
        unit_amount: yuan(r.unitAmount), amount: yuan(r.amount),
        before_cost: r.beforeCost != null ? num(r.beforeCost) : null,
        after_cost: r.afterCost != null ? num(r.afterCost) : null,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 预挂确认 ---------------- */
purchaseRouter.get(
  '/purchase/list-pur-hang-items',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!['rebate', 'price'].includes(s(req.query.bizType))) fail('bizType 应为 rebate 或 price');
    const conds: any[] = [eq(purHangItems.tenantId, tid), eq(purHangItems.bizType, s(req.query.bizType))];
    if (['open', 'done'].includes(s(req.query.status))) conds.push(eq(purHangItems.status, s(req.query.status)));
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purHangItems.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(purHangItems)
      .where(and(...conds))
      .orderBy(desc(purHangItems.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      items: rows.map((r) => ({
        id: r.id, cashback_id: r.cashbackId, doc_no: r.docNo, title: r.title,
        store_id: r.storeId, store_name: names.get(r.storeId) ?? '', biz_type: r.bizType,
        supplier: r.supplier, product_type: r.productType, product_id: r.productId,
        sku_id: r.skuId, product_name: r.productName, spec: r.spec, brand: r.brand,
        serial_id: r.serialId, imei: r.imei, qty: r.qty,
        hang_cents: yuan(r.hangYuan), confirmed_cents: yuan(r.confirmedYuan),
        pending_cents: round2(yuan(r.hangYuan) - yuan(r.confirmedYuan)),
        close_diff_cents: yuan(r.closeDiffYuan), status: r.status, submitter: r.submitter,
        processed_at: r.processedAt ? new Date(r.processedAt).toISOString() : '',
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

purchaseRouter.post(
  '/purchase/confirm-pur-hang',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.items) || !b.items.length) fail('至少要有一笔确认');
    if (b.items.length > 200) fail('单次确认最多 200 笔');
    let count = 0;
    let total = 0;
    await db.transaction(async (tx) => {
      for (const item of b.items) {
        const amount = round2(num(item.amountYuan));
        if (amount <= 0) fail('本次确认金额必须大于 0');
        const cur = await tx
          .select()
          .from(purHangItems)
          .where(and(eq(purHangItems.id, String(item.hangItemId)), eq(purHangItems.tenantId, tid)))
          .limit(1);
        const hang = cur[0];
        if (!hang) fail('预挂明细不存在');
        if (hang.status === 'done') fail(`单号 ${hang.docNo} 的这笔预挂已完结，不能再确认`);
        const pending = round2(yuan(hang.hangYuan) - yuan(hang.confirmedYuan));
        if (amount > pending) fail(`「${hang.productName}」本次确认 ${amount} 超过待确认金额 ${pending}`);
        const newConfirmed = round2(yuan(hang.confirmedYuan) + amount);
        const done = newConfirmed >= yuan(hang.hangYuan);
        await tx
          .update(purHangItems)
          .set({ confirmedYuan: moneyStr(newConfirmed), status: done ? 'done' : 'open' })
          .where(eq(purHangItems.id, hang.id));
        const category = hang.bizType === 'rebate' ? '采购返利确认' : '采购价保确认';
        await postFlow(tx, {
          tenantId: tid, storeId: hang.storeId, accountId: b.accountId ? String(b.accountId) : null,
          direction: 'in', amount, category, sourceType: 'purchase_cashback', sourceId: hang.cashbackId,
          remark: `${hang.docNo} ${hang.productName} 预挂确认 ${amount}`,
        });
        await tx.insert(purHangConfirms).values({
          tenantId: tid, confirmNo: docNo('QR'), hangItemId: hang.id, cashbackId: hang.cashbackId,
          docNo: hang.docNo, title: hang.title, storeId: hang.storeId, bizType: hang.bizType,
          supplier: hang.supplier, productName: hang.productName, spec: hang.spec, skuId: hang.skuId,
          qty: hang.qty, imei: hang.imei, hangYuan: hang.hangYuan, confirmYuan: moneyStr(amount),
          processedAt: hang.processedAt, operator: req.user?.username ?? '', flowId: null,
        });
        count += 1;
        total = round2(total + amount);
      }
    });
    return res.json({ ok: true, count, total_cents: total });
  }),
);

purchaseRouter.post(
  '/purchase/finish-pur-hang',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.ids) || !b.ids.length) fail('请选择要完结的预挂明细');
    let count = 0;
    for (const id of b.ids) {
      const cur = await db
        .select()
        .from(purHangItems)
        .where(and(eq(purHangItems.id, String(id)), eq(purHangItems.tenantId, tid)))
        .limit(1);
      const hang = cur[0];
      if (!hang || hang.status === 'done') continue;
      const diff = round2(yuan(hang.hangYuan) - yuan(hang.confirmedYuan));
      await db
        .update(purHangItems)
        .set({ status: 'done', closeDiffYuan: moneyStr(diff) })
        .where(eq(purHangItems.id, hang.id));
      count += 1;
    }
    return res.json({ ok: true, count });
  }),
);

purchaseRouter.get(
  '/purchase/list-pur-hang-confirms',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!['rebate', 'price'].includes(s(req.query.bizType))) fail('bizType 应为 rebate 或 price');
    const rows = await db
      .select()
      .from(purHangConfirms)
      .where(and(eq(purHangConfirms.tenantId, tid), eq(purHangConfirms.bizType, s(req.query.bizType))))
      .orderBy(desc(purHangConfirms.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      confirms: rows.map((r) => ({
        id: r.id, confirm_no: r.confirmNo, hang_item_id: r.hangItemId, cashback_id: r.cashbackId,
        doc_no: r.docNo, title: r.title, store_id: r.storeId,
        store_name: names.get(r.storeId) ?? '', biz_type: r.bizType, supplier: r.supplier,
        product_name: r.productName, spec: r.spec, sku_id: r.skuId, qty: r.qty, imei: r.imei,
        hang_cents: yuan(r.hangYuan), confirm_cents: yuan(r.confirmYuan), operator: r.operator,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 门店要货与待备货 ---------------- */
purchaseRouter.get(
  '/purchase/list-pur-store-requests',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(purStoreRequests.tenantId, tid)];
    // 门店账号只看本店及授权门店的要货单（第二十五批）
    const scope = scopeStoreIds(req);
    if (scope) conds.push(inArray(purStoreRequests.storeId, scope.length ? scope : ['__none__']));
    if (s(req.query.status)) conds.push(eq(purStoreRequests.status, s(req.query.status)));
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purStoreRequests.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(purStoreRequests)
      .where(and(...conds))
      .orderBy(desc(purStoreRequests.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const out = [];
    for (const r of rows) {
      out.push({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        product_id: r.productId, product_name: r.productName, spec: r.spec, sku_id: r.skuId,
        stat_tag: r.statTag, stock_snapshot: r.stockSnapshot, locked_qty: 0, // 本系统无订单锁定，恒为 0
        request_qty: r.requestQty, approved_qty: r.approvedQty ?? null, status: r.status,
        submitter: r.submitter, auditor: r.auditor, audited_at: r.auditedAt || 0,
        reason: r.reason, audit_note: r.auditNote, note: r.note,
        stock_now: await stockOf(tid, r.storeId, r.productId),
        total_stock: await totalStockOf(tid, r.productId),
        sales_7d: await sevenDayQty(tid, r.productId),
        purchasing_qty: 0, // 无在途采购单据，恒为 0
        transfer_qty: 0, // 无在途调拨单据，恒为 0
        created_at: iso(r.createdAt),
      });
    }
    return res.json({ requests: out });
  }),
);

purchaseRouter.post(
  '/purchase/create-pur-store-request',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId) fail('请选择要货门店');
    if (!b.productId) fail('请选择商品');
    const scope = scopeStoreIds(req);
    if (scope && !scope.includes(String(b.storeId))) fail('门店账号只能为本店或授权门店建要货单', 403);
    const qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 1) fail('要货数量应为正整数');
    await needStore(tid, b.storeId);
    const product = await needProduct(tid, b.productId);
    const snapshot = await stockOf(tid, String(b.storeId), String(b.productId));
    const row = (
      await db
        .insert(purStoreRequests)
        .values({
          tenantId: tid, storeId: String(b.storeId), productId: String(b.productId),
          productName: product.name, spec: product.spec || '', skuId: String(b.productId),
          statTag: s(b.statTag), stockSnapshot: snapshot, lockedQty: 0,
          requestQty: qty, approvedQty: null, status: 'pending',
          submitter: req.user?.username ?? '', auditor: '', auditedAt: 0,
          reason: s(b.reason), auditNote: '', note: s(b.note),
        })
        .returning()
    )[0];
    return res.json({
      id: row.id, store_id: row.storeId, product_id: row.productId,
      product_name: row.productName, request_qty: row.requestQty, status: row.status,
      stock_snapshot: row.stockSnapshot, locked_qty: 0, created_at: iso(row.createdAt),
    });
  }),
);

purchaseRouter.post(
  '/purchase/audit-pur-store-requests',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.ids) || !b.ids.length) fail('请选择要审核的要货单');
    if (!['approve', 'reject'].includes(s(b.decision))) fail('审核决定应为 approve 或 reject');
    const qtyMap = new Map<string, number>();
    if (Array.isArray(b.quantities)) {
      for (const q of b.quantities) qtyMap.set(String(q.id), Number(q.qty) || 0);
    }
    let approved = 0;
    let rejected = 0;
    for (const id of b.ids) {
      const cur = await db
        .select()
        .from(purStoreRequests)
        .where(and(eq(purStoreRequests.id, String(id)), eq(purStoreRequests.tenantId, tid)))
        .limit(1);
      const r = cur[0];
      if (!r || r.status !== 'pending') continue;
      if (s(b.decision) === 'reject') {
        await db
          .update(purStoreRequests)
          .set({ status: 'rejected', auditor: req.user?.username ?? '', auditedAt: Date.now(), auditNote: s(b.auditNote) })
          .where(eq(purStoreRequests.id, r.id));
        rejected += 1;
      } else {
        const aq = qtyMap.get(String(id));
        const approvedQty = aq && aq > 0 ? aq : r.requestQty;
        await db.transaction(async (tx) => {
          await tx
            .update(purStoreRequests)
            .set({ status: 'approved', approvedQty, auditor: req.user?.username ?? '', auditedAt: Date.now(), auditNote: s(b.auditNote) })
            .where(eq(purStoreRequests.id, r.id));
          const prod = await tx.select().from(products).where(eq(products.id, r.productId)).limit(1);
          await tx.insert(purPrepareItems).values({
            tenantId: tid, requestId: r.id, storeId: r.storeId, productId: r.productId,
            productName: r.productName, spec: r.spec, skuId: r.skuId,
            productType: prod[0]?.category ?? '', orderType: '门店要货', statTag: r.statTag,
            demandQty: approvedQty, processedQty: 0, status: 'pending',
            submitter: r.submitter, note: r.note, reason: r.reason, auditNote: s(b.auditNote),
          });
        });
        approved += 1;
      }
    }
    return res.json({ ok: true, approved, rejected });
  }),
);

purchaseRouter.get(
  '/purchase/list-pur-prepare',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(purPrepareItems.tenantId, tid)];
    if (s(req.query.status)) conds.push(eq(purPrepareItems.status, s(req.query.status)));
    const rows = await db
      .select()
      .from(purPrepareItems)
      .where(and(...conds))
      .orderBy(desc(purPrepareItems.createdAt))
      .limit(limitOf(req, 100, 200));
    const names = await storeNames(tid);
    const allStores = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const out = [];
    for (const r of rows) {
      const sources = [];
      for (const st of allStores) {
        if (st.id === r.storeId) continue;
        const q = await stockOf(tid, st.id, r.productId);
        if (q > 0) sources.push({ store_id: st.id, store_name: st.name, qty: q });
      }
      out.push({
        id: r.id, request_id: r.requestId, store_id: r.storeId,
        store_name: names.get(r.storeId) ?? '', product_id: r.productId,
        product_name: r.productName, spec: r.spec, sku_id: r.skuId,
        product_type: r.productType, order_type: r.orderType, stat_tag: r.statTag,
        demand_qty: r.demandQty, processed_qty: r.processedQty,
        pending_qty: Math.max(0, r.demandQty - r.processedQty), status: r.status,
        submitter: r.submitter, note: r.note, reason: r.reason, audit_note: r.auditNote,
        stock_now: await stockOf(tid, r.storeId, r.productId),
        total_stock: await totalStockOf(tid, r.productId),
        sales_7d: await sevenDayQty(tid, r.productId),
        transfer_sources: sources,
        created_at: iso(r.createdAt),
      });
    }
    return res.json({ items: out });
  }),
);

purchaseRouter.post(
  '/purchase/batch-prepare-purchase',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.items) || !b.items.length) fail('请选择待备货记录');
    const purchaseIds: string[] = [];
    const submittedSerials: string[] = []; // 本次提交已处理的串码（跨明细验重）
    let total = 0;
    for (const item of b.items) {
      const cur = await db
        .select()
        .from(purPrepareItems)
        .where(and(eq(purPrepareItems.id, String(item.prepareId)), eq(purPrepareItems.tenantId, tid)))
        .limit(1);
      const prep = cur[0];
      if (!prep || prep.status === 'done') continue;
      const remaining = prep.demandQty - prep.processedQty;
      if (remaining <= 0) continue;
      const prod = await needProduct(tid, prep.productId);
      const imeis: string[] = Array.isArray(item.imeis) ? item.imeis.map((x: any) => normalizeSerial(x)).filter(Boolean) : [];
      if (prod.serialManaged && imeis.length !== remaining) {
        fail(`串号商品 ${prod.name} 须逐台填串号（需 ${remaining} 个，实填 ${imeis.length} 个）`);
      }
      if (prod.serialManaged) {
        // 串码统一校验：格式 → 本次提交内验重 → 与已有档案验重
        assertSerialFormat(imeis);
        assertSerialNoDupInBatch([...submittedSerials, ...imeis]);
        await assertSerialsNotArchived(tid, imeis);
      }
      const cost = yuan(prod.costPrice);
      const pid = await db.transaction(async (tx) => {
        const pur = (
          await tx
            .insert(purchases)
            .values({
              tenantId: tid, storeId: prep.storeId, supplier: s(b.supplier) || '',
              remark: `待备货采购（要货单 ${prep.requestId}）`, totalCost: moneyStr(round2(cost * remaining)),
              createdBy: null,
            })
            .returning()
        )[0];
        await tx.insert(purchaseItems).values({ purchaseId: pur.id, productId: prod.id, qty: remaining, costPrice: moneyStr(cost) });
        await adjustStock(tx, tid, prep.storeId, prod.id, remaining, 'purchase', pur.id, `待备货采购入库 ${pur.id}`);
        await bumpAvgCost(tx, tid, prep.storeId, prod.id, remaining, cost);
        if (prod.serialManaged) {
          for (const imei of imeis) {
            await tx.insert(serials).values({
              tenantId: tid, storeId: prep.storeId, productId: prod.id,
              serial: imei, status: 'in_stock', orderId: null, purchaseId: pur.id,
            });
          }
        }
        const processed = prep.processedQty + remaining;
        await tx
          .update(purPrepareItems)
          .set({ processedQty: processed, status: processed >= prep.demandQty ? 'done' : 'pending' })
          .where(eq(purPrepareItems.id, prep.id));
        return pur.id;
      });
      purchaseIds.push(pid);
      submittedSerials.push(...imeis);
      total = round2(total + cost * remaining);
    }
    return res.json({ ok: true, purchase_ids: purchaseIds, total_cents: total });
  }),
);

purchaseRouter.post(
  '/purchase/batch-prepare-transfer',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.items) || !b.items.length) fail('请选择待备货记录');
    const results: any[] = [];
    for (const item of b.items) {
      const cur = await db
        .select()
        .from(purPrepareItems)
        .where(and(eq(purPrepareItems.id, String(item.prepareId)), eq(purPrepareItems.tenantId, tid)))
        .limit(1);
      const prep = cur[0];
      if (!prep || prep.status === 'done') continue;
      const remaining = prep.demandQty - prep.processedQty;
      if (remaining <= 0) continue;
      const prod = await needProduct(tid, prep.productId);
      // 调出门店：指定优先，否则取库存最多的一家（不含要货门店）
      let fromStoreId: string | null = item.fromStoreId ? String(item.fromStoreId) : null;
      if (fromStoreId) await needStore(tid, fromStoreId);
      if (!fromStoreId) {
        const allStores = await db.select().from(stores).where(eq(stores.tenantId, tid));
        let best = 0;
        for (const st of allStores) {
          if (st.id === prep.storeId) continue;
          const q = await stockOf(tid, st.id, prod.id);
          if (q > best) {
            best = q;
            fromStoreId = st.id;
          }
        }
      }
      if (!fromStoreId) {
        results.push({ prepare_id: prep.id, moved_qty: 0, note: '无可调拨来源门店' });
        continue;
      }
      const avail = await stockOf(tid, fromStoreId, prod.id);
      const moveQty = Math.min(remaining, avail); // 库存不足时按现有量部分调拨
      if (moveQty <= 0) {
        results.push({ prepare_id: prep.id, moved_qty: 0, note: '来源门店无库存' });
        continue;
      }
      await db.transaction(async (tx) => {
        if (prod.serialManaged) {
          // 选串过滤（P4，与配串/调拨同口径）：业务态须为空、排除被待确认单据锁定的串码、
          // 陈列机禁调拨开关开启时跳过陈列机；可选台数不足直接报错并说明缺口
          const locked = await lockedSerialSetCommon(tx, tid);
          const noTransferDisplay = await displayNoTransfer(tx, tid);
          const allInStock = await tx
            .select()
            .from(serials)
            .where(
              and(
                eq(serials.tenantId, tid), eq(serials.storeId, fromStoreId!),
                eq(serials.productId, prod.id), eq(serials.status, 'in_stock'),
                eq(serials.bizStatus, ''),
              ),
            )
            .orderBy(serials.createdAt);
          const eligible = allInStock.filter(
            (r) => !locked.has(r.serial) && !(noTransferDisplay && (r.unitType ?? 'sale') === 'display'),
          );
          if (eligible.length < moveQty) {
            fail(`「${prod.name}」来源门店可调拨串码不足：需要 ${moveQty} 台，可调拨 ${eligible.length} 台，缺口 ${moveQty - eligible.length} 台（业务态隔离、已被单据锁定或陈列机禁调拨的串码不能调拨）`);
          }
          const inStock = eligible.slice(0, moveQty);
          for (const sn of inStock) {
            await tx.update(serials).set({ storeId: prep.storeId }).where(eq(serials.id, sn.id));
          }
        }
        await adjustStock(tx, tid, fromStoreId!, prod.id, -moveQty, 'transfer_out', prep.id, `待备货调拨出库 → ${prep.storeId}`);
        await adjustStock(tx, tid, prep.storeId, prod.id, moveQty, 'transfer_in', prep.id, `待备货调拨入库 ← ${fromStoreId}`);
        // 调入店均价按调出店均价加权（第十七批，与调拨确认流同口径）
        const srcAvg = await getAvgCost(tx, fromStoreId!, prod.id);
        if (srcAvg != null) await bumpAvgCost(tx, tid, prep.storeId, prod.id, moveQty, srcAvg);
        const processed = prep.processedQty + moveQty;
        await tx
          .update(purPrepareItems)
          .set({ processedQty: processed, status: processed >= prep.demandQty ? 'done' : 'pending' })
          .where(eq(purPrepareItems.id, prep.id));
      });
      results.push({ prepare_id: prep.id, moved_qty: moveQty, from_store_id: fromStoreId });
    }
    return res.json({ ok: true, results });
  }),
);

purchaseRouter.post(
  '/purchase/delete-pur-prepare',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.ids) || !b.ids.length) fail('请选择要删除的待备货记录');
    let count = 0;
    for (const id of b.ids) {
      const deleted = await db
        .delete(purPrepareItems)
        .where(and(eq(purPrepareItems.id, String(id)), eq(purPrepareItems.tenantId, tid)))
        .returning();
      count += deleted.length;
    }
    return res.json({ ok: true, deleted: count });
  }),
);

purchaseRouter.get(
  '/purchase/list-transfer-sources',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.tenantId, tid), eq(stockMovements.type, 'transfer_out')))
      .orderBy(desc(stockMovements.createdAt))
      .limit(limitOf(req, 50, 100));
    const names = await storeNames(tid);
    const prodMap = new Map((await db.select().from(products).where(eq(products.tenantId, tid))).map((p) => [p.id, p]));
    return res.json({
      items: rows.map((r) => ({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        product_id: r.productId, product_name: prodMap.get(r.productId)?.name ?? '',
        qty: Math.abs(r.qtyChange), ref_id: r.refId, remark: r.remark,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* 要货单编辑/撤销（第十一批）：仅 pending 可改数量/原因、可撤销；已审核的走审核流结果。 */
purchaseRouter.post(
  '/purchase/update-pur-store-request',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('请选择要货单');
    const rows = await db
      .select()
      .from(purStoreRequests)
      .where(and(eq(purStoreRequests.id, String(b.id)), eq(purStoreRequests.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('要货单不存在');
    const r = rows[0];
    const scopeU = scopeStoreIds(req);
    if (scopeU && !scopeU.includes(r.storeId)) fail('门店账号只能编辑本店或授权门店的要货单', 403);
    if (r.status !== 'pending') fail('只有待审核的要货单可以编辑；已审核的请联系审核人处理');
    const set: any = {};
    if (b.qty != null) {
      const qty = Number(b.qty);
      if (!Number.isInteger(qty) || qty < 1) fail('要货数量应为正整数');
      set.requestQty = qty;
    }
    if (b.reason != null) set.reason = s(b.reason);
    if (b.note != null) set.note = s(b.note);
    if (!Object.keys(set).length) fail('没有要修改的字段');
    await db.update(purStoreRequests).set(set).where(eq(purStoreRequests.id, r.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: req.user?.accountId ?? null,
      action: 'edit',
      targetType: 'pur_store_request',
      targetId: r.id,
      summary: `编辑要货单（${r.productName}）：${Object.keys(set).join('、')}`,
    });
    return res.json({ ok: true });
  }),
);

purchaseRouter.post(
  '/purchase/cancel-pur-store-request',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('请选择要货单');
    const rows = await db
      .select()
      .from(purStoreRequests)
      .where(and(eq(purStoreRequests.id, String(b.id)), eq(purStoreRequests.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('要货单不存在');
    const r = rows[0];
    const scopeC = scopeStoreIds(req);
    if (scopeC && !scopeC.includes(r.storeId)) fail('门店账号只能撤销本店或授权门店的要货单', 403);
    if (r.status !== 'pending') fail('只有待审核的要货单可以撤销');
    await db.update(purStoreRequests).set({ status: 'cancelled' }).where(eq(purStoreRequests.id, r.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: req.user?.accountId ?? null,
      action: 'cancel',
      targetType: 'pur_store_request',
      targetId: r.id,
      summary: `撤销要货单（${r.productName} × ${r.requestQty}）`,
    });
    return res.json({ ok: true });
  }),
);
