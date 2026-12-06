/**
 * inventory-ext.ts — 库存优化模块（v26 同步，18 个接口）。
 * 挂载方式（由统筹在 routes.ts 做）：app.use('/api', inventoryExtRouter)，本文件内路径已含 /inventory 前缀。
 * 金额单位：出入参一律用元（number，保留 2 位小数）；规格书中 *_cents 命名的响应字段值也为元，
 * 见 ENDPOINTS-inventory-ext.md。
 * 优出标记落点：部署版 serials 表为 Phase 1 表（不改），标记记在 inv_priority_marks 表；
 * 串号成本快照部署版 serials 表没有，按附录 F 疑点 4 回退为商品成本价（成本比例恒为 100%）。
 * 恒为 0 的量：调拨在途 / 采购在途——采购与调拨即时到账、无在途单据，接口如实返回 0。
 * 记账统一走 postFlow（common.ts 占位实现，财务模块落地前调用会抛错并回滚事务，见文档说明）。
 */
import { and, asc, desc, eq, inArray, like, lte, or, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { assertStoreInTenant, num, requireAuth, round2, scopeStoreIds } from '../auth';
import { db } from '../db';
import {
  asOrders,
  costAdjustments,
  distOrders,
  invPriorityMarks,
  invPriorityRules,
  logisticsOrders,
  members,
  orders,
  products,
  purchaseItems,
  purchases,
  safetyStockConfigs,
  safetyStockHistory,
  serials,
  serialStatusEvents,
  serialTypeConversions,
  stock,
  stockMovements,
  stores,
  tenantSettings,
  transferOrders,
} from '../db/schema';
import { allocateSerials, assertSerialFormat, assertSerialsNotArchived, displayNoSale, displayNoTransfer, fail, getTenantSettingValue, normalizeSerial, postFlow, serialStatusLabel, tenant, unitTypeLabel, unitTypeOptions, wrap, writeOpLog } from './common';

export const inventoryExtRouter = express.Router();
inventoryExtRouter.use(requireAuth);

const s = (v: any): string => String(v ?? '').trim();
const iso = (d: any): string => (d ? new Date(d).toISOString() : '');
const yuan = (v: any): number => round2(num(v));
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
function ageDaysOf(createdAt: any): number {
  return Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 86400000));
}

/* ---------------- 串号查询（优出标记排最前） ---------------- */
inventoryExtRouter.get(
  '/inventory/list-serials',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.query.storeId || !req.query.productId) fail('请传 storeId 与 productId');
    await needStore(tid, req.query.storeId);
    await needProduct(tid, req.query.productId);
    const rows = await db
      .select()
      .from(serials)
      .where(
        and(
          eq(serials.tenantId, tid),
          eq(serials.storeId, String(req.query.storeId)),
          eq(serials.productId, String(req.query.productId)),
          eq(serials.status, 'in_stock'),
        ),
      )
      .orderBy(serials.createdAt);
    const marks = await db.select().from(invPriorityMarks).where(eq(invPriorityMarks.tenantId, tid));
    const markBySerial = new Map<string, string>();
    for (const m of marks) markBySerial.set(m.serialId, m.ruleId);
    const units = rows.map((r) => ({
      id: r.id, serial: r.serial, imei: r.serial, status: r.status,
      biz_status: r.bizStatus ?? '', status_label: serialStatusLabel(r.status, r.bizStatus ?? ''),
      unit_type: r.unitType ?? 'sale',
      priority: markBySerial.has(r.id), priority_rule_id: markBySerial.get(r.id) ?? null,
      age_days: ageDaysOf(r.createdAt), created_at: iso(r.createdAt),
    }));
    units.sort((a, b) => Number(b.priority) - Number(a.priority) || b.age_days - a.age_days);
    return res.json({ imeis: units.map((u) => u.serial), units });
  }),
);

/* ---------------- 按业务状态查串码（第十九批） ----------------
 * status 入参为有效状态标签（在库/在途/退货中/售后中/已报损/已售出/已退供应商），
 * 服务端按 serialStatusLabel 的映射反查 status/biz_status 组合；storeId 可选。 */
inventoryExtRouter.get(
  '/inventory/serials-by-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const label = s(req.query.status);
    const conds: any[] = [eq(serials.tenantId, tid)];
    if (req.query.storeId) {
      await needStore(tid, req.query.storeId);
      conds.push(eq(serials.storeId, String(req.query.storeId)));
    }
    if (label === '在库') conds.push(eq(serials.status, 'in_stock'), eq(serials.bizStatus, ''));
    else if (label === '在途') conds.push(eq(serials.bizStatus, 'in_transit'));
    else if (label === '退货中') conds.push(eq(serials.bizStatus, 'returning'));
    else if (label === '售后中') conds.push(eq(serials.bizStatus, 'aftersales'));
    else if (label === '已报损') conds.push(or(eq(serials.bizStatus, 'scrapped'), eq(serials.status, 'missing'))!);
    else if (label === '已售出') conds.push(eq(serials.status, 'sold'));
    else if (label === '已退供应商') conds.push(eq(serials.status, 'returned'));
    else if (label) fail(`不支持的状态筛选：${label}`);
    if (req.query.unitType) conds.push(eq(serials.unitType, String(req.query.unitType)));
    const rows = await db.select().from(serials).where(and(...conds)).orderBy(desc(serials.createdAt)).limit(500);
    const names = await storeNames(tid);
    const typeOptions = await unitTypeOptions(db, tid);
    const typeLabelOf = (k: string) => typeOptions.find((o) => o.key === k)?.label ?? k;
    const prodMap = new Map((await db.select().from(products).where(eq(products.tenantId, tid))).map((p) => [p.id, p.name]));
    return res.json({
      serials: rows.map((r) => ({
        id: r.id, serial: r.serial,
        product_id: r.productId, product_name: prodMap.get(r.productId) ?? '',
        store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        status: r.status, biz_status: r.bizStatus ?? '',
        status_label: serialStatusLabel(r.status, r.bizStatus ?? ''),
        unit_type: r.unitType ?? 'sale', unit_type_label: typeLabelOf(r.unitType ?? 'sale'),
        age_days: ageDaysOf(r.createdAt), created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 系统配串（第二十批）：POS 按库龄最长自动分配 ----------------
 * exclude：购物车已占用的串码（逗号分隔），依次往后分配；返回 serials 不足 qty 时前端提示库存不足。 */
inventoryExtRouter.get(
  '/inventory/allocate-serials',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (!req.query.storeId || !req.query.productId) fail('请传 storeId 与 productId');
    await needStore(tid, req.query.storeId);
    await needProduct(tid, req.query.productId);
    const qty = Math.max(1, Math.floor(Number(req.query.qty) || 1));
    const exclude = s(req.query.exclude).split(',').map((x) => x.trim()).filter(Boolean);
    const serials = await allocateSerials(db, tid, String(req.query.storeId), String(req.query.productId), qty, exclude);
    return res.json({ serials, short: serials.length < qty });
  }),
);

/* ---------------- 机器类型与转类型单（第二十一批） ---------------- */

function convNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `LX${ymd}${Math.floor(100000 + Math.random() * 900000)}`;
}

inventoryExtRouter.get(
  '/inventory/unit-type-settings',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const options = await unitTypeOptions(db, tid);
    return res.json({
      options,
      display_no_sale: await displayNoSale(db, tid),
      display_no_transfer: await displayNoTransfer(db, tid),
    });
  }),
);

/* 保存机器类型配置（仅商户管理员）：类型选项可扩展；陈列机禁售/禁调拨开关默认开 */
inventoryExtRouter.post(
  '/inventory/unit-type-settings',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (req.user && req.user.role === 'store_admin') fail('门店账号不能修改机器类型配置', 403);
    const b = req.body || {};
    const upsert = async (key: string, value: string) => {
      const rows = await db.select().from(tenantSettings).where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, key))).limit(1);
      if (rows.length) await db.update(tenantSettings).set({ value }).where(eq(tenantSettings.id, rows[0].id));
      else await db.insert(tenantSettings).values({ tenantId: tid, key, value });
    };
    if (Array.isArray(b.options)) {
      const opts = b.options
        .filter((x: any) => x && typeof x.key === 'string' && /^[a-z0-9_]+$/.test(x.key))
        .map((x: any) => ({ key: String(x.key), label: String(x.label || x.key).slice(0, 16) }));
      if (!opts.length) fail('类型选项不能为空');
      if (!opts.some((o: any) => o.key === 'sale')) fail('类型选项必须保留 sale（销售机）');
      await upsert('unit_type_options', JSON.stringify(opts));
    }
    if (b.displayNoSale != null) await upsert('display_no_sale', b.displayNoSale ? '1' : '0');
    if (b.displayNoTransfer != null) await upsert('display_no_transfer', b.displayNoTransfer ? '1' : '0');
    return res.json({ ok: true });
  }),
);

