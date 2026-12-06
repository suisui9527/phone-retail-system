/**
 * assets.ts — 资产模块（v26 同步，19 + 平台汇总 1 = 20 个接口）。
 * 挂载方式（由统筹在 routes.ts 做）：app.use('/api', assetsRouter)，本文件内路径已含 /assets 前缀。
 * 金额单位：出入参一律用元（number，保留 2 位小数）；规格书中 *_cents 命名的响应字段值也为元，
 * 与 artifact 的“分”单位不同（边界已 ÷100 换算），见 ENDPOINTS-assets.md。
 * 折旧口径（附录 F 疑点 10）：直线法，月折旧 =（原值 − 残值）/（年限 × 12），购入当月不提、次月起提；
 * 前 n−1 月取整月额、最后一月补足差额；同一资产同一月份只计提一次。
 * 记账统一走 postFlow（common.ts 占位实现，财务模块落地前调用会抛错并回滚事务，见文档说明）。
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { assertStoreInTenant, err, num, requireAuth, round2 } from '../auth';
import { db } from '../db';
import {
  assetChanges,
  assetDepreciations,
  assetProducts,
  assetSales,
  fixedAssets,
  officeMovements,
  officeSupplies,
  officeUsages,
  stores,
  tenants,
} from '../db/schema';
import { fail, postFlow, tenant, wrap } from './common';

export const assetsRouter = express.Router();
assetsRouter.use(requireAuth);

const s = (v: any): string => String(v ?? '').trim();
const iso = (d: any): string => (d ? new Date(d).toISOString() : '');
const yuan = (v: any): number => round2(num(v));
const moneyStr = (v: any): string => String(round2(num(v)));
function limitOf(req: Request, def: number, max: number): number {
  const n = Number(req.query.limit ?? (req.body || {}).limit ?? def);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
}
function boolOf(v: any, def: boolean): boolean {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true' || v === '1';
  return !!v;
}
async function storeNames(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}
async function needStore(tid: string, storeId: any): Promise<void> {
  if (!storeId) return;
  if (!(await assertStoreInTenant(String(storeId), tid))) fail('门店不属于当前商户', 403);
}
function superOnly(req: Request, res: Response): boolean {
  if (!req.user) {
    err(res, 401, '请先登录');
    return false;
  }
  if (req.user.role !== 'super_admin') {
    err(res, 403, '仅平台超级管理员可操作');
    return false;
  }
  return true;
}
/** 资产累计折旧（元）：由 asset_depreciations 明细实时汇总。 */
async function accruedMap(tid: string): Promise<Map<string, number>> {
  const rows = await db.select().from(assetDepreciations).where(eq(assetDepreciations.tenantId, tid));
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.assetId, round2((m.get(r.assetId) ?? 0) + yuan(r.amountYuan)));
  return m;
}
function fixedAssetRow(r: any, accrued: number, names: Map<string, string>) {
  const original = yuan(r.originalYuan);
  return {
    id: r.id, product_id: r.productId, name: r.name, category: r.category,
    purchase_date: r.purchaseDate, original_cents: original, life_years: r.lifeYears,
    residual_bp: r.residualBp, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
    custodian_name: r.custodianName, status: r.status, account_id: r.accountId,
    note: r.note, accrued_cents: round2(accrued), net_cents: round2(original - accrued),
    created_at: iso(r.createdAt),
  };
}
/** 直线法月折旧额（元）：第 k 个月（k 从 1 计，购入次月为第 1 个月）；前 n−1 月取整月额，最后一月补差。 */
function depMonthAmount(originalYuan: number, residualBp: number, lifeYears: number, k: number): number {
  const months = lifeYears * 12;
  if (months <= 0 || k < 1 || k > months) return 0;
  const residual = Math.round((originalYuan * residualBp) / 10000 * 100) / 100;
  const depreciable = round2(originalYuan - residual);
  const monthly = Math.floor(depreciable * 100 / months) / 100;
  return k < months ? monthly : round2(depreciable - monthly * (months - 1));
}
/** 购入月到指定月份之间应计提的月数（购入当月不提）。 */
function depMonthsElapsed(purchaseDate: string, throughPeriod: string): number {
  const [py = 0, pm = 0] = purchaseDate.split('-').map(Number);
  const [ty = 0, tm = 0] = throughPeriod.split('-').map(Number);
  if (!py || !pm || !ty || !tm) return 0;
  return Math.max(0, (ty - py) * 12 + (tm - pm));
}
function addMonthsYM(ym: string, n: number): string {
  const [y = 1970, m = 1] = ym.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/* ---------------- 资产商品目录 ---------------- */
assetsRouter.get(
  '/assets/list-asset-products',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const kind = s(req.query.kind);
    if (!['fixed', 'office'].includes(kind)) fail('kind 应为 fixed 或 office');
    const rows = await db
      .select()
      .from(assetProducts)
      .where(and(eq(assetProducts.tenantId, tid), eq(assetProducts.kind, kind)))
      .orderBy(assetProducts.createdAt);
    const includeInactive = boolOf(req.query.includeInactive, true);
    return res.json({
      products: rows
        .filter((r) => includeInactive || r.active)
        .map((r) => ({
          id: r.id, kind: r.kind, name: r.name, category: r.category, spec: r.spec,
          unit: r.unit, ref_price_cents: yuan(r.refPriceYuan), active: r.active,
          created_at: iso(r.createdAt),
        })),
    });
  }),
);

