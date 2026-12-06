/**
 * carrier.ts — 运营商模块（v26 同步，artifact §4 + 平台汇总 getPlatformCarrierStats）。
 * 挂载由统筹做（routes.ts），本文件只导出 carrierRouter。
 *
 * 金额约定：接口出入参一律用“元”（number，2 位小数）。为与规格书字段名保持一致，
 * 响应里仍沿用 artifact 的 *_cents 字段名（如 amount_cents、total_amount_cents），
 * 但其值是“元”不是分（部署 numeric(12,2) 存元；artifact 的分在边界 ÷100 换算）。
 * 入参里的 *_cents 字段不存在；金额入参用 amountYuan / commissionYuan / priceYuan 等（元）。
 * id 一律为 uuid 字符串（部署主键是 uuid，不是 artifact 的自增整数）。
 *
 * 记账：业务收款 / 退款 / 佣金冲回 / 佣金支出 / 达量奖励全部走 postFlow（common.ts），
 * 与业务写操作同在一个 db.transaction 里。注意 postFlow 目前是财务模块的占位实现，
 * 未实现前这些带记账的动作会返回 500「资金流水模块尚未实现」，业务写操作随事务回滚，
 * 不会产生半截数据；待财务模块实现 postFlow 后无需改本文件即可打通。
 */