/* 发起转类型单：只建单（pending），审核通过才真正改类型；同单串码须同门店在库且当前类型一致 */
inventoryExtRouter.post(
  '/inventory/create-type-conversion',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const storeId = s(b.storeId);
    const toType = s(b.toType);
    const list: string[] = (Array.isArray(b.serials) ? b.serials : []).map((x: any) => s(x)).filter(Boolean);
    if (!storeId || !toType || !list.length) fail('请填写门店、目标类型和串码');
    await needStore(tid, storeId);
    const options = await unitTypeOptions(db, tid);
    if (!options.some((o) => o.key === toType)) fail(`目标类型「${toType}」不在商户的类型配置中`);
    const rows = await db
      .select()
      .from(serials)
      .where(and(eq(serials.tenantId, tid), eq(serials.storeId, storeId), eq(serials.status, 'in_stock'), inArray(serials.serial, list)));
    if (rows.length !== list.length) fail('有串码不在该门店在库中，请核对后重试');
    const fromTypes = new Set(rows.map((r) => r.unitType ?? 'sale'));
    if (fromTypes.size !== 1) fail('同一张转类型单里的串码当前类型须一致，请分开提交');
    const fromType = [...fromTypes][0];
    if (fromType === toType) fail('串码已经是目标类型，无需转换');
    const [row] = await db
      .insert(serialTypeConversions)
      .values({
        tenantId: tid, convNo: convNo(), storeId, fromType, toType,
        serials: JSON.stringify(list), status: 'pending',
        note: s(b.note) || null, createdBy: req.user?.accountId ?? null,
      })
      .returning();
    return res.status(201).json({ ok: true, id: row.id, conv_no: row.convNo });
  }),
);

inventoryExtRouter.get(
  '/inventory/list-type-conversions',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(serialTypeConversions.tenantId, tid)];
    if (req.query.status) conds.push(eq(serialTypeConversions.status, String(req.query.status)));
    const rows = await db.select().from(serialTypeConversions).where(and(...conds)).orderBy(desc(serialTypeConversions.createdAt)).limit(200);
    const names = await storeNames(tid);
    const options = await unitTypeOptions(db, tid);
    const labelOf = (k: string) => options.find((o) => o.key === k)?.label ?? k;
    return res.json({
      conversions: rows.map((r) => ({
        id: r.id, conv_no: r.convNo, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        from_type: r.fromType, from_type_label: labelOf(r.fromType),
        to_type: r.toType, to_type_label: labelOf(r.toType),
        serials: (() => { try { return JSON.parse(r.serials); } catch { return []; } })(),
        status: r.status, note: r.note ?? '', created_at: iso(r.createdAt), audited_at: iso(r.auditedAt),
      })),
    });
  }),
);

/* 审核转类型单（仅商户管理员）：通过 → 逐台改类型（成本不变）+ 流水轨迹 + 操作日志；驳回 → 只改单据状态 */
inventoryExtRouter.post(
  '/inventory/audit-type-conversion',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (req.user && req.user.role === 'store_admin') fail('门店账号不能审核转类型单', 403);
    const b = req.body || {};
    const rows = await db.select().from(serialTypeConversions).where(and(eq(serialTypeConversions.id, s(b.id)), eq(serialTypeConversions.tenantId, tid))).limit(1);
    if (!rows.length) fail('转类型单不存在', 404);
    const doc = rows[0];
    if (doc.status !== 'pending') fail('该转类型单已审核，不能重复操作');
    if (!b.approve) {
      await db.update(serialTypeConversions).set({ status: 'rejected', auditedBy: req.user?.accountId ?? null, auditedAt: new Date() }).where(eq(serialTypeConversions.id, doc.id));
      return res.json({ ok: true, status: 'rejected' });
    }
    let list: string[] = [];
    try { list = JSON.parse(doc.serials); } catch { list = []; }
    const fromLabel = await unitTypeLabel(db, tid, doc.fromType);
    const toLabel = await unitTypeLabel(db, tid, doc.toType);
    await db.transaction(async (tx) => {
      for (const serial of list) {
        const sr = await tx.select().from(serials).where(and(eq(serials.tenantId, tid), eq(serials.serial, serial), eq(serials.storeId, doc.storeId), eq(serials.status, 'in_stock'))).limit(1);
        if (!sr.length) throw Object.assign(new Error(`串码 ${serial} 已不在该门店在库，整单无法通过`), { status: 400 });
        await tx.update(serials).set({ unitType: doc.toType }).where(eq(serials.id, sr[0].id));
        await tx.insert(stockMovements).values({
          tenantId: tid, storeId: doc.storeId, productId: sr[0].productId, type: 'type_convert',
          qtyChange: 0, serial, refId: doc.id,
          remark: `转类型 ${doc.convNo}：${fromLabel} → ${toLabel}（成本不变）`,
        });
      }
      await tx.update(serialTypeConversions).set({ status: 'approved', auditedBy: req.user?.accountId ?? null, auditedAt: new Date() }).where(eq(serialTypeConversions.id, doc.id));
    });
    await writeOpLog(db, {
      tenantId: tid, accountId: req.user?.accountId ?? null, action: 'unit_type_convert', targetType: 'serial_type_conversion', targetId: doc.id,
      summary: `转类型单 ${doc.convNo} 审核通过：${fromLabel} → ${toLabel}，串码 ${list.join('、')}`,
    });
    return res.json({ ok: true, status: 'approved' });
  }),
);

/* ---------------- 改串（第二十二批）：仅商户管理员 ----------------
 * 档案行 id 不变，只改 serial 文本：库存/销售等按 id 的引用不受影响；
 * 历史单据与流水上的旧串码文本不回改（按当时记录为准）。
 * 轨迹关联：新旧两号各写一条 serial_change 事件，旧号查轨迹时经事件兜底跳到新号档案。 */
inventoryExtRouter.post(
  '/inventory/change-serial',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (req.user && req.user.role === 'store_admin') fail('改串仅商户管理员可操作', 403);
    const b = req.body || {};
    const oldSerial = normalizeSerial(s(b.oldSerial));
    const newSerial = normalizeSerial(s(b.newSerial));
    const reason = s(b.reason);
    if (!oldSerial || !newSerial) fail('请填写原串码与新串码');
    if (oldSerial === newSerial) fail('新串码与原串码相同，无需改串');
    if (!reason) fail('请填写改串原因');
    assertSerialFormat([newSerial]);
    const rows = await db.select().from(serials).where(and(eq(serials.tenantId, tid), eq(serials.serial, oldSerial))).limit(1);
    if (!rows.length) fail(`未找到串码「${oldSerial}」的档案`, 404);
    const rec = rows[0];
    await assertSerialsNotArchived(tid, [newSerial]);
    await db.transaction(async (tx) => {
      await tx.update(serials).set({ serial: newSerial }).where(eq(serials.id, rec.id));
      const base = { tenantId: tid, serialId: rec.id, sourceType: 'serial_change', sourceId: rec.id };
      await tx.insert(serialStatusEvents).values({
        ...base, serial: oldSerial, fromLabel: '原串码', toLabel: newSerial,
        remark: `改串：本机串码由 ${oldSerial} 变更为 ${newSerial}，原因：${reason}`,
      });
      await tx.insert(serialStatusEvents).values({
        ...base, serial: newSerial, fromLabel: oldSerial, toLabel: '现串码',
        remark: `改串：本机串码由 ${oldSerial} 变更为 ${newSerial}，原因：${reason}`,
      });
    });
    await writeOpLog(db, {
      tenantId: tid, accountId: req.user?.accountId ?? null, action: 'serial_change', targetType: 'serial', targetId: rec.id,
      summary: `改串：${oldSerial} → ${newSerial}，原因：${reason}（历史单据上的旧串码不回改）`,
    });
    return res.json({ ok: true, old_serial: oldSerial, new_serial: newSerial });
  }),
);

