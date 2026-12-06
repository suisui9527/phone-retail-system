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
  carrierCommissionRules,
  carrierConfigs,
  carrierOrders,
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
  members,
  orders,
  stores,
  tenants,
} from '../db/schema';
import { fail, num, parseRange, postFlow, round2, tenant, wrap, writeOpLog } from './common';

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
/** 按方案与匹配优先级（套餐 > 业务类型 > 运营商）找一条佣金规则，算出佣金（元）。 */
function matchCommission(
  rules: CarrierRuleRow[],
  schemeId: string | null,
  operatorName: string,
  bizType: string,
  planName: string,
  amountYuan: number,
): { ruleId: string | null; commission: number } {
  const pool = rules.filter((r) => r.active && (schemeId != null ? r.schemeId === schemeId : r.schemeId == null));
  const score = (r: CarrierRuleRow): number => {
    if (r.planName && r.planName !== planName) return -1;
    if (r.bizType && r.bizType !== bizType) return -1;
    if (r.operatorName && r.operatorName !== operatorName) return -1;
    return (r.planName ? 4 : 0) + (r.bizType ? 2 : 0) + (r.operatorName ? 1 : 0);
  };
  let best: CarrierRuleRow | null = null;
  let bestScore = -1;
  for (const r of pool) {
    const sc = score(r);
    if (sc > bestScore) {
      best = r;
      bestScore = sc;
    }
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
  const rows = flows.filter((f) => t.storeId == null || f.storeId === t.storeId);
  const deductTotal = round2(rows.reduce((sum, f) => sum + num(f.amount), 0));
  const reached = num(t.targetAmount) > 0 && deductTotal >= num(t.targetAmount);
  return { deductTotal, flowCount: rows.length, reached };
}

function targetProgress(t: CarrierTargetRow, monthOrders: CarrierOrderRow[]) {
  const rows = monthOrders.filter(
    (o) => (t.storeId == null || o.storeId === t.storeId) && (t.workerNo === '' || o.workerNo === t.workerNo),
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
    const storeId = qid(b.storeId);
    if (storeId) await requireStore(tid, storeId);
    const vals = {
      storeId,
      workerNo,
      staffName: s(b.staffName, 30),
      operatorName: s(b.operatorName, 30),
      active: b.active !== false,
    };
    if (b.id) {
      const rows = await db
        .select()
        .from(carrierWorkerNos)
        .where(sql`${carrierWorkerNos.id} = ${b.id} AND ${carrierWorkerNos.tenantId} = ${tid}`)
        .limit(1);
      if (!rows.length) fail('这个工号不存在');
      await db.update(carrierWorkerNos).set(vals).where(eq(carrierWorkerNos.id, rows[0].id));
      return res.json({ ok: true, id: rows[0].id });
    }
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
    const storeId = qid(b.storeId);
    if (!storeId) fail('请选择门店');
    await requireStore(tid, storeId);
    const operatorName = s(b.operatorName, 30);
    const bizType = s(b.bizType, 30);
    if (!operatorName) fail('请选择运营商');
    if (!bizType) fail('请选择业务类型');
    const planId = qid(b.planId);
    const memberId = qid(b.memberId);
    const schemeId = qid(b.schemeId);
    const linkedOrderId = qid(b.linkedOrderId);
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
      const matched = matchCommission(rules, schemeId, operatorName, bizType, planName, amount);
      commission = matched.commission;
      ruleId = matched.ruleId;
    }
    const orderNo = carrierNo();
    const note = s(b.note, 120);
    const idCard = s(b.idCard, 20);
    const workerNo = s(b.workerNo, 30);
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
        await tx
          .update(carrierOrders)
          .set({ status: 'refunded', refundNote: note })
          .where(eq(carrierOrders.id, r.id));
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
    return res.json({ categories: rows.map((r) => ({ id: r.id, name: r.name, note: r.note })) });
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
      await db.update(carrierRuleCategories).set({ name, note }).where(eq(carrierRuleCategories.id, rows[0].id));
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
      schemes: rows.map((r) => ({
        id: r.id,
        name: r.name,
        scope: r.scope,
        store_id: r.storeId,
        store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
        worker_no: r.workerNo,
        note: r.note,
        active: r.active,
      })),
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
    const vals = {
      name,
      scope,
      storeId,
      workerNo: s(b.workerNo, 30),
      note: s(b.note, 120),
      active: b.active !== false,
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
    const [row] = await db.insert(carrierSchemes).values({ tenantId: tid, ...vals }).returning();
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
    return res.json({
      rules: rows.map((r) => ({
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
        active: r.active,
      })),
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
    const [row] = await db.insert(carrierCommissionRules).values({ tenantId: tid, ...vals }).returning();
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
      rewards: rows.map((r) => ({
        id: r.id,
        target_id: r.targetId,
        month: r.month,
        store_id: r.storeId,
        store_name: r.storeId ? names.get(r.storeId) ?? '' : '',
        worker_no: r.workerNo,
        achieved_count: r.achievedCount,
        achieved_amount_cents: yuan(r.achievedAmount),
        reward_cents: yuan(r.reward),
        status: r.status,
        created_at: iso(r.createdAt),
      })),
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
      await tx.update(carrierRewards).set({ status: 'paid', accountId }).where(eq(carrierRewards.id, r.id));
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
    let thresholdCount: number | null = null;
    if (b.thresholdCount !== undefined && b.thresholdCount !== null && b.thresholdCount !== '') {
      const n = Number(b.thresholdCount);
      if (!Number.isInteger(n) || n < 0 || n > 1000000) fail('达量门槛应为不小于 0 的整数（单量）');
      thresholdCount = n;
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
    let created = 0;
    let skipped = 0;
    for (const [storeId, g] of byStore) {
      const exists = await db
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
        if (rule.thresholdCount == null || g.count >= rule.thresholdCount) {
          rent = yuan(rule.monthlyAmount);
          rentRuleId = rule.id;
        }
      }
      const estAmount = estRate == null ? null : round2(g.sum * (1 - estRate / 100));
      // 第十批衔接：该月+门店+运营商已有逐单实际佣金时，自动汇总带入实际核发（仍可人工改）。
      const actualCommission = g.hasActual ? g.actual : null;
      await db.insert(carrierSettlements).values({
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
    return res.json({ created, skipped, stores_with_orders: byStore.size });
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
      for (const p of parsed) {
        const conds: any[] = [eq(carrierOrders.tenantId, tid), eq(carrierOrders.orderNo, p.orderNo)];
        if (operatorName) conds.push(eq(carrierOrders.operatorName, operatorName));
        const found = await tx.select().from(carrierOrders).where(and(...conds)).limit(1);
        if (found.length) {
          await tx
            .update(carrierOrders)
            .set({ actualCommission: String(p.actual) })
            .where(eq(carrierOrders.id, found[0].id));
          await tx.insert(carrierReconLines).values({
            tenantId: tid,
            importId: imp.id,
            rawOrderNo: p.orderNo,
            actualCommission: String(p.actual),
            matchedOrderId: found[0].id,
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
      return { import_id: imp.id, total: parsed.length, matched, unmatched };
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
    const balMap = new Map<string, { operator_name: string; store_id: string; store_name: string; balance: number; total_recharge: number; total_deduct: number }>();
    for (const f of [...flows].reverse()) {
      const key = `${f.operatorName}|${f.storeId}`;
      const g = balMap.get(key) ?? {
        operator_name: f.operatorName,
        store_id: f.storeId,
        store_name: names.get(f.storeId) ?? '',
        balance: 0,
        total_recharge: 0,
        total_deduct: 0,
      };
      if (f.kind === 'recharge') {
        g.balance = round2(g.balance + num(f.amount));
        g.total_recharge = round2(g.total_recharge + num(f.amount));
      } else {
        g.balance = round2(g.balance - num(f.amount));
        g.total_deduct = round2(g.total_deduct + num(f.amount));
      }
      balMap.set(key, g);
    }
    return res.json({
      balances: [...balMap.values()],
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
    if (kind === 'deduct') {
      const flows = await db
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
    const [row] = await db
      .insert(carrierPrepaidFlows)
      .values({ tenantId: tid, operatorName, storeId, kind, amount: String(amount), note: s(b.note, 200) })
      .returning();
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