import { and, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { requireAuth } from '../auth';
import { db } from '../db';
import {
  carrierChannels,
  carrierCommissionDetails,
  carrierCommissionRules,
  carrierCommissionStandards,
  carrierConfigs,
  carrierOrders,
  carrierPayrolls,
  carrierPayrollLines,
  carrierPlans,
  carrierPlanUsers,
  carrierPrepaidFlows,
  carrierReconImports,
  carrierReconLines,
  carrierRewards,
  carrierRuleCategories,
  carrierSchemes,
  carrierRentRules,
  carrierSettlementLines,
  carrierSettlements,
  carrierTargets,
  carrierWorkerNos,
  finFlows,
  members,
  orders,
  stores,
  tenants,
} from '../db/schema';
import { assertNoActiveSubsidyOrder, fail, num, parseRange, postFlow, round2, tenant, wrap, writeOpLog } from './common';

export const carrierRouter = express.Router();
carrierRouter.use(requireAuth);

const yuan = (v: unknown): number => round2(num(v));
const iso = (d: Date | null | undefined): string => (d ? d.toISOString() : '');
const s = (v: unknown, max = 255): string => String(v ?? '').trim().slice(0, max);
const likePat = (kw: string): string => `%${kw.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const clampLimit = (v: unknown, def: number, max: number): number => {
  const n = Math.floor(num(v));
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
};
/** GET 查询串里的 id：空串 / 'null' / 'undefined' 视为未传。 */
const qid = (v: unknown): string | null => {
  const t = String(v ?? '').trim();
  return t === '' || t === 'null' || t === 'undefined' || t === 'all' ? null : t;
};
const qnum = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

function carrierNo(): string {
  const now = new Date();
  return `YY${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate(),
  ).padStart(2, '0')}-${String(now.getTime()).slice(-6)}`;
}

async function storeNameMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}
async function orderNoMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(orders).where(eq(orders.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.orderNo]));
}
async function schemeNameMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(carrierSchemes).where(eq(carrierSchemes.tenantId, tid));
  return new Map(rows.map((r) => [r.id, r.name]));
}

type CarrierOrderRow = typeof carrierOrders.$inferSelect;
function carrierOrderRow(
  r: CarrierOrderRow,
  storeName: Map<string, string>,
  orderNo: Map<string, string>,
): Record<string, unknown> {
  return {
    id: r.id,
    order_no: r.orderNo,
    store_id: r.storeId,
    store_name: storeName.get(r.storeId) ?? '',
    operator_name: r.operatorName,
    biz_type: r.bizType,
    plan_name: r.planName,
    plan_id: r.planId,
    member_id: r.memberId,
    customer_name: r.customerName,
    customer_phone: r.customerPhone,
    id_card: r.idCard,
    worker_no: r.workerNo,
    amount_cents: yuan(r.amount),
    commission_cents: yuan(r.commission),
    actual_commission_cents: r.actualCommission == null ? null : yuan(r.actualCommission),
    commission_rule_id: r.commissionRuleId,
    commission_paid: r.commissionPaid,
    scheme_id: r.schemeId,
    linked_order_id: r.linkedOrderId,
    linked_order_no: r.linkedOrderId ? orderNo.get(r.linkedOrderId) ?? '' : '',
    account_id: r.accountId,
    account_name: '', // 资金账户名来自财务模块 fin_accounts，接入后补
    status: r.status,
    refund_note: r.refundNote,
    note: r.note,
    created_at: iso(r.createdAt),
  };
}

type CarrierRuleRow = typeof carrierCommissionRules.$inferSelect;
/** 使用范围（门店 id 数组）：空/未设 = 全部门店通用（第十二批）。 */
function scopeIdsOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x ?? '').trim()).filter(Boolean);
}
/** 入参里的门店范围：逐个校验门店存在，去重后返回。 */
async function parseScopeStoreIds(tid: string, raw: unknown): Promise<string[]> {
  const ids = [...new Set(scopeIdsOf(raw))];
  for (const id of ids) await requireStore(tid, id);
  return ids;
}
/** 按方案与匹配优先级（套餐 > 业务类型 > 运营商）找一条佣金规则，算出佣金（元）。
 *  第十二批：先按订单门店过滤使用范围——范围含该店的规则优先于全店通用规则，再走特异性打分。 */
function matchCommission(
  rules: CarrierRuleRow[],
  schemeId: string | null,
  operatorName: string,
  bizType: string,
  planName: string,
  amountYuan: number,
  storeId?: string,
): { ruleId: string | null; commission: number } {
  const pool = rules.filter((r) => r.active && (schemeId != null ? r.schemeId === schemeId : r.schemeId == null));
  const score = (r: CarrierRuleRow): number => {
    if (r.planName && r.planName !== planName) return -1;
    if (r.bizType && r.bizType !== bizType) return -1;
    if (r.operatorName && r.operatorName !== operatorName) return -1;
    return (r.planName ? 4 : 0) + (r.bizType ? 2 : 0) + (r.operatorName ? 1 : 0);
  };
  const pick = (list: CarrierRuleRow[]): CarrierRuleRow | null => {
    let best: CarrierRuleRow | null = null;
    let bestScore = -1;
    for (const r of list) {
      const sc = score(r);
      if (sc > bestScore) {
        best = r;
        bestScore = sc;
      }
    }
    return bestScore >= 0 ? best : null;
  };
  let best: CarrierRuleRow | null = null;
  if (storeId) {
    const scoped = pool.filter((r) => scopeIdsOf(r.scopeStoreIds).includes(storeId));
    best = pick(scoped);
    if (!best) best = pick(pool.filter((r) => scopeIdsOf(r.scopeStoreIds).length === 0));
  } else {
    best = pick(pool);
  }
  if (!best) return { ruleId: null, commission: 0 };
  const commission = best.mode === 'percent' ? round2((amountYuan * best.rateBp) / 10000) : yuan(best.fixedAmount);
  return { ruleId: best.id, commission };
}

function monthRangeMs(month: string): { from: number; to: number } {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  const from = new Date(y, m - 1, 1).getTime();
  const to = new Date(y, m, 1).getTime();
  return { from, to };
}

type CarrierTargetRow = typeof carrierTargets.$inferSelect;
/** 达量任务在某月的达成数：按任务的门店/工号过滤当月已办理（未退款）业务单。 */
/* ---------------- 预存款进度（第十批） ---------------- */

async function prepaidProgress(tid: string, t: CarrierTargetRow) {
  const { from, to } = monthRangeMs(t.month);
  const flows = await db
    .select()
    .from(carrierPrepaidFlows)
    .where(and(
      eq(carrierPrepaidFlows.tenantId, tid),
      eq(carrierPrepaidFlows.kind, 'deduct'),
      sql`${carrierPrepaidFlows.createdAt} >= ${new Date(from)}`,
      sql`${carrierPrepaidFlows.createdAt} < ${new Date(to)}`,
    ));
  const rows = flows.filter((f) => (t.storeId == null || f.storeId === t.storeId) && (!t.operatorName || f.operatorName === t.operatorName));
  const deductTotal = round2(rows.reduce((sum, f) => sum + num(f.amount), 0));
  const reached = num(t.targetAmount) > 0 && deductTotal >= num(t.targetAmount);
  return { deductTotal, flowCount: rows.length, reached };
}

function targetProgress(t: CarrierTargetRow, monthOrders: CarrierOrderRow[]) {
  const rows = monthOrders.filter(
    (o) => (t.storeId == null || o.storeId === t.storeId) && (t.workerNo === '' || o.workerNo === t.workerNo) && (!t.operatorName || o.operatorName === t.operatorName),
  );
  const achievedCount = rows.length;
  const achievedAmount = round2(rows.reduce((sum, o) => sum + num(o.amount), 0));
  const countPct = t.targetCount > 0 ? Math.min(100, Math.round((achievedCount / t.targetCount) * 100)) : 0;
  const amountPct =
    num(t.targetAmount) > 0 ? Math.min(100, Math.round((achievedAmount / num(t.targetAmount)) * 100)) : 0;
  const reached =
    (t.targetCount <= 0 || achievedCount >= t.targetCount) &&
    (num(t.targetAmount) <= 0 || achievedAmount >= num(t.targetAmount)) &&
    (t.targetCount > 0 || num(t.targetAmount) > 0);
  return { achievedCount, achievedAmount, countPct, amountPct, reached };
}

async function requireStore(tid: string, storeId: string): Promise<void> {
  const rows = await db
    .select()
    .from(stores)
    .where(sql`${stores.id} = ${storeId} AND ${stores.tenantId} = ${tid}`)
    .limit(1);
  if (!rows.length) fail('所选门店不存在');
}

/* ---------------- 业务配置 ---------------- */
carrierRouter.get(
  '/list-carrier-configs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierConfigs).where(eq(carrierConfigs.tenantId, tid)).orderBy(carrierConfigs.id);
    return res.json({
      configs: rows.map((r) => ({
        id: r.id, kind: r.kind, name: r.name, active: r.active,
        est_deduction_rate: r.estDeductionRate == null ? null : num(r.estDeductionRate),
      })),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-config',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const kind = s(b.kind, 32);
    const name = s(b.name, 30);
    if (kind !== 'operator' && kind !== 'biztype') fail('配置类型不正确');
    if (!name) fail('请填写配置名称');
    const active = b.active !== false;
    // 预估核质量折损率%（可选）：未传 = 更新时保持原值 / 新建时为空；传 null/'' = 清空
    let estRate: string | null | undefined;
    if (b.estDeductionRatePct !== undefined) {
      if (b.estDeductionRatePct === null || b.estDeductionRatePct === '') {
        estRate = null;
      } else {
        const n = num(b.estDeductionRatePct);
        if (!Number.isFinite(n) || n < 0 || n > 100) fail('预估折损率应在 0–100% 之间');
        estRate = String(round2(n));
      }
    }
    // 同租户同 kind 同名校验（排除自身）：避免同名配置重复导致按名称匹配时口径漂移
    {
      const dupConds: any[] = [
        eq(carrierConfigs.tenantId, tid),
        eq(carrierConfigs.kind, kind),
        eq(carrierConfigs.name, name),
      ];
      if (b.id) dupConds.push(sql`${carrierConfigs.id} <> ${b.id}`);
      const dup = await db.select().from(carrierConfigs).where(and(...dupConds)).limit(1);
      if (dup.length) fail(`同类配置「${name}」已存在，请勿重复保存`);
    }
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierConfigs)
        .where(sql`${carrierConfigs.id} = ${b.id} AND ${carrierConfigs.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这个配置不存在');
      await db
        .update(carrierConfigs)
        .set({ kind, name, active, ...(estRate !== undefined ? { estDeductionRate: estRate } : {}) })
        .where(eq(carrierConfigs.id, rows[0].id));
      // 业务类型改名：规则/提成标准/套餐按名称匹配，同步改名避免静默失效（历史业务单不改）
      if (kind === 'biztype' && rows[0].name !== name) {
        const old = rows[0].name;
        await db.update(carrierCommissionRules).set({ bizType: name }).where(and(eq(carrierCommissionRules.tenantId, tid), eq(carrierCommissionRules.bizType, old)));
        await db.update(carrierCommissionStandards).set({ bizType: name }).where(and(eq(carrierCommissionStandards.tenantId, tid), eq(carrierCommissionStandards.bizType, old)));
        await db.update(carrierPlans).set({ bizType: name }).where(and(eq(carrierPlans.tenantId, tid), eq(carrierPlans.bizType, old)));
      }
      // 运营商改名：规则/提成标准/套餐/工号均按运营商名称匹配，同步改名避免断链（历史业务单不改）
      if (kind === 'operator' && rows[0].name !== name) {
        const old = rows[0].name;
        await db.update(carrierCommissionRules).set({ operatorName: name }).where(and(eq(carrierCommissionRules.tenantId, tid), eq(carrierCommissionRules.operatorName, old)));
        await db.update(carrierCommissionStandards).set({ operatorName: name }).where(and(eq(carrierCommissionStandards.tenantId, tid), eq(carrierCommissionStandards.operatorName, old)));
        await db.update(carrierPlans).set({ operatorName: name }).where(and(eq(carrierPlans.tenantId, tid), eq(carrierPlans.operatorName, old)));
        await db.update(carrierWorkerNos).set({ operatorName: name }).where(and(eq(carrierWorkerNos.tenantId, tid), eq(carrierWorkerNos.operatorName, old)));
      }
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db
      .insert(carrierConfigs)
      .values({ tenantId: tid, kind, name, active, estDeductionRate: estRate ?? null })
      .returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 套餐目录 ---------------- */
carrierRouter.get(
  '/list-carrier-plans',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierPlans).where(eq(carrierPlans.tenantId, tid)).orderBy(desc(carrierPlans.id));
    return res.json({
      plans: rows.map((r) => ({
        id: r.id,
        operator_name: r.operatorName,
        biz_type: r.bizType,
        name: r.name,
        price_cents: yuan(r.price),
        note: r.note,
        active: r.active,
      })),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-plan',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 60);
    if (!name) fail('请填写套餐名称');
    const price = yuan(b.priceYuan);
    if (price < 0 || price > 1000000) fail('套餐价格不正确');
    const vals = {
      operatorName: s(b.operatorName, 30),
      bizType: s(b.bizType, 30),
      name,
      price: String(price),
      note: s(b.note, 120),
      active: b.active !== false,
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierPlans)
        .where(sql`${carrierPlans.id} = ${b.id} AND ${carrierPlans.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这个套餐不存在');
      await db.update(carrierPlans).set(vals).where(eq(carrierPlans.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierPlans).values({ tenantId: tid, ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 渠道 ---------------- */
carrierRouter.get(
  '/list-carrier-channels',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierChannels).where(eq(carrierChannels.tenantId, tid)).orderBy(desc(carrierChannels.id));
    return res.json({
      channels: rows.map((r) => ({
        id: r.id,
        operator_name: r.operatorName,
        name: r.name,
        contact: r.contact,
        phone: r.phone,
        settle_method: r.settleMethod,
        note: r.note,
        active: r.active,
      })),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-channel',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 60);
    if (!name) fail('请填写渠道名称');
    const vals = {
      operatorName: s(b.operatorName, 30),
      name,
      contact: s(b.contact, 30),
      phone: s(b.phone, 20),
      settleMethod: s(b.settleMethod, 40),
      note: s(b.note, 120),
      active: b.active !== false,
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierChannels)
        .where(sql`${carrierChannels.id} = ${b.id} AND ${carrierChannels.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这个渠道不存在');
      await db.update(carrierChannels).set(vals).where(eq(carrierChannels.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierChannels).values({ tenantId: tid, ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 工号 ---------------- */
carrierRouter.get(
  '/list-carrier-worker-nos',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierWorkerNos).where(eq(carrierWorkerNos.tenantId, tid)).orderBy(desc(carrierWorkerNos.id));
    const names = await storeNameMap(tid);
    return res.json({
      workers: rows.map((r) => ({
        id: r.id,
        store_id: r.storeId,
        store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
        worker_no: r.workerNo,
        staff_name: r.staffName,
        operator_name: r.operatorName,
        active: r.active,
      })),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-worker-no',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const workerNo = s(b.workerNo, 30);
    if (!workerNo) fail('请填写工号');
    // 第十二批：工号必须归属门店（员工调店 = 改挂门店，历史业务单不受影响）
    const storeId = qid(b.storeId);
    if (!storeId) fail('请选择归属门店：工号必须挂在一家门店下');
    await requireStore(tid, storeId);
    const operatorName = s(b.operatorName, 30);
    const vals = {
      storeId,
      workerNo,
      staffName: s(b.staffName, 30),
      operatorName,
      active: b.active !== false,
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierWorkerNos)
        .where(sql`${carrierWorkerNos.id} = ${b.id} AND ${carrierWorkerNos.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这个工号不存在');
      const dup = await db
        .select()
        .from(carrierWorkerNos)
        .where(and(
          eq(carrierWorkerNos.tenantId, tid),
          eq(carrierWorkerNos.operatorName, operatorName),
          eq(carrierWorkerNos.workerNo, workerNo),
          sql`${carrierWorkerNos.id} <> ${rows[0].id}`,
        ))
        .limit(1);
      if (dup.length) fail(`工号 ${workerNo} 在运营商「${operatorName || '未填'}」下已登记（员工 ${dup[0].staffName || '未填'}），不能重复登记`);
      await db.update(carrierWorkerNos).set(vals).where(eq(carrierWorkerNos.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const dup = await db
      .select()
      .from(carrierWorkerNos)
      .where(and(
        eq(carrierWorkerNos.tenantId, tid),
        eq(carrierWorkerNos.operatorName, operatorName),
        eq(carrierWorkerNos.workerNo, workerNo),
      ))
      .limit(1);
    if (dup.length) fail(`工号 ${workerNo} 在运营商「${operatorName || '未填'}」下已登记（员工 ${dup[0].staffName || '未填'}），不能重复登记`);
    const [row] = await db.insert(carrierWorkerNos).values({ tenantId: tid, ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 业务单 ---------------- */
carrierRouter.post(
  '/create-carrier-order',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const operatorName = s(b.operatorName, 30);
    const bizType = s(b.bizType, 30);
    if (!operatorName) fail('请选择运营商');
    if (!bizType) fail('请选择业务类型');
    // 停用校验：运营商/业务类型配置已停用时拦截办单（无对应配置行时不拦，兼容历史自由录入）
    {
      const cfgs = await db
        .select()
        .from(carrierConfigs)
        .where(eq(carrierConfigs.tenantId, tid));
      const opCfg = cfgs.find((c) => c.kind === 'operator' && c.name === operatorName);
      if (opCfg && !opCfg.active) fail(`运营商「${operatorName}」已停用，不能办单`);
      const bizCfg = cfgs.find((c) => c.kind === 'biztype' && c.name === bizType);
      if (bizCfg && !bizCfg.active) fail(`业务类型「${bizType}」已停用，不能办单`);
    }
    // 第十二批：工号必须来自工号档案——选中工号自动带出归属门店作为订单门店（管理员可改选其他门店）
    const workerId = qid(b.workerId);
    const workerNoInput = s(b.workerNo, 30);
    let workerRow: typeof carrierWorkerNos.$inferSelect | null = null;
    if (workerId) {
      const w = await db
        .select()
        .from(carrierWorkerNos)
        .where(sql`${carrierWorkerNos.id} = ${workerId} AND ${carrierWorkerNos.tenantId} = ${tid}`)
        .limit(1);
      if (!w.length) fail('所选工号不存在，请重新选择');
      workerRow = w[0];
    } else if (workerNoInput) {
      const w = await db
        .select()
        .from(carrierWorkerNos)
        .where(and(
          eq(carrierWorkerNos.tenantId, tid),
          eq(carrierWorkerNos.operatorName, operatorName),
          eq(carrierWorkerNos.workerNo, workerNoInput),
        ));
      if (!w.length) fail(`工号 ${workerNoInput} 尚未登记，请先在「套餐与渠道 → 工号登记」中登记并归属门店后再办单`);
      workerRow = w.find((x) => x.storeId) ?? w[0];
    }
    if (!workerRow) fail('请选择办理工号');
    if (!workerRow.active) fail('该工号已停用，不能办单，请选择启用中的工号');
    if (!workerRow.storeId) fail('该工号尚未登记归属门店，请先在「套餐与渠道 → 工号登记」中补齐归属后再办单');
    const workerNo = workerRow.workerNo;
    const storeId: string = qid(b.storeId) ?? (workerRow.storeId as string);
    await requireStore(tid, storeId);
    const planId = qid(b.planId);
    const memberId = qid(b.memberId);
    const schemeId = qid(b.schemeId);
    const linkedOrderId = qid(b.linkedOrderId);
    // 国补硬限制（第三十批）：已挂国补申报的销售单不能追加运营商业务
    if (linkedOrderId) await assertNoActiveSubsidyOrder(db, tid, linkedOrderId, '追加运营商业务');
    const accountId = qid(b.accountId);
    let customerName = s(b.customerName, 30);
    let customerPhone = s(b.customerPhone, 20);
    if (memberId) {
      const m = await db
        .select()
        .from(members)
        .where(sql`${members.id} = ${memberId} AND ${members.tenantId} = ${tid}`)
        .limit(1);
      if (!m.length) fail('关联的会员不存在');
      if (!customerName) customerName = m[0].name;
      if (!customerPhone) customerPhone = m[0].phone;
    }
    let planName = s(b.planName, 60);
    if (planId) {
      const p = await db
        .select()
        .from(carrierPlans)
        .where(sql`${carrierPlans.id} = ${planId} AND ${carrierPlans.tenantId} = ${tid}`)
        .limit(1);
      if (!p.length) fail('所选套餐不存在');
      planName = p[0].name;
    }
    if (linkedOrderId) {
      const o = await db
        .select()
        .from(orders)
        .where(sql`${orders.id} = ${linkedOrderId} AND ${orders.tenantId} = ${tid}`)
        .limit(1);
      if (!o.length) fail('关联的销售订单不存在');
    }
    if (schemeId) {
      const sc = await db
        .select()
        .from(carrierSchemes)
        .where(sql`${carrierSchemes.id} = ${schemeId} AND ${carrierSchemes.tenantId} = ${tid}`)
        .limit(1);
      if (!sc.length) fail('所选佣金方案不存在');
      if (!sc[0].active) fail('所选佣金方案已停用，请选择启用中的方案');
      // 第十二批：方案使用范围校验——下哪个店的账就按哪个店的规则走，方案不适用于该店直接拦截
      const scScope = scopeIdsOf(sc[0].scopeStoreIds);
      if (scScope.length && !scScope.includes(storeId)) fail('所选佣金方案不适用于该门店，请选择该门店可用的方案');
      if (!scScope.length && sc[0].scope === 'store' && sc[0].storeId && sc[0].storeId !== storeId) fail('所选佣金方案不适用于该门店，请选择该门店可用的方案');
      if (sc[0].scope === 'worker' && sc[0].workerNo && sc[0].workerNo !== workerNo) fail(`所选佣金方案限定工号 ${sc[0].workerNo}，与办理工号不一致`);
    }
    const amount = yuan(b.amountYuan);
    if (amount < 0 || amount > 10000000) fail('业务金额不正确');
    // 佣金：手工填写则覆盖；不填按所选方案的规则自动算（套餐 > 业务类型 > 运营商）。
    let commission = 0;
    let ruleId: string | null = null;
    if (b.commissionYuan !== null && b.commissionYuan !== undefined && b.commissionYuan !== '') {
      commission = yuan(b.commissionYuan);
      if (commission < 0 || commission > 10000000) fail('佣金金额不正确');
    } else {
      const rules = await db.select().from(carrierCommissionRules).where(eq(carrierCommissionRules.tenantId, tid));
      const matched = matchCommission(rules, schemeId, operatorName, bizType, planName, amount, storeId);
      commission = matched.commission;
      ruleId = matched.ruleId;
    }
    const orderNo = carrierNo();
    const note = s(b.note, 120);
    const idCard = s(b.idCard, 20);
    const inserted = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(carrierOrders)
        .values({
          tenantId: tid,
          storeId,
          orderNo,
          operatorName,
          bizType,
          planName,
          planId,
          memberId,
          customerName,
          customerPhone,
          idCard,
          workerNo,
          amount: String(amount),
          commission: String(commission),
          commissionRuleId: ruleId,
          schemeId,
          linkedOrderId,
          accountId,
          status: 'active',
          note,
        })
        .returning();
      if (!row) fail('办理失败，请重试');
      if (amount > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId,
          accountId,
          direction: 'in',
          amount,
          category: '运营商业务收款',
          sourceType: 'carrier',
          sourceId: row.id,
          remark: `${operatorName}·${bizType}${planName ? `·${planName}` : ''}`,
        });
      }
      return row;
    });
    const storeNames = await storeNameMap(tid);
    const orderNos = await orderNoMap(tid);
    return res.json({ order: carrierOrderRow(inserted, storeNames, orderNos) });
  }),
);

carrierRouter.get(
  '/list-carrier-orders',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query;
    const storeId = qid(q.storeId);
    const operatorName = s(q.operatorName, 30);
    const bizType = s(q.bizType, 30);
    const status = s(q.status, 32);
    const keyword = s(q.keyword, 60);
    const { from, to } = parseRange(req);
    const limit = clampLimit(q.limit, 200, 500);
    const conds: any[] = [eq(carrierOrders.tenantId, tid)];
    if (storeId) conds.push(eq(carrierOrders.storeId, storeId));
    if (operatorName) conds.push(eq(carrierOrders.operatorName, operatorName));
    if (bizType) conds.push(eq(carrierOrders.bizType, bizType));
    if (status === 'active' || status === 'refunded') conds.push(eq(carrierOrders.status, status));
    if (from) conds.push(sql`${carrierOrders.createdAt} >= ${from}`);
    if (to) conds.push(sql`${carrierOrders.createdAt} < ${to}`);
    if (keyword) {
      const kw = likePat(keyword);
      conds.push(
        sql`(${carrierOrders.orderNo} ILIKE ${kw} OR ${carrierOrders.customerName} ILIKE ${kw} OR ${carrierOrders.customerPhone} ILIKE ${kw} OR ${carrierOrders.planName} ILIKE ${kw} OR ${carrierOrders.workerNo} ILIKE ${kw})`,
      );
    }
    const rows = await db
      .select()
      .from(carrierOrders)
      .where(sql.join(conds, sql` AND `))
      .orderBy(desc(carrierOrders.createdAt))
      .limit(limit);
    const storeNames = await storeNameMap(tid);
    const orderNos = await orderNoMap(tid);
    return res.json({ orders: rows.map((r) => carrierOrderRow(r, storeNames, orderNos)) });
  }),
);

carrierRouter.post(
  '/refund-carrier-orders',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const ids: string[] = Array.isArray(b.ids) ? b.ids.map((x: unknown) => String(x)) : [];
    if (ids.length < 1 || ids.length > 100) fail('请至少选择一单，最多 100 单');
    const note = s(b.note, 120);
    const result = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(carrierOrders)
        .where(and(eq(carrierOrders.tenantId, tid), inArray(carrierOrders.id, ids)));
      let refunded = 0;
      for (const r of rows) {
        if (r.status !== 'active') continue;
        // 条件状态抢占：仅当仍为 active 时才置退款，抢不到说明已被并发处理，跳过且不记流水
        const claimed = await tx
          .update(carrierOrders)
          .set({ status: 'refunded', refundNote: note })
          .where(and(eq(carrierOrders.id, r.id), eq(carrierOrders.status, 'active')))
          .returning();
        if (!claimed.length) continue;
        if (num(r.amount) > 0) {
          await postFlow(tx, {
            tenantId: tid,
            storeId: r.storeId,
            accountId: r.accountId,
            direction: 'out',
            amount: yuan(r.amount),
            category: '运营商业务退款',
            sourceType: 'carrier',
            sourceId: r.id,
            remark: note || '业务退款',
          });
        }
        if (r.commissionPaid && num(r.commission) > 0) {
          await postFlow(tx, {
            tenantId: tid,
            storeId: r.storeId,
            accountId: r.accountId,
            direction: 'in',
            amount: yuan(r.commission),
            category: '运营商佣金冲回',
            sourceType: 'carrier',
            sourceId: r.id,
            remark: '退款冲减已结算佣金',
          });
          await tx.update(carrierOrders).set({ commissionPaid: false }).where(eq(carrierOrders.id, r.id));
        }
        refunded++;
      }
      return { refunded, skipped: ids.length - refunded };
    });
    return res.json(result);
  }),
);

carrierRouter.post(
  '/pay-carrier-commissions',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const ids: string[] = Array.isArray(b.ids) ? b.ids.map((x: unknown) => String(x)) : [];
    if (ids.length < 1 || ids.length > 200) fail('请至少选择一单，最多 200 单');
    const accountId = qid(b.accountId);
    const result = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(carrierOrders)
        .where(
          and(
            eq(carrierOrders.tenantId, tid),
            inArray(carrierOrders.id, ids),
            eq(carrierOrders.status, 'active'),
            eq(carrierOrders.commissionPaid, false),
          ),
        );
      const payable = rows.filter((r) => num(r.commission) > 0);
      const total = round2(payable.reduce((sum, r) => sum + num(r.commission), 0));
      for (const r of payable) {
        await tx.update(carrierOrders).set({ commissionPaid: true }).where(eq(carrierOrders.id, r.id));
      }
      if (total > 0) {
        await postFlow(tx, {
          tenantId: tid,
          accountId,
          direction: 'out',
          amount: total,
          category: '运营商佣金支出',
          sourceType: 'carrier',
          remark: `佣金结算 ${payable.length} 单`,
        });
      }
      return { paid_count: payable.length, total_cents: total };
    });
    return res.json(result);
  }),
);

carrierRouter.get(
  '/get-carrier-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query;
    const storeId = qid(q.storeId);
    const { from, to } = parseRange(req);
    const fromMs = from ? from.getTime() : new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const toMs = to ? to.getTime() : Date.now();
    const conds: any[] = [
      eq(carrierOrders.tenantId, tid),
      sql`${carrierOrders.createdAt} >= ${new Date(fromMs)}`,
      sql`${carrierOrders.createdAt} < ${new Date(toMs)}`,
    ];
    if (storeId) conds.push(eq(carrierOrders.storeId, storeId));
    const rows = await db
      .select()
      .from(carrierOrders)
      .where(sql.join(conds, sql` AND `));
    const active = rows.filter((r) => r.status === 'active');
    const names = await storeNameMap(tid);
    const bucket = (keyOf: (r: CarrierOrderRow) => string) => {
      const m = new Map<string, { count: number; amount: number; commission: number }>();
      for (const r of active) {
        const k = keyOf(r) || '未分类';
        const cur = m.get(k) ?? { count: 0, amount: 0, commission: 0 };
        cur.count++;
        cur.amount = round2(cur.amount + num(r.amount));
        cur.commission = round2(cur.commission + num(r.commission));
        m.set(k, cur);
      }
      return [...m.entries()]
        .map(([name, v]) => ({ name, count: v.count, amount_cents: v.amount, commission_cents: v.commission }))
        .sort((a, b2) => b2.amount_cents - a.amount_cents);
    };
    const storeMap = new Map<string, { count: number; amount: number; commission: number }>();
    for (const r of active) {
      const cur = storeMap.get(r.storeId) ?? { count: 0, amount: 0, commission: 0 };
      cur.count++;
      cur.amount = round2(cur.amount + num(r.amount));
      cur.commission = round2(cur.commission + num(r.commission));
      storeMap.set(r.storeId, cur);
    }
    return res.json({
      total_count: active.length,
      total_amount_cents: round2(active.reduce((sum, r) => sum + num(r.amount), 0)),
      total_commission_cents: round2(active.reduce((sum, r) => sum + num(r.commission), 0)),
      refunded_count: rows.length - active.length,
      by_operator: bucket((r) => r.operatorName),
      by_biztype: bucket((r) => r.bizType),
      by_store: [...storeMap.entries()]
        .map(([sid, v]) => ({
          store_id: sid,
          store_name: names.get(sid) ?? '',
          count: v.count,
          amount_cents: v.amount,
          commission_cents: v.commission,
        }))
        .sort((a, b2) => b2.amount_cents - a.amount_cents),
    });
  }),
);

/* ---------------- 套餐用户导入 ---------------- */
carrierRouter.post(
  '/import-carrier-plan-users',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const storeId = qid(b.storeId);
    if (storeId) await requireStore(tid, storeId);
    const rowsIn: any[] = Array.isArray(b.rows) ? b.rows : [];
    if (rowsIn.length > 1000) fail('一次最多导入 1000 行');
    const existing = await db.select().from(carrierPlanUsers).where(eq(carrierPlanUsers.tenantId, tid));
    const seen = new Set(existing.map((r) => `${r.phone}|${r.planName}`));
    let ok = 0;
    const errors: { row: number; message: string }[] = [];
    for (let i = 0; i < rowsIn.length; i++) {
      const r = rowsIn[i] || {};
      const customerName = s(r.customerName, 30);
      const phone = s(r.phone, 20);
      const planName = s(r.planName, 60);
      if (!customerName && !phone) {
        errors.push({ row: i + 2, message: '客户姓名和手机号至少填一个' });
        continue;
      }
      const key = `${phone}|${planName}`;
      if (phone && seen.has(key)) {
        errors.push({ row: i + 2, message: '该手机号的这个套餐已导入过，跳过' });
        continue;
      }
      seen.add(key);
      await db.insert(carrierPlanUsers).values({
        tenantId: tid,
        operatorName: s(r.operatorName, 30),
        planName,
        customerName,
        phone,
        idCard: s(r.idCard, 20),
        storeId,
        note: s(r.note, 120),
      });
      ok++;
    }
    return res.json({ ok_count: ok, fail_count: errors.length, errors: errors.slice(0, 50) });
  }),
);

carrierRouter.get(
  '/list-carrier-plan-users',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query;
    const keyword = s(q.keyword, 60);
    const limit = clampLimit(q.limit, 200, 500);
    const conds: any[] = [eq(carrierPlanUsers.tenantId, tid)];
    if (keyword) {
      const kw = likePat(keyword);
      conds.push(
        sql`(${carrierPlanUsers.customerName} ILIKE ${kw} OR ${carrierPlanUsers.phone} ILIKE ${kw} OR ${carrierPlanUsers.planName} ILIKE ${kw} OR ${carrierPlanUsers.operatorName} ILIKE ${kw})`,
      );
    }
    const rows = await db
      .select()
      .from(carrierPlanUsers)
      .where(sql.join(conds, sql` AND `))
      .orderBy(desc(carrierPlanUsers.createdAt))
      .limit(limit);
    const names = await storeNameMap(tid);
    return res.json({
      users: rows.map((r) => ({
        id: r.id,
        operator_name: r.operatorName,
        plan_name: r.planName,
        customer_name: r.customerName,
        phone: r.phone,
        id_card: r.idCard,
        store_id: r.storeId,
        store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
        note: r.note,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 佣金规则类别 ---------------- */
carrierRouter.get(
  '/list-carrier-rule-categories',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierRuleCategories).where(eq(carrierRuleCategories.tenantId, tid)).orderBy(carrierRuleCategories.id);
    return res.json({ categories: rows.map((r) => ({ id: r.id, name: r.name, note: r.note, active: r.active })) });
  }),
);

carrierRouter.post(
  '/save-carrier-rule-category',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 30);
    if (!name) fail('请填写类别名称');
    const note = s(b.note, 120);
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierRuleCategories)
        .where(and(eq(carrierRuleCategories.id, b.id), eq(carrierRuleCategories.tenantId, tid)))
        .limit(1);
      if (!rows.length) fail('这个类别不存在');
      await db.update(carrierRuleCategories).set({ name, note, ...(b.active != null ? { active: !!b.active } : {}) }).where(eq(carrierRuleCategories.id, rows[0].id));
      // 类别改名同步到引用它的规则快照字段
      await db
        .update(carrierCommissionRules)
        .set({ categoryName: name })
        .where(eq(carrierCommissionRules.categoryId, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierRuleCategories).values({ tenantId: tid, name, note }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 佣金方案 ---------------- */
carrierRouter.get(
  '/list-carrier-schemes',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierSchemes).where(eq(carrierSchemes.tenantId, tid)).orderBy(desc(carrierSchemes.id));
    const names = await storeNameMap(tid);
    return res.json({
      schemes: rows.map((r) => {
        const scopeIds = scopeIdsOf(r.scopeStoreIds);
        return {
          id: r.id,
          name: r.name,
          scope: r.scope,
          store_id: r.storeId,
          store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
          scope_store_ids: scopeIds,
          scope_store_names: scopeIds.map((id) => names.get(id) ?? ''),
          worker_no: r.workerNo,
          note: r.note,
          active: r.active,
        };
      }),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-scheme',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 40);
    if (!name) fail('请填写方案名称');
    const scope = s(b.scope, 32);
    if (scope !== 'all' && scope !== 'store' && scope !== 'worker') fail('适用范围不正确');
    const storeId = qid(b.storeId);
    if (storeId) await requireStore(tid, storeId);
    // 第十二批：使用范围改为门店多选（scopeStoreIds）；未传 = 更新时保持原值 / 新建时全店通用
    const scopeStoreIds: string[] | undefined =
      b.scopeStoreIds !== undefined ? await parseScopeStoreIds(tid, b.scopeStoreIds) : undefined;
    const vals = {
      name,
      scope,
      storeId,
      workerNo: s(b.workerNo, 30),
      note: s(b.note, 120),
      active: b.active !== false,
      ...(scopeStoreIds !== undefined ? { scopeStoreIds } : {}),
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierSchemes)
        .where(and(eq(carrierSchemes.id, b.id), eq(carrierSchemes.tenantId, tid)))
        .limit(1);
      if (!rows.length) fail('这个方案不存在');
      await db.update(carrierSchemes).set(vals).where(eq(carrierSchemes.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierSchemes).values({ tenantId: tid, scopeStoreIds: [], ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 佣金规则 ---------------- */
carrierRouter.get(
  '/list-carrier-rules',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierCommissionRules).where(eq(carrierCommissionRules.tenantId, tid)).orderBy(desc(carrierCommissionRules.id));
    const schemeNames = await schemeNameMap(tid);
    const storeNames = await storeNameMap(tid);
    return res.json({
      rules: rows.map((r) => {
        const scopeIds = scopeIdsOf(r.scopeStoreIds);
        return {
          id: r.id,
          category_id: r.categoryId,
          category_name: r.categoryName,
          scheme_id: r.schemeId,
          scheme_name: r.schemeId ? schemeNames.get(r.schemeId) ?? '' : '',
          operator_name: r.operatorName,
          biz_type: r.bizType,
          plan_name: r.planName,
          mode: r.mode,
          rate_bp: r.rateBp,
          rate_pct: round2(r.rateBp / 100),
          fixed_cents: yuan(r.fixedAmount),
          scope_store_ids: scopeIds,
          scope_store_names: scopeIds.map((id) => storeNames.get(id) ?? ''),
          active: r.active,
        };
      }),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const mode = s(b.mode, 32);
    if (mode !== 'percent' && mode !== 'fixed') fail('提成方式不正确');
    const ratePct = num(b.ratePct);
    if (ratePct < 0 || ratePct > 100) fail('提成比例应在 0–100% 之间');
    const fixedYuan = yuan(b.fixedYuan);
    if (fixedYuan < 0 || fixedYuan > 1000000) fail('固定佣金不正确');
    const categoryId = qid(b.categoryId);
    const schemeId = qid(b.schemeId);
    let categoryName = '';
    if (categoryId) {
      const c = await db
        .select()
        .from(carrierRuleCategories)
        .where(and(eq(carrierRuleCategories.id, categoryId), eq(carrierRuleCategories.tenantId, tid)))
        .limit(1);
      if (!c.length) fail('所选规则类别不存在');
      // 停用类别不可被新规则引用；编辑已有规则且类别未变时不误拦（类别是保存后才停用的，允许改其他字段）
      if (!c[0].active) {
        let unchanged = false;
        if (b.id) {
          const cur = await db
            .select()
            .from(carrierCommissionRules)
            .where(and(eq(carrierCommissionRules.id, b.id), eq(carrierCommissionRules.tenantId, tid)))
            .limit(1);
          unchanged = !!cur.length && cur[0].categoryId === categoryId;
        }
        if (!unchanged) fail('所选规则类别已停用，不能用于新规则，请选择启用中的类别');
      }
      categoryName = c[0].name;
    }
    if (schemeId) {
      const sc = await db
        .select()
        .from(carrierSchemes)
        .where(and(eq(carrierSchemes.id, schemeId), eq(carrierSchemes.tenantId, tid)))
        .limit(1);
      if (!sc.length) fail('所选佣金方案不存在');
    }
    // 第十二批：使用范围门店多选；未传 = 更新时保持原值 / 新建时全店通用
    const scopeStoreIds: string[] | undefined =
      b.scopeStoreIds !== undefined ? await parseScopeStoreIds(tid, b.scopeStoreIds) : undefined;
    const vals = {
      categoryId,
      categoryName,
      schemeId,
      operatorName: s(b.operatorName, 30),
      bizType: s(b.bizType, 30),
      planName: s(b.planName, 60),
      mode,
      rateBp: Math.round(ratePct * 100), // 百分比 → 万分比
      fixedAmount: String(fixedYuan),
      active: b.active !== false,
      ...(scopeStoreIds !== undefined ? { scopeStoreIds } : {}),
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierCommissionRules)
        .where(and(eq(carrierCommissionRules.id, b.id), eq(carrierCommissionRules.tenantId, tid)))
        .limit(1);
      if (!rows.length) fail('这条规则不存在');
      await db.update(carrierCommissionRules).set(vals).where(eq(carrierCommissionRules.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierCommissionRules).values({ tenantId: tid, scopeStoreIds: [], ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 达量任务 ---------------- */
carrierRouter.get(
  '/list-carrier-targets',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month, 7);
    const conds: any[] = [eq(carrierTargets.tenantId, tid)];
    if (month) conds.push(eq(carrierTargets.month, month));
    const rows = await db
      .select()
      .from(carrierTargets)
      .where(sql.join(conds, sql` AND `))
      .orderBy(desc(carrierTargets.month), desc(carrierTargets.createdAt));
    const names = await storeNameMap(tid);
    const out: Record<string, unknown>[] = [];
    for (const t of rows) {
      const { from, to } = monthRangeMs(t.month);
      const monthOrders = await db
        .select()
        .from(carrierOrders)
        .where(
          and(
            eq(carrierOrders.tenantId, tid),
            eq(carrierOrders.status, 'active'),
            sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
            sql`${carrierOrders.createdAt} < ${new Date(to)}`,
          ),
        );
      const p = targetProgress(t, monthOrders);
      const pp = t.metric === 'prepaid_deduct' ? await prepaidProgress(tid, t) : null;
      out.push({
        id: t.id,
        month: t.month,
        store_id: t.storeId,
        store_name: t.storeId ? names.get(t.storeId) ?? '' : '',
        operator_name: t.operatorName,
        worker_no: t.workerNo,
        metric: t.metric,
        target_count: t.targetCount,
        target_amount_cents: yuan(t.targetAmount),
        reward_cents: yuan(t.reward),
        note: t.note,
        achieved_count: pp ? pp.flowCount : p.achievedCount,
        achieved_amount_cents: pp ? pp.deductTotal : p.achievedAmount,
        count_pct: p.countPct,
        amount_pct: pp
          ? num(t.targetAmount) > 0
            ? Math.min(100, Math.round((pp.deductTotal / num(t.targetAmount)) * 100))
            : 0
          : p.amountPct,
        reached: pp ? pp.reached : p.reached,
      });
    }
    return res.json({ targets: out });
  }),
);

carrierRouter.post(
  '/save-carrier-target',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) fail('月份格式应为 YYYY-MM');
    const storeId = qid(b.storeId);
    if (storeId) await requireStore(tid, storeId);
    const targetCount = Math.floor(num(b.targetCount));
    if (targetCount < 0 || targetCount > 1000000) fail('目标单量不正确');
    const targetAmount = yuan(b.targetAmountYuan);
    const reward = yuan(b.rewardYuan);
    if (targetAmount < 0 || targetAmount > 100000000) fail('目标金额不正确');
    if (reward < 0 || reward > 10000000) fail('达量奖励不正确');
    const metric = ['count', 'amount', 'prepaid_deduct'].includes(s(b.metric, 32)) ? s(b.metric, 32) : 'count';
    if (metric === 'prepaid_deduct') {
      if (targetAmount <= 0) fail('预存款扣减额指标必须设置目标扣减额');
    } else if (targetCount <= 0 && targetAmount <= 0) fail('目标单量和目标金额至少设一个');
    const vals = {
      month,
      storeId,
      operatorName: s(b.operatorName, 30),
      workerNo: s(b.workerNo, 30),
      metric,
      targetCount,
      targetAmount: String(targetAmount),
      reward: String(reward),
      note: s(b.note, 120),
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierTargets)
        .where(and(eq(carrierTargets.id, b.id), eq(carrierTargets.tenantId, tid)))
        .limit(1);
      if (!rows.length) fail('这个任务不存在');
      await db.update(carrierTargets).set(vals).where(eq(carrierTargets.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierTargets).values({ tenantId: tid, ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

carrierRouter.post(
  '/generate-carrier-rewards',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.body?.month, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) fail('月份格式应为 YYYY-MM');
    const targets = await db
      .select()
      .from(carrierTargets)
      .where(and(eq(carrierTargets.tenantId, tid), eq(carrierTargets.month, month)));
    const { from, to } = monthRangeMs(month);
    const monthOrders = await db
      .select()
      .from(carrierOrders)
      .where(
        and(
          eq(carrierOrders.tenantId, tid),
          eq(carrierOrders.status, 'active'),
          sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
          sql`${carrierOrders.createdAt} < ${new Date(to)}`,
        ),
      );
    const existing = await db.select().from(carrierRewards).where(eq(carrierRewards.tenantId, tid));
    const have = new Set(existing.map((r) => r.targetId));
    let created = 0;
    for (const t of targets) {
      if (have.has(t.id) || num(t.reward) <= 0) continue;
      if (t.metric === 'prepaid_deduct') {
        const pp = await prepaidProgress(tid, t);
        if (!pp.reached) continue;
        await db.insert(carrierRewards).values({
          tenantId: tid,
          targetId: t.id,
          month: t.month,
          storeId: t.storeId,
          workerNo: t.workerNo,
          achievedCount: pp.flowCount,
          achievedAmount: String(pp.deductTotal),
          reward: String(yuan(t.reward)),
          status: 'pending',
        });
        created++;
        continue;
      }
      const p = targetProgress(t, monthOrders);
      if (!p.reached) continue;
      await db.insert(carrierRewards).values({
        tenantId: tid,
        targetId: t.id,
        month: t.month,
        storeId: t.storeId,
        workerNo: t.workerNo,
        achievedCount: p.achievedCount,
        achievedAmount: String(p.achievedAmount),
        reward: String(yuan(t.reward)),
        status: 'pending',
      });
      created++;
    }
    return res.json({ created });
  }),
);

carrierRouter.get(
  '/list-carrier-rewards',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const limit = clampLimit(req.query.limit, 100, 300);
    const rows = await db
      .select()
      .from(carrierRewards)
      .where(eq(carrierRewards.tenantId, tid))
      .orderBy(desc(carrierRewards.createdAt))
      .limit(limit);
    const names = await storeNameMap(tid);
    return res.json({
      rewards: rows.map((r) => {
        const est = yuan(r.reward);
        const act = r.actualReward == null ? null : yuan(r.actualReward);
        return {
          id: r.id,
          target_id: r.targetId,
          month: r.month,
          store_id: r.storeId,
          store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
          worker_no: r.workerNo,
          achieved_count: r.achievedCount,
          achieved_amount_cents: yuan(r.achievedAmount),
          reward_cents: est,
          // 达量对账（第三十批）：实际奖励导入后回写，未导入 = 未匹配
          actual_reward_cents: act,
          reward_diff_cents: act == null ? null : round2(act - est),
          reward_match_status: act == null ? '未匹配' : '已匹配',
          status: r.status,
          created_at: iso(r.createdAt),
        };
      }),
    });
  }),
);

carrierRouter.post(
  '/pay-carrier-reward',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    if (!b.id) fail('请选择要发放的奖励');
    const accountId = qid(b.accountId);
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(carrierRewards)
        .where(and(eq(carrierRewards.id, b.id), eq(carrierRewards.tenantId, tid)))
        .limit(1);
      const r = rows[0];
      if (!r) fail('这条奖励不存在');
      if (r.status === 'paid') fail('这条奖励已经发放过了');
      // 条件状态抢占：仅 pending 可置 paid，抢不到说明已被并发发放，整单回滚防重复发放
      const claimed = await tx
        .update(carrierRewards)
        .set({ status: 'paid', accountId })
        .where(and(eq(carrierRewards.id, r.id), eq(carrierRewards.status, 'pending')))
        .returning();
      if (!claimed.length) fail('这条奖励已经发放过了');
      if (num(r.reward) > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: r.storeId,
          accountId,
          direction: 'out',
          amount: yuan(r.reward),
          category: '运营商达量奖励',
          sourceType: 'carrier_reward',
          sourceId: r.id,
          remark: r.workerNo ? `工号 ${r.workerNo}` : '全店达量奖励',
        });
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 多销售明细 · 运营商业务页签 ---------------- */
carrierRouter.get(
  '/get-carrier-detail-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query;
    const { from, to } = parseRange(req);
    const conds: any[] = [eq(carrierOrders.tenantId, tid)];
    if (from) conds.push(sql`${carrierOrders.createdAt} >= ${from}`);
    if (to) conds.push(sql`${carrierOrders.createdAt} < ${to}`);
    const storeId = qid(q.storeId);
    if (storeId) conds.push(eq(carrierOrders.storeId, storeId));
    const status = s(q.status, 32);
    if (status === 'active' || status === 'refunded') conds.push(eq(carrierOrders.status, status));
    const bizType = s(q.bizType, 40);
    if (bizType) conds.push(eq(carrierOrders.bizType, bizType));
    const operatorName = s(q.operatorName, 40);
    if (operatorName) conds.push(eq(carrierOrders.operatorName, operatorName));
    const planName = s(q.planName, 60);
    if (planName) conds.push(ilike(carrierOrders.planName, likePat(planName)));
    const workerNo = s(q.workerNo, 40);
    if (workerNo) conds.push(ilike(carrierOrders.workerNo, likePat(workerNo)));
    const rows = await db
      .select()
      .from(carrierOrders)
      .where(sql.join(conds, sql` AND `))
      .orderBy(desc(carrierOrders.createdAt))
      .limit(500);
    const storeNames = await storeNameMap(tid);
    const orderNos = await orderNoMap(tid);
    return res.json({
      total_count: rows.length,
      rows: rows.map((r) => carrierOrderRow(r, storeNames, orderNos)),
      note: '业务单未登记渠道与订单来源，渠道/订单来源筛选暂不提供；运营商状态与订单状态在本系统为同一状态（正常/已退款）。',
    });
  }),
);

/* ---------------- 全平台运营商汇总（仅超级管理员） ---------------- */
carrierRouter.get(
  '/get-platform-carrier-stats',
  wrap(async (req, res) => {
    if (!req.user || req.user.role !== 'super_admin') return res.status(403).json({ error: '仅超级管理员可查看' });
    const tenantRows = await db.select().from(tenants).orderBy(tenants.id);
    const out: Record<string, unknown>[] = [];
    for (const t of tenantRows) {
      const os = await db
        .select()
        .from(carrierOrders)
        .where(and(eq(carrierOrders.tenantId, t.id), eq(carrierOrders.status, 'active')));
      const amount = round2(os.reduce((sum, o) => sum + num(o.amount), 0));
      const commission = round2(os.reduce((sum, o) => sum + num(o.commission), 0));
      const unpaid = round2(os.filter((o) => !o.commissionPaid).reduce((sum, o) => sum + num(o.commission), 0));
      out.push({
        id: t.id,
        name: t.name,
        count: os.length,
        amount_cents: amount,
        commission_cents: commission,
        unpaid_commission_cents: unpaid,
      });
    }
    return res.json({
      total_count: out.reduce((sum, t) => sum + num(t.count), 0),
      total_amount_cents: round2(out.reduce((sum, t) => sum + num(t.amount_cents), 0)),
      total_commission_cents: round2(out.reduce((sum, t) => sum + num(t.commission_cents), 0)),
      total_unpaid_commission_cents: round2(out.reduce((sum, t) => sum + num(t.unpaid_commission_cents), 0)),
      tenants: out,
    });
  }),
);

/* ---------------- 房补规则（第三批） ---------------- */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

carrierRouter.get(
  '/list-carrier-rent-rules',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierRentRules).where(eq(carrierRentRules.tenantId, tid)).orderBy(desc(carrierRentRules.createdAt));
    const names = await storeNameMap(tid);
    return res.json({
      rules: rows.map((r) => ({
        id: r.id,
        operator_name: r.operatorName,
        store_id: r.storeId,
        store_name: r.storeId ? (names.get(r.storeId) ?? '') : '',
        monthly_amount_cents: yuan(r.monthlyAmount),
        threshold_count: r.thresholdCount,
        threshold_metric: r.thresholdMetric || 'count',
        threshold_amount_cents: r.thresholdAmount == null ? null : yuan(r.thresholdAmount),
        effective_from: r.effectiveFrom,
        effective_to: r.effectiveTo,
        note: r.note,
        active: r.active,
      })),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-rent-rule',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const operatorName = s(b.operatorName, 30);
    const storeId = qid(b.storeId);
    if (storeId) await requireStore(tid, storeId);
    const amount = yuan(b.monthlyAmountYuan);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) fail('房补月额不正确');
    // 门槛指标化：count 月业务单量（存量默认，行为不变）| commission 月佣金金额 | prepaid_deduct 月预存款扣减额
    const thresholdMetric = ['count', 'commission', 'prepaid_deduct'].includes(s(b.thresholdMetric, 32)) ? s(b.thresholdMetric, 32) : 'count';
    let thresholdCount: number | null = null;
    let thresholdAmount: string | null = null;
    const rawThreshold = b.thresholdValue !== undefined && b.thresholdValue !== null && b.thresholdValue !== ''
      ? b.thresholdValue
      : thresholdMetric === 'count'
        ? b.thresholdCount
        : b.thresholdAmountYuan;
    if (rawThreshold !== undefined && rawThreshold !== null && rawThreshold !== '') {
      if (thresholdMetric === 'count') {
        const n = Number(rawThreshold);
        if (!Number.isInteger(n) || n < 0 || n > 1000000) fail('达量门槛（单量）应为不小于 0 的整数');
        thresholdCount = n;
      } else {
        const n = yuan(rawThreshold);
        if (!Number.isFinite(n) || n < 0 || n > 100000000) fail('达量门槛（金额）不正确');
        thresholdAmount = String(n);
      }
    }
    const effectiveFrom = s(b.effectiveFrom, 16);
    if (!MONTH_RE.test(effectiveFrom)) fail('生效起月格式应为 YYYY-MM');
    const effectiveToRaw = s(b.effectiveTo, 16);
    const effectiveTo = effectiveToRaw || null;
    if (effectiveTo && !MONTH_RE.test(effectiveTo)) fail('生效止月格式应为 YYYY-MM');
    if (effectiveTo && effectiveTo < effectiveFrom) fail('生效止月不能早于起月');
    const vals = {
      operatorName,
      storeId,
      monthlyAmount: String(amount),
      thresholdCount,
      thresholdMetric,
      thresholdAmount,
      effectiveFrom,
      effectiveTo,
      note: s(b.note, 200),
      active: b.active !== false,
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierRentRules)
        .where(sql`${carrierRentRules.id} = ${b.id} AND ${carrierRentRules.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这条房补规则不存在');
      await db.update(carrierRentRules).set(vals).where(eq(carrierRentRules.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierRentRules).values({ tenantId: tid, ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 月度结算单（第三批） ---------------- */

carrierRouter.get(
  '/list-carrier-settlements',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month as string | undefined, 16);
    const operatorName = s(req.query.operatorName as string | undefined, 30);
    const conds = [eq(carrierSettlements.tenantId, tid)];
    if (month) conds.push(eq(carrierSettlements.month, month));
    if (operatorName) conds.push(eq(carrierSettlements.operatorName, operatorName));
    const rows = await db
      .select()
      .from(carrierSettlements)
      .where(and(...conds))
      .orderBy(desc(carrierSettlements.month), carrierSettlements.operatorName, carrierSettlements.storeId);
    const ids = rows.map((r) => r.id);
    const lineRows = ids.length
      ? await db.select().from(carrierSettlementLines).where(inArray(carrierSettlementLines.settlementId, ids)).orderBy(carrierSettlementLines.createdAt)
      : [];
    const linesBySettle = new Map<string, typeof lineRows>();
    for (const ln of lineRows) {
      const arr = linesBySettle.get(ln.settlementId) ?? [];
      arr.push(ln);
      linesBySettle.set(ln.settlementId, arr);
    }
    const names = await storeNameMap(tid);
    return res.json({
      settlements: rows.map((r) => {
        const lines = (linesBySettle.get(r.id) ?? []).map((ln) => ({
          id: ln.id, name: ln.name, amount_cents: yuan(ln.amount), note: ln.note,
        }));
        const incentiveTotal = round2(lines.reduce((a, ln) => a + ln.amount_cents, 0));
        return {
          id: r.id,
          operator_name: r.operatorName,
          store_id: r.storeId,
          store_name: names.get(r.storeId) ?? '',
          month: r.month,
          order_count: r.orderCount,
          calc_commission_cents: yuan(r.calcCommission),
          est_rate_pct: r.estRatePct == null ? null : num(r.estRatePct),
          est_amount_cents: r.estAmount == null ? null : yuan(r.estAmount),
          actual_commission_cents: r.actualCommission == null ? null : yuan(r.actualCommission),
          deduction_cents: r.actualCommission == null ? null : round2(yuan(r.calcCommission) - yuan(r.actualCommission)),
          rent_subsidy_cents: yuan(r.rentSubsidy),
          rent_rule_id: r.rentRuleId,
          incentive_total_cents: incentiveTotal,
          lines,
          expected_amount_cents: yuan(r.expectedAmount),
          received_amount_cents: r.receivedAmount == null ? null : yuan(r.receivedAmount),
          received_date: r.receivedDate,
          status: r.status,
          note: r.note,
        };
      }),
    });
  }),
);

carrierRouter.post(
  '/generate-carrier-settlements',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const operatorName = s(b.operatorName, 30);
    if (!operatorName) fail('请选择运营商');
    const { from, to } = monthRangeMs(month);
    const monthOrders = await db
      .select()
      .from(carrierOrders)
      .where(and(
        eq(carrierOrders.tenantId, tid),
        eq(carrierOrders.operatorName, operatorName),
        eq(carrierOrders.status, 'active'),
        sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
        sql`${carrierOrders.createdAt} < ${new Date(to)}`,
      ));
    const byStore = new Map<string, { sum: number; count: number; actual: number; hasActual: boolean }>();
    for (const o of monthOrders) {
      const g = byStore.get(o.storeId) ?? { sum: 0, count: 0, actual: 0, hasActual: false };
      g.sum = round2(g.sum + yuan(o.commission));
      g.count += 1;
      if (o.actualCommission != null) {
        g.actual = round2(g.actual + yuan(o.actualCommission));
        g.hasActual = true;
      }
      byStore.set(o.storeId, g);
    }
    const cfgRows = await db
      .select()
      .from(carrierConfigs)
      .where(and(eq(carrierConfigs.tenantId, tid), eq(carrierConfigs.kind, 'operator'), eq(carrierConfigs.name, operatorName)))
      .limit(1);
    const estRate = cfgRows.length && cfgRows[0].estDeductionRate != null ? num(cfgRows[0].estDeductionRate) : null;
    const ruleRows = await db
      .select()
      .from(carrierRentRules)
      .where(and(eq(carrierRentRules.tenantId, tid), eq(carrierRentRules.active, true)));
    const applicable = ruleRows.filter(
      (r) => (r.operatorName === '' || r.operatorName === operatorName)
        && (!r.effectiveFrom || r.effectiveFrom <= month)
        && (!r.effectiveTo || r.effectiveTo >= month),
    );
    // 存在性检查与生成放进同一事务，降低并发双生概率（表上已有维度唯一约束时冲突会整批回滚报错，属预期保护）
    const gen = await db.transaction(async (tx) => {
    let created = 0;
    let skipped = 0;
    for (const [storeId, g] of byStore) {
      const exists = await tx
        .select()
        .from(carrierSettlements)
        .where(and(
          eq(carrierSettlements.tenantId, tid),
          eq(carrierSettlements.operatorName, operatorName),
          eq(carrierSettlements.storeId, storeId),
          eq(carrierSettlements.month, month),
        ))
        .limit(1);
      if (exists.length) {
        skipped += 1;
        continue;
      }
      const cands = applicable
        .filter((r) => r.storeId === null || r.storeId === storeId)
        .sort((a, z) =>
          Number(z.storeId === storeId) - Number(a.storeId === storeId)
          || Number(z.operatorName === operatorName) - Number(a.operatorName === operatorName)
          || z.createdAt.getTime() - a.createdAt.getTime());
      let rent = 0;
      let rentRuleId: string | null = null;
      if (cands.length) {
        const rule = cands[0];
        // 门槛按规则所选指标判定：count=当月单量快照（存量默认）/ commission=当月佣金汇总（g.sum，与 calcCommission 同口径）/
        // prepaid_deduct=当月预存款扣减额（复用达量任务的 prepaidProgress 累计逻辑，不另造口径）
        let thresholdReached = true;
        if (rule.thresholdMetric === 'commission') {
          thresholdReached = rule.thresholdAmount == null || g.sum >= num(rule.thresholdAmount);
        } else if (rule.thresholdMetric === 'prepaid_deduct') {
          if (rule.thresholdAmount != null) {
            const pp = await prepaidProgress(tid, { month, storeId, operatorName, targetAmount: rule.thresholdAmount } as unknown as CarrierTargetRow);
            thresholdReached = pp.deductTotal >= num(rule.thresholdAmount);
          }
        } else {
          thresholdReached = rule.thresholdCount == null || g.count >= rule.thresholdCount;
        }
        if (thresholdReached) {
          rent = yuan(rule.monthlyAmount);
          rentRuleId = rule.id;
        }
      }
      const estAmount = estRate == null ? null : round2(g.sum * (1 - estRate / 100));
      // 第十批衔接：该月+门店+运营商已有逐单实际佣金时，自动汇总带入实际核发（仍可人工改）。
      const actualCommission = g.hasActual ? g.actual : null;
      await tx.insert(carrierSettlements).values({
        tenantId: tid,
        operatorName,
        storeId,
        month,
        orderCount: g.count,
        calcCommission: String(g.sum),
        estRatePct: estRate == null ? null : String(estRate),
        estAmount: estAmount == null ? null : String(estAmount),
        actualCommission: actualCommission == null ? null : String(actualCommission),
        rentSubsidy: String(rent),
        rentRuleId,
        expectedAmount: String(round2((actualCommission ?? 0) + rent)),
        status: 'pending',
        note: actualCommission != null ? '实际核发由逐单对账自动汇总，可人工调整' : '',
      });
      created += 1;
    }
    return { created, skipped };
    });
    return res.json({ created: gen.created, skipped: gen.skipped, stores_with_orders: byStore.size });
  }),
);

carrierRouter.post(
  '/save-carrier-settlement',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = s(b.id, 64);
    if (!id) fail('缺少结算单 id');
    const rows = await db
      .select()
      .from(carrierSettlements)
      .where(and(eq(carrierSettlements.id, id), eq(carrierSettlements.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('结算单不存在');
    const has = (k: string) => b[k] !== undefined;
    const moneyOrNull = (v: unknown, label: string): string | null => {
      if (v === null || v === '') return null;
      const n = yuan(v);
      if (!Number.isFinite(n) || n < 0 || n > 100000000) fail(`${label}不正确`);
      return String(n);
    };
    const updates: Record<string, unknown> = {};
    if (has('actualCommissionYuan')) updates.actualCommission = moneyOrNull(b.actualCommissionYuan, '实际核发酬金');
    if (has('rentSubsidyYuan')) {
      const n = yuan(b.rentSubsidyYuan);
      if (!Number.isFinite(n) || n < 0 || n > 100000000) fail('房补金额不正确');
      updates.rentSubsidy = String(n);
    }
    if (has('receivedAmountYuan')) updates.receivedAmount = moneyOrNull(b.receivedAmountYuan, '实到账金额');
    if (has('receivedDate')) {
      const d = s(b.receivedDate, 16);
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) fail('到账日期格式应为 YYYY-MM-DD');
      updates.receivedDate = d || null;
    }
    if (has('status')) {
      const st = s(b.status, 32);
      if (!['pending', 'confirmed', 'received'].includes(st)) fail('结算状态不正确');
      updates.status = st;
    }
    if (has('note')) updates.note = s(b.note, 500);
    let lines: { name: string; amount: number; note: string }[] | null = null;
    if (Array.isArray(b.lines)) {
      lines = (b.lines as Record<string, unknown>[]).map((ln) => {
        const name = s(ln?.name, 60);
        if (!name) fail('激励明细名称不能为空');
        const amount = yuan(ln?.amountYuan);
        if (!Number.isFinite(amount) || Math.abs(amount) > 10000000) fail('激励金额不正确');
        return { name, amount, note: s(ln?.note, 120) };
      });
    }
    await db.transaction(async (tx) => {
      if (Object.keys(updates).length) {
        await tx.update(carrierSettlements).set(updates).where(eq(carrierSettlements.id, id));
      }
      if (lines) {
        await tx.delete(carrierSettlementLines).where(eq(carrierSettlementLines.settlementId, id));
        for (const ln of lines) {
          await tx.insert(carrierSettlementLines).values({
            tenantId: tid, settlementId: id, name: ln.name, amount: String(ln.amount), note: ln.note,
          });
        }
      }
      const fresh = (await tx.select().from(carrierSettlements).where(eq(carrierSettlements.id, id)).limit(1))[0];
      const lineRows = await tx.select().from(carrierSettlementLines).where(eq(carrierSettlementLines.settlementId, id));
      const incentive = round2(lineRows.reduce((a, r) => a + yuan(r.amount), 0));
      const expected = round2((fresh.actualCommission == null ? 0 : yuan(fresh.actualCommission)) + yuan(fresh.rentSubsidy) + incentive);
      await tx.update(carrierSettlements).set({ expectedAmount: String(expected) }).where(eq(carrierSettlements.id, id));
    });
    return res.json({ ok: true, id });
  }),
);

/* ---------------- 逐单对账（第十批） ---------------- */

carrierRouter.post(
  '/import-carrier-recon',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 16);
    if (!MONTH_RE.test(month)) fail('账期格式应为 YYYY-MM');
    const operatorName = s(b.operatorName, 30);
    const rowsIn: any[] = Array.isArray(b.rows) ? b.rows : [];
    if (!rowsIn.length) fail('没有可导入的数据行');
    if (rowsIn.length > 5000) fail('一次最多导入 5000 行');
    const parsed: { orderNo: string; actual: number }[] = [];
    for (let i = 0; i < rowsIn.length; i++) {
      const r = rowsIn[i] || {};
      const orderNo = s(r.orderNo ?? r.order_no ?? r['业务单号'] ?? r['订单号'], 128);
      const actual = num(r.actualCommission ?? r.actual_commission ?? r['实际佣金']);
      if (!orderNo) fail(`第 ${i + 1} 行缺少业务单号/订单号`);
      if (!Number.isFinite(actual) || actual < 0) fail(`第 ${i + 1} 行实际佣金不正确`);
      parsed.push({ orderNo, actual: round2(actual) });
    }
    const result = await db.transaction(async (tx) => {
      const [imp] = await tx
        .insert(carrierReconImports)
        .values({
          tenantId: tid,
          month,
          operatorName,
          fileName: s(b.fileName, 120),
          totalRows: parsed.length,
          matchedRows: 0,
          unmatchedRows: 0,
        })
        .returning();
      let matched = 0;
      let unmatched = 0;
      let skipped = 0;
      let duplicated = 0;
      let overwritten = 0;
      const seenOrderNos = new Set<string>();
      for (const p of parsed) {
        // 同批重复单号去重：只处理首行，重复行计数提示、不重复写入
        if (seenOrderNos.has(p.orderNo)) {
          duplicated += 1;
          continue;
        }
        seenOrderNos.add(p.orderNo);
        const conds: any[] = [eq(carrierOrders.tenantId, tid), eq(carrierOrders.orderNo, p.orderNo)];
        if (operatorName) conds.push(eq(carrierOrders.operatorName, operatorName));
        const found = await tx.select().from(carrierOrders).where(and(...conds)).limit(1);
        if (found.length) {
          const ord = found[0];
          // 月份一致性：订单创建月份须与导入账期一致，否则跳过不写
          if (iso(ord.createdAt).slice(0, 7) !== month) {
            await tx.insert(carrierReconLines).values({
              tenantId: tid,
              importId: imp.id,
              rawOrderNo: p.orderNo,
              actualCommission: String(p.actual),
              matchedOrderId: null,
              status: 'no_order',
              note: '订单月份与导入账期不一致，已跳过',
            });
            skipped += 1;
            unmatched += 1;
            continue;
          }
          // 状态须为正常：已退款等异常状态不可写实际佣金
          if (ord.status !== 'active') {
            await tx.insert(carrierReconLines).values({
              tenantId: tid,
              importId: imp.id,
              rawOrderNo: p.orderNo,
              actualCommission: String(p.actual),
              matchedOrderId: null,
              status: 'no_order',
              note: '订单状态异常（已退款等），已跳过',
            });
            skipped += 1;
            unmatched += 1;
            continue;
          }
          // 重复导入覆盖提示：该单已有对账值时本次覆盖并计数
          if (ord.actualCommission != null) overwritten += 1;
          await tx
            .update(carrierOrders)
            .set({ actualCommission: String(p.actual) })
            .where(eq(carrierOrders.id, ord.id));
          await tx.insert(carrierReconLines).values({
            tenantId: tid,
            importId: imp.id,
            rawOrderNo: p.orderNo,
            actualCommission: String(p.actual),
            matchedOrderId: ord.id,
            status: 'matched',
          });
          matched += 1;
        } else {
          await tx.insert(carrierReconLines).values({
            tenantId: tid,
            importId: imp.id,
            rawOrderNo: p.orderNo,
            actualCommission: String(p.actual),
            matchedOrderId: null,
            status: 'no_order',
          });
          unmatched += 1;
        }
      }
      await tx
        .update(carrierReconImports)
        .set({ matchedRows: matched, unmatchedRows: unmatched })
        .where(eq(carrierReconImports.id, imp.id));
      return { import_id: imp.id, total: parsed.length, matched, unmatched, skipped, duplicated, overwritten };
    });
    return res.json(result);
  }),
);

/* ---------------- 达量奖励对账导入（第三十批） ----------------
 * 九讯云口径：达量实际奖励与实际佣金一样靠运营商回盘导入，系统侧只有预估与匹配状态（第五轮深挖）。
 * 匹配键：账期 + 工号（必备），运营商 / 门店名称可选缩小范围；唯一命中才回写 actual_reward，
 * 命中多条或零条都计未匹配、不猜；同批重复命中同一条计 duplicated；覆盖已有实际值计 overwritten。 */
carrierRouter.post(
  '/import-carrier-reward-recon',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 16);
    if (!MONTH_RE.test(month)) fail('账期格式应为 YYYY-MM');
    const rowsIn: any[] = Array.isArray(b.rows) ? b.rows : [];
    if (!rowsIn.length) fail('没有可导入的数据行');
    if (rowsIn.length > 5000) fail('一次最多导入 5000 行');
    const parsed = rowsIn.map((r: any, i: number) => {
      const workerNo = s(r?.workerNo ?? r?.worker_no ?? r?.['工号'], 64);
      const actual = num(r?.actualReward ?? r?.actual_reward ?? r?.['实际奖励']);
      if (!workerNo) fail(`第 ${i + 1} 行缺少工号`);
      if (!Number.isFinite(actual) || actual < 0) fail(`第 ${i + 1} 行实际奖励不正确`);
      return {
        workerNo,
        operatorName: s(r?.operatorName ?? r?.operator_name ?? r?.['运营商'], 255),
        storeName: s(r?.storeName ?? r?.store_name ?? r?.['门店'], 255),
        actual: round2(actual),
      };
    });
    const result = await db.transaction(async (tx) => {
      const rewards = await tx
        .select()
        .from(carrierRewards)
        .where(and(eq(carrierRewards.tenantId, tid), eq(carrierRewards.month, month)));
      const targetIds = [...new Set(rewards.map((r: any) => r.targetId))];
      const targets = targetIds.length
        ? await tx.select().from(carrierTargets).where(inArray(carrierTargets.id, targetIds))
        : [];
      const targetById = new Map(targets.map((t: any) => [t.id, t]));
      const names = await storeNameMap(tid);
      let matched = 0;
      let unmatched = 0;
      let duplicated = 0;
      let overwritten = 0;
      const seenRewardIds = new Set<string>();
      for (const p of parsed) {
        const cands = rewards.filter((r: any) => {
          if (r.workerNo !== p.workerNo) return false;
          if (p.operatorName && (targetById.get(r.targetId)?.operatorName ?? '') !== p.operatorName) return false;
          if (p.storeName && (r.storeId ? names.get(r.storeId) ?? '' : '') !== p.storeName) return false;
          return true;
        });
        if (cands.length !== 1) {
          unmatched += 1;
          continue;
        }
        const rw: any = cands[0];
        if (seenRewardIds.has(rw.id)) {
          duplicated += 1;
          continue;
        }
        seenRewardIds.add(rw.id);
        if (rw.actualReward != null) overwritten += 1;
        await tx.update(carrierRewards).set({ actualReward: String(p.actual) }).where(eq(carrierRewards.id, rw.id));
        rw.actualReward = String(p.actual);
        matched += 1;
      }
      return { total: parsed.length, matched, unmatched, duplicated, overwritten };
    });
    return res.json(result);
  }),
);

carrierRouter.get(
  '/list-carrier-recon',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month, 7);
    if (!MONTH_RE.test(month)) fail('账期格式应为 YYYY-MM');
    const operatorName = s(req.query.operatorName, 30);
    const { from, to } = monthRangeMs(month);
    const conds: any[] = [
      eq(carrierOrders.tenantId, tid),
      sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
      sql`${carrierOrders.createdAt} < ${new Date(to)}`,
    ];
    if (operatorName) conds.push(eq(carrierOrders.operatorName, operatorName));
    const orderRows = await db.select().from(carrierOrders).where(and(...conds)).orderBy(desc(carrierOrders.createdAt));
    const names = await storeNameMap(tid);
    const ordersOut = orderRows.map((o) => {
      const est = yuan(o.commission);
      const act = o.actualCommission == null ? null : yuan(o.actualCommission);
      const diff = act == null ? null : round2(act - est);
      return {
        id: o.id,
        order_no: o.orderNo,
        operator_name: o.operatorName,
        store_name: names.get(o.storeId) ?? '',
        customer_name: o.customerName,
        status: o.status,
        est_commission: est,
        actual_commission: act,
        diff,
        diff_rate_pct: act == null || est === 0 ? null : round2(((act - est) / est) * 100),
        match_status: act == null ? '未匹配' : '已匹配',
      };
    });
    const lineRows = await db
      .select()
      .from(carrierReconLines)
      .where(and(eq(carrierReconLines.tenantId, tid), eq(carrierReconLines.status, 'no_order')))
      .orderBy(desc(carrierReconLines.createdAt))
      .limit(500);
    const imports = await db
      .select()
      .from(carrierReconImports)
      .where(and(eq(carrierReconImports.tenantId, tid), eq(carrierReconImports.month, month)))
      .orderBy(desc(carrierReconImports.createdAt));
    const impIds = new Set(imports.map((i) => i.id));
    return res.json({
      orders: ordersOut,
      unmatched_lines: lineRows
        .filter((l) => impIds.has(l.importId))
        .map((l) => ({
          id: l.id,
          raw_order_no: l.rawOrderNo,
          actual_commission: yuan(l.actualCommission),
          created_at: iso(l.createdAt),
        })),
      imports: imports.map((i) => ({
        id: i.id,
        month: i.month,
        operator_name: i.operatorName,
        file_name: i.fileName,
        total_rows: i.totalRows,
        matched_rows: i.matchedRows,
        unmatched_rows: i.unmatchedRows,
        created_at: iso(i.createdAt),
      })),
    });
  }),
);

carrierRouter.post(
  '/link-carrier-recon-line',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const lineId = s(b.lineId, 64);
    const orderId = s(b.orderId, 64);
    if (!lineId || !orderId) fail('请选择未匹配行与要关联的业务单');
    await db.transaction(async (tx) => {
      const lines = await tx
        .select()
        .from(carrierReconLines)
        .where(and(eq(carrierReconLines.id, lineId), eq(carrierReconLines.tenantId, tid)))
        .limit(1);
      if (!lines.length) fail('未匹配行不存在');
      if (lines[0].status !== 'no_order') fail('该行已处理');
      const ords = await tx
        .select()
        .from(carrierOrders)
        .where(and(eq(carrierOrders.id, orderId), eq(carrierOrders.tenantId, tid)))
        .limit(1);
      if (!ords.length) fail('业务单不存在');
      if (ords[0].status !== 'active') fail('业务单状态异常（已退款等），不能关联对账');
      await tx
        .update(carrierOrders)
        .set({ actualCommission: String(yuan(lines[0].actualCommission)) })
        .where(eq(carrierOrders.id, orderId));
      await tx
        .update(carrierReconLines)
        .set({ status: 'matched', matchedOrderId: orderId, note: '人工关联' })
        .where(eq(carrierReconLines.id, lineId));
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 预存款台账（第十批） ---------------- */

carrierRouter.get(
  '/list-carrier-prepaid',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const flows = await db
      .select()
      .from(carrierPrepaidFlows)
      .where(eq(carrierPrepaidFlows.tenantId, tid))
      .orderBy(desc(carrierPrepaidFlows.createdAt))
      .limit(500);
    const names = await storeNameMap(tid);
    // 汇总数字走 SQL 全量聚合（不受明细 500 条分页影响，保证余额/累计准确）
    const aggRows = await db
      .select({
        operatorName: carrierPrepaidFlows.operatorName,
        storeId: carrierPrepaidFlows.storeId,
        totalRecharge: sql<string>`coalesce(sum(case when ${carrierPrepaidFlows.kind} = 'recharge' then ${carrierPrepaidFlows.amount} else 0 end), 0)`,
        totalDeduct: sql<string>`coalesce(sum(case when ${carrierPrepaidFlows.kind} = 'deduct' then ${carrierPrepaidFlows.amount} else 0 end), 0)`,
      })
      .from(carrierPrepaidFlows)
      .where(eq(carrierPrepaidFlows.tenantId, tid))
      .groupBy(carrierPrepaidFlows.operatorName, carrierPrepaidFlows.storeId);
    const balances = aggRows.map((g) => {
      const totalRecharge = round2(num(g.totalRecharge));
      const totalDeduct = round2(num(g.totalDeduct));
      return {
        operator_name: g.operatorName,
        store_id: g.storeId,
        store_name: names.get(g.storeId) ?? '',
        balance: round2(totalRecharge - totalDeduct),
        total_recharge: totalRecharge,
        total_deduct: totalDeduct,
      };
    });
    return res.json({
      balances,
      flows: flows.map((f) => ({
        id: f.id,
        operator_name: f.operatorName,
        store_id: f.storeId,
        store_name: names.get(f.storeId) ?? '',
        kind: f.kind,
        amount: yuan(f.amount),
        note: f.note,
        created_at: iso(f.createdAt),
      })),
    });
  }),
);

carrierRouter.post(
  '/add-carrier-prepaid-flow',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const operatorName = s(b.operatorName, 30);
    if (!operatorName) fail('请选择运营商');
    const storeId = qid(b.storeId);
    if (!storeId) fail('请选择门店');
    await requireStore(tid, storeId);
    const kind = s(b.kind, 16);
    if (kind !== 'recharge' && kind !== 'deduct') fail('流水类型不正确（充值/扣减）');
    const amount = yuan(b.amountYuan);
    if (!(amount > 0)) fail('金额必须大于 0');
    // 余额校验与插入包进同一事务，消除并发扣减的透支窗口（校验在 tx 内按最新流水计算）
    const row = await db.transaction(async (tx) => {
      if (kind === 'deduct') {
        const flows = await tx
          .select()
          .from(carrierPrepaidFlows)
          .where(and(
            eq(carrierPrepaidFlows.tenantId, tid),
            eq(carrierPrepaidFlows.operatorName, operatorName),
            eq(carrierPrepaidFlows.storeId, storeId),
          ));
        const balance = round2(flows.reduce((sum, f) => sum + (f.kind === 'recharge' ? num(f.amount) : -num(f.amount)), 0));
        if (amount > balance) fail(`预存款余额不足：当前余额 ${balance} 元，本次扣减 ${amount} 元`);
      }
      const [ins] = await tx
        .insert(carrierPrepaidFlows)
        .values({ tenantId: tid, operatorName, storeId, kind, amount: String(amount), note: s(b.note, 200) })
        .returning();
      return ins;
    });
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 业务单编辑/删除（第十一批） ---------------- */

carrierRouter.post(
  '/update-carrier-order',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = s(b.id ?? b.orderId, 64);
    const rows = await db.select().from(carrierOrders).where(and(eq(carrierOrders.id, id), eq(carrierOrders.tenantId, tid))).limit(1);
    if (!rows.length) fail('业务单不存在');
    const o = rows[0];
    const set: any = {};
    if (b.customerName != null) set.customerName = s(b.customerName, 60);
    if (b.customerPhone != null) set.customerPhone = s(b.customerPhone, 30);
    if (b.note != null) set.note = s(b.note, 300);
    if (!Object.keys(set).length) fail('没有要修改的字段');
    await db.update(carrierOrders).set(set).where(eq(carrierOrders.id, o.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'edit',
      targetType: 'carrier_order',
      targetId: o.id,
      summary: `编辑运营商业务单 ${o.orderNo} 非关键字段：${Object.keys(set).join('、')}`,
    });
    return res.json({ ok: true });
  }),
);

carrierRouter.post(
  '/delete-carrier-order',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = s(b.id ?? b.orderId, 64);
    const rows = await db.select().from(carrierOrders).where(and(eq(carrierOrders.id, id), eq(carrierOrders.tenantId, tid))).limit(1);
    if (!rows.length) fail('业务单不存在');
    const o = rows[0];
    if (o.status !== 'active') fail('只有正常状态的业务单可以删除；已退款的单据保留作账目凭证');
    if (o.commissionPaid) fail('该业务单佣金已结算，不能删除；如办错请走业务退款');
    if (o.actualCommission != null) fail('该业务单已有逐单对账实际佣金，不能删除；如办错请走业务退款');
    const month = iso(o.createdAt).slice(0, 7);
    const settlements = await db
      .select()
      .from(carrierSettlements)
      .where(and(
        eq(carrierSettlements.tenantId, tid),
        eq(carrierSettlements.operatorName, o.operatorName),
        eq(carrierSettlements.storeId, o.storeId),
        eq(carrierSettlements.month, month),
      ))
      .limit(1);
    if (settlements.length) fail('该业务单所在月份已生成月度结算单，不能删除；如办错请走业务退款');
    await db.transaction(async (tx) => {
      // 删单前冲回本单资金流水：create 时 amount>0 已记「运营商业务收款」入账，逐笔反向冲回避免账实不符（做法同销售单整单作废）
      const inFlows = await tx
        .select()
        .from(finFlows)
        .where(and(eq(finFlows.tenantId, tid), eq(finFlows.refType, 'carrier'), eq(finFlows.refId, o.id), eq(finFlows.direction, 'in')));
      for (const f of inFlows) {
        if (!(num(f.amount) > 0)) continue;
        await postFlow(tx, {
          tenantId: tid,
          storeId: o.storeId,
          accountId: f.accountId ?? null,
          direction: 'out',
          amount: yuan(f.amount),
          category: f.category,
          sourceType: 'carrier',
          sourceId: o.id,
          refLabel: o.orderNo,
          remark: `删除冲回 · ${o.orderNo}`,
        });
      }
      await tx.delete(carrierOrders).where(eq(carrierOrders.id, o.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: (req as any).user?.accountId ?? null,
        action: 'delete',
        targetType: 'carrier_order',
        targetId: o.id,
        summary: `删除办错的运营商业务单 ${o.orderNo}（${o.operatorName} · ${o.customerName}，金额 ${yuan(o.amount)} 元，未结算佣金）`,
      });
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 提成标准（第十二批） ---------------- */

type StandardRow = typeof carrierCommissionStandards.$inferSelect;
/** 提成标准匹配：门店范围（选店 > 全店）> 运营商 > 业务类型，同分取最新。 */
function matchStandard(
  standards: StandardRow[],
  storeId: string,
  operatorName: string,
  bizType: string,
): StandardRow | null {
  let best: StandardRow | null = null;
  let bestScore = -1;
  for (const st of standards) {
    if (!st.active) continue;
    const scope = scopeIdsOf(st.storeIds);
    if (scope.length && !scope.includes(storeId)) continue;
    if (st.operatorName && st.operatorName !== operatorName) continue;
    if (st.bizType && st.bizType !== bizType) continue;
    const sc = (scope.length ? 4 : 0) + (st.operatorName ? 2 : 0) + (st.bizType ? 1 : 0);
    if (sc > bestScore || (sc === bestScore && best && st.createdAt.getTime() > best.createdAt.getTime())) {
      best = st;
      bestScore = sc;
    }
  }
  return best;
}

function standardRawPayable(st: StandardRow, groupOrders: CarrierOrderRow[]): number {
  if (st.mode === 'fixed_per_order') return round2(groupOrders.length * yuan(st.fixedAmount));
  if (st.mode === 'tiered') {
    const tiers = (Array.isArray(st.tiers) ? st.tiers : [])
      .filter((t) => t && Number.isFinite(Number(t.minCount)) && Number.isFinite(Number(t.perOrder)))
      .sort((a, z) => Number(a.minCount) - Number(z.minCount));
    let per = 0;
    for (const t of tiers) if (groupOrders.length >= Number(t.minCount)) per = Number(t.perOrder);
    return round2(groupOrders.length * per);
  }
  // percent：订单佣金 × 比例
  const sum = groupOrders.reduce((acc, o) => acc + yuan(o.commission), 0);
  return round2((sum * st.rateBp) / 10000);
}

function standardRow(r: StandardRow, storeNames: Map<string, string>): Record<string, unknown> {
  const ids = scopeIdsOf(r.storeIds);
  return {
    id: r.id,
    name: r.name,
    store_ids: ids,
    store_names: ids.map((id) => storeNames.get(id) ?? ''),
    operator_name: r.operatorName,
    biz_type: r.bizType,
    mode: r.mode,
    rate_bp: r.rateBp,
    rate_pct: round2(r.rateBp / 100),
    fixed_cents: yuan(r.fixedAmount),
    tiers: Array.isArray(r.tiers) ? r.tiers : [],
    effective_from: r.effectiveFrom,
    effective_to: r.effectiveTo,
    note: r.note,
    active: r.active,
  };
}

carrierRouter.get(
  '/list-carrier-commission-standards',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(carrierCommissionStandards).where(eq(carrierCommissionStandards.tenantId, tid)).orderBy(desc(carrierCommissionStandards.createdAt));
    const names = await storeNameMap(tid);
    return res.json({ standards: rows.map((r) => standardRow(r, names)) });
  }),
);

carrierRouter.post(
  '/save-carrier-commission-standard',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name, 60);
    if (!name) fail('请填写提成标准名称');
    const mode = s(b.mode, 32);
    if (mode !== 'fixed_per_order' && mode !== 'percent' && mode !== 'tiered') fail('提成方式不正确（按单固定 / 按佣金比例 / 按单量阶梯）');
    const storeIds = b.storeIds !== undefined ? await parseScopeStoreIds(tid, b.storeIds) : undefined;
    const ratePct = num(b.ratePct);
    if (ratePct < 0 || ratePct > 100) fail('提成比例应在 0–100% 之间');
    const fixedYuan = yuan(b.fixedYuan);
    if (fixedYuan < 0 || fixedYuan > 1000000) fail('按单固定提成金额不正确');
    let tiers: { minCount: number; perOrder: number }[] = [];
    if (mode === 'tiered') {
      const raw = Array.isArray(b.tiers) ? b.tiers : [];
      tiers = raw
        .map((t: any) => ({ minCount: Math.floor(num(t?.minCount)), perOrder: yuan(t?.perOrder) }))
        .filter((t) => t.minCount > 0 && t.perOrder >= 0)
        .sort((a, z) => a.minCount - z.minCount);
      if (!tiers.length) fail('阶梯提成至少设置一档（达标单量 + 每单提成）');
    }
    const effectiveFrom = s(b.effectiveFrom, 16);
    if (effectiveFrom && !MONTH_RE.test(effectiveFrom)) fail('生效起月格式应为 YYYY-MM');
    const effectiveTo = s(b.effectiveTo, 16);
    if (effectiveTo && !MONTH_RE.test(effectiveTo)) fail('生效止月格式应为 YYYY-MM');
    if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) fail('生效止月不能早于起月');
    const vals = {
      name,
      operatorName: s(b.operatorName, 30),
      bizType: s(b.bizType, 30),
      mode,
      rateBp: Math.round(ratePct * 100),
      fixedAmount: String(fixedYuan),
      tiers,
      effectiveFrom,
      effectiveTo: effectiveTo || null,
      note: s(b.note, 200),
      active: b.active !== false,
      ...(storeIds !== undefined ? { storeIds } : {}),
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierCommissionStandards)
        .where(and(eq(carrierCommissionStandards.id, b.id), eq(carrierCommissionStandards.tenantId, tid)))
        .limit(1);
      if (!rows.length) fail('这条提成标准不存在');
      await db.update(carrierCommissionStandards).set(vals).where(eq(carrierCommissionStandards.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
    const [row] = await db.insert(carrierCommissionStandards).values({ tenantId: tid, storeIds: [], ...vals }).returning();
    return res.json({ ok: true, id: row.id });
  }),
);