/* ---------------- 串码存在性预检（批量入库用，只读） ----------------
 * 返回入参串码中已在本商户建档的（任意状态），供批量入库前端提前剔除；
 * 真正落库仍走 POST /purchases 的整单校验，这里不写任何数据。 */
inventoryExtRouter.post(
  '/inventory/check-serials',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const raw: unknown[] = Array.isArray(req.body?.serials) ? req.body.serials : [];
    const uniq = [...new Set(raw.map((x) => s(x)).filter(Boolean))].slice(0, 5000);
    if (!uniq.length) return res.json({ existing: [] });
    const rows = await db
      .select({ serial: serials.serial, status: serials.status })
      .from(serials)
      .where(and(eq(serials.tenantId, tid), inArray(serials.serial, uniq)));
    return res.json({ existing: rows });
  }),
);

/* ---------------- 串码轨迹 ----------------
 * 数据来源：stock_movements.serial（核心路径采购/调拨/销售均逐台写入；
 * 作废流水的 serial 可能是同单多串码逗号拼接，这里用 LIKE 兜住拼接情形）。
 * 个别模块（分销出库、以旧换新售出、待备货采购/调拨）的流水未带串码，
 * 故用 serials 档案 + 关联单据补「入库 / 售出」两个锚点事件，避免轨迹断头。
 */
const AS_KIND_LABEL: Record<string, string> = { repair: '维修', return: '退货', exchange: '换货' };
const AS_STATUS_LABEL: Record<string, string> = {
  pending_check: '待检测', pending_quote: '待报价', pending_repair: '待维修',
  repairing: '维修中', pending_pickup: '待取机', done: '已完成', cancelled: '已取消',
};