assetsRouter.post(
  '/assets/save-asset-product',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!['fixed', 'office'].includes(s(b.kind))) fail('kind 应为 fixed 或 office');
    if (!s(b.name)) fail('请填写商品名称');
    if (!s(b.unit)) fail('请填写单位');
    const values: any = {
      tenantId: tid, kind: s(b.kind), name: s(b.name), category: s(b.category),
      spec: s(b.spec), unit: s(b.unit), refPriceYuan: moneyStr(b.refPriceYuan),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(assetProducts)
        .set(values)
        .where(and(eq(assetProducts.id, String(b.id)), eq(assetProducts.tenantId, tid)))
        .returning();
      if (!updated.length) fail('资产商品不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(assetProducts).values(values).returning())[0];
    }
    return res.json({
      product: {
        id: row.id, kind: row.kind, name: row.name, category: row.category, spec: row.spec,
        unit: row.unit, ref_price_cents: yuan(row.refPriceYuan), active: row.active,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

assetsRouter.post(
  '/assets/set-asset-product-active',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少资产商品');
    const updated = await db
      .update(assetProducts)
      .set({ active: !!b.active })
      .where(and(eq(assetProducts.id, String(b.id)), eq(assetProducts.tenantId, tid)))
      .returning();
    if (!updated.length) fail('资产商品不存在', 404);
    const row = updated[0];
    return res.json({
      product: {
        id: row.id, kind: row.kind, name: row.name, category: row.category, spec: row.spec,
        unit: row.unit, ref_price_cents: yuan(row.refPriceYuan), active: row.active,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

/* ---------------- 固定资产 ---------------- */
assetsRouter.post(
  '/assets/register-fixed-asset',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写资产名称');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s(b.purchaseDate))) fail('购入日期格式应为 YYYY-MM-DD');
    const original = round2(num(b.originalYuan));
    if (original < 0) fail('原值不能为负');
    const lifeYears = Number(b.lifeYears);
    if (!Number.isInteger(lifeYears) || lifeYears < 1 || lifeYears > 50) fail('使用年限应为 1-50 年');
    const residualBp = b.residualBp != null ? Number(b.residualBp) : 500;
    if (!Number.isInteger(residualBp) || residualBp < 0 || residualBp > 10000) fail('残值率应为 0-10000 之间的整数（万分比，10000 = 100%）');
    if (!b.storeId) fail('请选择门店');
    await needStore(tid, b.storeId);
    if (b.productId) {
      const p = await db
        .select()
        .from(assetProducts)
        .where(and(eq(assetProducts.id, String(b.productId)), eq(assetProducts.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('资产商品不存在或不属于当前商户', 403);
    }
    const asset = await db.transaction(async (tx) => {
      const inserted = (
        await tx
          .insert(fixedAssets)
          .values({
            tenantId: tid, productId: b.productId ? String(b.productId) : null,
            name: s(b.name), category: s(b.category), purchaseDate: s(b.purchaseDate),
            originalYuan: moneyStr(original), lifeYears,
            residualBp,
            storeId: String(b.storeId), custodianName: s(b.custodianName), status: 'in_use',
            accountId: b.accountId ? String(b.accountId) : null, note: s(b.note),
          })
          .returning()
      )[0];
      await tx.insert(assetChanges).values({
        tenantId: tid, assetId: inserted.id, assetName: inserted.name, type: 'purchase',
        fromStoreId: null, toStoreId: inserted.storeId, detail: '购入登记',
        amountYuan: moneyStr(original),
      });
      if (original > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: String(b.storeId),
          accountId: b.accountId ? String(b.accountId) : null,
          direction: 'out', amount: original, category: '资产购入',
          sourceType: 'asset', sourceId: inserted.id, remark: `购入固定资产 ${s(b.name)}`,
        });
      }
      return inserted;
    });
    const names = await storeNames(tid);
    return res.json({ asset: fixedAssetRow(asset, 0, names) });
  }),
);

assetsRouter.get(
  '/assets/list-fixed-assets',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(fixedAssets.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(fixedAssets.storeId, String(req.query.storeId)));
    if (s(req.query.status)) conds.push(eq(fixedAssets.status, s(req.query.status)));
    if (s(req.query.category)) conds.push(eq(fixedAssets.category, s(req.query.category)));
    const rows = await db
      .select()
      .from(fixedAssets)
      .where(and(...conds))
      .orderBy(desc(fixedAssets.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    const accrued = await accruedMap(tid);
    return res.json({ assets: rows.map((r) => fixedAssetRow(r, accrued.get(r.id) ?? 0, names)) });
  }),
);

assetsRouter.get(
  '/assets/list-my-fixed-assets',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    // 保管人姓名与登录账号姓名一致（登录账号即 req.user.username）
    const custodian = req.user?.username ?? '';
    const rows = await db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.tenantId, tid), eq(fixedAssets.custodianName, custodian)))
      .orderBy(desc(fixedAssets.createdAt));
    const names = await storeNames(tid);
    const accrued = await accruedMap(tid);
    const live = rows.filter((r) => ['in_use', 'idle', 'repair'].includes(r.status));
    return res.json({
      assets: live.map((r) => fixedAssetRow(r, accrued.get(r.id) ?? 0, names)),
      custodian_name: custodian,
    });
  }),
);

assetsRouter.post(
  '/assets/post-depreciation',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!/^\d{4}-\d{2}$/.test(s(b.period))) fail('计提月份格式应为 YYYY-MM');
    const period = s(b.period);
    // 折旧只能计提到当前月份，不能提到未来月（A-1）
    const nowD = new Date();
    const curPeriod = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}`;
    if (period > curPeriod) fail(`计提月份 ${period} 不能晚于当前月份 ${curPeriod}`);
    const assets = await db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.tenantId, tid)));
    const live = assets.filter((a) => ['in_use', 'idle', 'repair'].includes(a.status));
    let postedRows = 0;
    let postedYuan = 0;
    let touched = 0;
    for (const a of live) {
      const totalMonths = a.lifeYears * 12;
      if (totalMonths <= 0 || s(a.purchaseDate).length < 7) continue;
      const elapsed = Math.min(depMonthsElapsed(a.purchaseDate, period), totalMonths);
      if (elapsed <= 0) continue;
      const existing = await db
        .select()
        .from(assetDepreciations)
        .where(and(eq(assetDepreciations.tenantId, tid), eq(assetDepreciations.assetId, a.id)));
      if (existing.length >= elapsed) continue; // 重复点击不重复计提
      const purchaseYM = a.purchaseDate.slice(0, 7);
      const original = yuan(a.originalYuan);
      let sum = 0;
      let count = 0;
      await db.transaction(async (tx) => {
        for (let k = existing.length + 1; k <= elapsed; k++) {
          const amt = depMonthAmount(original, a.residualBp, a.lifeYears, k);
          if (amt <= 0) continue;
          await tx.insert(assetDepreciations).values({
            tenantId: tid, assetId: a.id, assetName: a.name, storeId: a.storeId,
            period: addMonthsYM(purchaseYM, k), amountYuan: moneyStr(amt),
          });
          sum = round2(sum + amt);
          count += 1;
        }
        if (count > 0) {
          await postFlow(tx, {
            tenantId: tid, storeId: a.storeId, accountId: null,
            direction: 'out', amount: sum, category: '固定资产折旧',
            sourceType: 'asset_dep', sourceId: a.id,
            remark: `计提至 ${period} · 本次 ${count} 个月 · ${a.name}`,
          });
        }
      });
      if (count > 0) {
        postedRows += count;
        postedYuan = round2(postedYuan + sum);
        touched += 1;
      }
    }
    return res.json({ posted_rows: postedRows, posted_cents: postedYuan, asset_count: touched });
  }),
);

assetsRouter.get(
  '/assets/list-asset-depreciations',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(assetDepreciations.tenantId, tid)];
    if (req.query.assetId) conds.push(eq(assetDepreciations.assetId, String(req.query.assetId)));
    if (s(req.query.period)) conds.push(eq(assetDepreciations.period, s(req.query.period)));
    const all = await db.select().from(assetDepreciations).where(and(...conds));
    const rows = await db
      .select()
      .from(assetDepreciations)
      .where(and(...conds))
      .orderBy(desc(assetDepreciations.createdAt))
      .limit(limitOf(req, 200, 500));
    const names = await storeNames(tid);
    return res.json({
      rows: rows.map((r) => ({
        id: r.id, asset_id: r.assetId, asset_name: r.assetName,
        store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        period: r.period, amount_cents: yuan(r.amountYuan), created_at: iso(r.createdAt),
      })),
      total_cents: round2(all.reduce((a, r) => a + yuan(r.amountYuan), 0)),
    });
  }),
);

assetsRouter.post(
  '/assets/change-fixed-asset',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.assetId) fail('缺少固定资产');
    if (!['transfer', 'repair', 'repair_done', 'scrap', 'status'].includes(s(b.type))) fail('变动类型不正确');
    const rows = await db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, String(b.assetId)), eq(fixedAssets.tenantId, tid)))
      .limit(1);
    const a = rows[0];
    if (!a) fail('固定资产不存在或不属于当前商户', 404);
    if (a.status === 'scrapped' || a.status === 'sold') fail('该资产已报废或已售出，不能再变动');
    const accrued = await accruedMap(tid);
    const acc = accrued.get(a.id) ?? 0;
    const net = round2(yuan(a.originalYuan) - acc);
    let patch: any = {};
    let changeAmount = 0;
    let changeDetail = s(b.detail);
    if (s(b.type) === 'transfer') {
      if (!b.toStoreId) fail('请选择调入的门店');
      await needStore(tid, b.toStoreId);
      if (String(b.toStoreId) === a.storeId) fail('调入门店与当前门店相同');
      patch = { storeId: String(b.toStoreId) };
      changeDetail = changeDetail || '门店调拨';
    } else if (s(b.type) === 'repair') {
      if (a.status === 'repair') fail('该资产已在维修中');
      patch = { status: 'repair' };
      changeDetail = changeDetail || '送修';
    } else if (s(b.type) === 'repair_done') {
      if (a.status !== 'repair') fail('该资产不在维修中');
      patch = { status: 'in_use' };
      changeAmount = round2(num(b.costYuan));
      changeDetail = changeDetail || '维修完成';
    } else if (s(b.type) === 'scrap') {
      patch = { status: 'scrapped' };
      changeAmount = net;
      changeDetail = changeDetail || '报废';
    } else {
      if (!['in_use', 'idle'].includes(s(b.statusTarget))) fail('请选择目标状态');
      if (a.status === 'repair') fail('维修中的资产不能直接改状态，请先完成维修');
      patch = { status: s(b.statusTarget) };
      changeDetail = changeDetail || (s(b.statusTarget) === 'idle' ? '设为闲置' : '重新启用');
    }
    const updated = await db.transaction(async (tx) => {
      // 条件更新（A-3）：状态须仍非终态，抢不到说明已被报废/售出，整单回滚
      const updRows = await tx
        .update(fixedAssets)
        .set(patch)
        .where(and(eq(fixedAssets.id, a.id), sql`${fixedAssets.status} NOT IN ('scrapped', 'sold')`))
        .returning();
      if (!updRows.length) fail('该资产已报废或已售出，不能再变动');
      const row = updRows[0];
      await tx.insert(assetChanges).values({
        tenantId: tid, assetId: a.id, assetName: a.name, type: s(b.type),
        fromStoreId: a.storeId, toStoreId: s(b.type) === 'transfer' ? String(b.toStoreId) : a.storeId,
        detail: changeDetail, amountYuan: moneyStr(changeAmount),
      });
      if (s(b.type) === 'repair_done' && changeAmount > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: a.storeId, accountId: b.accountId ? String(b.accountId) : null,
          direction: 'out', amount: changeAmount, category: '资产维修支出',
          sourceType: 'asset', sourceId: a.id, remark: `${a.name}：${changeDetail}`,
        });
      }
      if (s(b.type) === 'scrap' && net > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: a.storeId, accountId: null,
          direction: 'out', amount: net, category: '资产报废损失',
          sourceType: 'asset', sourceId: a.id,
          remark: `报废核销净值（原值 ${yuan(a.originalYuan)} − 累计折旧 ${acc}）`,
        });
      }
      return row;
    });
    const names = await storeNames(tid);
    return res.json({ asset: fixedAssetRow(updated, acc, names) });
  }),
);

assetsRouter.post(
  '/assets/sell-fixed-asset',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.assetId) fail('缺少固定资产');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s(b.saleDate))) fail('出售日期格式应为 YYYY-MM-DD');
    const price = round2(num(b.priceYuan));
    if (price < 0) fail('售价不能为负');
    const rows = await db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, String(b.assetId)), eq(fixedAssets.tenantId, tid)))
      .limit(1);
    const a = rows[0];
    if (!a) fail('固定资产不存在或不属于当前商户', 404);
    if (a.status === 'scrapped' || a.status === 'sold') fail('该资产已报废或已售出，不能再出售');
    const accrued = await accruedMap(tid);
    const acc = accrued.get(a.id) ?? 0;
    const net = round2(yuan(a.originalYuan) - acc);
    const sale = await db.transaction(async (tx) => {
      // 条件更新（A-3）：状态须仍非终态，抢不到说明已被报废/售出，整单回滚
      const updRows = await tx
        .update(fixedAssets)
        .set({ status: 'sold' })
        .where(and(eq(fixedAssets.id, a.id), sql`${fixedAssets.status} NOT IN ('scrapped', 'sold')`))
        .returning();
      if (!updRows.length) fail('该资产已报废或已售出，不能再出售');
      await tx.insert(assetChanges).values({
        tenantId: tid, assetId: a.id, assetName: a.name, type: 'sale',
        fromStoreId: a.storeId, toStoreId: a.storeId, detail: '售出', amountYuan: moneyStr(price),
      });
      const inserted = (
        await tx
          .insert(assetSales)
          .values({
            tenantId: tid, assetId: a.id, assetName: a.name, storeId: a.storeId,
            saleDate: s(b.saleDate), priceYuan: moneyStr(price), bookValueYuan: moneyStr(net),
            buyer: s(b.buyer), accountId: b.accountId ? String(b.accountId) : null, note: s(b.note),
          })
          .returning()
      )[0];
      if (price > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: a.storeId, accountId: b.accountId ? String(b.accountId) : null,
          direction: 'in', amount: price, category: '资产售出收入',
          sourceType: 'asset_sale', sourceId: inserted.id,
          remark: `出售固定资产 ${a.name}（净值 ${net}）`,
        });
      }
      return inserted;
    });
    return res.json({
      sale: {
        id: sale.id, asset_id: sale.assetId, asset_name: sale.assetName, store_id: sale.storeId,
        sale_date: sale.saleDate, price_cents: yuan(sale.priceYuan), book_value_cents: yuan(sale.bookValueYuan),
        buyer: sale.buyer, account_id: sale.accountId, note: sale.note, created_at: iso(sale.createdAt),
      },
    });
  }),
);

assetsRouter.get(
  '/assets/list-asset-changes',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(assetChanges.tenantId, tid)];
    if (req.query.assetId) conds.push(eq(assetChanges.assetId, String(req.query.assetId)));
    if (s(req.query.type)) conds.push(eq(assetChanges.type, s(req.query.type)));
    const rows = await db
      .select()
      .from(assetChanges)
      .where(and(...conds))
      .orderBy(desc(assetChanges.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      changes: rows.map((r) => ({
        id: r.id, asset_id: r.assetId, asset_name: r.assetName, type: r.type,
        from_store_id: r.fromStoreId, from_store_name: r.fromStoreId ? (names.get(r.fromStoreId) ?? '') : '',
        to_store_id: r.toStoreId, to_store_name: r.toStoreId ? (names.get(r.toStoreId) ?? '') : '',
        detail: r.detail, amount_cents: yuan(r.amountYuan), created_at: iso(r.createdAt),
      })),
    });
  }),
);

assetsRouter.get(
  '/assets/list-asset-sales',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(assetSales)
      .where(eq(assetSales.tenantId, tid))
      .orderBy(desc(assetSales.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      sales: rows.map((r) => ({
        id: r.id, asset_id: r.assetId, asset_name: r.assetName,
        store_id: r.storeId, store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        sale_date: r.saleDate, price_cents: yuan(r.priceYuan), book_value_cents: yuan(r.bookValueYuan),
        buyer: r.buyer, account_id: r.accountId, note: r.note, created_at: iso(r.createdAt),
      })),
      total_price_cents: round2(rows.reduce((a, r) => a + yuan(r.priceYuan), 0)),
    });
  }),
);

/* ---------------- 办公用品 ---------------- */
assetsRouter.get(
  '/assets/list-office-supplies',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(officeSupplies.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(officeSupplies.storeId, String(req.query.storeId)));
    const rows = await db
      .select()
      .from(officeSupplies)
      .where(and(...conds))
      .orderBy(desc(officeSupplies.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      supplies: rows.map((r) => ({
        id: r.id, product_id: r.productId, name: r.name, spec: r.spec,
        store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        qty: r.qty, price_cents: yuan(r.priceYuan),
        value_cents: round2(r.qty * yuan(r.priceYuan)), created_at: iso(r.createdAt),
      })),
      total_value_cents: round2(rows.reduce((a, r) => a + r.qty * yuan(r.priceYuan), 0)),
    });
  }),
);

assetsRouter.post(
  '/assets/register-office-supply',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.name)) fail('请填写用品名称');
    if (!b.storeId) fail('请选择存放门店');
    const qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 1) fail('入库数量应为正整数');
    const price = round2(num(b.priceYuan));
    await needStore(tid, b.storeId);
    if (b.productId) {
      const p = await db
        .select()
        .from(assetProducts)
        .where(and(eq(assetProducts.id, String(b.productId)), eq(assetProducts.tenantId, tid)))
        .limit(1);
      if (!p.length) fail('资产商品不存在或不属于当前商户', 403);
    }
    const supply = await db.transaction(async (tx) => {
      const inserted = (
        await tx
          .insert(officeSupplies)
          .values({
            tenantId: tid, productId: b.productId ? String(b.productId) : null,
            name: s(b.name), spec: s(b.spec), storeId: String(b.storeId),
            qty, priceYuan: moneyStr(price),
          })
          .returning()
      )[0];
      await tx.insert(officeMovements).values({
        tenantId: tid, supplyId: inserted.id, supplyName: inserted.name,
        storeId: String(b.storeId), type: 'in', qtyDelta: qty, qtyAfter: qty, note: '登记入库',
      });
      const total = round2(qty * price);
      if (b.accountId && total > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: String(b.storeId), accountId: String(b.accountId),
          direction: 'out', amount: total, category: '办公用品购入',
          sourceType: 'office', sourceId: inserted.id, remark: `购入办公用品 ${s(b.name)} × ${qty}`,
        });
      }
      return inserted;
    });
    return res.json({
      supply: {
        id: supply.id, product_id: supply.productId, name: supply.name, spec: supply.spec,
        store_id: supply.storeId, qty: supply.qty, price_cents: yuan(supply.priceYuan),
        created_at: iso(supply.createdAt),
      },
    });
  }),
);

assetsRouter.post(
  '/assets/adjust-office-supply',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.supplyId) fail('缺少办公用品');
    if (!['restock', 'stocktake', 'loss'].includes(s(b.type))) fail('调整类型应为 restock/stocktake/loss');
    const qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 0) fail('数量应为非负整数');
    const rows = await db
      .select()
      .from(officeSupplies)
      .where(and(eq(officeSupplies.id, String(b.supplyId)), eq(officeSupplies.tenantId, tid)))
      .limit(1);
    const sup = rows[0];
    if (!sup) fail('办公用品不存在或不属于当前商户', 404);
    const updated = await db.transaction(async (tx) => {
      // 事务内重读现值再计算（A-2）：避免用事务外的旧库存算出绝对值覆盖并发更新；
      // 更新带旧值条件（乐观锁），抢不到说明库存刚被改动，整单回滚报错
      const curRows = await tx
        .select()
        .from(officeSupplies)
        .where(and(eq(officeSupplies.id, sup.id), eq(officeSupplies.tenantId, tid)))
        .limit(1);
      const cur = curRows[0];
      if (!cur) fail('办公用品不存在或不属于当前商户', 404);
      let newQty = cur.qty;
      let delta = 0;
      let moveType: 'in' | 'stocktake' | 'loss' = 'in';
      if (s(b.type) === 'restock') {
        newQty = cur.qty + qty;
        delta = qty;
        moveType = 'in';
      } else if (s(b.type) === 'stocktake') {
        newQty = qty; // 按盘点数校准
        delta = qty - cur.qty;
        moveType = 'stocktake';
      } else {
        if (qty > cur.qty) fail('报损数量超过当前库存');
        newQty = cur.qty - qty;
        delta = -qty;
        moveType = 'loss';
      }
      const updRows = await tx
        .update(officeSupplies)
        .set({ qty: newQty })
        .where(and(eq(officeSupplies.id, sup.id), eq(officeSupplies.qty, cur.qty)))
        .returning();
      if (!updRows.length) fail('库存刚被其他操作改动，请刷新后重试');
      const row = updRows[0];
      // qtyAfter 用更新后同事务回查的真实值
      const afterRows = await tx.select().from(officeSupplies).where(eq(officeSupplies.id, sup.id)).limit(1);
      const qtyAfter = afterRows.length ? afterRows[0].qty : row.qty;
      await tx.insert(officeMovements).values({
        tenantId: tid, supplyId: sup.id, supplyName: sup.name, storeId: sup.storeId,
        type: moveType, qtyDelta: delta, qtyAfter, note: s(b.note),
      });
      if (s(b.type) === 'restock' && b.accountId && delta > 0) {
        const total = round2(delta * yuan(sup.priceYuan));
        if (total > 0) {
          await postFlow(tx, {
            tenantId: tid, storeId: sup.storeId, accountId: String(b.accountId),
            direction: 'out', amount: total, category: '办公用品购入',
            sourceType: 'office', sourceId: sup.id, remark: `补入库办公用品 ${sup.name} × ${delta}`,
          });
        }
      }
      return row;
    });
    return res.json({
      supply: {
        id: updated.id, product_id: updated.productId, name: updated.name, spec: updated.spec,
        store_id: updated.storeId, qty: updated.qty, price_cents: yuan(updated.priceYuan),
        created_at: iso(updated.createdAt),
      },
    });
  }),
);

assetsRouter.post(
  '/assets/use-office-supply',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.supplyId) fail('缺少办公用品');
    if (!s(b.userName)) fail('请填写领用人');
    const qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 1) fail('领用数量应为正整数');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s(b.useDate))) fail('领用日期格式应为 YYYY-MM-DD');
    const rows = await db
      .select()
      .from(officeSupplies)
      .where(and(eq(officeSupplies.id, String(b.supplyId)), eq(officeSupplies.tenantId, tid)))
      .limit(1);
    const sup = rows[0];
    if (!sup) fail('办公用品不存在或不属于当前商户', 404);
    if (qty > sup.qty) fail(`库存不足：当前库存 ${sup.qty}，领用 ${qty}`);
    const usage = await db.transaction(async (tx) => {
      // 条件更新（A-2）：事务内 qty = qty − n 且要求 qty >= n，影响 0 行说明库存已被并发领用，整单回滚
      const updRows = await tx
        .update(officeSupplies)
        .set({ qty: sql`${officeSupplies.qty} - ${qty}` })
        .where(and(eq(officeSupplies.id, sup.id), eq(officeSupplies.tenantId, tid), gte(officeSupplies.qty, qty)))
        .returning();
      if (!updRows.length) {
        const curRows = await tx.select().from(officeSupplies).where(eq(officeSupplies.id, sup.id)).limit(1);
        fail(`库存不足：当前库存 ${curRows.length ? curRows[0].qty : 0}，领用 ${qty}`);
      }
      // qtyAfter 用更新后同事务回查的真实值
      const afterRows = await tx.select().from(officeSupplies).where(eq(officeSupplies.id, sup.id)).limit(1);
      const qtyAfter = afterRows.length ? afterRows[0].qty : updRows[0].qty;
      await tx.insert(officeMovements).values({
        tenantId: tid, supplyId: sup.id, supplyName: sup.name, storeId: sup.storeId,
        type: 'usage', qtyDelta: -qty, qtyAfter, note: s(b.purpose),
      });
      return (
        await tx
          .insert(officeUsages)
          .values({
            tenantId: tid, supplyId: sup.id, supplyName: sup.name, storeId: sup.storeId,
            userName: s(b.userName), qty, useDate: s(b.useDate), purpose: s(b.purpose),
          })
          .returning()
      )[0];
    });
    return res.json({
      usage: {
        id: usage.id, supply_id: usage.supplyId, supply_name: usage.supplyName,
        store_id: usage.storeId, user_name: usage.userName, qty: usage.qty,
        use_date: usage.useDate, purpose: usage.purpose, created_at: iso(usage.createdAt),
      },
    });
  }),
);

assetsRouter.get(
  '/assets/list-office-usages',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(officeUsages.tenantId, tid)];
    if (req.query.supplyId) conds.push(eq(officeUsages.supplyId, String(req.query.supplyId)));
    const rows = await db
      .select()
      .from(officeUsages)
      .where(and(...conds))
      .orderBy(desc(officeUsages.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      usages: rows.map((r) => ({
        id: r.id, supply_id: r.supplyId, supply_name: r.supplyName,
        store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        user_name: r.userName, qty: r.qty, use_date: r.useDate, purpose: r.purpose,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

assetsRouter.get(
  '/assets/list-office-movements',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(officeMovements.tenantId, tid)];
    if (req.query.supplyId) conds.push(eq(officeMovements.supplyId, String(req.query.supplyId)));
    if (s(req.query.type)) conds.push(eq(officeMovements.type, s(req.query.type)));
    const rows = await db
      .select()
      .from(officeMovements)
      .where(and(...conds))
      .orderBy(desc(officeMovements.createdAt))
      .limit(limitOf(req, 200, 300));
    const names = await storeNames(tid);
    return res.json({
      movements: rows.map((r) => ({
        id: r.id, supply_id: r.supplyId, supply_name: r.supplyName,
        store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        type: r.type, qty_delta: r.qtyDelta, qty_after: r.qtyAfter, note: r.note,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 资产统计与全平台汇总 ---------------- */
assetsRouter.get(
  '/assets/get-asset-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const assets = await db.select().from(fixedAssets).where(eq(fixedAssets.tenantId, tid));
    const accrued = await accruedMap(tid);
    const live = assets.filter((a) => ['in_use', 'idle', 'repair'].includes(a.status));
    const orig = round2(live.reduce((a, x) => a + yuan(x.originalYuan), 0));
    const acc = round2(live.reduce((a, x) => a + (accrued.get(x.id) ?? 0), 0));
    const supplies = await db.select().from(officeSupplies).where(eq(officeSupplies.tenantId, tid));
    const sales = await db.select().from(assetSales).where(eq(assetSales.tenantId, tid));
    const names = await storeNames(tid);
    const byStore = new Map<string, any>();
    for (const a of live) {
      const e = byStore.get(a.storeId) ?? { store_id: a.storeId, store_name: names.get(a.storeId) ?? '', fixed_count: 0, original_cents: 0, accrued_cents: 0, net_cents: 0 };
      e.fixed_count += 1;
      e.original_cents = round2(e.original_cents + yuan(a.originalYuan));
      e.accrued_cents = round2(e.accrued_cents + (accrued.get(a.id) ?? 0));
      e.net_cents = round2(e.original_cents - e.accrued_cents);
      byStore.set(a.storeId, e);
    }
    return res.json({
      fixed_count: live.length,
      fixed_original_cents: orig,
      fixed_accrued_cents: acc,
      fixed_net_cents: round2(orig - acc),
      scrapped_count: assets.filter((a) => a.status === 'scrapped').length,
      sold_count: assets.filter((a) => a.status === 'sold').length,
      sold_income_cents: round2(sales.reduce((a, x) => a + yuan(x.priceYuan), 0)),
      office_kinds: supplies.length,
      office_qty: supplies.reduce((a, x) => a + x.qty, 0),
      office_value_cents: round2(supplies.reduce((a, x) => a + x.qty * yuan(x.priceYuan), 0)),
      stores: [...byStore.values()],
    });
  }),
);

assetsRouter.get(
  '/assets/get-platform-asset-stats',
  wrap(async (req, res) => {
    if (!superOnly(req, res)) return;
    const tenantRows = await db.select().from(tenants).orderBy(tenants.createdAt);
    const out: any[] = [];
    for (const t of tenantRows) {
      const assets = await db.select().from(fixedAssets).where(eq(fixedAssets.tenantId, t.id));
      const accrued = await accruedMap(t.id);
      const supplies = await db.select().from(officeSupplies).where(eq(officeSupplies.tenantId, t.id));
      const live = assets.filter((a) => ['in_use', 'idle', 'repair'].includes(a.status));
      const orig = round2(live.reduce((a, x) => a + yuan(x.originalYuan), 0));
      const acc = round2(live.reduce((a, x) => a + (accrued.get(x.id) ?? 0), 0));
      out.push({
        id: t.id, name: t.name, fixed_count: live.length,
        original_cents: orig, accrued_cents: acc, net_cents: round2(orig - acc),
        office_value_cents: round2(supplies.reduce((a, x) => a + x.qty * yuan(x.priceYuan), 0)),
      });
    }
    return res.json({
      total_original_cents: round2(out.reduce((a, t) => a + t.original_cents, 0)),
      total_net_cents: round2(out.reduce((a, t) => a + t.net_cents, 0)),
      total_office_cents: round2(out.reduce((a, t) => a + t.office_value_cents, 0)),
      tenants: out,
    });
  }),
);