/* ---------------- 提成生成与明细（第十二批） ---------------- */

carrierRouter.post(
  '/generate-carrier-commissions',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const { from, to } = monthRangeMs(month);
    const monthOrders = await db
      .select()
      .from(carrierOrders)
      .where(and(
        eq(carrierOrders.tenantId, tid),
        eq(carrierOrders.status, 'active'),
        sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
        sql`${carrierOrders.createdAt} < ${new Date(to)}`,
      ));
    const standards = (await db
      .select()
      .from(carrierCommissionStandards)
      .where(eq(carrierCommissionStandards.tenantId, tid)))
      .filter((st) => (!st.effectiveFrom || st.effectiveFrom <= month) && (!st.effectiveTo || st.effectiveTo >= month));
    const workerRows = await db.select().from(carrierWorkerNos).where(eq(carrierWorkerNos.tenantId, tid));
    const staffNameOf = (operatorName: string, workerNo: string): string => {
      const hit = workerRows.find((w) => w.operatorName === operatorName && w.workerNo === workerNo)
        ?? workerRows.find((w) => w.workerNo === workerNo);
      return hit?.staffName ?? '';
    };
    // 下账口径：该月+门店+运营商已有结算单且实际核发已录入 → 按 actual÷calc 折算
    const settleRows = await db
      .select()
      .from(carrierSettlements)
      .where(and(eq(carrierSettlements.tenantId, tid), eq(carrierSettlements.month, month)));
    const ratioOf = (operatorName: string, storeId: string): { ratio: number; basis: string } => {
      const st = settleRows.find((x) => x.operatorName === operatorName && x.storeId === storeId);
      if (st && st.actualCommission != null && num(st.calcCommission) > 0) {
        return { ratio: Math.round((num(st.actualCommission) / num(st.calcCommission)) * 10000) / 10000, basis: 'actual' };
      }
      return { ratio: 1, basis: 'estimate' };
    };
    type Group = {
      storeId: string; workerNo: string; operatorName: string;
      standard: StandardRow | null; orders: CarrierOrderRow[];
    };
    const groups = new Map<string, Group>();
    for (const o of monthOrders) {
      const st = matchStandard(standards, o.storeId, o.operatorName, o.bizType);
      const key = [o.storeId, o.workerNo, o.operatorName, st?.id ?? ''].join('|');
      const g = groups.get(key) ?? { storeId: o.storeId, workerNo: o.workerNo, operatorName: o.operatorName, standard: st, orders: [] };
      g.orders.push(o);
      groups.set(key, g);
    }
    const detailRows = [...groups.values()].map((g) => {
      const { ratio, basis } = ratioOf(g.operatorName, g.storeId);
      const raw = g.standard ? standardRawPayable(g.standard, g.orders) : 0;
      return {
        tenantId: tid,
        month,
        storeId: g.storeId,
        workerNo: g.workerNo,
        staffName: staffNameOf(g.operatorName, g.workerNo),
        operatorName: g.operatorName,
        standardId: g.standard?.id ?? null,
        standardName: g.standard?.name ?? '未匹配提成标准',
        orderCount: g.orders.length,
        commissionTotal: String(round2(g.orders.reduce((acc, o) => acc + yuan(o.commission), 0))),
        basis,
        ratio: String(ratio),
        payable: String(round2(raw * ratio)),
      };
    });
    await db.transaction(async (tx) => {
      await tx.delete(carrierCommissionDetails).where(and(eq(carrierCommissionDetails.tenantId, tid), eq(carrierCommissionDetails.month, month)));
      if (detailRows.length) await tx.insert(carrierCommissionDetails).values(detailRows);
    });
    const totalPayable = round2(detailRows.reduce((acc, r) => acc + num(r.payable), 0));
    return res.json({ created: detailRows.length, orders: monthOrders.length, total_payable_cents: totalPayable });
  }),
);