inventoryExtRouter.get(
  '/inventory/serial-trace',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const serial = s(req.query.serial);
    if (!serial) fail('请输入串码');
    let rows = await db
      .select()
      .from(serials)
      .where(and(eq(serials.tenantId, tid), eq(serials.serial, serial)))
      .limit(1);
    // 改串兜底（第二十二批）：按旧号查不到档案时，经改串事件找到现串码，轨迹合并新旧两号的记录
    const traceSerials = [serial];
    if (!rows.length) {
      const changeEvs = await db
        .select()
        .from(serialStatusEvents)
        .where(and(eq(serialStatusEvents.tenantId, tid), eq(serialStatusEvents.serial, serial), eq(serialStatusEvents.sourceType, 'serial_change')));
      const fwd = changeEvs.find((e) => e.fromLabel === '原串码');
      if (!fwd) fail(`未找到串码「${serial}」的档案，请确认该串码已在本商户入库`, 404);
      traceSerials.push(fwd.toLabel);
      rows = await db
        .select()
        .from(serials)
        .where(and(eq(serials.tenantId, tid), eq(serials.serial, fwd.toLabel)))
        .limit(1);
      if (!rows.length) fail(`未找到串码「${serial}」的档案，请确认该串码已在本商户入库`, 404);
    }
    const rec = rows[0];
    const names = await storeNames(tid);

    const prodRows = await db.select().from(products).where(eq(products.id, rec.productId)).limit(1);
    const productName = prodRows.length ? prodRows[0].name : '';

    let purchase: any = null;
    if (rec.purchaseId) {
      const pr = await db.select().from(purchases).where(eq(purchases.id, rec.purchaseId)).limit(1);
      if (pr.length) purchase = pr[0];
    }
    let saleOrder: any = null;
    let buyerName = '';
    if (rec.orderId) {
      const orows = await db.select().from(orders).where(eq(orders.id, rec.orderId)).limit(1);
      if (orows.length) {
        saleOrder = orows[0];
        if (saleOrder.memberId) {
          const mr = await db.select().from(members).where(eq(members.id, saleOrder.memberId)).limit(1);
          if (mr.length) buyerName = mr[0].name;
        }
      }
    }

    const escOf = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
    const mvConds = traceSerials.flatMap((ts) => {
      const esc = escOf(ts);
      return [
        eq(stockMovements.serial, ts),
        like(stockMovements.serial, `${esc},%`),
        like(stockMovements.serial, `%,${esc}`),
        like(stockMovements.serial, `%,${esc},%`),
      ];
    });
    const mvs = await db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.tenantId, tid), or(...mvConds)))
      .orderBy(asc(stockMovements.createdAt));

    const refIds = [...new Set(mvs.map((m) => m.refId).filter(Boolean) as string[])];
    const refLabel = new Map<string, string>();
    if (refIds.length) {
      const [oRows, pRows, aRows, dRows] = await Promise.all([
        db.select().from(orders).where(inArray(orders.id, refIds)),
        db.select().from(purchases).where(inArray(purchases.id, refIds)),
        db.select().from(asOrders).where(inArray(asOrders.id, refIds)),
        db.select().from(distOrders).where(inArray(distOrders.id, refIds)),
      ]);
      for (const o of oRows) refLabel.set(o.id, `订单 ${o.orderNo}`);
      for (const p of pRows) refLabel.set(p.id, p.supplier ? `采购单 · ${p.supplier}` : '采购单');
      for (const a of aRows) refLabel.set(a.id, `售后单 ${a.orderNo}`);
      for (const d of dRows) refLabel.set(d.id, `分销单 ${d.orderNo}`);
    }

    type TraceEvent = { time: string; ts: number; type: string; store_name: string; ref_label: string; remark: string };
    const events: TraceEvent[] = mvs.map((m) => ({
      time: iso(m.createdAt),
      ts: m.createdAt ? new Date(m.createdAt).getTime() : 0,
      type: m.type,
      store_name: names.get(m.storeId) ?? '',
      ref_label: m.refId ? refLabel.get(m.refId) ?? '' : '',
      remark: m.remark ?? '',
    }));

    const hasInbound = events.some((e) => e.type === 'purchase' || e.type === 'import' || e.type === 'opening');
    if (!hasInbound) {
      events.push({
        time: iso(rec.createdAt),
        ts: rec.createdAt ? new Date(rec.createdAt).getTime() : 0,
        type: purchase ? 'purchase' : 'import',
        store_name: names.get(purchase ? purchase.storeId : rec.storeId) ?? '',
        ref_label: purchase ? (purchase.supplier ? `采购单 · ${purchase.supplier}` : '采购单') : '',
        remark: '串码建档',
      });
    }
    const hasSale = events.some((e) => e.type === 'sale' || e.type === 'dist_out');
    if (rec.status === 'sold' && saleOrder && !hasSale) {
      events.push({
        time: iso(saleOrder.createdAt),
        ts: saleOrder.createdAt ? new Date(saleOrder.createdAt).getTime() : 0,
        type: 'sale',
        store_name: names.get(saleOrder.storeId) ?? '',
        ref_label: `订单 ${saleOrder.orderNo}`,
        remark: '销售出库',
      });
    }

    const asRows = await db
      .select()
      .from(asOrders)
      .where(and(eq(asOrders.tenantId, tid), or(inArray(asOrders.imei, traceSerials), inArray(asOrders.exchangeImei, traceSerials))))
      .orderBy(asc(asOrders.createdAt));
    for (const a of asRows) {
      const exchangeOut = traceSerials.includes(a.exchangeImei ?? '') && !traceSerials.includes(a.imei ?? '');
      events.push({
        time: iso(a.createdAt),
        ts: a.createdAt ? new Date(a.createdAt).getTime() : 0,
        type: 'aftersales',
        store_name: names.get(a.storeId) ?? '',
        ref_label: `售后单 ${a.orderNo}`,
        remark: [
          AS_KIND_LABEL[a.kind] ?? a.kind,
          AS_STATUS_LABEL[a.status] ?? a.status,
          exchangeOut ? '作为换货机换出' : '',
          a.faultDesc ? `故障：${a.faultDesc}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      });
    }

    // 业务状态变更事件（第十九批）：在途/退货中/售后中/已报损等状态流转并入轨迹
    const statusEvents = await db
      .select()
      .from(serialStatusEvents)
      .where(and(eq(serialStatusEvents.tenantId, tid), inArray(serialStatusEvents.serial, traceSerials)))
      .orderBy(asc(serialStatusEvents.createdAt));
    for (const se of statusEvents) {
      events.push({
        time: iso(se.createdAt),
        ts: se.createdAt ? new Date(se.createdAt).getTime() : 0,
        type: 'status',
        store_name: '',
        ref_label: '',
        remark: [`状态变更：${se.fromLabel || '—'} → ${se.toLabel || '—'}`, se.remark ?? ''].filter(Boolean).join(' · '),
      });
    }

    events.sort((a, b) => a.ts - b.ts);

    return res.json({
      found: true,
      profile: {
        serial: rec.serial,
        renamed_from: traceSerials.length > 1 ? traceSerials[0] : null,
        product_id: rec.productId,
        product_name: productName,
        store_id: rec.storeId,
        store_name: names.get(rec.storeId) ?? '',
        status: rec.status,
        biz_status: rec.bizStatus ?? '',
        status_label: serialStatusLabel(rec.status, rec.bizStatus ?? ''),
        created_at: iso(rec.createdAt),
        purchase_id: rec.purchaseId ?? null,
        purchase_supplier: purchase ? purchase.supplier ?? '' : null,
        purchase_at: purchase ? iso(purchase.createdAt) : null,
        order_id: rec.orderId ?? null,
        order_no: saleOrder ? saleOrder.orderNo : null,
        sold_at: saleOrder ? iso(saleOrder.createdAt) : null,
        buyer_name: buyerName || null,
      },
      timeline: events.map((e) => ({
        time: e.time,
        type: e.type,
        store_name: e.store_name,
        ref_label: e.ref_label,
        remark: e.remark,
      })),
    });
  }),
);

/* ---------------- 序列号优出规则 ---------------- */
inventoryExtRouter.get(
  '/inventory/list-priority-rules',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(invPriorityRules).where(eq(invPriorityRules.tenantId, tid)).orderBy(invPriorityRules.createdAt);
    const marks = await db.select().from(invPriorityMarks).where(eq(invPriorityMarks.tenantId, tid));
    const counts = new Map<string, number>();
    for (const m of marks) counts.set(m.ruleId, (counts.get(m.ruleId) ?? 0) + 1);
    const names = await storeNames(tid);
    const prodMap = new Map((await db.select().from(products).where(eq(products.tenantId, tid))).map((p) => [p.id, p]));
    return res.json({
      rules: rows.map((r) => ({
        id: r.id, title: r.title, category: r.category, brand: r.brand,
        product_id: r.productId, product_name: r.productId ? (prodMap.get(r.productId)?.name ?? '') : '',
        sku_id: r.skuId, imei: r.imei, store_id: r.storeId,
        store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        supplier: r.supplier, cost_ratio_pct: r.costRatioBp != null ? round2(r.costRatioBp / 100) : null,
        age_op: r.ageOp, age_days: r.ageDays, active: r.active,
        matched_count: counts.get(r.id) ?? 0, created_at: iso(r.createdAt),
      })),
    });
  }),
);

inventoryExtRouter.post(
  '/inventory/save-priority-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!s(b.title)) fail('请填写规则名称');
    if (b.productId) await needProduct(tid, b.productId);
    if (b.storeId) await needStore(tid, b.storeId);
    if (b.costRatioPct != null && b.costRatioPct !== '' && (Number(b.costRatioPct) < 0 || Number(b.costRatioPct) > 1000)) {
      fail('成本比例应在 0-1000% 之间');
    }
    if (!['', 'gt', 'lt'].includes(s(b.ageOp ?? ''))) fail('库龄比较符应为 gt 或 lt');
    const values: any = {
      tenantId: tid, title: s(b.title), category: s(b.category), brand: s(b.brand),
      productId: b.productId ? String(b.productId) : null, skuId: s(b.skuId), imei: s(b.imei),
      storeId: b.storeId ? String(b.storeId) : null, supplier: s(b.supplier),
      costRatioBp: b.costRatioPct != null && b.costRatioPct !== '' ? Math.round(Number(b.costRatioPct) * 100) : null,
      ageOp: s(b.ageOp ?? ''), ageDays: Number(b.ageDays) || 0,
      active: boolOf(b.active, true),
    };
    let row: any;
    if (b.id) {
      const updated = await db
        .update(invPriorityRules)
        .set(values)
        .where(and(eq(invPriorityRules.id, String(b.id)), eq(invPriorityRules.tenantId, tid)))
        .returning();
      if (!updated.length) fail('优出规则不存在', 404);
      row = updated[0];
    } else {
      row = (await db.insert(invPriorityRules).values(values).returning())[0];
    }
    return res.json({
      rule: {
        id: row.id, title: row.title, category: row.category, brand: row.brand,
        product_id: row.productId, sku_id: row.skuId, imei: row.imei,
        store_id: row.storeId, supplier: row.supplier,
        cost_ratio_pct: row.costRatioBp != null ? round2(row.costRatioBp / 100) : null,
        age_op: row.ageOp, age_days: row.ageDays, active: row.active,
        created_at: iso(row.createdAt),
      },
    });
  }),
);

async function clearRuleMarks(tid: string, ruleId: string) {
  await db.delete(invPriorityMarks).where(and(eq(invPriorityMarks.tenantId, tid), eq(invPriorityMarks.ruleId, ruleId)));
}

inventoryExtRouter.post(
  '/inventory/set-priority-rule-active',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少规则');
    const updated = await db
      .update(invPriorityRules)
      .set({ active: !!b.active })
      .where(and(eq(invPriorityRules.id, String(b.id)), eq(invPriorityRules.tenantId, tid)))
      .returning();
    if (!updated.length) fail('优出规则不存在', 404);
    if (!b.active) await clearRuleMarks(tid, String(b.id)); // 停用清掉该规则打下的优出标记
    return res.json({ ok: true, active: updated[0].active });
  }),
);

inventoryExtRouter.post(
  '/inventory/delete-priority-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少规则');
    await clearRuleMarks(tid, String(b.id));
    const deleted = await db
      .delete(invPriorityRules)
      .where(and(eq(invPriorityRules.id, String(b.id)), eq(invPriorityRules.tenantId, tid)))
      .returning();
    if (!deleted.length) fail('优出规则不存在', 404);
    return res.json({ ok: true });
  }),
);

/** 规则是否命中某台在库串号（字段留空 = 不限）。 */
function ruleMatches(rule: any, sn: any, prod: any): boolean {
  if (rule.category && prod?.category !== rule.category) return false;
  if (rule.brand && prod?.brand !== rule.brand) return false;
  if (rule.productId && sn.productId !== rule.productId) return false;
  if (rule.skuId && String(sn.productId) !== rule.skuId) return false;
  if (rule.imei && sn.serial !== rule.imei) return false;
  if (rule.storeId && sn.storeId !== rule.storeId) return false;
  // 部署版 serials 无供应商快照字段：规则填了供应商时无法按供应商匹配，不命中
  if (rule.supplier) return false;
  // 成本比例：部署版无单台成本快照，按附录 F 回退为商品成本价（比例恒为 100%）；阈值 ≤100% 时命中
  if (rule.costRatioBp != null && 10000 < rule.costRatioBp) return false;
  const age = ageDaysOf(sn.createdAt);
  if (rule.ageOp === 'gt' && !(age > rule.ageDays)) return false;
  if (rule.ageOp === 'lt' && !(age < rule.ageDays)) return false;
  return true;
}

inventoryExtRouter.post(
  '/inventory/execute-priority-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    let rules: any[];
    if (b.id) {
      const cur = await db
        .select()
        .from(invPriorityRules)
        .where(and(eq(invPriorityRules.id, String(b.id)), eq(invPriorityRules.tenantId, tid)))
        .limit(1);
      if (!cur.length) fail('优出规则不存在', 404);
      rules = cur;
    } else {
      rules = await db
        .select()
        .from(invPriorityRules)
        .where(and(eq(invPriorityRules.tenantId, tid), eq(invPriorityRules.active, true)));
    }
    const inStock = await db
      .select()
      .from(serials)
      .where(and(eq(serials.tenantId, tid), eq(serials.status, 'in_stock')));
    const prods = await db.select().from(products).where(eq(products.tenantId, tid));
    const prodMap = new Map(prods.map((p) => [p.id, p]));
    let matched = 0;
    for (const rule of rules) {
      if (!rule.active) continue;
      await clearRuleMarks(tid, rule.id);
      const hits = inStock.filter((sn) => ruleMatches(rule, sn, prodMap.get(sn.productId)));
      for (const sn of hits) {
        await db.insert(invPriorityMarks).values({ tenantId: tid, ruleId: rule.id, serialId: sn.id }).onConflictDoNothing();
      }
      matched += hits.length;
    }
    return res.json({ ok: true, matched_count: matched, rule_count: rules.filter((r) => r.active).length });
  }),
);

/* ---------------- 安全库存 ---------------- */
inventoryExtRouter.get(
  '/inventory/list-safety-stock',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(safetyStockConfigs.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(safetyStockConfigs.storeId, String(req.query.storeId)));
    const rows = await db.select().from(safetyStockConfigs).where(and(...conds)).orderBy(safetyStockConfigs.createdAt);
    const names = await storeNames(tid);
    const kw = s(req.query.keyword).toLowerCase();
    const belowOnly = boolOf(req.query.belowOnly, false);
    const out = [];
    for (const r of rows) {
      const stockNow = await stockOf(tid, r.storeId, r.productId);
      const total = await totalStockOf(tid, r.productId);
      const low = stockNow < r.safetyQty;
      if (belowOnly && !low) continue;
      if (kw && !`${r.productName}${r.spec}`.toLowerCase().includes(kw)) continue;
      out.push({
        id: r.id, store_id: r.storeId, store_name: names.get(r.storeId) ?? '',
        product_id: r.productId, product_name: r.productName, spec: r.spec, sku_id: r.skuId,
        safety_qty: r.safetyQty, note: r.note,
        stock_now: stockNow, total_stock: total,
        in_transit_purchase: 0, // 采购即时到账、无在途单据，恒为 0
        in_transit_transfer: 0, // 调拨即时到账、无在途单据，恒为 0
        below: low, created_at: iso(r.createdAt),
      });
    }
    return res.json({ items: out });
  }),
);

async function writeSafetyHistory(tid: string, cfg: any, action: string, operator: string) {
  await db.insert(safetyStockHistory).values({
    tenantId: tid, configId: cfg.id ?? null, storeId: cfg.storeId, productId: cfg.productId,
    productName: cfg.productName, spec: cfg.spec, action, safetyQty: cfg.safetyQty,
    note: cfg.note, operator,
  });
}

inventoryExtRouter.post(
  '/inventory/save-safety-stock',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.storeId || !b.productId) fail('请选择门店与商品');
    const safetyQty = Number(b.safetyQty);
    if (!Number.isInteger(safetyQty) || safetyQty < 0) fail('安全库存应为非负整数');
    await needStore(tid, b.storeId);
    const product = await needProduct(tid, b.productId);
    const existing = await db
      .select()
      .from(safetyStockConfigs)
      .where(
        and(
          eq(safetyStockConfigs.tenantId, tid),
          eq(safetyStockConfigs.storeId, String(b.storeId)),
          eq(safetyStockConfigs.productId, String(b.productId)),
        ),
      )
      .limit(1);
    let row: any;
    let action = 'create';
    if (existing.length) {
      action = 'update';
      row = (
        await db
          .update(safetyStockConfigs)
          .set({ safetyQty, note: s(b.note), updatedAt: Date.now() })
          .where(eq(safetyStockConfigs.id, existing[0].id))
          .returning()
      )[0];
    } else {
      row = (
        await db
          .insert(safetyStockConfigs)
          .values({
            tenantId: tid, storeId: String(b.storeId), productId: String(b.productId),
            productName: product.name, spec: product.spec || '', skuId: String(b.productId),
            safetyQty, note: s(b.note), updatedAt: Date.now(),
          })
          .returning()
      )[0];
    }
    await writeSafetyHistory(tid, row, action, req.user?.username ?? '');
    return res.json({
      config: {
        id: row.id, store_id: row.storeId, product_id: row.productId,
        product_name: row.productName, spec: row.spec, safety_qty: row.safetyQty,
        note: row.note, created_at: iso(row.createdAt),
      },
    });
  }),
);

inventoryExtRouter.post(
  '/inventory/import-safety-stock',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.rows) || !b.rows.length) fail('请提供要导入的行');
    let count = 0;
    for (const r of b.rows) {
      if (!r.storeId || !r.productId) continue;
      const safetyQty = Number(r.safetyQty);
      if (!Number.isInteger(safetyQty) || safetyQty < 0) continue;
      const storeOk = await db
        .select({ id: stores.id })
        .from(stores)
        .where(and(eq(stores.id, String(r.storeId)), eq(stores.tenantId, tid)))
        .limit(1);
      if (!storeOk.length) continue;
      const product = await needProduct(tid, r.productId).catch(() => null);
      if (!product) continue;
      const existing = await db
        .select()
        .from(safetyStockConfigs)
        .where(
          and(
            eq(safetyStockConfigs.tenantId, tid),
            eq(safetyStockConfigs.storeId, String(r.storeId)),
            eq(safetyStockConfigs.productId, String(r.productId)),
          ),
        )
        .limit(1);
      let row: any;
      if (existing.length) {
        row = (
          await db
            .update(safetyStockConfigs)
            .set({ safetyQty, note: s(r.note), updatedAt: Date.now() })
            .where(eq(safetyStockConfigs.id, existing[0].id))
            .returning()
        )[0];
      } else {
        row = (
          await db
            .insert(safetyStockConfigs)
            .values({
              tenantId: tid, storeId: String(r.storeId), productId: String(r.productId),
              productName: product.name, spec: product.spec || '', skuId: String(r.productId),
              safetyQty, note: s(r.note), updatedAt: Date.now(),
            })
            .returning()
        )[0];
      }
      await writeSafetyHistory(tid, row, 'import', req.user?.username ?? '');
      count += 1;
    }
    return res.json({ ok: true, count });
  }),
);

inventoryExtRouter.post(
  '/inventory/delete-safety-stock',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!Array.isArray(b.ids) || !b.ids.length) fail('请选择要删除的安全库存配置');
    let count = 0;
    for (const id of b.ids) {
      const cur = await db
        .select()
        .from(safetyStockConfigs)
        .where(and(eq(safetyStockConfigs.id, String(id)), eq(safetyStockConfigs.tenantId, tid)))
        .limit(1);
      if (!cur.length) continue;
      await writeSafetyHistory(tid, cur[0], 'delete', req.user?.username ?? '');
      await db.delete(safetyStockConfigs).where(eq(safetyStockConfigs.id, cur[0].id));
      count += 1;
    }
    return res.json({ ok: true, deleted: count });
  }),
);

inventoryExtRouter.get(
  '/inventory/list-safety-stock-history',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(safetyStockHistory)
      .where(eq(safetyStockHistory.tenantId, tid))
      .orderBy(desc(safetyStockHistory.createdAt))
      .limit(limitOf(req, 80, 200));
    const names = await storeNames(tid);
    return res.json({
      items: rows.map((r) => ({
        id: r.id, config_id: r.configId, store_id: r.storeId,
        store_name: names.get(r.storeId) ?? '', product_id: r.productId,
        product_name: r.productName, spec: r.spec, action: r.action,
        safety_qty: r.safetyQty, note: r.note, operator: r.operator,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

inventoryExtRouter.get(
  '/inventory/get-safety-stock-alert',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(safetyStockConfigs).where(eq(safetyStockConfigs.tenantId, tid));
    let low = 0;
    for (const r of rows) {
      if ((await stockOf(tid, r.storeId, r.productId)) < r.safetyQty) low += 1;
    }
    return res.json({ total_configs: rows.length, low_count: low });
  }),
);

/* ---------------- 物流单 ---------------- */
function logisticsRow(r: any, names: Map<string, string>) {
  return {
    id: r.id, no: r.no, kind: r.kind, biz_no: r.bizNo,
    from_store_id: r.fromStoreId, from_store_name: r.fromStoreId ? (names.get(r.fromStoreId) ?? r.fromStoreName) : r.fromStoreName,
    to_store_id: r.toStoreId, to_store_name: r.toStoreId ? (names.get(r.toStoreId) ?? r.toStoreName) : r.toStoreName,
    sender: r.sender, receiver: r.receiver, receiver_phone: r.receiverPhone,
    receiver_address: r.receiverAddress, method: r.method, tracking_no: r.trackingNo,
    fee_cents: yuan(r.feeYuan), settle_status: r.settleStatus, express_status: r.expressStatus,
    status: r.status, submitter: r.submitter, note: r.note,
    shipped_at: r.shippedAt || 0, signed_at: r.signedAt || 0, settled_at: r.settledAt || 0,
    created_at: iso(r.createdAt),
  };
}

inventoryExtRouter.get(
  '/inventory/list-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds: any[] = [eq(logisticsOrders.tenantId, tid)];
    if (req.query.fromStoreId) conds.push(eq(logisticsOrders.fromStoreId, String(req.query.fromStoreId)));
    if (req.query.toStoreId) conds.push(eq(logisticsOrders.toStoreId, String(req.query.toStoreId)));
    if (s(req.query.status)) conds.push(eq(logisticsOrders.status, s(req.query.status)));
    if (s(req.query.method)) conds.push(eq(logisticsOrders.method, s(req.query.method)));
    const fromMs = msToDateFix(req.query.fromMs);
    const toMs = msToDateFix(req.query.toMs);
    const all = await db.select().from(logisticsOrders).where(and(...conds)).orderBy(desc(logisticsOrders.createdAt));
    const names = await storeNames(tid);
    const kw = s(req.query.keyword).toLowerCase();
    const rows = all.filter((r) => {
      if (fromMs && new Date(r.createdAt).getTime() < fromMs.getTime()) return false;
      if (toMs && new Date(r.createdAt).getTime() >= toMs.getTime()) return false;
      if (kw && !`${r.no}${r.trackingNo}${r.bizNo}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    return res.json({ items: rows.slice(0, limitOf(req, 120, 300)).map((r) => logisticsRow(r, names)) });
  }),
);

function msToDateFix(v: any): Date | undefined {
  const n = Number(v);
  if (!v || !Number.isFinite(n) || n <= 0) return undefined;
  return new Date(n);
}

inventoryExtRouter.post(
  '/inventory/create-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!['custom', 'transfer'].includes(s(b.kind) || 'custom')) fail('类别应为 custom 或 transfer');
    if (!s(b.method)) fail('请填写快递方式');
    const fee = round2(num(b.feeYuan));
    if (fee < 0) fail('费用不能为负');
    if (b.fromStoreId) await needStore(tid, b.fromStoreId);
    if (b.toStoreId) await needStore(tid, b.toStoreId);
    const names = await storeNames(tid);
    const d = new Date();
    const no = `WL${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(Math.floor(1000 + Math.random() * 9000))}`;
    const row = (
      await db
        .insert(logisticsOrders)
        .values({
          tenantId: tid, no, kind: s(b.kind) || 'custom', bizNo: s(b.bizNo),
          fromStoreId: b.fromStoreId ? String(b.fromStoreId) : null,
          toStoreId: b.toStoreId ? String(b.toStoreId) : null,
          fromStoreName: b.fromStoreId ? (names.get(String(b.fromStoreId)) ?? '') : '',
          toStoreName: s(b.toStoreName) || (b.toStoreId ? (names.get(String(b.toStoreId)) ?? '') : ''),
          sender: s(b.sender), receiver: s(b.receiver), receiverPhone: s(b.receiverPhone),
          receiverAddress: s(b.receiverAddress), method: s(b.method),
          trackingNo: s(b.trackingNo), feeYuan: String(fee),
          settleStatus: 'unsettled', expressStatus: '', status: 'pending',
          submitter: req.user?.username ?? '', note: s(b.note),
        })
        .returning()
    )[0];
    return res.json({ ok: true, id: row.id, no: row.no });
  }),
);

inventoryExtRouter.post(
  '/inventory/ship-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少物流单');
    const cur = await db
      .select()
      .from(logisticsOrders)
      .where(and(eq(logisticsOrders.id, String(b.id)), eq(logisticsOrders.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('物流单不存在', 404);
    if (cur[0].status !== 'pending') fail('只有未发货的物流单可以发货确认');
    const updated = await db
      .update(logisticsOrders)
      .set({
        status: 'shipped', trackingNo: s(b.trackingNo) || cur[0].trackingNo,
        expressStatus: s(b.expressStatus), shippedAt: Date.now(),
      })
      .where(eq(logisticsOrders.id, cur[0].id))
      .returning();
    const names = await storeNames(tid);
    return res.json(logisticsRow(updated[0], names));
  }),
);

inventoryExtRouter.post(
  '/inventory/sign-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少物流单');
    const cur = await db
      .select()
      .from(logisticsOrders)
      .where(and(eq(logisticsOrders.id, String(b.id)), eq(logisticsOrders.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('物流单不存在', 404);
    if (cur[0].status !== 'shipped') fail('只有已发货的物流单可以签收');
    const updated = await db
      .update(logisticsOrders)
      .set({ status: 'signed', signedAt: Date.now() })
      .where(eq(logisticsOrders.id, cur[0].id))
      .returning();
    const names = await storeNames(tid);
    return res.json(logisticsRow(updated[0], names));
  }),
);