carrierRouter.get(
  '/list-carrier-commissions',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month as string | undefined, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const rows = await db
      .select()
      .from(carrierCommissionDetails)
      .where(and(eq(carrierCommissionDetails.tenantId, tid), eq(carrierCommissionDetails.month, month)))
      .orderBy(carrierCommissionDetails.storeId, carrierCommissionDetails.workerNo);
    const names = await storeNameMap(tid);
    return res.json({
      details: rows.map((r) => ({
        id: r.id,
        month: r.month,
        store_id: r.storeId,
        store_name: names.get(r.storeId) ?? '',
        worker_no: r.workerNo,
        staff_name: r.staffName,
        operator_name: r.operatorName,
        standard_id: r.standardId,
        standard_name: r.standardName,
        order_count: r.orderCount,
        commission_total_cents: yuan(r.commissionTotal),
        basis: r.basis,
        ratio: num(r.ratio),
        payable_cents: yuan(r.payable),
      })),
      total_payable_cents: round2(rows.reduce((acc, r) => acc + yuan(r.payable), 0)),
    });
  }),
);

/* ---------------- 工资明细（第十二批） ---------------- */

function payrollLineRow(r: typeof carrierPayrollLines.$inferSelect): Record<string, unknown> {
  const total = round2(num(r.commissionAmount) + num(r.rewardAmount) + num(r.baseSalary) + num(r.allowance) - num(r.deduction));
  return {
    id: r.id,
    worker_no: r.workerNo,
    staff_name: r.staffName,
    commission_cents: yuan(r.commissionAmount),
    reward_cents: yuan(r.rewardAmount),
    base_salary_cents: yuan(r.baseSalary),
    allowance_cents: yuan(r.allowance),
    deduction_cents: yuan(r.deduction),
    total_cents: total,
  };
}