inventoryExtRouter.post(
  '/inventory/cancel-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少物流单');
    const cur = await db
      .select()
      .from(logisticsOrders)
      .where(and(eq(logisticsOrders.id, String(b.id)), eq(logisticsOrders.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('物流单不存在', 404);
    if (cur[0].status === 'signed') fail('已签收的物流单不能取消');
    if (cur[0].settleStatus === 'settled') fail('已结算费用的物流单不能取消');
    if (cur[0].status === 'cancelled') fail('物流单已取消');
    const updated = await db
      .update(logisticsOrders)
      .set({ status: 'cancelled' })
      .where(eq(logisticsOrders.id, cur[0].id))
      .returning();
    const names = await storeNames(tid);
    return res.json(logisticsRow(updated[0], names));
  }),
);

inventoryExtRouter.post(
  '/inventory/settle-logistics',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('缺少物流单');
    const cur = await db
      .select()
      .from(logisticsOrders)
      .where(and(eq(logisticsOrders.id, String(b.id)), eq(logisticsOrders.tenantId, tid)))
      .limit(1);
    if (!cur.length) fail('物流单不存在', 404);
    const row = cur[0];
    if (row.status === 'cancelled') fail('已取消的物流单不能结算');
    if (row.settleStatus === 'settled') fail('物流费用已结算');
    const fee = yuan(row.feeYuan);
    const updated = await db.transaction(async (tx) => {
      if (fee > 0) {
        await postFlow(tx, {
          tenantId: tid, storeId: row.fromStoreId, accountId: b.accountId ? String(b.accountId) : null,
          direction: 'out', amount: fee, category: '物流费用',
          sourceType: 'logistics', sourceId: row.id, remark: `物流单 ${row.no} 快递费用结算`,
        });
      }
      return (
        await tx
          .update(logisticsOrders)
          .set({ settleStatus: 'settled', settledAt: Date.now(), flowId: null })
          .where(eq(logisticsOrders.id, row.id))
          .returning()
      )[0];
    });
    const names = await storeNames(tid);
    return res.json(logisticsRow(updated, names));
  }),
);