carrierRouter.post(
  '/generate-carrier-payroll',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const month = s(b.month, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const storeId = qid(b.storeId);
    if (!storeId) fail('请选择门店');
    await requireStore(tid, storeId);
    const existing = await db
      .select()
      .from(carrierPayrolls)
      .where(and(eq(carrierPayrolls.tenantId, tid), eq(carrierPayrolls.month, month), eq(carrierPayrolls.storeId, storeId)))
      .limit(1);
    if (existing.length && existing[0].status === 'confirmed') fail('该门店当月工资单已确认，不能重新生成');
    // 提成：汇总当月提成明细（该店）
    const details = await db
      .select()
      .from(carrierCommissionDetails)
      .where(and(eq(carrierCommissionDetails.tenantId, tid), eq(carrierCommissionDetails.month, month), eq(carrierCommissionDetails.storeId, storeId)));
    if (!details.length) fail('该门店当月还没有提成明细，请先在「佣金与达量」里生成提成');
    // 工号档案：姓名与归属
    const workerRows = await db.select().from(carrierWorkerNos).where(eq(carrierWorkerNos.tenantId, tid));
    const staffNameOf = (operatorName: string, workerNo: string): string => {
      const hit = workerRows.find((w) => w.operatorName === operatorName && w.workerNo === workerNo)
        ?? workerRows.find((w) => w.workerNo === workerNo);
      return hit?.staffName ?? '';
    };
    const homeStoreOf = (workerNo: string): string | null =>
      workerRows.find((w) => w.workerNo === workerNo && w.storeId)?.storeId ?? null;
    type LineAcc = { workerNo: string; staffName: string; commission: number; reward: number };
    const acc = new Map<string, LineAcc>();
    const ensure = (workerNo: string, staffName: string): LineAcc => {
      const cur = acc.get(workerNo) ?? { workerNo, staffName, commission: 0, reward: 0 };
      if (!cur.staffName && staffName) cur.staffName = staffName;
      acc.set(workerNo, cur);
      return cur;
    };
    for (const d of details) {
      const a = ensure(d.workerNo, d.staffName);
      a.commission = round2(a.commission + yuan(d.payable));
    }
    // 达量奖励：按工号归属到人；奖励行门店为空时按工号归属店归属
    const rewardRows = await db
      .select()
      .from(carrierRewards)
      .where(and(eq(carrierRewards.tenantId, tid), eq(carrierRewards.month, month)));
    for (const rw of rewardRows) {
      if (!rw.workerNo) continue; // 全店奖励无法归属到人，不进个人工资行（见汇报遗留）
      const attrStore = rw.storeId ?? homeStoreOf(rw.workerNo);
      if (attrStore !== storeId) continue;
      const a = ensure(rw.workerNo, staffNameOf('', rw.workerNo));
      a.reward = round2(a.reward + yuan(rw.reward));
    }
    // 该店登记在册的员工一并入表（提成为 0 也能填基本工资）
    for (const w of workerRows) {
      if (w.storeId === storeId && w.active) ensure(w.workerNo, w.staffName);
    }
    const payroll = await db.transaction(async (tx) => {
      let p = existing[0];
      if (!p) {
        [p] = await tx.insert(carrierPayrolls).values({ tenantId: tid, month, storeId, status: 'draft' }).returning();
      }
      const oldLines = await tx.select().from(carrierPayrollLines).where(eq(carrierPayrollLines.payrollId, p.id));
      const manual = new Map(oldLines.map((l) => [l.workerNo, l]));
      await tx.delete(carrierPayrollLines).where(eq(carrierPayrollLines.payrollId, p.id));
      const lines = [...acc.values()].map((a) => {
        const old = manual.get(a.workerNo);
        return {
          tenantId: tid,
          payrollId: p.id,
          workerNo: a.workerNo,
          staffName: a.staffName,
          commissionAmount: String(a.commission),
          rewardAmount: String(a.reward),
          baseSalary: old ? String(yuan(old.baseSalary)) : '0',
          allowance: old ? String(yuan(old.allowance)) : '0',
          deduction: old ? String(yuan(old.deduction)) : '0',
        };
      });
      if (lines.length) await tx.insert(carrierPayrollLines).values(lines);
      return p;
    });
    return res.json({ ok: true, id: payroll.id, lines: acc.size });
  }),
);