/* ---------------- 第八批：串码批量追踪 / 调拨在途 / 库龄积压 ---------------- */

/** 单码轨迹摘要（批量追踪用）：档案 + 入库/售出锚点 + 流水条数与最近一条。 */
async function traceSummary(tid: string, serial: string, names: Map<string, string>) {
  const rows = await db
    .select()
    .from(serials)
    .where(and(eq(serials.tenantId, tid), eq(serials.serial, serial)))
    .limit(1);
  if (!rows.length) return { serial, found: false, message: '未找到该串码档案' };
  const rec = rows[0];
  const prodRows = await db.select().from(products).where(eq(products.id, rec.productId)).limit(1);
  let purchaseSupplier = '';
  let purchaseAt = '';
  if (rec.purchaseId) {
    const pr = await db.select().from(purchases).where(eq(purchases.id, rec.purchaseId)).limit(1);
    if (pr.length) {
      purchaseSupplier = pr[0].supplier ?? '';
      purchaseAt = iso(pr[0].createdAt);
    }
  }
  let saleOrderNo = '';
  if (rec.orderId) {
    const orows = await db.select().from(orders).where(eq(orders.id, rec.orderId)).limit(1);
    if (orows.length) saleOrderNo = orows[0].orderNo;
  }
  const mvs = await db
    .select()
    .from(stockMovements)
    .where(and(eq(stockMovements.tenantId, tid), eq(stockMovements.serial, serial)))
    .orderBy(desc(stockMovements.createdAt))
    .limit(1);
  return {
    serial,
    found: true,
    product_name: prodRows.length ? prodRows[0].name : '',
    store_name: names.get(rec.storeId) ?? '',
    status: rec.status,
    status_label: serialStatusLabel(rec.status, rec.bizStatus ?? ''),
    created_at: iso(rec.createdAt),
    purchase_supplier: purchaseSupplier,
    purchase_at: purchaseAt,
    sale_order_no: saleOrderNo,
    last_event_type: mvs.length ? mvs[0].type : '',
    last_event_at: mvs.length ? iso(mvs[0].createdAt) : '',
  };
}

inventoryExtRouter.get(
  '/inventory/serial-traces',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const raw = s(req.query.serials);
    const list = [...new Set(raw.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean))];
    if (!list.length) fail('请输入至少一个串码');
    if (list.length > 100) fail('一次最多查询 100 个串码');
    const names = await storeNames(tid);
    const results = [];
    for (const serial of list) results.push(await traceSummary(tid, serial, names));
    return res.json({ results });
  }),
);

/* 调拨在途汇总（只读）：pending 调拨单按 调出店 × 调入店 × 商品 汇总待确认数量。 */
inventoryExtRouter.get(
  '/inventory/transfer-in-transit',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(transferOrders)
      .where(and(eq(transferOrders.tenantId, tid), eq(transferOrders.status, 'pending')))
      .orderBy(desc(transferOrders.createdAt));
    const names = await storeNames(tid);
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
    const prodNames = new Map(prodRows.map((p) => [p.id, p.name]));
    const agg = new Map<string, any>();
    for (const r of rows) {
      let qty = r.qty;
      try {
        const v = JSON.parse(r.serials || '[]');
        if (Array.isArray(v) && v.length) qty = v.length;
      } catch {
        /* 保持 qty */
      }
      const key = `${r.fromStoreId}|${r.toStoreId}|${r.productId}`;
      const cur = agg.get(key) || {
        from_store_id: r.fromStoreId,
        from_store_name: names.get(r.fromStoreId) ?? '',
        to_store_id: r.toStoreId,
        to_store_name: names.get(r.toStoreId) ?? '',
        product_id: r.productId,
        product_name: prodNames.get(r.productId) ?? '',
        qty: 0,
        orders: 0,
      };
      cur.qty += qty;
      cur.orders += 1;
      agg.set(key, cur);
    }
    return res.json({ rows: [...agg.values()], total_orders: rows.length });
  }),
);

/* 库龄积压计算（第八批口径，第十五批抽成共用）：串码机逐台（按建档时间）；数量机按入库批次近似（标注 approx）。
 * 阈值（第十五批扩展）：商户级 stale_days（默认 90），可被单店 stale_days_store:<storeId>、
 * 单品 stale_days_product:<productId> 覆盖，优先级 单品 > 单店 > 全局。fixedDays 传入时全量用该天数（旧清单接口的 days 参数）。 */
type StaleThresholds = { global: number; byStore: Map<string, number>; byProduct: Map<string, number> };
async function loadStaleThresholds(tid: string): Promise<StaleThresholds> {
  const rows = await db.select().from(tenantSettings).where(eq(tenantSettings.tenantId, tid));
  const out: StaleThresholds = { global: 90, byStore: new Map(), byProduct: new Map() };
  for (const r of rows) {
    const v = Math.floor(Number(r.value));
    if (!Number.isFinite(v) || v <= 0) continue;
    if (r.key === 'stale_days') out.global = v;
    else if (r.key.startsWith('stale_days_store:')) out.byStore.set(r.key.slice('stale_days_store:'.length), v);
    else if (r.key.startsWith('stale_days_product:')) out.byProduct.set(r.key.slice('stale_days_product:'.length), v);
  }
  return out;
}
function effStaleDays(th: StaleThresholds, storeId: string, productId: string): number {
  return th.byProduct.get(productId) ?? th.byStore.get(storeId) ?? th.global;
}