carrierRouter.get(
  '/list-carrier-payrolls',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month as string | undefined, 16);
    const conds = [eq(carrierPayrolls.tenantId, tid)];
    if (month) {
      if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
      conds.push(eq(carrierPayrolls.month, month));
    }
    const rows = await db.select().from(carrierPayrolls).where(and(...conds)).orderBy(desc(carrierPayrolls.month), carrierPayrolls.storeId);
    const ids = rows.map((r) => r.id);
    const lineRows = ids.length
      ? await db.select().from(carrierPayrollLines).where(inArray(carrierPayrollLines.payrollId, ids)).orderBy(carrierPayrollLines.workerNo)
      : [];
    const byPayroll = new Map<string, typeof lineRows>();
    for (const ln of lineRows) {
      const arr = byPayroll.get(ln.payrollId) ?? [];
      arr.push(ln);
      byPayroll.set(ln.payrollId, arr);
    }
    const names = await storeNameMap(tid);
    return res.json({
      payrolls: rows.map((p) => {
        const lines = (byPayroll.get(p.id) ?? []).map(payrollLineRow);
        return {
          id: p.id,
          month: p.month,
          store_id: p.storeId,
          store_name: names.get(p.storeId) ?? '',
          status: p.status,
          note: p.note,
          lines,
          total_cents: round2(lines.reduce((acc, l) => acc + num(l.total_cents), 0)),
        };
      }),
    });
  }),
);

carrierRouter.post(
  '/save-carrier-payroll-line',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = s(b.id, 64);
    if (!id) fail('请选择工资行');
    const rows = await db
      .select()
      .from(carrierPayrollLines)
      .where(and(eq(carrierPayrollLines.id, id), eq(carrierPayrollLines.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('工资行不存在');
    const line = rows[0];
    const p = await db.select().from(carrierPayrolls).where(eq(carrierPayrolls.id, line.payrollId)).limit(1);
    if (p.length && p[0].status === 'confirmed') fail('工资单已确认，不能再修改');
    const set: Record<string, string> = {};
    const check = (v: unknown, label: string): string => {
      const n = yuan(v);
      if (n < 0 || n > 10000000) fail(`${label}金额不正确`);
      return String(n);
    };
    if (b.baseSalaryYuan !== undefined) set.baseSalary = check(b.baseSalaryYuan, '基本工资');
    if (b.allowanceYuan !== undefined) set.allowance = check(b.allowanceYuan, '补贴');
    if (b.deductionYuan !== undefined) set.deduction = check(b.deductionYuan, '扣款');
    if (!Object.keys(set).length) fail('没有要修改的金额');
    await db.update(carrierPayrollLines).set(set).where(eq(carrierPayrollLines.id, line.id));
    return res.json({ ok: true });
  }),
);

carrierRouter.post(
  '/confirm-carrier-payroll',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = s(b.id, 64);
    if (!id) fail('请选择工资单');
    const rows = await db
      .select()
      .from(carrierPayrolls)
      .where(and(eq(carrierPayrolls.id, id), eq(carrierPayrolls.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('工资单不存在');
    if (rows[0].status === 'confirmed') fail('这张工资单已经确认过了');
    await db.update(carrierPayrolls).set({ status: 'confirmed' }).where(eq(carrierPayrolls.id, rows[0].id));
    return res.json({ ok: true });
  }),
);

/* ---------------- 业务类型自定义（本轮追加） ----------------
 * 现状核实：业务类型在后端本就是 carrier_configs(kind='biztype') 配置驱动（save-carrier-config 可增改停），
 * 但从未播种、也没有管理界面，前端办单/套餐把 5 个旧类型写死在代码里。
 * 这里补播种与数据源接口：租户首次读取时把旧写死类型迁为初始配置项（数据不丢），之后全自定义。 */
const LEGACY_BIZ_TYPES = ['新办卡', '合约机', '套餐变更', '话费充值', '宽带'];

carrierRouter.get(
  '/list-carrier-biztypes',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    let rows = await db
      .select()
      .from(carrierConfigs)
      .where(and(eq(carrierConfigs.tenantId, tid), eq(carrierConfigs.kind, 'biztype')))
      .orderBy(carrierConfigs.id);
    if (!rows.length) {
      await db.insert(carrierConfigs).values(LEGACY_BIZ_TYPES.map((name) => ({ tenantId: tid, kind: 'biztype', name, active: true })));
      rows = await db
        .select()
        .from(carrierConfigs)
        .where(and(eq(carrierConfigs.tenantId, tid), eq(carrierConfigs.kind, 'biztype')))
        .orderBy(carrierConfigs.id);
    }
    return res.json({
      biztypes: rows.map((r) => ({ id: r.id, name: r.name, active: r.active })),
    });
  }),
);