async function computeStaleRows(tid: string, fixedDays: number | null, storeFilter: string[] | null) {
  const th = await loadStaleThresholds(tid);
  const names = await storeNames(tid);
  const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
  const prodById = new Map(prodRows.map((p) => [p.id, p]));
  const dayAge = (d: Date) => Math.floor((Date.now() - d.getTime()) / (24 * 3600 * 1000));
  const daysFor = (storeId: string, productId: string) => fixedDays ?? effStaleDays(th, storeId, productId);

  // 串码机逐台
  const serialConds = [eq(serials.tenantId, tid), eq(serials.status, 'in_stock')];
  if (storeFilter) serialConds.push(inArray(serials.storeId, storeFilter));
  const inStockSerials = await db.select().from(serials).where(and(...serialConds)).orderBy(asc(serials.createdAt)).limit(5000);
  // 串码入库成本：其入库批次的 purchase_items.costPrice（按 purchaseId+productId 查），缺失时回退商品成本价；
  // 再减该串码累计价保/成本调整（第十八批，与结账实际成本同口径）
  const purchaseIds = [...new Set(inStockSerials.map((r) => r.purchaseId).filter(Boolean))] as string[];
  const costByPurchaseProduct = new Map<string, number>();
  if (purchaseIds.length) {
    const items = await db.select().from(purchaseItems).where(inArray(purchaseItems.purchaseId, purchaseIds));
    for (const it of items) costByPurchaseProduct.set(`${it.purchaseId}|${it.productId}`, yuan(it.costPrice));
  }
  const adjBySerial = new Map<string, number>();
  const adjRows = await db
    .select({ serial: costAdjustments.serial, amount: costAdjustments.amount })
    .from(costAdjustments)
    .where(and(eq(costAdjustments.tenantId, tid), eq(costAdjustments.kind, 'serial')));
  for (const a of adjRows) adjBySerial.set(a.serial, round2((adjBySerial.get(a.serial) ?? 0) + yuan(a.amount)));
  const serialRows: any[] = [];
  for (const r of inStockSerials) {
    if (!r.createdAt) continue;
    const age = dayAge(new Date(r.createdAt));
    if (age < daysFor(r.storeId, r.productId)) continue;
    const rawCost = (r.purchaseId ? costByPurchaseProduct.get(`${r.purchaseId}|${r.productId}`) : undefined) ?? yuan(prodById.get(r.productId)?.costPrice ?? 0);
    const cost = Math.max(0, round2(rawCost - (adjBySerial.get(r.serial) ?? 0)));
    serialRows.push({
      kind: 'serial',
      serial: r.serial,
      product_id: r.productId,
      product_name: prodById.get(r.productId)?.name ?? '',
      store_id: r.storeId,
      store_name: names.get(r.storeId) ?? '',
      qty: 1,
      age_days: age,
      since: iso(r.createdAt),
      cost_price: cost,
      approx: false,
    });
  }

  // 数量机按批次近似：超过该店该品阈值的老批次累计量（截断到当前库存量），成本取最老批次单价
  const stockConds = [eq(stock.tenantId, tid), sql`${stock.qty} > 0`];
  if (storeFilter) stockConds.push(inArray(stock.storeId, storeFilter));
  const stockRows = await db.select().from(stock).where(and(...stockConds));
  const batchRows = await db
    .select({ productId: purchaseItems.productId, qty: purchaseItems.qty, costPrice: purchaseItems.costPrice, storeId: purchases.storeId, createdAt: purchases.createdAt })
    .from(purchaseItems)
    .innerJoin(purchases, eq(purchaseItems.purchaseId, purchases.id))
    .where(eq(purchases.tenantId, tid))
    .orderBy(asc(purchases.createdAt));
  const batchesByKey = new Map<string, { qty: number; createdAt: Date; costPrice: number }[]>();
  for (const b of batchRows) {
    if (!b.createdAt) continue;
    const key = `${b.storeId}|${b.productId}`;
    const arr = batchesByKey.get(key) ?? [];
    arr.push({ qty: b.qty, createdAt: new Date(b.createdAt), costPrice: yuan(b.costPrice) });
    batchesByKey.set(key, arr);
  }
  const batchOut: any[] = [];
  for (const st of stockRows) {
    const p = prodById.get(st.productId);
    if (!p || p.serialManaged) continue;
    const days = daysFor(st.storeId, st.productId);
    const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000);
    const old = (batchesByKey.get(`${st.storeId}|${st.productId}`) ?? []).filter((b) => b.createdAt <= cutoff);
    if (!old.length) continue;
    const approxQty = Math.min(st.qty, old.reduce((a, b) => a + b.qty, 0));
    if (approxQty <= 0) continue;
    batchOut.push({
      kind: 'batch',
      serial: '',
      product_id: st.productId,
      product_name: p.name,
      store_id: st.storeId,
      store_name: names.get(st.storeId) ?? '',
      qty: approxQty,
      age_days: dayAge(old[0].createdAt),
      since: iso(old[0].createdAt),
      cost_price: old[0].costPrice,
      approx: true,
    });
  }
  return { thresholds: th, rows: [...serialRows, ...batchOut] };
}

/* 库龄积压清单：阈值天数 query days 优先（全量覆盖），否则按商户阈值（含单店/单品覆盖）。 */
inventoryExtRouter.get(
  '/inventory/stale-stock',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    let fixedDays: number | null = Math.floor(Number(req.query.days ?? NaN));
    if (!Number.isFinite(fixedDays) || fixedDays <= 0) fixedDays = null;
    const storeId = s(req.query.storeId);
    const scope = scopeStoreIds(req);
    let filter: string[] | null = scope;
    if (storeId && storeId !== 'all') filter = filter ? filter.filter((x) => x === storeId) : [storeId];
    const { thresholds, rows } = await computeStaleRows(tid, fixedDays, filter);
    return res.json({ days: fixedDays ?? thresholds.global, rows });
  }),
);

/* ---------------- 库存预警中心（第十五批） ----------------
 * 汇总滞销预警（与库龄积压同一套计算）+ 安全库存预警（复用 safetyStockConfigs 与现库存口径）。
 * 门店账号按作用域收口（本店+授权店）。 */
inventoryExtRouter.get(
  '/inventory/alerts',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = s(req.query.storeId);
    const scope = scopeStoreIds(req);
    let filter: string[] | null = scope;
    if (storeId && storeId !== 'all') filter = filter ? filter.filter((x) => x === storeId) : [storeId];
    const { thresholds, rows: staleRows } = await computeStaleRows(tid, null, filter);
    const names = await storeNames(tid);
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
    const prodNames = new Map(prodRows.map((p) => [p.id, p.name]));

    const cfgConds = [eq(safetyStockConfigs.tenantId, tid)];
    if (filter) cfgConds.push(inArray(safetyStockConfigs.storeId, filter));
    const cfgs = await db.select().from(safetyStockConfigs).where(and(...cfgConds));
    const safety: any[] = [];
    for (const c of cfgs) {
      const now = await stockOf(tid, c.storeId, c.productId);
      if (now >= c.safetyQty) continue;
      safety.push({
        product_id: c.productId,
        product_name: c.productName || (prodNames.get(c.productId) ?? ''),
        spec: c.spec,
        store_id: c.storeId,
        store_name: names.get(c.storeId) ?? '',
        stock_now: now,
        safety_qty: c.safetyQty,
        gap: c.safetyQty - now,
      });
    }
    safety.sort((a, z) => z.gap - a.gap);
    const staleUnits = staleRows.reduce((a, r) => a + (r.qty || 0), 0);
    return res.json({
      stale: staleRows,
      safety,
      thresholds: {
        global_days: thresholds.global,
        store_overrides: [...thresholds.byStore.entries()].map(([id, days]) => ({ store_id: id, store_name: names.get(id) ?? '', days })),
        product_overrides: [...thresholds.byProduct.entries()].map(([id, days]) => ({ product_id: id, product_name: prodNames.get(id) ?? '', days })),
      },
      totals: { stale_units: staleUnits, safety_items: safety.length, total_alerts: staleUnits + safety.length },
    });
  }),
);

/* 滞销阈值设置（第十五批）：kind=global|store|product；days 传空/0 = 清除覆盖（全局清除后回默认 90）。仅商户管理员。 */
inventoryExtRouter.post(
  '/inventory/stale-threshold',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (req.user && req.user.role === 'store_admin') fail('门店账号不能修改预警阈值', 403);
    const b = req.body || {};
    const kind = s(b.kind);
    if (kind !== 'global' && kind !== 'store' && kind !== 'product') fail('阈值类型不正确');
    const targetId = s(b.targetId);
    let key = 'stale_days';
    if (kind === 'store') {
      if (!targetId) fail('请选择门店');
      await needStore(tid, targetId);
      key = `stale_days_store:${targetId}`;
    } else if (kind === 'product') {
      if (!targetId) fail('请选择商品');
      await needProduct(tid, targetId);
      key = `stale_days_product:${targetId}`;
    }
    const raw = b.days;
    const clear = raw === undefined || raw === null || raw === '' || Number(raw) === 0;
    if (clear) {
      await db.delete(tenantSettings).where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, key)));
      return res.json({ ok: true, cleared: true });
    }
    const days = Math.floor(Number(raw));
    if (!Number.isFinite(days) || days < 1 || days > 3650) fail('阈值天数不正确（1–3650）');
    const existing = await db
      .select()
      .from(tenantSettings)
      .where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, key)))
      .limit(1);
    if (existing.length) {
      await db.update(tenantSettings).set({ value: String(days) }).where(eq(tenantSettings.id, existing[0].id));
    } else {
      await db.insert(tenantSettings).values({ tenantId: tid, key, value: String(days) });
    }
    return res.json({ ok: true, days });
  }),
);