/* ---------------- 门店统计细分（第十三批） ----------------
 * 口径与现有保持一致：笔数/预估佣金来自 carrier_orders(active) 的 commission 快照；
 * 实际佣金 = 下账数据——优先月度结算单 actualCommission，其次逐单对账写回的 orders.actualCommission；
 * 折损 = 预估 − 实际。环比 = 上月，同比 = 去年同月；对比期无数据时该项为 null（前端显示「—」）。 */

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

type StoreMonthAgg = { count: number; est: number; actual: number | null };
async function storeMonthAgg(tid: string, month: string): Promise<Map<string, StoreMonthAgg>> {
  const { from, to } = monthRangeMs(month);
  const monthOrders = await db
    .select()
    .from(carrierOrders)
    .where(and(
      eq(carrierOrders.tenantId, tid),
      eq(carrierOrders.status, 'active'),
      sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
      sql`${carrierOrders.createdAt} < ${new Date(to)}`,
    ));
  const settleRows = await db
    .select()
    .from(carrierSettlements)
    .where(and(eq(carrierSettlements.tenantId, tid), eq(carrierSettlements.month, month)));
  const out = new Map<string, StoreMonthAgg & { orderActual: number; hasOrderActual: boolean }>();
  const ensure = (storeId: string) => {
    const cur = out.get(storeId) ?? { count: 0, est: 0, actual: null, orderActual: 0, hasOrderActual: false };
    out.set(storeId, cur);
    return cur;
  };
  for (const o of monthOrders) {
    const a = ensure(o.storeId);
    a.count += 1;
    a.est = round2(a.est + yuan(o.commission));
    if (o.actualCommission != null) {
      a.orderActual = round2(a.orderActual + yuan(o.actualCommission));
      a.hasOrderActual = true;
    }
  }
  const settleActual = new Map<string, number>();
  for (const st of settleRows) {
    if (st.actualCommission == null) continue;
    settleActual.set(st.storeId, round2((settleActual.get(st.storeId) ?? 0) + yuan(st.actualCommission)));
  }
  const result = new Map<string, StoreMonthAgg>();
  for (const [storeId, a] of out) {
    result.set(storeId, {
      count: a.count,
      est: a.est,
      actual: settleActual.has(storeId) ? settleActual.get(storeId)! : a.hasOrderActual ? a.orderActual : null,
    });
  }
  // 只有结算单、没有订单的门店也列出（理论上少见，保底不漏）
  for (const [storeId, v] of settleActual) {
    if (!result.has(storeId)) result.set(storeId, { count: 0, est: 0, actual: v });
  }
  return result;
}

function deltaOf(cur: number | null, base: number | null): { delta: number; pct: number | null } | null {
  if (cur == null || base == null) return null;
  return { delta: round2(cur - base), pct: base !== 0 ? Math.round(((cur - base) / Math.abs(base)) * 1000) / 10 : null };
}

carrierRouter.get(
  '/get-carrier-store-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month as string | undefined, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const sort = s(req.query.sort as string | undefined, 16) === 'count' ? 'count' : 'commission';
    const [cur, prev, yoy] = await Promise.all([
      storeMonthAgg(tid, month),
      storeMonthAgg(tid, shiftMonth(month, -1)),
      storeMonthAgg(tid, shiftMonth(month, -12)),
    ]);
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid)).orderBy(stores.id);
    const rows = storeRows.map((st) => {
      const c = cur.get(st.id) ?? { count: 0, est: 0, actual: null };
      const p = prev.get(st.id);
      const y = yoy.get(st.id);
      const hasPrev = !!p && (p.count > 0 || p.actual != null);
      const hasYoy = !!y && (y.count > 0 || y.actual != null);
      return {
        store_id: st.id,
        store_name: st.name,
        count: c.count,
        est_cents: c.est,
        actual_cents: c.actual,
        deduction_cents: c.actual == null ? null : round2(c.est - c.actual),
        deduction_rate: c.actual == null || c.est === 0 ? null : Math.round(((c.est - c.actual) / c.est) * 1000) / 10,
        mom: hasPrev ? { count: deltaOf(c.count, p!.count), est: deltaOf(c.est, p!.est), actual: deltaOf(c.actual, p!.actual) } : null,
        yoy: hasYoy ? { count: deltaOf(c.count, y!.count), est: deltaOf(c.est, y!.est), actual: deltaOf(c.actual, y!.actual) } : null,
      };
    });
    rows.sort((a, z) => (sort === 'count' ? z.count - a.count : z.est_cents - a.est_cents));
    return res.json({ month, stores: rows });
  }),
);

/* ---------------- 月度任务跟进看板（第十三批） ----------------
 * 与达量奖励共用同一套累计逻辑（targetProgress / prepaidProgress），不另造口径。
 * 完成率 = 实际 ÷ 目标（百分比，保留 1 位小数，不截断；进度条前端按 100 封顶显示）。 */

carrierRouter.get(
  '/get-carrier-task-board',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = s(req.query.month as string | undefined, 16);
    if (!MONTH_RE.test(month)) fail('月份格式应为 YYYY-MM');
    const targets = await db
      .select()
      .from(carrierTargets)
      .where(and(eq(carrierTargets.tenantId, tid), eq(carrierTargets.month, month)))
      .orderBy(carrierTargets.storeId, desc(carrierTargets.createdAt));
    const { from, to } = monthRangeMs(month);
    const monthOrders = await db
      .select()
      .from(carrierOrders)
      .where(and(
        eq(carrierOrders.tenantId, tid),
        eq(carrierOrders.status, 'active'),
        sql`${carrierOrders.createdAt} >= ${new Date(from)}`,
        sql`${carrierOrders.createdAt} < ${new Date(to)}`,
      ));
    const names = await storeNameMap(tid);
    const items = [];
    for (const t of targets) {
      const isPrepaid = t.metric === 'prepaid_deduct';
      const p = targetProgress(t, monthOrders);
      const pp = isPrepaid ? await prepaidProgress(tid, t) : null;
      const achievedCount = pp ? pp.flowCount : p.achievedCount;
      const achievedAmount = pp ? pp.deductTotal : p.achievedAmount;
      // 主指标完成率：预存款扣减额/金额指标看金额，笔数指标看单量；任务同时设了两个目标时取较低者（与达标判定一致的保守口径）
      const rates: number[] = [];
      if (isPrepaid) {
        if (num(t.targetAmount) > 0) rates.push((achievedAmount / num(t.targetAmount)) * 100);
      } else {
        if (t.targetCount > 0) rates.push((achievedCount / t.targetCount) * 100);
        if (num(t.targetAmount) > 0) rates.push((achievedAmount / num(t.targetAmount)) * 100);
      }
      const rate = rates.length ? Math.round(Math.min(...rates) * 10) / 10 : null;
      items.push({
        id: t.id,
        store_id: t.storeId,
        store_name: t.storeId ? names.get(t.storeId) ?? '' : '全店通用',
        operator_name: t.operatorName,
        worker_no: t.workerNo,
        metric: t.metric,
        target_count: t.targetCount,
        target_amount_cents: yuan(t.targetAmount),
        achieved_count: achievedCount,
        achieved_amount_cents: achievedAmount,
        rate_pct: rate,
        reached: pp ? pp.reached : p.reached,
        reward_cents: yuan(t.reward),
        note: t.note,
      });
    }
    // 按门店分组呈现（全店通用任务排最前）
    const groupMap = new Map<string, { store_id: string | null; store_name: string; tasks: typeof items }>();
    for (const it of items) {
      const key = it.store_id ?? '__all__';
      const g = groupMap.get(key) ?? { store_id: it.store_id, store_name: it.store_name, tasks: [] as typeof items };
      g.tasks.push(it);
      groupMap.set(key, g);
    }
    const groups = [...groupMap.values()].sort((a, z) => (a.store_id === null ? -1 : z.store_id === null ? 1 : a.store_name.localeCompare(z.store_name)));
    return res.json({ month, groups });
  }),
);
