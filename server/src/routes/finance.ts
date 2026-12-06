/**
 * finance.ts — 财务模块路由（v26 同步，53 个财务动作 + getPlatformFinStats）。
 * 挂载前缀由统筹决定（约定 /api/finance/<kebab 动作名>）。
 * 约定：
 * - 认证走会话 cookie（requireAuth）；租户取自会话（tenant_admin 自身商户 / super_admin 已选商户），
 *   请求体里的 tenantId/token 不再使用；所有查询过滤 tenant_id，引用的门店/账户/单据须属于本租户（否则 403）。
 * - 金额接口一律用“元”（number，2 位小数），数据库 numeric(12,2) 存元；响应字段名按规格书保留
 *   *_cents 后缀，但值是元（边界 ÷100 换算的结果，即 artifact 的分值 / 100）。
 * - id 一律为 uuid 字符串（部署主键）；响应里的 flow_id / bill_id 等同样是 uuid 字符串。
 * - 手工单据未记账不产生流水与凭证；多步写操作包在 db.transaction 里。
 */
import { and, desc, eq, gte, inArray, like, lte, sql } from 'drizzle-orm';
import { assertStoreInTenant, requireAuth, requireSuper } from '../auth';
import { db } from '../db';
import {
  expenseBudgets,
  expenseCategories,
  expenses,
  finAccounts,
  finAnomalies,
  finBills,
  finDeposits,
  finDocs,
  finFlows,
  finPartners,
  finSettlements,
  finSubjects,
  finWriteoffs,
  invoiceProfiles,
  invoices,
  members,
  orderItems,
  orderReturnItems,
  orderReturns,
  orders,
  products,
  purchases,
  stock,
  stores,
  tenants,
  vouchers,
} from '../db/schema';
import {
  ensureDefaultSubjects,
  express,
  fail,
  monthStartMs,
  msToDate,
  num,
  postFlow,
  round2,
  tenant,
  wrap,
  writeOpLog,
  type FlowInput,
} from './common';

export const financeRouter = express.Router();
financeRouter.use(requireAuth);

/* ---------------- 小帮手 ---------------- */

/** 金额出参：numeric(字符串) → 元 number（2 位小数）。 */
const r2 = (v: unknown): number => round2(num(v));
const iso = (d: Date | string | null | undefined): string => {
  if (!d) return '';
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? '' : t.toISOString();
};
const dayStr = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayStr = (): string => dayStr(new Date());
const s = (v: unknown, def = ''): string =>
  typeof v === 'string' ? v.trim() : v == null ? def : String(v).trim();
const n = (v: unknown, def = 0): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : def;
};
const q = (req: import('express').Request, name: string, def = ''): string =>
  req.query[name] === undefined ? def : String(req.query[name]);
const qn = (req: import('express').Request, name: string, def = 0): number => {
  const v = Number(req.query[name]);
  return Number.isFinite(v) ? v : def;
};
const qb = (req: import('express').Request, name: string, def = false): boolean => {
  const v = req.query[name];
  if (v === undefined) return def;
  return v === 'true' || v === '1';
};
const idOrNull = (v: unknown): string | null => {
  const x = s(v);
  // 'all' 是前端「全部门店/全部」的筛选值，不是合法 id，一律视为未指定
  return x && x !== 'all' ? x : null;
};
const actor = (req: import('express').Request): string => req.user?.username ?? '';

function must(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

/** 校验门店属于本租户（null 跳过）。 */
async function requireStore(tid: string, storeId: string | null | undefined): Promise<void> {
  if (!storeId) return;
  const ok = await assertStoreInTenant(storeId, tid);
  if (!ok) fail('门店不存在或不属于当前商户', 403);
}

/** 校验资金账户属于本租户（null 跳过），返回行。 */
async function requireAccount(
  executor: any,
  tid: string,
  accountId: string | null | undefined,
): Promise<typeof finAccounts.$inferSelect | null> {
  if (!accountId) return null;
  const rows = await executor
    .select()
    .from(finAccounts)
    .where(and(eq(finAccounts.id, accountId), eq(finAccounts.tenantId, tid)))
    .limit(1);
  if (!rows[0]) fail('资金账户不存在或不属于当前商户', 403);
  return rows[0];
}

/** 校验往来单位属于本租户（null 跳过），返回行。 */
async function requirePartner(
  executor: any,
  tid: string,
  partnerId: string | null | undefined,
): Promise<typeof finPartners.$inferSelect | null> {
  if (!partnerId) return null;
  const rows = await executor
    .select()
    .from(finPartners)
    .where(and(eq(finPartners.id, partnerId), eq(finPartners.tenantId, tid)))
    .limit(1);
  if (!rows[0]) fail('往来单位不存在或不属于当前商户', 403);
  return rows[0];
}

/** 账户当前余额净额（流水入-出，按账户分组；余额=期初+净额，不落库）。 */
async function accountBalances(executor: any, tenantId: string): Promise<Map<string, number>> {
  const rows = await executor
    .select({
      accountId: finFlows.accountId,
      direction: finFlows.direction,
      total: sql<string>`coalesce(sum(${finFlows.amount}),0)`,
    })
    .from(finFlows)
    .where(eq(finFlows.tenantId, tenantId))
    .groupBy(finFlows.accountId, finFlows.direction);
  const map = new Map<string, number>();
  for (const f of rows) {
    if (!f.accountId) continue;
    map.set(f.accountId, round2((map.get(f.accountId) ?? 0) + (f.direction === 'in' ? num(f.total) : -num(f.total))));
  }
  return map;
}

async function storeNameMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  return new Map(rows.map((x) => [x.id, x.name]));
}
async function accountNameMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(finAccounts).where(eq(finAccounts.tenantId, tid));
  return new Map(rows.map((x) => [x.id, x.name]));
}
async function accountKindMap(tid: string): Promise<Map<string, string>> {
  const rows = await db.select().from(finAccounts).where(eq(finAccounts.tenantId, tid));
  return new Map(rows.map((x) => [x.id, x.kind]));
}

function finAccountRow(r: typeof finAccounts.$inferSelect, balance: number) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    opening_cents: r2(r.opening),
    balance_cents: r2(balance),
    active: r.active,
  };
}

function finFlowRow(
  r: typeof finFlows.$inferSelect,
  storeName: Map<string, string>,
  accName: Map<string, string>,
) {
  return {
    id: r.id,
    store_id: r.storeId,
    store_name: r.storeId ? (storeName.get(r.storeId) ?? '') : '全商户',
    account_id: r.accountId,
    account_name: r.accountId ? (accName.get(r.accountId) ?? '') : '未指定账户',
    direction: r.direction,
    amount_cents: r2(r.amount),
    category: r.category,
    ref_type: r.refType,
    ref_id: r.refId,
    ref_label: r.refLabel,
    note: r.note,
    settled: r.settled,
    anomaly: r.anomaly,
    anomaly_note: r.anomalyNote,
    created_at: iso(r.createdAt),
  };
}

/* ---------------- 资金账户 ---------------- */

financeRouter.get(
  '/list-fin-accounts',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const includeInactive = qb(req, 'includeInactive', true);
    const rows = await db.select().from(finAccounts).where(eq(finAccounts.tenantId, tid)).orderBy(finAccounts.id);
    const balances = await accountBalances(db, tid);
    const list = rows
      .filter((r) => includeInactive || r.active)
      .map((r) => finAccountRow(r, r2(r.opening) + (balances.get(r.id) ?? 0)));
    return res.json({
      accounts: list,
      total_balance_cents: round2(list.filter((a) => a.active).reduce((sum, a) => sum + a.balance_cents, 0)),
    });
  }),
);

financeRouter.post(
  '/save-fin-account',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    must(name, '请填写账户名称');
    must(name.length <= 40, '账户名称不能超过 40 字');
    const kind = s(b.kind, '现金');
    must(['现金', '微信', '支付宝', '银行卡', '会员余额', '其他'].includes(kind), '账户类型不正确');
    const opening = round2(n(b.openingYuan, 0));
    must(Math.abs(opening) <= 100000000, '期初金额超出范围');
    const active = b.active !== false;
    const id = idOrNull(b.id);
    if (id) {
      const [r] = await db
        .update(finAccounts)
        .set({ name, kind, opening: opening.toFixed(2), active })
        .where(and(eq(finAccounts.id, id), eq(finAccounts.tenantId, tid)))
        .returning();
      if (!r) fail('资金账户不存在');
      const balances = await accountBalances(db, tid);
      return res.json({ account: finAccountRow(r, r2(r.opening) + (balances.get(r.id) ?? 0)) });
    }
    const [r] = await db
      .insert(finAccounts)
      .values({ tenantId: tid, name, kind, opening: opening.toFixed(2), active })
      .returning();
    if (!r) fail('新增资金账户失败，请重试');
    return res.json({ account: finAccountRow(r, opening) });
  }),
);

/* ---------------- 资金流水 ---------------- */

financeRouter.get(
  '/list-fin-flows',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = idOrNull(req.query.storeId);
    const accountId = idOrNull(req.query.accountId);
    const category = q(req, 'category');
    const direction = q(req, 'direction');
    const anomalyOnly = qb(req, 'anomalyOnly', false);
    const pendingOnly = qb(req, 'pendingOnly', false);
    const from = msToDate(req.query.fromMs ?? req.query.from);
    const to = msToDate(req.query.toMs ?? req.query.to);
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 1000);
    const conds: any[] = [eq(finFlows.tenantId, tid)];
    if (storeId) conds.push(eq(finFlows.storeId, storeId));
    if (accountId) conds.push(eq(finFlows.accountId, accountId));
    if (category) conds.push(eq(finFlows.category, category));
    if (direction === 'in' || direction === 'out') conds.push(eq(finFlows.direction, direction));
    if (anomalyOnly) conds.push(eq(finFlows.anomaly, true));
    if (pendingOnly) conds.push(eq(finFlows.settled, false));
    if (from) conds.push(gte(finFlows.createdAt, from));
    if (to) conds.push(lte(finFlows.createdAt, to));
    const rows = await db.select().from(finFlows).where(and(...conds)).orderBy(desc(finFlows.id)).limit(limit);
    const storeName = await storeNameMap(tid);
    const accName = await accountNameMap(tid);
    let totalIn = 0;
    let totalOut = 0;
    for (const r of rows) {
      if (r.direction === 'in') totalIn = round2(totalIn + r2(r.amount));
      else totalOut = round2(totalOut + r2(r.amount));
    }
    return res.json({
      flows: rows.map((r) => finFlowRow(r, storeName, accName)),
      total_in_cents: totalIn,
      total_out_cents: totalOut,
    });
  }),
);

financeRouter.post(
  '/create-receipt',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '收款金额要大于 0');
    must(amount <= 100000000, '收款金额超出范围');
    const storeId = idOrNull(b.storeId);
    const accountId = idOrNull(b.accountId);
    const orderId = idOrNull(b.orderId);
    const settled = b.settled !== false;
    const note = s(b.note);
    const out = await db.transaction(async (tx) => {
      await requireStore(tid, storeId);
      await requireAccount(tx, tid, accountId);
      let refLabel = '';
      if (orderId) {
        const o = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, orderId), eq(orders.tenantId, tid)))
          .limit(1);
        if (!o[0]) fail('关联的销售订单不存在', 403);
        refLabel = o[0].orderNo;
      }
      const { flowId } = await postFlow(tx, {
        tenantId: tid,
        storeId,
        accountId: accountId ?? undefined,
        direction: 'in',
        amount,
        category: orderId ? '销售收款' : '手动收款',
        sourceType: orderId ? 'order' : 'manual',
        sourceId: orderId,
        refLabel,
        remark: note,
        settled,
      });
      return { flow_id: flowId };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/create-payment',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '付款金额要大于 0');
    must(amount <= 100000000, '付款金额超出范围');
    const storeId = idOrNull(b.storeId);
    const accountId = idOrNull(b.accountId);
    const purchaseId = idOrNull(b.purchaseId);
    const settled = b.settled !== false;
    const note = s(b.note);
    const out = await db.transaction(async (tx) => {
      await requireStore(tid, storeId);
      await requireAccount(tx, tid, accountId);
      let refLabel = '';
      if (purchaseId) {
        const p = await tx
          .select()
          .from(purchases)
          .where(and(eq(purchases.id, purchaseId), eq(purchases.tenantId, tid)))
          .limit(1);
        if (!p[0]) fail('关联的采购单不存在', 403);
        refLabel = `采购单 #${p[0].id}`;
      }
      const { flowId } = await postFlow(tx, {
        tenantId: tid,
        storeId,
        accountId: accountId ?? undefined,
        direction: 'out',
        amount,
        category: purchaseId ? '采购付款' : '手动付款',
        sourceType: purchaseId ? 'purchase' : 'manual',
        sourceId: purchaseId,
        refLabel,
        remark: note,
        settled,
      });
      return { flow_id: flowId };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/create-transfer',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '转账金额要大于 0');
    must(amount <= 100000000, '转账金额超出范围');
    const fromAccountId = s(b.fromAccountId);
    const toAccountId = s(b.toAccountId);
    must(fromAccountId && toAccountId, '请选择转出和转入账户');
    must(fromAccountId !== toAccountId, '转出和转入账户不能是同一个');
    const note = s(b.note);
    const out = await db.transaction(async (tx) => {
      const accs = await tx
        .select()
        .from(finAccounts)
        .where(and(eq(finAccounts.tenantId, tid), inArray(finAccounts.id, [fromAccountId, toAccountId])));
      if (accs.length !== 2) fail('转账账户不存在或不属于当前商户', 403);
      const from = accs.find((a) => a.id === fromAccountId)!;
      const to = accs.find((a) => a.id === toAccountId)!;
      const outFlow = await postFlow(tx, {
        tenantId: tid,
        accountId: from.id,
        direction: 'out',
        amount,
        category: '内部转账',
        sourceType: 'transfer',
        refLabel: `转入「${to.name}」`,
        remark: note,
      });
      const inFlow = await postFlow(tx, {
        tenantId: tid,
        accountId: to.id,
        direction: 'in',
        amount,
        category: '内部转账',
        sourceType: 'transfer',
        sourceId: outFlow.flowId,
        refLabel: `从「${from.name}」转入`,
        remark: note,
      });
      // 与 artifact 一致：转出流水的 refId 回填自身 id
      await tx.update(finFlows).set({ refId: outFlow.flowId }).where(eq(finFlows.id, outFlow.flowId));
      return { flow_id: outFlow.flowId, in_flow_id: inFlow.flowId };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/settle-flow',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const flowId = s(b.flowId);
    must(flowId, '请选择流水');
    // 与 artifact 一致：流水不存在时静默成功
    const [f] = await db
      .select()
      .from(finFlows)
      .where(and(eq(finFlows.id, flowId), eq(finFlows.tenantId, tid)))
      .limit(1);
    if (f) {
      await db
        .update(finFlows)
        .set({ settled: true, settledAmount: r2(f.amount).toFixed(2), settleState: '' })
        .where(eq(finFlows.id, f.id));
    }
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/set-flow-anomaly',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const flowId = s(b.flowId);
    must(flowId, '请选择流水');
    const anomaly = b.anomaly === true;
    const note = s(b.note);
    await db
      .update(finFlows)
      .set({ anomaly, anomalyNote: anomaly ? note : '' })
      .where(and(eq(finFlows.id, flowId), eq(finFlows.tenantId, tid)));
    return res.json({ ok: true });
  }),
);

/* ---------------- 收支汇总 ---------------- */

financeRouter.get(
  '/get-fin-stats',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = idOrNull(req.query.storeId);
    const from = msToDate(req.query.fromMs ?? req.query.from);
    const to = msToDate(req.query.toMs ?? req.query.to);
    const conds: any[] = [eq(finFlows.tenantId, tid)];
    if (storeId) conds.push(eq(finFlows.storeId, storeId));
    if (from) conds.push(gte(finFlows.createdAt, from));
    if (to) conds.push(lte(finFlows.createdAt, to));
    const flows = await db.select().from(finFlows).where(and(...conds)).limit(10000);
    const catMap = new Map<string, { in_cents: number; out_cents: number }>();
    const storeMap = new Map<string | null, { in_cents: number; out_cents: number }>();
    let totalIn = 0;
    let totalOut = 0;
    for (const f of flows) {
      const c = catMap.get(f.category) ?? { in_cents: 0, out_cents: 0 };
      const st = storeMap.get(f.storeId) ?? { in_cents: 0, out_cents: 0 };
      const amt = r2(f.amount);
      if (f.direction === 'in') {
        c.in_cents = round2(c.in_cents + amt);
        st.in_cents = round2(st.in_cents + amt);
        totalIn = round2(totalIn + amt);
      } else {
        c.out_cents = round2(c.out_cents + amt);
        st.out_cents = round2(st.out_cents + amt);
        totalOut = round2(totalOut + amt);
      }
      catMap.set(f.category, c);
      storeMap.set(f.storeId, st);
    }
    const storeName = await storeNameMap(tid);
    const orderConds: any[] = [eq(orders.tenantId, tid), eq(orders.status, 'paid')];
    if (storeId) orderConds.push(eq(orders.storeId, storeId));
    if (from) orderConds.push(gte(orders.createdAt, from));
    if (to) orderConds.push(lte(orders.createdAt, to));
    const pm = await db
      .select({
        method: orders.payMethod,
        n: sql<number>`count(*)`,
        total: sql<string>`coalesce(sum(${orders.total}),0)`,
      })
      .from(orders)
      .where(and(...orderConds))
      .groupBy(orders.payMethod);
    return res.json({
      total_in_cents: totalIn,
      total_out_cents: totalOut,
      by_category: [...catMap.entries()]
        .map(([category, v]) => ({ category, ...v }))
        .sort((a, b) => b.in_cents + b.out_cents - (a.in_cents + a.out_cents)),
      by_store: [...storeMap.entries()].map(([sid, v]) => ({
        store_id: sid,
        store_name: sid ? (storeName.get(sid) ?? '') : '全商户',
        ...v,
      })),
      pay_methods: pm.map((r) => ({ method: r.method ?? '', count: num(r.n), total_cents: r2(r.total) })),
    });
  }),
);

/* ---------------- 往来单位 ---------------- */

financeRouter.get(
  '/list-fin-partners',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const kind = q(req, 'kind');
    const includeInactive = qb(req, 'includeInactive', false);
    const conds: any[] = [eq(finPartners.tenantId, tid)];
    if (kind === 'supplier' || kind === 'customer') conds.push(eq(finPartners.kind, kind));
    if (!includeInactive) conds.push(eq(finPartners.active, true));
    const rows = await db.select().from(finPartners).where(and(...conds)).orderBy(finPartners.id);
    const bills = await db
      .select()
      .from(finBills)
      .where(and(eq(finBills.tenantId, tid), eq(finBills.status, 'open')));
    const openByPartner = new Map<string, { rec: number; pay: number }>();
    for (const b of bills) {
      if (!b.partnerId) continue;
      const cur = openByPartner.get(b.partnerId) ?? { rec: 0, pay: 0 };
      const open = round2(r2(b.amount) - r2(b.settledAmount));
      if (b.kind === 'receivable') cur.rec = round2(cur.rec + open);
      else cur.pay = round2(cur.pay + open);
      openByPartner.set(b.partnerId, cur);
    }
    return res.json({
      partners: rows.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        contact: r.contact,
        phone: r.phone,
        note: r.note,
        active: r.active,
        credit_limit_cents: r2(r.creditLimit),
        credit_days: r.creditDays,
        receivable_open_cents: openByPartner.get(r.id)?.rec ?? 0,
        payable_open_cents: openByPartner.get(r.id)?.pay ?? 0,
      })),
    });
  }),
);

financeRouter.post(
  '/save-fin-partner',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    must(name, '请填写单位名称');
    must(name.length <= 60, '单位名称不能超过 60 字');
    const kind = s(b.kind);
    must(kind === 'supplier' || kind === 'customer', '往来单位类型不正确');
    const values = {
      name,
      kind,
      contact: s(b.contact),
      phone: s(b.phone),
      note: s(b.note),
      creditLimit: round2(n(b.creditLimitYuan, 0)).toFixed(2),
      creditDays: Math.max(0, Math.min(3650, Math.floor(n(b.creditDays, 0)))),
      active: b.active !== false,
    };
    const toOut = (r: typeof finPartners.$inferSelect) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      contact: r.contact,
      phone: r.phone,
      note: r.note,
      active: r.active,
      credit_limit_cents: r2(r.creditLimit),
      credit_days: r.creditDays,
      receivable_open_cents: 0,
      payable_open_cents: 0,
    });
    const id = idOrNull(b.id);
    if (id) {
      const [r] = await db
        .update(finPartners)
        .set(values)
        .where(and(eq(finPartners.id, id), eq(finPartners.tenantId, tid)))
        .returning();
      if (!r) fail('往来单位不存在');
      return res.json({ partner: toOut(r) });
    }
    const [r] = await db.insert(finPartners).values({ tenantId: tid, ...values }).returning();
    if (!r) fail('新增往来单位失败，请重试');
    return res.json({ partner: toOut(r) });
  }),
);

/* ---------------- 应收应付 ---------------- */

financeRouter.get(
  '/list-fin-bills',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const kind = q(req, 'kind');
    const partnerId = idOrNull(req.query.partnerId);
    const status = q(req, 'status');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const conds: any[] = [eq(finBills.tenantId, tid)];
    if (kind === 'payable' || kind === 'receivable') conds.push(eq(finBills.kind, kind));
    if (partnerId) conds.push(eq(finBills.partnerId, partnerId));
    if (status === 'open' || status === 'settled' || status === 'voided') conds.push(eq(finBills.status, status));
    const rows = await db.select().from(finBills).where(and(...conds)).orderBy(desc(finBills.id)).limit(limit);
    const storeName = await storeNameMap(tid);
    let openPay = 0;
    let openRec = 0;
    for (const r of rows) {
      if (r.status !== 'open') continue;
      const open = round2(r2(r.amount) - r2(r.settledAmount));
      if (r.kind === 'payable') openPay = round2(openPay + open);
      else openRec = round2(openRec + open);
    }
    return res.json({
      bills: rows.map((r) => ({
        id: r.id,
        store_id: r.storeId,
        store_name: r.storeId ? (storeName.get(r.storeId) ?? '') : '',
        partner_id: r.partnerId,
        partner_name: r.partnerName,
        kind: r.kind,
        amount_cents: r2(r.amount),
        settled_cents: r2(r.settledAmount),
        open_cents: round2(r2(r.amount) - r2(r.settledAmount)),
        due_date: r.dueDate,
        source: r.source,
        source_id: r.sourceId,
        note: r.note,
        status: r.status,
        created_at: iso(r.createdAt),
      })),
      open_payable_cents: openPay,
      open_receivable_cents: openRec,
    });
  }),
);

financeRouter.post(
  '/create-fin-bill',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '金额要大于 0');
    must(amount <= 100000000, '金额超出范围');
    const kind = s(b.kind);
    must(kind === 'payable' || kind === 'receivable', '账款类型不正确');
    const storeId = idOrNull(b.storeId);
    const partnerId = idOrNull(b.partnerId);
    let partnerName = s(b.partnerName);
    await requireStore(tid, storeId);
    const p = await requirePartner(db, tid, partnerId);
    if (p) partnerName = p.name;
    must(partnerName, '请选择或填写往来单位');
    const [r] = await db
      .insert(finBills)
      .values({
        tenantId: tid,
        storeId,
        partnerId,
        partnerName,
        kind,
        amount: amount.toFixed(2),
        dueDate: s(b.dueDate),
        source: 'manual',
        note: s(b.note),
      })
      .returning();
    if (!r) fail('登记失败，请重试');
    return res.json({ bill_id: r.id });
  }),
);

financeRouter.post(
  '/void-fin-bill',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const billId = s(b.billId);
    must(billId, '请选择账款单');
    const rows = await db
      .select()
      .from(finBills)
      .where(and(eq(finBills.id, billId), eq(finBills.tenantId, tid)))
      .limit(1);
    if (!rows[0]) fail('账款单不存在');
    if (rows[0].status !== 'open') fail('这笔账款已结清或已作废');
    if (r2(rows[0].settledAmount) > 0) fail('这笔账款已有核销记录，不能作废');
    await db.update(finBills).set({ status: 'voided' }).where(eq(finBills.id, billId));
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/create-writeoff',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '核销金额要大于 0');
    must(amount <= 100000000, '核销金额超出范围');
    const billId = s(b.billId);
    must(billId, '请选择账款单');
    const accountId = idOrNull(b.accountId);
    const note = s(b.note);
    const out = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(finBills)
        .where(and(eq(finBills.id, billId), eq(finBills.tenantId, tid)))
        .limit(1);
      const bill = rows[0];
      if (!bill) fail('账款单不存在', 403);
      if (bill.status !== 'open') fail('这笔账款已结清或已作废，不能核销');
      await requireAccount(tx, tid, accountId);
      const open = round2(r2(bill.amount) - r2(bill.settledAmount));
      if (amount > open) fail(`核销金额不能超过未结余额 ¥${open.toFixed(2)}`);
      const [w] = await tx
        .insert(finWriteoffs)
        .values({ tenantId: tid, billId: bill.id, accountId, amount: amount.toFixed(2), note })
        .returning();
      if (!w) fail('核销失败，请重试');
      const newSettled = round2(r2(bill.settledAmount) + amount);
      await tx
        .update(finBills)
        .set({ settledAmount: newSettled.toFixed(2), status: newSettled >= r2(bill.amount) ? 'settled' : 'open' })
        .where(eq(finBills.id, bill.id));
      await postFlow(tx, {
        tenantId: tid,
        storeId: bill.storeId,
        accountId: accountId ?? undefined,
        direction: bill.kind === 'receivable' ? 'in' : 'out',
        amount,
        category: bill.kind === 'receivable' ? '核销收款' : '核销付款',
        sourceType: 'writeoff',
        sourceId: w.id,
        refLabel: `${bill.partnerName} · ${bill.kind === 'receivable' ? '应收' : '应付'} #${bill.id}`,
        remark: note,
      });
      return { writeoff_id: w.id, remaining_cents: round2(r2(bill.amount) - newSettled) };
    });
    return res.json(out);
  }),
);

financeRouter.get(
  '/list-fin-writeoffs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const billId = idOrNull(req.query.billId);
    const limit = Math.min(Math.max(qn(req, 'limit', 100), 1), 500);
    const conds: any[] = [eq(finWriteoffs.tenantId, tid)];
    if (billId) conds.push(eq(finWriteoffs.billId, billId));
    const rows = await db.select().from(finWriteoffs).where(and(...conds)).orderBy(desc(finWriteoffs.id)).limit(limit);
    const billIds = [...new Set(rows.map((r) => r.billId))];
    const bills = billIds.length
      ? await db.select().from(finBills).where(inArray(finBills.id, billIds))
      : [];
    const billById = new Map(bills.map((x) => [x.id, x]));
    const accName = await accountNameMap(tid);
    return res.json({
      writeoffs: rows.map((r) => ({
        id: r.id,
        bill_id: r.billId,
        partner_name: billById.get(r.billId)?.partnerName ?? '',
        bill_kind: billById.get(r.billId)?.kind ?? '',
        account_name: r.accountId ? (accName.get(r.accountId) ?? '') : '未指定账户',
        amount_cents: r2(r.amount),
        note: r.note,
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 订金台账 ---------------- */

financeRouter.get(
  '/list-fin-deposits',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const rows = await db
      .select()
      .from(finDeposits)
      .where(eq(finDeposits.tenantId, tid))
      .orderBy(desc(finDeposits.id))
      .limit(limit);
    const storeName = await storeNameMap(tid);
    const accName = await accountNameMap(tid);
    let held = 0;
    let applied = 0;
    let refunded = 0;
    let heldCount = 0;
    for (const r of rows) {
      const amt = r2(r.amount);
      if (r.status === 'held') {
        held = round2(held + amt);
        heldCount++;
      } else if (r.status === 'applied') applied = round2(applied + amt);
      else refunded = round2(refunded + amt);
    }
    return res.json({
      deposits: rows.map((r) => ({
        id: r.id,
        store_id: r.storeId,
        store_name: r.storeId ? (storeName.get(r.storeId) ?? '') : '',
        customer_name: r.customerName,
        phone: r.phone,
        amount_cents: r2(r.amount),
        account_name: r.accountId ? (accName.get(r.accountId) ?? '') : '未指定账户',
        status: r.status,
        note: r.note,
        created_at: iso(r.createdAt),
      })),
      held_cents: held,
      applied_cents: applied,
      refunded_cents: refunded,
      held_count: heldCount,
    });
  }),
);

financeRouter.post(
  '/create-deposit',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const customerName = s(b.customerName);
    must(customerName, '请填写客户姓名');
    must(customerName.length <= 30, '客户姓名不能超过 30 字');
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '订金金额要大于 0');
    must(amount <= 100000000, '订金金额超出范围');
    const storeId = idOrNull(b.storeId);
    const accountId = idOrNull(b.accountId);
    const phone = s(b.phone);
    const note = s(b.note);
    const out = await db.transaction(async (tx) => {
      await requireStore(tid, storeId);
      await requireAccount(tx, tid, accountId);
      const [r] = await tx
        .insert(finDeposits)
        .values({ tenantId: tid, storeId, customerName, phone, amount: amount.toFixed(2), accountId, note })
        .returning();
      if (!r) fail('登记订金失败，请重试');
      await postFlow(tx, {
        tenantId: tid,
        storeId,
        accountId: accountId ?? undefined,
        direction: 'in',
        amount,
        category: '订金',
        sourceType: 'deposit',
        sourceId: r.id,
        refLabel: customerName,
        remark: note,
      });
      return { deposit_id: r.id };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/set-deposit-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const depositId = s(b.depositId);
    must(depositId, '请选择订金记录');
    const status = s(b.status);
    must(status === 'applied' || status === 'refunded', '订金处理状态不正确');
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(finDeposits)
        .where(and(eq(finDeposits.id, depositId), eq(finDeposits.tenantId, tid)))
        .limit(1);
      const dep = rows[0];
      if (!dep) fail('订金记录不存在', 403);
      if (dep.status !== 'held') fail('这笔订金已经处理过了');
      await tx.update(finDeposits).set({ status }).where(eq(finDeposits.id, dep.id));
      if (status === 'refunded') {
        await postFlow(tx, {
          tenantId: tid,
          storeId: dep.storeId,
          accountId: dep.accountId ?? undefined,
          direction: 'out',
          amount: r2(dep.amount),
          category: '订金退回',
          sourceType: 'deposit',
          sourceId: dep.id,
          refLabel: dep.customerName,
          remark: '订金退回',
        });
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 费用管理 ---------------- */

financeRouter.get(
  '/list-expense-categories',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.tenantId, tid))
      .orderBy(expenseCategories.id);
    return res.json({ categories: rows.map((r) => ({ id: r.id, name: r.name })) });
  }),
);

financeRouter.post(
  '/save-expense-category',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    must(name, '请填写类别名称');
    must(name.length <= 30, '类别名称不能超过 30 字');
    const id = idOrNull(b.id);
    if (id) {
      const [r] = await db
        .update(expenseCategories)
        .set({ name })
        .where(and(eq(expenseCategories.id, id), eq(expenseCategories.tenantId, tid)))
        .returning();
      if (!r) fail('费用类别不存在');
      // 同步费用单上的类别名快照
      await db
        .update(expenses)
        .set({ categoryName: name })
        .where(and(eq(expenses.tenantId, tid), eq(expenses.categoryId, id)));
      return res.json({ category: { id: r.id, name: r.name } });
    }
    const dup = await db
      .select()
      .from(expenseCategories)
      .where(and(eq(expenseCategories.tenantId, tid), eq(expenseCategories.name, name)))
      .limit(1);
    if (dup[0]) fail('已有同名费用类别');
    const [r] = await db.insert(expenseCategories).values({ tenantId: tid, name }).returning();
    if (!r) fail('新增费用类别失败，请重试');
    return res.json({ category: { id: r.id, name: r.name } });
  }),
);

financeRouter.get(
  '/list-expenses',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = idOrNull(req.query.storeId);
    const categoryId = idOrNull(req.query.categoryId);
    const month = q(req, 'month');
    const ticketStatus = q(req, 'ticketStatus');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const conds: any[] = [eq(expenses.tenantId, tid)];
    if (storeId) conds.push(eq(expenses.storeId, storeId));
    if (categoryId) conds.push(eq(expenses.categoryId, categoryId));
    if (['未收票', '已收票', '不适用'].includes(ticketStatus)) conds.push(eq(expenses.ticketStatus, ticketStatus));
    if (month) conds.push(like(expenses.expenseDate, `${month}%`));
    const rows = await db.select().from(expenses).where(and(...conds)).orderBy(desc(expenses.id)).limit(limit);
    const storeName = await storeNameMap(tid);
    const accName = await accountNameMap(tid);
    return res.json({
      expenses: rows.map((r) => ({
        id: r.id,
        store_id: r.storeId,
        store_name: r.storeId ? (storeName.get(r.storeId) ?? '') : '全商户',
        category_id: r.categoryId,
        category_name: r.categoryName,
        amount_cents: r2(r.amount),
        account_name: r.accountId ? (accName.get(r.accountId) ?? '') : '未指定账户',
        expense_date: r.expenseDate,
        amortize_months: r.amortizeMonths,
        note: r.note,
        ticket_status: r.ticketStatus || '未收票',
        status: r.status,
        created_at: iso(r.createdAt),
      })),
      total_cents: round2(rows.filter((r) => r.status === 'active').reduce((sum, r) => sum + r2(r.amount), 0)),
    });
  }),
);

financeRouter.post(
  '/create-expense',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '费用金额要大于 0');
    must(amount <= 100000000, '费用金额超出范围');
    const storeId = idOrNull(b.storeId);
    const categoryId = idOrNull(b.categoryId);
    let categoryName = s(b.categoryName);
    const accountId = idOrNull(b.accountId);
    const expenseDate = s(b.expenseDate) || todayStr();
    const amortizeMonths = Math.max(1, Math.min(60, Math.floor(n(b.amortizeMonths, 1))));
    const note = s(b.note);
    const ticketStatus = ['未收票', '已收票', '不适用'].includes(s(b.ticketStatus)) ? s(b.ticketStatus) : '未收票';
    const out = await db.transaction(async (tx) => {
      await requireStore(tid, storeId);
      await requireAccount(tx, tid, accountId);
      if (categoryId) {
        const c = await tx
          .select()
          .from(expenseCategories)
          .where(and(eq(expenseCategories.id, categoryId), eq(expenseCategories.tenantId, tid)))
          .limit(1);
        if (!c[0]) fail('费用类别不存在', 403);
        categoryName = c[0].name;
      }
      must(categoryName, '请选择或填写费用类别');
      const [r] = await tx
        .insert(expenses)
        .values({
          tenantId: tid,
          storeId,
          categoryId,
          categoryName,
          amount: amount.toFixed(2),
          accountId,
          expenseDate,
          amortizeMonths,
          note,
          ticketStatus,
        })
        .returning();
      if (!r) fail('登记费用失败，请重试');
      if (accountId) {
        await postFlow(tx, {
          tenantId: tid,
          storeId,
          accountId,
          direction: 'out',
          amount,
          category: '费用支出',
          sourceType: 'expense',
          sourceId: r.id,
          refLabel: categoryName,
          remark: note,
        });
      }
      return { expense_id: r.id };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/set-expense-ticket-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const expenseId = s(b.expenseId);
    must(expenseId, '请选择费用单');
    const ticketStatus = s(b.ticketStatus);
    must(['未收票', '已收票', '不适用'].includes(ticketStatus), '票据状态不正确（未收票/已收票/不适用）');
    const rows = await db.select().from(expenses).where(and(eq(expenses.id, expenseId), eq(expenses.tenantId, tid))).limit(1);
    if (!rows.length) fail('费用单不存在', 404);
    await db.update(expenses).set({ ticketStatus }).where(eq(expenses.id, expenseId));
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/void-expense',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const expenseId = s(b.expenseId);
    must(expenseId, '请选择费用单');
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.tenantId, tid)))
        .limit(1);
      const exp = rows[0];
      if (!exp) fail('费用单不存在', 403);
      if (exp.status === 'voided') fail('这张费用单已经作废过了');
      await tx.update(expenses).set({ status: 'voided' }).where(eq(expenses.id, exp.id));
      if (exp.accountId) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: exp.storeId,
          accountId: exp.accountId,
          direction: 'in',
          amount: r2(exp.amount),
          category: '费用支出',
          sourceType: 'expense',
          sourceId: exp.id,
          refLabel: exp.categoryName,
          remark: '费用单作废冲回',
        });
      }
    });
    return res.json({ ok: true });
  }),
);

financeRouter.get(
  '/get-amortization',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.tenantId, tid),
          eq(expenses.status, 'active'),
          sql`${expenses.amortizeMonths} > 1`,
        ),
      )
      .orderBy(desc(expenses.id));
    const storeName = await storeNameMap(tid);
    const now = new Date();
    const nowIdx = now.getFullYear() * 12 + now.getMonth();
    return res.json({
      items: rows.map((r) => {
        const [y = now.getFullYear(), m = now.getMonth() + 1] = r.expenseDate.split('-').map(Number);
        const startIdx = y * 12 + (m - 1);
        const elapsed = Math.min(r.amortizeMonths, Math.max(0, nowIdx - startIdx + 1));
        const monthly = Math.floor(r2(r.amount) * 100 / r.amortizeMonths) / 100;
        const amortized = elapsed >= r.amortizeMonths ? r2(r.amount) : round2(monthly * elapsed);
        return {
          expense_id: r.id,
          category_name: r.categoryName,
          store_name: r.storeId ? (storeName.get(r.storeId) ?? '') : '全商户',
          expense_date: r.expenseDate,
          amount_cents: r2(r.amount),
          months: r.amortizeMonths,
          monthly_cents: monthly,
          elapsed_months: elapsed,
          amortized_cents: amortized,
          remaining_cents: round2(r2(r.amount) - amortized),
          note: r.note,
        };
      }),
    });
  }),
);

financeRouter.get(
  '/list-budgets',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const month = q(req, 'month');
    must(/^\d{4}-\d{2}$/.test(month), '月份格式应为 YYYY-MM');
    const cats = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.tenantId, tid))
      .orderBy(expenseCategories.id);
    const budgets = await db
      .select()
      .from(expenseBudgets)
      .where(and(eq(expenseBudgets.tenantId, tid), eq(expenseBudgets.month, month)));
    const budgetByCat = new Map(budgets.map((x) => [x.categoryName, r2(x.budget)]));
    const exps = await db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.tenantId, tid),
          eq(expenses.status, 'active'),
          like(expenses.expenseDate, `${month}%`),
        ),
      );
    const actualByCat = new Map<string, number>();
    for (const e of exps) {
      actualByCat.set(e.categoryName, round2((actualByCat.get(e.categoryName) ?? 0) + r2(e.amount)));
    }
    const names = new Set<string>([
      ...cats.map((c) => c.name),
      ...budgetByCat.keys(),
      ...actualByCat.keys(),
    ]);
    const catIdByName = new Map(cats.map((c) => [c.name, c.id]));
    const rows = [...names].map((name) => {
      const budget = budgetByCat.get(name) ?? 0;
      const actual = actualByCat.get(name) ?? 0;
      return {
        category_id: catIdByName.get(name) ?? null,
        category_name: name,
        budget_cents: budget,
        actual_cents: actual,
        over: budget > 0 && actual > budget,
      };
    });
    return res.json({
      rows,
      total_budget_cents: round2(rows.reduce((sum, r) => sum + r.budget_cents, 0)),
      total_actual_cents: round2(rows.reduce((sum, r) => sum + r.actual_cents, 0)),
    });
  }),
);

financeRouter.post(
  '/save-budget',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const categoryName = s(b.categoryName);
    must(categoryName, '请选择费用类别');
    must(categoryName.length <= 30, '类别名称不能超过 30 字');
    const month = s(b.month);
    must(/^\d{4}-\d{2}$/.test(month), '月份格式应为 YYYY-MM');
    const budget = round2(n(b.budgetYuan, 0));
    must(budget >= 0 && budget <= 100000000, '预算金额超出范围');
    const categoryId = idOrNull(b.categoryId);
    const existing = await db
      .select()
      .from(expenseBudgets)
      .where(
        and(
          eq(expenseBudgets.tenantId, tid),
          eq(expenseBudgets.month, month),
          eq(expenseBudgets.categoryName, categoryName),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(expenseBudgets)
        .set({ budget: budget.toFixed(2), categoryId })
        .where(eq(expenseBudgets.id, existing[0].id));
    } else {
      await db.insert(expenseBudgets).values({
        tenantId: tid,
        categoryId,
        categoryName,
        month,
        budget: budget.toFixed(2),
      });
    }
    return res.json({ ok: true });
  }),
);

/* ---------------- 发票管理 ---------------- */

financeRouter.get(
  '/list-invoice-profiles',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(invoiceProfiles)
      .where(eq(invoiceProfiles.tenantId, tid))
      .orderBy(invoiceProfiles.id);
    return res.json({
      profiles: rows.map((r) => ({
        id: r.id,
        name: r.name,
        tax_no: r.taxNo,
        bank_name: r.bankName,
        bank_account: r.bankAccount,
        address: r.address,
        phone: r.phone,
        is_default: r.isDefault,
      })),
    });
  }),
);

financeRouter.post(
  '/save-invoice-profile',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    must(name, '请填写户头名称');
    must(name.length <= 80, '户头名称不能超过 80 字');
    const values = {
      name,
      taxNo: s(b.taxNo),
      bankName: s(b.bankName),
      bankAccount: s(b.bankAccount),
      address: s(b.address),
      phone: s(b.phone),
      isDefault: b.isDefault === true,
    };
    const out = await db.transaction(async (tx) => {
      if (values.isDefault) {
        await tx.update(invoiceProfiles).set({ isDefault: false }).where(eq(invoiceProfiles.tenantId, tid));
      }
      const id = idOrNull(b.id);
      if (id) {
        const [r] = await tx
          .update(invoiceProfiles)
          .set(values)
          .where(and(eq(invoiceProfiles.id, id), eq(invoiceProfiles.tenantId, tid)))
          .returning();
        if (!r) fail('开票户头不存在');
        return { profile_id: r.id };
      }
      const [r] = await tx.insert(invoiceProfiles).values({ tenantId: tid, ...values }).returning();
      if (!r) fail('新增开票户头失败，请重试');
      return { profile_id: r.id };
    });
    return res.json(out);
  }),
);

financeRouter.get(
  '/list-invoices',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const direction = q(req, 'direction');
    must(direction === 'out' || direction === 'in', '发票方向不正确');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const rows = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.tenantId, tid), eq(invoices.direction, direction)))
      .orderBy(desc(invoices.id))
      .limit(limit);
    return res.json({
      invoices: rows.map((r) => ({
        id: r.id,
        invoice_no: r.invoiceNo,
        title: r.title,
        tax_no: r.taxNo,
        amount_cents: r2(r.amount),
        tax_cents: r2(r.tax),
        order_id: r.orderId,
        purchase_id: r.purchaseId,
        partner_name: r.partnerName,
        status: r.status,
        issue_date: r.issueDate,
        note: r.note,
        red_of_id: r.redOfId,
        red_invoice_id: r.redInvoiceId,
        created_at: iso(r.createdAt),
      })),
      total_amount_cents: round2(
        rows.filter((r) => r.status !== '已作废').reduce((sum, r) => sum + r2(r.amount), 0),
      ),
    });
  }),
);

financeRouter.post(
  '/create-invoice',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const direction = s(b.direction);
    must(direction === 'out' || direction === 'in', '发票方向不正确');
    const title = s(b.title);
    must(title, '请填写发票抬头');
    must(title.length <= 80, '发票抬头不能超过 80 字');
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '发票金额要大于 0');
    must(amount <= 100000000, '发票金额超出范围');
    const tax = round2(n(b.taxYuan, 0));
    const orderId = idOrNull(b.orderId);
    const purchaseId = idOrNull(b.purchaseId);
    if (orderId) {
      const o = await db
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.tenantId, tid)))
        .limit(1);
      if (!o[0]) fail('关联的销售订单不存在', 403);
    }
    if (purchaseId) {
      const p = await db
        .select()
        .from(purchases)
        .where(and(eq(purchases.id, purchaseId), eq(purchases.tenantId, tid)))
        .limit(1);
      if (!p[0]) fail('关联的采购单不存在', 403);
    }
    const [r] = await db
      .insert(invoices)
      .values({
        tenantId: tid,
        direction,
        invoiceNo: s(b.invoiceNo),
        title,
        taxNo: s(b.taxNo),
        amount: amount.toFixed(2),
        tax: tax.toFixed(2),
        orderId,
        purchaseId,
        partnerName: s(b.partnerName),
        status: direction === 'out' ? '已开票' : '未核销',
        issueDate: s(b.issueDate) || todayStr(),
        note: s(b.note),
      })
      .returning();
    if (!r) fail('登记发票失败，请重试');
    return res.json({ invoice_id: r.id });
  }),
);

financeRouter.post(
  '/set-invoice-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const invoiceId = s(b.invoiceId);
    must(invoiceId, '请选择发票');
    const status = s(b.status);
    must(['已开票', '已作废', '未核销', '已核销'].includes(status), '发票状态不正确（红冲请用红冲操作）');
    const rows = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tid)))
      .limit(1);
    if (!rows[0]) fail('发票不存在');
    if (rows[0].status === '已红冲') fail('已红冲的发票不能再变更状态');
    const [r] = await db
      .update(invoices)
      .set({ status })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tid)))
      .returning();
    if (!r) fail('发票不存在');
    return res.json({ ok: true });
  }),
);

/* 开票红冲（第五批）：生成一张负数关联票，原票置「已红冲」，两张票互相关联可查。
 * 红冲票本身不能再被红冲；已作废的票不能红冲。 */
financeRouter.post(
  '/red-invoice',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const invoiceId = s(b.invoiceId);
    must(invoiceId, '请选择要红冲的发票');
    const out = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tid)))
        .limit(1);
      const orig = rows[0];
      if (!orig) fail('发票不存在', 403);
      if (orig.redOfId) fail('红冲票不能再次红冲');
      if (orig.status === '已红冲') fail('这张发票已经红冲过了');
      if (orig.status === '已作废') fail('已作废的发票不能红冲');
      const [neg] = await tx
        .insert(invoices)
        .values({
          tenantId: tid,
          direction: orig.direction,
          invoiceNo: orig.invoiceNo,
          title: orig.title,
          taxNo: orig.taxNo,
          amount: (-r2(orig.amount)).toFixed(2),
          tax: (-r2(orig.tax)).toFixed(2),
          orderId: orig.orderId,
          purchaseId: orig.purchaseId,
          partnerName: orig.partnerName,
          status: '已红冲',
          issueDate: todayStr(),
          note: `红冲原票${orig.invoiceNo ? ` ${orig.invoiceNo}` : ''}${orig.note ? ` · ${orig.note}` : ''}`,
          redOfId: orig.id,
        })
        .returning();
      if (!neg) fail('红冲失败，请重试');
      await tx.update(invoices).set({ status: '已红冲', redInvoiceId: neg.id }).where(eq(invoices.id, orig.id));
      return { invoice_id: neg.id, original_id: orig.id };
    });
    return res.json(out);
  }),
);

/* ---------------- 会计科目 / 凭证 ---------------- */

financeRouter.get(
  '/list-fin-subjects',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    await db.transaction(async (tx) => {
      await ensureDefaultSubjects(tx, tid);
    });
    const rows = await db
      .select()
      .from(finSubjects)
      .where(eq(finSubjects.tenantId, tid))
      .orderBy(finSubjects.code);
    return res.json({
      subjects: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        parent_code: r.parentCode,
        kind: r.kind,
      })),
    });
  }),
);

financeRouter.post(
  '/save-fin-subject',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const code = s(b.code);
    must(code, '请填写科目编码');
    must(code.length <= 20, '科目编码不能超过 20 字');
    const name = s(b.name);
    must(name, '请填写科目名称');
    must(name.length <= 40, '科目名称不能超过 40 字');
    const kind = s(b.kind);
    must(['资产', '负债', '收入', '成本', '费用'].includes(kind), '科目类型不正确');
    const id = idOrNull(b.id);
    if (id) {
      const [r] = await db
        .update(finSubjects)
        .set({ name, kind })
        .where(and(eq(finSubjects.id, id), eq(finSubjects.tenantId, tid)))
        .returning();
      if (!r) fail('科目不存在');
      return res.json({ subject_id: r.id });
    }
    const dup = await db
      .select()
      .from(finSubjects)
      .where(and(eq(finSubjects.tenantId, tid), eq(finSubjects.code, code)))
      .limit(1);
    if (dup[0]) fail(`科目编码 ${code} 已存在`);
    const [r] = await db
      .insert(finSubjects)
      .values({ tenantId: tid, code, name, parentCode: s(b.parentCode), kind })
      .returning();
    if (!r) fail('新增科目失败，请重试');
    return res.json({ subject_id: r.id });
  }),
);

financeRouter.get(
  '/list-vouchers',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const limit = Math.min(Math.max(qn(req, 'limit', 100), 1), 500);
    const rows = await db
      .select()
      .from(vouchers)
      .where(eq(vouchers.tenantId, tid))
      .orderBy(desc(vouchers.id))
      .limit(limit);
    return res.json({
      vouchers: rows.map((r) => ({
        id: r.id,
        voucher_no: r.voucherNo,
        flow_id: r.flowId,
        subject_code: r.subjectCode,
        subject_name: r.subjectName,
        counter_code: r.counterCode,
        counter_name: r.counterName,
        summary: r.summary,
        debit_cents: r2(r.debit),
        credit_cents: r2(r.credit),
        created_at: iso(r.createdAt),
      })),
    });
  }),
);

/* ---------------- 财务报表 ---------------- */

financeRouter.get(
  '/get-fin-report',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = idOrNull(req.query.storeId);
    const fromMs = qn(req, 'fromMs', 0);
    const toMs = qn(req, 'toMs', 0);
    const from = fromMs > 0 ? new Date(fromMs) : undefined;
    const to = toMs > 0 ? new Date(toMs) : undefined;
    // --- 资产负债表（时点，商户级） ---
    const accounts = await db
      .select()
      .from(finAccounts)
      .where(and(eq(finAccounts.tenantId, tid), eq(finAccounts.active, true)));
    const balances = await accountBalances(db, tid);
    const cash = round2(accounts.reduce((sum, a) => sum + r2(a.opening) + (balances.get(a.id) ?? 0), 0));
    const stockRows = await db.select().from(stock).where(eq(stock.tenantId, tid));
    const prods = await db.select().from(products).where(eq(products.tenantId, tid));
    const costById = new Map(prods.map((p) => [p.id, r2(p.costPrice)]));
    const inventory = round2(stockRows.reduce((sum, r) => sum + r.qty * (costById.get(r.productId) ?? 0), 0));
    const openBills = await db
      .select()
      .from(finBills)
      .where(and(eq(finBills.tenantId, tid), eq(finBills.status, 'open')));
    const receivable = round2(
      openBills
        .filter((x) => x.kind === 'receivable')
        .reduce((sum, x) => sum + r2(x.amount) - r2(x.settledAmount), 0),
    );
    const payable = round2(
      openBills
        .filter((x) => x.kind === 'payable')
        .reduce((sum, x) => sum + r2(x.amount) - r2(x.settledAmount), 0),
    );
    const memberRows = await db
      .select({ total: sql<string>`coalesce(sum(${members.balance}),0)` })
      .from(members)
      .where(eq(members.tenantId, tid));
    const memberBalance = r2(memberRows[0]?.total);
    const depRows = await db
      .select({ total: sql<string>`coalesce(sum(${finDeposits.amount}),0)` })
      .from(finDeposits)
      .where(and(eq(finDeposits.tenantId, tid), eq(finDeposits.status, 'held')));
    const depositHeld = r2(depRows[0]?.total);
    const totalAssets = round2(cash + inventory + receivable);
    const totalLiab = round2(payable + memberBalance + depositHeld);
    // --- 现金流量表（期间） ---
    const flowConds: any[] = [eq(finFlows.tenantId, tid)];
    if (from) flowConds.push(gte(finFlows.createdAt, from));
    if (to) flowConds.push(lte(finFlows.createdAt, to));
    if (storeId) flowConds.push(eq(finFlows.storeId, storeId));
    const periodFlows = await db.select().from(finFlows).where(and(...flowConds)).limit(20000);
    const catMap = new Map<string, { in_cents: number; out_cents: number }>();
    let net = 0;
    for (const f of periodFlows) {
      const c = catMap.get(f.category) ?? { in_cents: 0, out_cents: 0 };
      const amt = r2(f.amount);
      if (f.direction === 'in') {
        c.in_cents = round2(c.in_cents + amt);
        net = round2(net + amt);
      } else {
        c.out_cents = round2(c.out_cents + amt);
        net = round2(net - amt);
      }
      catMap.set(f.category, c);
    }
    // 期末资金 = 全部账户当前余额（商户级口径）；期初 = 期末 - 期间净流量（全商户流水口径）
    let allFlowsNet = net;
    if (storeId) {
      const allConds: any[] = [eq(finFlows.tenantId, tid)];
      if (from) allConds.push(gte(finFlows.createdAt, from));
      if (to) allConds.push(lte(finFlows.createdAt, to));
      const all = await db.select().from(finFlows).where(and(...allConds)).limit(20000);
      allFlowsNet = round2(all.reduce((sum, f) => sum + (f.direction === 'in' ? r2(f.amount) : -r2(f.amount)), 0));
    }
    // --- 业务利润表（期间） ---
    const orderConds: any[] = [eq(orders.tenantId, tid), eq(orders.status, 'paid')];
    if (from) orderConds.push(gte(orders.createdAt, from));
    if (to) orderConds.push(lte(orders.createdAt, to));
    if (storeId) orderConds.push(eq(orders.storeId, storeId));
    const periodOrders = await db.select().from(orders).where(and(...orderConds));
    // 利润表口径（第五批起与报表模块一致）：收入/成本按订单行成本快照结转，
    // 部分退货按订单归属期冲减收入与成本；无快照的历史行回退商品当前成本价。
    let revenue = round2(periodOrders.reduce((sum, o) => sum + r2(o.total), 0));
    let cost = 0;
    if (periodOrders.length > 0) {
      const items = await db
        .select()
        .from(orderItems)
        .where(inArray(orderItems.orderId, periodOrders.map((o) => o.id)));
      cost = round2(
        items.reduce((sum, i) => sum + (i.costTotal != null ? r2(i.costTotal) : i.qty * (costById.get(i.productId) ?? 0)), 0),
      );
      const rets = await db
        .select()
        .from(orderReturns)
        .where(inArray(orderReturns.orderId, periodOrders.map((o) => o.id)));
      if (rets.length) {
        revenue = round2(revenue - rets.reduce((sum, r) => sum + r2(r.refundTotal), 0));
        const rItems = await db
          .select()
          .from(orderReturnItems)
          .where(inArray(orderReturnItems.returnId, rets.map((r) => r.id)));
        cost = round2(cost - rItems.reduce((sum, i) => sum + r2(i.costTotal), 0));
      }
    }
    const fromD = from ?? new Date(0);
    const toD = to ?? new Date();
    const expConds: any[] = [
      eq(expenses.tenantId, tid),
      eq(expenses.status, 'active'),
      gte(expenses.expenseDate, dayStr(fromD)),
      lte(expenses.expenseDate, dayStr(toD)),
    ];
    if (storeId) expConds.push(eq(expenses.storeId, storeId));
    const periodExpenses = await db.select().from(expenses).where(and(...expConds));
    const expenseTotal = round2(periodExpenses.reduce((sum, e) => sum + r2(e.amount), 0));
    const otherCats = ['手动收款', '其他收入', '手动付款', '其他支出'];
    const otherFlows = periodFlows.filter((f) => otherCats.includes(f.category));
    const otherIn = round2(
      otherFlows.filter((f) => f.direction === 'in').reduce((sum, f) => sum + r2(f.amount), 0),
    );
    const otherOut = round2(
      otherFlows.filter((f) => f.direction === 'out').reduce((sum, f) => sum + r2(f.amount), 0),
    );
    const gross = round2(revenue - cost);
    return res.json({
      balance_sheet: {
        cash_cents: cash,
        inventory_cents: inventory,
        receivable_cents: receivable,
        total_assets_cents: totalAssets,
        payable_cents: payable,
        member_balance_cents: memberBalance,
        deposit_held_cents: depositHeld,
        total_liabilities_cents: totalLiab,
        equity_cents: round2(totalAssets - totalLiab),
      },
      cashflow: {
        begin_cents: round2(cash - allFlowsNet),
        end_cents: cash,
        net_cents: net,
        by_category: [...catMap.entries()]
          .map(([category, v]) => ({ category, ...v }))
          .sort((a, b) => b.in_cents + b.out_cents - (a.in_cents + a.out_cents)),
      },
      profit: {
        revenue_cents: revenue,
        cost_cents: cost,
        gross_cents: gross,
        expense_cents: expenseTotal,
        other_in_cents: otherIn,
        other_out_cents: otherOut,
        net_cents: round2(gross - expenseTotal + otherIn - otherOut),
        order_count: periodOrders.length,
      },
      other_items: otherFlows.slice(0, 100).map((f) => ({
        id: f.id,
        category: f.category,
        direction: f.direction,
        amount_cents: r2(f.amount),
        ref_label: f.refLabel,
        note: f.note,
        created_at: iso(f.createdAt),
      })),
    });
  }),
);

/* ---------------- 全平台财务汇总（仅超级管理员） ---------------- */

financeRouter.get(
  '/get-platform-fin-stats',
  requireSuper,
  wrap(async (req, res) => {
    const monthMs = qn(req, 'monthStartMs', 0) || monthStartMs();
    const monthStart = new Date(monthMs);
    const tenantRows = await db.select().from(tenants).orderBy(tenants.id);
    const out: {
      id: string;
      name: string;
      cash_cents: number;
      receivable_cents: number;
      payable_cents: number;
      month_in_cents: number;
      month_out_cents: number;
    }[] = [];
    for (const t of tenantRows) {
      const accounts = await db
        .select()
        .from(finAccounts)
        .where(and(eq(finAccounts.tenantId, t.id), eq(finAccounts.active, true)));
      const balances = await accountBalances(db, t.id);
      const cash = round2(accounts.reduce((sum, a) => sum + r2(a.opening) + (balances.get(a.id) ?? 0), 0));
      const bills = await db
        .select()
        .from(finBills)
        .where(and(eq(finBills.tenantId, t.id), eq(finBills.status, 'open')));
      const rec = round2(
        bills
          .filter((x) => x.kind === 'receivable')
          .reduce((sum, x) => sum + r2(x.amount) - r2(x.settledAmount), 0),
      );
      const pay = round2(
        bills
          .filter((x) => x.kind === 'payable')
          .reduce((sum, x) => sum + r2(x.amount) - r2(x.settledAmount), 0),
      );
      const flows = await db
        .select()
        .from(finFlows)
        .where(and(eq(finFlows.tenantId, t.id), gte(finFlows.createdAt, monthStart)));
      const mIn = round2(flows.filter((f) => f.direction === 'in').reduce((sum, f) => sum + r2(f.amount), 0));
      const mOut = round2(flows.filter((f) => f.direction === 'out').reduce((sum, f) => sum + r2(f.amount), 0));
      out.push({
        id: t.id,
        name: t.name,
        cash_cents: cash,
        receivable_cents: rec,
        payable_cents: pay,
        month_in_cents: mIn,
        month_out_cents: mOut,
      });
    }
    return res.json({
      total_cash_cents: round2(out.reduce((sum, t) => sum + t.cash_cents, 0)),
      total_receivable_cents: round2(out.reduce((sum, t) => sum + t.receivable_cents, 0)),
      total_payable_cents: round2(out.reduce((sum, t) => sum + t.payable_cents, 0)),
      month_in_cents: round2(out.reduce((sum, t) => sum + t.month_in_cents, 0)),
      month_out_cents: round2(out.reduce((sum, t) => sum + t.month_out_cents, 0)),
      tenants: out,
    });
  }),
);

/* ---------------- 手工财务单据（审核流） ---------------- */

const DOC_PREFIX: Record<string, string> = {
  receipt: 'SKD',
  payment: 'FKD',
  transfer: 'ZZD',
  adjust: 'TZD',
  expense: 'FYD',
  hedge: 'WLJS',
};
const DOC_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  pending: '待审核',
  approved: '已审核',
  posted: '已记账',
  red: '已红冲',
};

function finDocRow(r: typeof finDocs.$inferSelect) {
  let amortized = r2(r.amortized);
  if (
    r.docType === 'expense' &&
    r.status === 'posted' &&
    r.amortizeType === '按月摊销' &&
    r.amortizeMonths > 1 &&
    r.postedAt &&
    !r.stopAmortize
  ) {
    const months = Math.max(0, Math.floor((Date.now() - r.postedAt.getTime()) / (30 * 24 * 3600 * 1000)));
    amortized = Math.min(r2(r.amount), round2((r2(r.amount) / r.amortizeMonths) * Math.min(months, r.amortizeMonths)));
  }
  return {
    id: r.id,
    doc_type: r.docType,
    doc_no: r.docNo,
    title: r.title,
    status: r.status,
    ticket_status: r.ticketStatus || '未收票',
    status_label: DOC_STATUS_LABEL[r.status] ?? r.status,
    printed: r.printed,
    store_id: r.storeId,
    amount_cents: r2(r.amount),
    fee_cents: r2(r.fee),
    account_id: r.accountId,
    partner_type: r.partnerType,
    partner_id: r.partnerId,
    partner_name: r.partnerName,
    profit_loss_type: r.profitLossType,
    cash_flow_item: r.cashFlowItem,
    subject_code: r.subjectCode,
    subject_name: r.subjectName,
    biz_type: r.bizType,
    biz_no: r.bizNo,
    submit_dept: r.submitDept,
    belong_dept: r.belongDept,
    note: r.note,
    payee_name: r.payeeName,
    payee_bank_card: r.payeeBankCard,
    payee_bank: r.payeeBank,
    pay_note: r.payNote,
    from_account_id: r.fromAccountId,
    to_account_id: r.toAccountId,
    pay_amount_cents: r2(r.payAmount),
    recv_amount_cents: r2(r.recvAmount),
    category: r.category,
    adjust_type: r.adjustType,
    debit_subject: r.debitSubject,
    credit_subject: r.creditSubject,
    before_balance_cents: r2(r.beforeBalance),
    after_balance_cents: r2(r.afterBalance),
    expense_category: r.expenseCategory,
    amortize_type: r.amortizeType,
    amortize_months: r.amortizeMonths,
    amortized_cents: amortized,
    unamortized_cents: Math.max(0, round2(r2(r.amount) - amortized)),
    stop_amortize: r.stopAmortize,
    payee_method: r.payeeMethod,
    payee_bank_branch: r.payeeBankBranch,
    payee_account_no: r.payeeAccountNo,
    payee_account_name: r.payeeAccountName,
    payment_doc_no: r.paymentDocNo,
    hedge_type: r.hedgeType,
    partner_a_type: r.partnerAType,
    partner_a_id: r.partnerAId,
    partner_a_name: r.partnerAName,
    amount_a_cents: r2(r.amountA),
    partner_b_type: r.partnerBType,
    partner_b_id: r.partnerBId,
    partner_b_name: r.partnerBName,
    amount_b_cents: r2(r.amountB),
    submitter_name: r.submitterName,
    submitted_at: iso(r.submittedAt),
    auditor_name: r.auditorName,
    audited_at: iso(r.auditedAt),
    reject_reason: r.rejectReason,
    poster_name: r.posterName,
    posted_at: iso(r.postedAt),
    redder_name: r.redderName,
    red_at: iso(r.redAt),
    current_approver: r.currentApprover,
    created_at: iso(r.createdAt),
  };
}

async function requireFinDoc(
  executor: any,
  tenantId: string,
  id: string,
): Promise<typeof finDocs.$inferSelect> {
  const [r] = await executor
    .select()
    .from(finDocs)
    .where(and(eq(finDocs.id, id), eq(finDocs.tenantId, tenantId)))
    .limit(1);
  if (!r) fail('单据不存在', 403);
  return r;
}

/** 某往来单位某方向（应收/应付）的未结余额（元）。 */
async function partnerOpenBalance(
  executor: any,
  tenantId: string,
  partnerId: string,
  kind: 'receivable' | 'payable',
): Promise<number> {
  const bills = await executor
    .select()
    .from(finBills)
    .where(
      and(
        eq(finBills.tenantId, tenantId),
        eq(finBills.partnerId, partnerId),
        eq(finBills.kind, kind),
        eq(finBills.status, 'open'),
      ),
    );
  return round2(bills.reduce((sum: number, b: typeof finBills.$inferSelect) => sum + r2(b.amount) - r2(b.settledAmount), 0));
}

/** 按先开先冲把某往来单位某方向的未结账款冲减 amount，返回冲减明细（供红冲回滚）。余额不足抛错。 */
async function applyBillOffset(
  tx: any,
  tenantId: string,
  partnerId: string,
  kind: 'receivable' | 'payable',
  amount: number,
  note: string,
): Promise<{ bill_id: string; delta_cents: number }[]> {
  const bills = await tx
    .select()
    .from(finBills)
    .where(
      and(
        eq(finBills.tenantId, tenantId),
        eq(finBills.partnerId, partnerId),
        eq(finBills.kind, kind),
        eq(finBills.status, 'open'),
      ),
    )
    .orderBy(finBills.id);
  const totalOpen = round2(
    bills.reduce((sum: number, b: typeof finBills.$inferSelect) => sum + r2(b.amount) - r2(b.settledAmount), 0),
  );
  if (totalOpen + 1e-9 < amount) {
    fail(
      `往来余额不足：未结${kind === 'receivable' ? '应收' : '应付'}只有 ¥${totalOpen.toFixed(2)}，无法冲减 ¥${amount.toFixed(2)}`,
    );
  }
  const applied: { bill_id: string; delta_cents: number }[] = [];
  let rest = amount;
  for (const b of bills) {
    if (rest <= 0) break;
    const open = round2(r2(b.amount) - r2(b.settledAmount));
    if (open <= 0) continue;
    const take = round2(Math.min(open, rest));
    const newSettled = round2(r2(b.settledAmount) + take);
    await tx
      .update(finBills)
      .set({ settledAmount: newSettled.toFixed(2), status: newSettled >= r2(b.amount) ? 'settled' : 'open' })
      .where(eq(finBills.id, b.id));
    await tx.insert(finWriteoffs).values({ tenantId, billId: b.id, accountId: null, amount: take.toFixed(2), note });
    applied.push({ bill_id: b.id, delta_cents: take });
    rest = round2(rest - take);
  }
  return applied;
}

/** 红冲回滚 applyBillOffset 的冲减明细（只回滚 settled 金额，不删核销记录，与 artifact 一致）。 */
async function revertBillOffset(
  tx: any,
  tenantId: string,
  applied: { bill_id: string; delta_cents: number }[],
): Promise<void> {
  for (const a of applied) {
    const [b] = await tx
      .select()
      .from(finBills)
      .where(and(eq(finBills.id, a.bill_id), eq(finBills.tenantId, tenantId)))
      .limit(1);
    if (!b) continue;
    const newSettled = Math.max(0, round2(r2(b.settledAmount) - num(a.delta_cents)));
    await tx
      .update(finBills)
      .set({ settledAmount: newSettled.toFixed(2), status: b.status === 'voided' ? 'voided' : 'open' })
      .where(eq(finBills.id, b.id));
  }
}

/** 记账：按单据类型生成资金流水/凭证与往来冲减，返回 {flowIds, posting}。仅供 postFinDoc 调用。 */
async function postFinDocEffects(
  tx: any,
  doc: typeof finDocs.$inferSelect,
): Promise<{ flowIds: string[]; posting: string }> {
  const flowIds: string[] = [];
  const push = async (v: FlowInput) => {
    const { flowId } = await postFlow(tx, v);
    flowIds.push(flowId);
  };
  const base = {
    tenantId: doc.tenantId,
    storeId: doc.storeId,
    sourceType: 'findoc',
    sourceId: doc.id,
    refLabel: doc.docNo,
  };
  const amt = r2(doc.amount);
  const fee = r2(doc.fee);
  if (doc.docType === 'receipt') {
    await push({ ...base, accountId: doc.accountId ?? undefined, direction: 'in', amount: amt, category: '手动收款', remark: doc.title || doc.note });
    if (fee > 0) await push({ ...base, accountId: doc.accountId ?? undefined, direction: 'out', amount: fee, category: '结算手续费', remark: `${doc.docNo} 手续费` });
    return { flowIds, posting: '' };
  }
  if (doc.docType === 'payment') {
    await push({ ...base, accountId: doc.accountId ?? undefined, direction: 'out', amount: amt, category: '手动付款', remark: doc.title || doc.payNote || doc.note });
    if (fee > 0) await push({ ...base, accountId: doc.accountId ?? undefined, direction: 'out', amount: fee, category: '结算手续费', remark: `${doc.docNo} 手续费` });
    return { flowIds, posting: '' };
  }
  if (doc.docType === 'transfer') {
    await push({ ...base, accountId: doc.fromAccountId ?? undefined, direction: 'out', amount: r2(doc.payAmount), category: '内部转账', remark: doc.title || doc.note });
    await push({ ...base, accountId: doc.toAccountId ?? undefined, direction: 'in', amount: r2(doc.recvAmount), category: '内部转账', remark: doc.title || doc.note });
    if (fee > 0) await push({ ...base, accountId: doc.fromAccountId ?? undefined, direction: 'out', amount: fee, category: '结算手续费', remark: `${doc.docNo} 转账手续费` });
    return { flowIds, posting: '' };
  }
  if (doc.docType === 'expense') {
    if (doc.accountId) {
      await push({ ...base, accountId: doc.accountId, direction: 'out', amount: amt, category: '费用支出', remark: doc.title || doc.expenseCategory });
    }
    return { flowIds, posting: '' };
  }
  if (doc.docType === 'adjust') {
    if (!doc.partnerId) fail('往来调整单缺少往来单位，无法记账');
    const isRec = doc.adjustType.includes('应收');
    const isAdd = doc.adjustType.startsWith('调增');
    const kind: 'receivable' | 'payable' = isRec ? 'receivable' : 'payable';
    let posting = '';
    if (isAdd) {
      const [bill] = await tx
        .insert(finBills)
        .values({
          tenantId: doc.tenantId,
          storeId: doc.storeId,
          partnerId: doc.partnerId,
          partnerName: doc.partnerName,
          kind,
          amount: amt.toFixed(2),
          settledAmount: '0',
          dueDate: '',
          source: 'adjust',
          sourceId: doc.id,
          note: `${doc.docNo} ${doc.adjustType}`,
          status: 'open',
        })
        .returning();
      posting = JSON.stringify({ created_bill_id: bill?.id ?? null, applied: [] });
    } else {
      const applied = await applyBillOffset(tx, doc.tenantId, doc.partnerId, kind, amt, `${doc.docNo} 往来调整冲减`);
      posting = JSON.stringify({ created_bill_id: null, applied });
    }
    // 往来调整是纯记账流水，不指定资金账户（accountId: null）
    await push({ ...base, accountId: null, direction: isAdd === isRec ? 'in' : 'out', amount: amt, category: '往来调整', remark: `${doc.adjustType} · ${doc.partnerName}` });
    return { flowIds, posting };
  }
  // hedge 往来结算
  if (!doc.partnerAId || !doc.partnerBId) fail('往来结算单缺少往来单位，无法记账');
  const kindFor = (side: 'a' | 'b'): 'receivable' | 'payable' => {
    if (doc.hedgeType === '应收冲应付') return side === 'a' ? 'receivable' : 'payable';
    if (doc.hedgeType === '应收冲应收') return 'receivable';
    return 'payable';
  };
  const appliedA = await applyBillOffset(tx, doc.tenantId, doc.partnerAId, kindFor('a'), r2(doc.amountA), `${doc.docNo} 往来结算冲减`);
  const appliedB = await applyBillOffset(tx, doc.tenantId, doc.partnerBId, kindFor('b'), r2(doc.amountB), `${doc.docNo} 往来结算冲减`);
  await push({ ...base, accountId: null, direction: 'in', amount: r2(doc.amountA), category: '往来结算', remark: `${doc.hedgeType}：${doc.partnerAName} 冲 ${doc.partnerBName}` });
  return { flowIds, posting: JSON.stringify({ created_bill_id: null, applied: [...appliedA, ...appliedB] }) };
}

financeRouter.get(
  '/list-fin-docs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const docType = q(req, 'docType');
    const status = q(req, 'status');
    const hedgeType = q(req, 'hedgeType');
    const ticketStatus = q(req, 'ticketStatus');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const conds: any[] = [eq(finDocs.tenantId, tid)];
    if (['receipt', 'payment', 'transfer', 'adjust', 'expense', 'hedge'].includes(docType)) {
      conds.push(eq(finDocs.docType, docType));
    }
    if (['draft', 'pending', 'approved', 'posted', 'red'].includes(status)) {
      conds.push(eq(finDocs.status, status));
    }
    if (['未收票', '已收票', '不适用'].includes(ticketStatus)) {
      conds.push(eq(finDocs.ticketStatus, ticketStatus));
    }
    if (hedgeType) conds.push(eq(finDocs.hedgeType, hedgeType));
    const rows = await db.select().from(finDocs).where(and(...conds)).orderBy(desc(finDocs.id)).limit(limit);
    const storeName = await storeNameMap(tid);
    return res.json({
      docs: rows.map((r) => {
        const out = finDocRow(r);
        if (!out.submit_dept && r.storeId) out.submit_dept = storeName.get(r.storeId) ?? '';
        if (!out.belong_dept && r.storeId) out.belong_dept = storeName.get(r.storeId) ?? '';
        return out;
      }),
    });
  }),
);

financeRouter.post(
  '/create-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docType = s(b.docType);
    must(['receipt', 'payment', 'transfer', 'adjust', 'expense', 'hedge'].includes(docType), '单据类型不正确');
    const storeId = idOrNull(b.storeId);
    const accountId = idOrNull(b.accountId);
    const partnerId = idOrNull(b.partnerId);
    const fromAccountId = idOrNull(b.fromAccountId);
    const toAccountId = idOrNull(b.toAccountId);
    const partnerAId = idOrNull(b.partnerAId);
    const partnerBId = idOrNull(b.partnerBId);
    const cents = (y: unknown) => round2(n(y, 0));
    let amount = cents(b.amountYuan);
    if (docType === 'transfer') {
      must(fromAccountId && toAccountId, '内部转账单要选转出和转入账户');
      must(fromAccountId !== toAccountId, '转出和转入账户不能是同一个');
      must(cents(b.payAmountYuan) > 0, '请填写付款金额');
      amount = cents(b.payAmountYuan);
    } else if (docType === 'adjust') {
      must(partnerId, '往来调整单要选往来单位');
      must(['调增应收', '调减应收', '调增应付', '调减应付'].includes(s(b.adjustType)), '请选择调整类型');
      must(amount > 0, '请填写调整金额');
    } else if (docType === 'hedge') {
      must(['应收冲应付', '应收冲应收', '应付冲应付'].includes(s(b.hedgeType)), '请选择往来结算类别');
      must(partnerAId && partnerBId, '往来结算单要选两边的往来单位');
      must(cents(b.amountAYuan) > 0 && cents(b.amountBYuan) > 0, '请填写两边的调减金额');
      amount = cents(b.amountAYuan);
    } else {
      must(amount > 0, '请填写金额');
    }
    const out = await db.transaction(async (tx) => {
      await requireStore(tid, storeId);
      await requireAccount(tx, tid, accountId);
      await requireAccount(tx, tid, fromAccountId);
      await requireAccount(tx, tid, toAccountId);
      const partnerNameOf = async (id: string | null): Promise<string> => {
        if (!id) return '';
        const p = await requirePartner(tx, tid, id);
        return p?.name ?? '';
      };
      let beforeBalance = 0;
      let afterBalance = 0;
      if (docType === 'adjust' && partnerId) {
        const kind: 'receivable' | 'payable' = s(b.adjustType).includes('应收') ? 'receivable' : 'payable';
        beforeBalance = await partnerOpenBalance(tx, tid, partnerId, kind);
        afterBalance = s(b.adjustType).startsWith('调增') ? round2(beforeBalance + amount) : round2(beforeBalance - amount);
      }
      const [row] = await tx
        .insert(finDocs)
        .values({
          tenantId: tid,
          storeId,
          docType,
          title: s(b.title),
          status: 'draft',
          amount: amount.toFixed(2),
          fee: cents(b.feeYuan).toFixed(2),
          accountId,
          partnerType: s(b.partnerType),
          partnerId,
          partnerName: await partnerNameOf(partnerId),
          profitLossType: s(b.profitLossType),
          ticketStatus: ['未收票', '已收票', '不适用'].includes(s(b.ticketStatus)) ? s(b.ticketStatus) : '未收票',
          cashFlowItem: s(b.cashFlowItem),
          subjectName: s(b.subjectText),
          bizType: s(b.bizType),
          bizNo: s(b.bizNo),
          note: s(b.note),
          payeeName: s(b.payeeName),
          payeeBankCard: s(b.payeeBankCard),
          payeeBank: s(b.payeeBank),
          payNote: s(b.payNote),
          fromAccountId,
          toAccountId,
          payAmount: cents(b.payAmountYuan).toFixed(2),
          recvAmount: cents(b.recvAmountYuan).toFixed(2),
          category: s(b.category),
          adjustType: s(b.adjustType),
          debitSubject: s(b.debitSubject),
          creditSubject: s(b.creditSubject),
          beforeBalance: beforeBalance.toFixed(2),
          afterBalance: afterBalance.toFixed(2),
          expenseCategory: s(b.expenseCategory),
          amortizeType: s(b.amortizeType),
          amortizeMonths: Math.max(1, Math.min(120, Math.floor(n(b.amortizeMonths, 1)))),
          payeeMethod: s(b.payeeMethod),
          payeeBankBranch: s(b.payeeBankBranch),
          payeeAccountNo: s(b.payeeAccountNo),
          payeeAccountName: s(b.payeeAccountName),
          hedgeType: s(b.hedgeType),
          partnerAType: s(b.partnerAType),
          partnerAId,
          partnerAName: await partnerNameOf(partnerAId),
          amountA: cents(b.amountAYuan).toFixed(2),
          partnerBType: s(b.partnerBType),
          partnerBId,
          partnerBName: await partnerNameOf(partnerBId),
          amountB: cents(b.amountBYuan).toFixed(2),
          submitterName: actor(req),
        })
        .returning();
      if (!row) fail('新建单据失败，请重试');
      const docNo = `${DOC_PREFIX[docType] ?? 'DJ'}-${row.id}`;
      const [withNo] = await tx.update(finDocs).set({ docNo }).where(eq(finDocs.id, row.id)).returning();
      return { doc: finDocRow(withNo ?? row) };
    });
    return res.json(out);
  }),
);

/* 手工单据编辑/删除（第十一批）：仅草稿可改金额/备注/收票状态、可删除；已提交后请走驳回退回草稿。 */
financeRouter.post(
  '/update-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const doc = await requireFinDoc(db, tid, docId);
    if (doc.status !== 'draft') fail('只有草稿状态的手工单据可以编辑；已提交/已记账的请先驳回退回草稿，或走红冲');
    const set: any = {};
    if (b.amountYuan != null) {
      const amount = round2(n(b.amountYuan, 0));
      must(amount > 0, '金额必须大于 0');
      set.amount = amount.toFixed(2);
    }
    if (b.note != null) set.note = s(b.note);
    if (b.title != null) set.title = s(b.title);
    if (b.ticketStatus != null) {
      must(['未收票', '已收票', '不适用'].includes(s(b.ticketStatus)), '收票状态不正确（未收票/已收票/不适用）');
      set.ticketStatus = s(b.ticketStatus);
    }
    if (!Object.keys(set).length) fail('没有要修改的字段');
    await db.update(finDocs).set(set).where(eq(finDocs.id, doc.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'edit',
      targetType: 'fin_doc',
      targetId: doc.id,
      summary: `编辑草稿手工单据 ${doc.docNo}：${Object.keys(set).join('、')}`,
    });
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/delete-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const doc = await requireFinDoc(db, tid, docId);
    if (doc.status !== 'draft') fail('只有草稿状态的手工单据可以删除；已记账的请走红冲');
    await db.transaction(async (tx) => {
      await tx.delete(finDocs).where(eq(finDocs.id, doc.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: (req as any).user?.accountId ?? null,
        action: 'delete',
        targetType: 'fin_doc',
        targetId: doc.id,
        summary: `删除草稿手工单据 ${doc.docNo}（金额 ${n(doc.amount)} 元）`,
      });
    });
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/submit-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const out = await db.transaction(async (tx) => {
      const doc = await requireFinDoc(tx, tid, docId);
      if (doc.status !== 'draft') fail('只有草稿单据可以提交审核');
      const [r] = await tx
        .update(finDocs)
        .set({ status: 'pending', submitterName: actor(req), submittedAt: new Date(), currentApprover: '财务审核' })
        .where(eq(finDocs.id, doc.id))
        .returning();
      return { doc: finDocRow(r ?? doc) };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/audit-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const approve = b.approve === true;
    const reason = s(b.reason);
    const out = await db.transaction(async (tx) => {
      const doc = await requireFinDoc(tx, tid, docId);
      if (doc.status !== 'pending') fail('只有待审核单据可以审核');
      if (!approve && !reason) fail('驳回必须填写原因');
      const [r] = await tx
        .update(finDocs)
        .set(
          approve
            ? { status: 'approved', auditorName: actor(req), auditedAt: new Date(), currentApprover: '', rejectReason: '' }
            : { status: 'draft', auditorName: actor(req), auditedAt: new Date(), currentApprover: '', rejectReason: reason },
        )
        .where(eq(finDocs.id, doc.id))
        .returning();
      return { doc: finDocRow(r ?? doc) };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/batch-audit-fin-docs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docIds: unknown[] = Array.isArray(b.docIds) ? b.docIds : [];
    must(docIds.length >= 1 && docIds.length <= 100, '请选择 1-100 张单据');
    const approve = b.approve === true;
    const reason = s(b.reason);
    if (!approve && !reason) fail('驳回必须填写原因');
    let done = 0;
    for (const rawId of docIds) {
      const id = s(rawId);
      if (!id) continue;
      const [doc] = await db
        .select()
        .from(finDocs)
        .where(and(eq(finDocs.id, id), eq(finDocs.tenantId, tid)))
        .limit(1);
      if (!doc || doc.status !== 'pending') continue;
      await db
        .update(finDocs)
        .set(
          approve
            ? { status: 'approved', auditorName: actor(req), auditedAt: new Date(), currentApprover: '', rejectReason: '' }
            : { status: 'draft', auditorName: actor(req), auditedAt: new Date(), currentApprover: '', rejectReason: reason },
        )
        .where(eq(finDocs.id, id));
      done++;
    }
    return res.json({ done_count: done, skipped_count: docIds.length - done });
  }),
);

financeRouter.post(
  '/post-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const out = await db.transaction(async (tx) => {
      const doc = await requireFinDoc(tx, tid, docId);
      if (doc.status !== 'approved') fail('只有已审核单据可以记账');
      const { flowIds, posting } = await postFinDocEffects(tx, doc);
      const [r] = await tx
        .update(finDocs)
        .set({
          status: 'posted',
          posterName: actor(req),
          postedAt: new Date(),
          flowIds: JSON.stringify(flowIds),
          postingJson: posting,
        })
        .where(eq(finDocs.id, doc.id))
        .returning();
      return { doc: finDocRow(r ?? doc) };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/batch-post-fin-docs',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docIds: unknown[] = Array.isArray(b.docIds) ? b.docIds : [];
    must(docIds.length >= 1 && docIds.length <= 100, '请选择 1-100 张单据');
    let done = 0;
    const failed: { doc_no: string; message: string }[] = [];
    for (const rawId of docIds) {
      const id = s(rawId);
      if (!id) continue;
      const [doc] = await db
        .select()
        .from(finDocs)
        .where(and(eq(finDocs.id, id), eq(finDocs.tenantId, tid)))
        .limit(1);
      if (!doc || doc.status !== 'approved') continue;
      try {
        await db.transaction(async (tx) => {
          const { flowIds, posting } = await postFinDocEffects(tx, doc);
          await tx
            .update(finDocs)
            .set({
              status: 'posted',
              posterName: actor(req),
              postedAt: new Date(),
              flowIds: JSON.stringify(flowIds),
              postingJson: posting,
            })
            .where(eq(finDocs.id, id));
        });
        done++;
      } catch (e) {
        failed.push({ doc_no: doc.docNo, message: e instanceof Error ? e.message : '记账失败' });
      }
    }
    return res.json({ done_count: done, failed });
  }),
);

financeRouter.post(
  '/red-fin-doc',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const reason = s(b.reason);
    must(reason, '红冲必须填写原因');
    const out = await db.transaction(async (tx) => {
      const doc = await requireFinDoc(tx, tid, docId);
      if (doc.status !== 'posted') fail('只有已记账单据可以红冲');
      // 核销守卫（对齐九讯云口径）：已核销的单据不可红冲——本单记账时冲减过往来账款，
      // 或本单生成的往来账款已被核销，两种情况都先拦下，要求先撤销相关核销。
      let posting: { created_bill_id: string | null; applied: { bill_id: string; delta_cents: number }[] } | null = null;
      if (doc.postingJson) {
        try {
          posting = JSON.parse(doc.postingJson) as typeof posting;
        } catch {
          posting = null; // posting_json 损坏时与原口径一致：只冲资金流水
        }
      }
      if (posting?.applied?.length) fail('这张单据记账时已核销往来账款，不能红冲，请先撤销相关核销');
      if (posting?.created_bill_id) {
        const [cb] = await tx
          .select()
          .from(finBills)
          .where(and(eq(finBills.id, posting.created_bill_id), eq(finBills.tenantId, tid)))
          .limit(1);
        if (cb && r2(cb.settledAmount) > 0) fail('这张单据生成的往来账款已核销，不能红冲，请先撤销相关核销');
      }
      let flowIdList: string[] = [];
      try {
        flowIdList = JSON.parse(doc.flowIds || '[]') as string[];
      } catch {
        flowIdList = [];
      }
      for (const fid of flowIdList) {
        const [f] = await tx
          .select()
          .from(finFlows)
          .where(and(eq(finFlows.id, fid), eq(finFlows.tenantId, tid)))
          .limit(1);
        if (!f) continue;
        await postFlow(tx, {
          tenantId: tid,
          storeId: f.storeId,
          accountId: f.accountId ?? null,
          direction: f.direction === 'in' ? 'out' : 'in',
          amount: r2(f.amount),
          category: f.category,
          sourceType: 'findoc-red',
          sourceId: doc.id,
          refLabel: doc.docNo,
          remark: `红冲 ${doc.docNo}：${reason}`,
          settled: f.settled,
        });
      }
      if (posting) {
        if (posting.applied?.length) await revertBillOffset(tx, tid, posting.applied);
        if (posting.created_bill_id) {
          await tx
            .update(finBills)
            .set({ status: 'voided' })
            .where(and(eq(finBills.id, posting.created_bill_id), eq(finBills.tenantId, tid)));
        }
      }
      const [r] = await tx
        .update(finDocs)
        .set({
          status: 'red',
          redderName: actor(req),
          redAt: new Date(),
          note: doc.note ? `${doc.note}｜红冲原因：${reason}` : `红冲原因：${reason}`,
        })
        .where(eq(finDocs.id, doc.id))
        .returning();
      return { doc: finDocRow(r ?? doc) };
    });
    return res.json(out);
  }),
);

financeRouter.post(
  '/set-fin-doc-ticket-status',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const ticketStatus = s(b.ticketStatus);
    must(['未收票', '已收票', '不适用'].includes(ticketStatus), '票据状态不正确（未收票/已收票/不适用）');
    await requireFinDoc(db, tid, docId);
    await db.update(finDocs).set({ ticketStatus }).where(eq(finDocs.id, docId));
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/set-fin-doc-printed',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    await requireFinDoc(db, tid, docId);
    await db.update(finDocs).set({ printed: b.printed === true }).where(eq(finDocs.id, docId));
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/set-fin-doc-stop-amortize',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const docId = s(b.docId);
    must(docId, '请选择单据');
    const doc = await requireFinDoc(db, tid, docId);
    if (doc.docType !== 'expense') fail('只有费用单可以设置摊销');
    await db.update(finDocs).set({ stopAmortize: b.stop === true }).where(eq(finDocs.id, docId));
    return res.json({ ok: true });
  }),
);

/* ---------------- 到账结算 ---------------- */

financeRouter.get(
  '/list-settlements',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = idOrNull(req.query.storeId);
    const settleStatus = q(req, 'settleStatus');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const conds: any[] = [eq(finFlows.tenantId, tid), eq(finFlows.direction, 'in')];
    if (storeId) conds.push(eq(finFlows.storeId, storeId));
    const flows = await db
      .select()
      .from(finFlows)
      .where(and(...conds))
      .orderBy(desc(finFlows.id))
      .limit(limit);
    const flowIds = flows.map((f) => f.id);
    const recs = flowIds.length
      ? await db
          .select()
          .from(finSettlements)
          .where(and(eq(finSettlements.tenantId, tid), inArray(finSettlements.flowId, flowIds)))
          .orderBy(finSettlements.id)
      : [];
    const storeName = await storeNameMap(tid);
    const accName = await accountNameMap(tid);
    const accKind = await accountKindMap(tid);
    const recsByFlow = new Map<string, typeof recs>();
    for (const r of recs) {
      const arr = recsByFlow.get(r.flowId) ?? [];
      arr.push(r);
      recsByFlow.set(r.flowId, arr);
    }
    // settled=true 的历史/自动流水视为全额已结（settled_amount 是第二档才加的累计列）
    const effSettled = (f: (typeof flows)[number]) => (f.settled ? r2(f.amount) : r2(f.settledAmount));
    const statusOf = (f: (typeof flows)[number]) => {
      if (f.settleState === 'none') return 'none';
      if (effSettled(f) >= r2(f.amount)) return 'settled';
      if (effSettled(f) > 0) return 'partial';
      return 'unsettled';
    };
    const rows = flows.map((f) => {
      const list = (recsByFlow.get(f.id) ?? []).filter((r) => r.status === 'active');
      const last = list[list.length - 1];
      const feeTotal = round2(list.reduce((sum, r) => sum + r2(r.fee), 0));
      const settledCents = effSettled(f);
      return {
        flow_id: f.id,
        pay_method: f.accountId ? (accKind.get(f.accountId) ?? '') : '',
        contract_category: '',
        contract_no: '',
        biz_type: f.category,
        order_category: f.refType,
        store_id: f.storeId,
        store_code: f.storeId ? String(f.storeId) : '',
        store_name: f.storeId ? (storeName.get(f.storeId) ?? '') : '全商户',
        doc_no: f.refLabel || `流水 #${f.id}`,
        amount_cents: r2(f.amount),
        unsettled_cents: Math.max(0, round2(r2(f.amount) - settledCents)),
        settled_cents: settledCents,
        last_settle_cents: last ? r2(last.amount) : 0,
        fee_total_cents: feeTotal,
        settle_status: statusOf(f),
        latest_account_name:
          last?.accountId != null
            ? (accName.get(last.accountId) ?? '')
            : settledCents > 0 && f.accountId
              ? (accName.get(f.accountId) ?? '')
              : '',
        cashier_name: '',
        created_at: iso(f.createdAt),
        records: (recsByFlow.get(f.id) ?? []).map((r) => ({
          id: r.id,
          amount_cents: r2(r.amount),
          fee_cents: r2(r.fee),
          account_name: r.accountId ? (accName.get(r.accountId) ?? '') : '',
          operator_name: r.operatorName,
          note: r.note,
          status: r.status,
          created_at: iso(r.createdAt),
        })),
      };
    });
    return res.json({ rows: settleStatus ? rows.filter((r) => r.settle_status === settleStatus) : rows });
  }),
);

financeRouter.post(
  '/settle-flow-amount',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const flowId = s(b.flowId);
    must(flowId, '请选择收银流水');
    const amount = round2(n(b.amountYuan));
    must(amount > 0, '结算金额要大于 0');
    must(amount <= 100000000, '结算金额超出范围');
    const fee = round2(n(b.feeYuan, 0));
    must(fee >= 0 && fee <= 100000000, '手续费超出范围');
    const accountId = idOrNull(b.accountId);
    const note = s(b.note);
    await db.transaction(async (tx) => {
      const [f] = await tx
        .select()
        .from(finFlows)
        .where(and(eq(finFlows.id, flowId), eq(finFlows.tenantId, tid)))
        .limit(1);
      if (!f) fail('收银流水不存在', 403);
      if (f.direction !== 'in') fail('只有收款流水可以做到账结算');
      if (f.settleState === 'none') fail('这笔已标记无需结算，先转回未结清再结算');
      await requireAccount(tx, tid, accountId);
      const baseSettled = f.settled ? r2(f.amount) : r2(f.settledAmount);
      const unsettled = round2(r2(f.amount) - baseSettled);
      if (amount > unsettled) fail(`本次结算金额不能超过未结金额 ¥${unsettled.toFixed(2)}`);
      const [rec] = await tx
        .insert(finSettlements)
        .values({
          tenantId: tid,
          flowId: f.id,
          amount: amount.toFixed(2),
          fee: fee.toFixed(2),
          accountId,
          operatorName: actor(req),
          note,
          status: 'active',
        })
        .returning();
      if (!rec) fail('结算登记失败，请重试');
      const newSettled = round2(baseSettled + amount);
      await tx
        .update(finFlows)
        .set({ settledAmount: newSettled.toFixed(2), settled: newSettled >= r2(f.amount) })
        .where(eq(finFlows.id, f.id));
      if (fee > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: f.storeId,
          accountId: accountId ?? f.accountId ?? undefined,
          direction: 'out',
          amount: fee,
          category: '结算手续费',
          sourceType: 'settlement',
          sourceId: rec.id,
          refLabel: f.refLabel,
          remark: `到账结算手续费 · ${f.refLabel || `流水 #${f.id}`}`,
        });
      }
    });
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/set-flow-settle-state',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const flowId = s(b.flowId);
    must(flowId, '请选择收银流水');
    const mode = s(b.mode);
    must(mode === 'none' || mode === 'revert', '结算状态操作不正确');
    await db.transaction(async (tx) => {
      const [f] = await tx
        .select()
        .from(finFlows)
        .where(and(eq(finFlows.id, flowId), eq(finFlows.tenantId, tid)))
        .limit(1);
      if (!f) fail('收银流水不存在', 403);
      if (mode === 'none') {
        await tx.update(finFlows).set({ settleState: 'none' }).where(eq(finFlows.id, f.id));
      } else {
        await tx
          .update(finSettlements)
          .set({ status: 'reversed' })
          .where(
            and(
              eq(finSettlements.flowId, f.id),
              eq(finSettlements.tenantId, tid),
              eq(finSettlements.status, 'active'),
            ),
          );
        await tx
          .update(finFlows)
          .set({ settleState: '', settledAmount: '0', settled: false })
          .where(eq(finFlows.id, f.id));
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 支付异常 ---------------- */

financeRouter.get(
  '/list-pay-anomalies',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const status = q(req, 'status');
    const limit = Math.min(Math.max(qn(req, 'limit', 200), 1), 500);
    const storeName = await storeNameMap(tid);
    const accKind = await accountKindMap(tid);
    type Row = {
      key: string;
      source: string;
      anomaly_id: string | null;
      flow_id: string | null;
      store_id: string | null;
      store_name: string;
      doc_no: string;
      refund_category: string;
      amount_cents: number;
      submitter_name: string;
      auditor_name: string;
      refund_method: string;
      refund_at: string;
      anomaly_note: string;
      status: string;
      handler_name: string;
      handled_at: string;
      handle_note: string;
    };
    const rows: Row[] = [];
    const flowRows = await db
      .select()
      .from(finFlows)
      .where(and(eq(finFlows.tenantId, tid), eq(finFlows.anomaly, true)))
      .orderBy(desc(finFlows.id))
      .limit(limit);
    for (const f of flowRows) {
      rows.push({
        key: `flow-${f.id}`,
        source: 'flow',
        anomaly_id: null,
        flow_id: f.id,
        store_id: f.storeId,
        store_name: f.storeId ? (storeName.get(f.storeId) ?? '') : '全商户',
        doc_no: f.refLabel || `流水 #${f.id}`,
        refund_category: f.category,
        amount_cents: r2(f.amount),
        submitter_name: '',
        auditor_name: '',
        refund_method: f.accountId ? (accKind.get(f.accountId) ?? '') : '',
        refund_at: iso(f.createdAt),
        anomaly_note: f.anomalyNote,
        status: 'pending',
        handler_name: '',
        handled_at: '',
        handle_note: '',
      });
    }
    const manual = await db
      .select()
      .from(finAnomalies)
      .where(eq(finAnomalies.tenantId, tid))
      .orderBy(desc(finAnomalies.id))
      .limit(limit);
    for (const a of manual) {
      rows.push({
        key: `manual-${a.id}`,
        source: 'manual',
        anomaly_id: a.id,
        flow_id: a.flowId,
        store_id: a.storeId,
        store_name: a.storeId ? (storeName.get(a.storeId) ?? '') : '',
        doc_no: a.docNo,
        refund_category: a.refundCategory,
        amount_cents: r2(a.amount),
        submitter_name: a.submitterName,
        auditor_name: a.auditorName,
        refund_method: a.refundMethod,
        refund_at: iso(a.refundAt),
        anomaly_note: a.anomalyNote,
        status: a.status,
        handler_name: a.handlerName,
        handled_at: iso(a.handledAt),
        handle_note: a.handleNote,
      });
    }
    const pending = rows.filter((r) => r.status === 'pending').length;
    return res.json({
      rows: status ? rows.filter((r) => r.status === status) : rows,
      pending_count: pending,
    });
  }),
);

financeRouter.post(
  '/create-pay-anomaly',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const anomalyNote = s(b.anomalyNote);
    must(anomalyNote, '请填写异常说明');
    must(anomalyNote.length <= 200, '异常说明不能超过 200 字');
    const storeId = idOrNull(b.storeId);
    await requireStore(tid, storeId);
    const amount = round2(n(b.amountYuan, 0));
    must(amount >= 0 && amount <= 100000000, '金额超出范围');
    await db.insert(finAnomalies).values({
      tenantId: tid,
      storeId,
      docNo: s(b.docNo),
      refundCategory: s(b.refundCategory, '退款异常'),
      amount: amount.toFixed(2),
      submitterName: actor(req),
      refundMethod: s(b.refundMethod),
      refundAt: new Date(),
      anomalyNote,
      status: 'pending',
    });
    return res.json({ ok: true });
  }),
);

financeRouter.post(
  '/handle-pay-anomaly',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const items: unknown[] = Array.isArray(b.items) ? b.items : [];
    must(items.length >= 1 && items.length <= 100, '请选择 1-100 条异常');
    const handleNote = s(b.handleNote);
    let done = 0;
    await db.transaction(async (tx) => {
      for (const raw of items) {
        const it = (raw ?? {}) as { anomalyId?: unknown; flowId?: unknown };
        const anomalyId = idOrNull(it.anomalyId);
        const flowId = idOrNull(it.flowId);
        if (anomalyId) {
          const [a] = await tx
            .select()
            .from(finAnomalies)
            .where(and(eq(finAnomalies.id, anomalyId), eq(finAnomalies.tenantId, tid)))
            .limit(1);
          if (!a || a.status !== 'pending') continue;
          await tx
            .update(finAnomalies)
            .set({ status: 'done', handlerName: actor(req), handledAt: new Date(), handleNote })
            .where(eq(finAnomalies.id, a.id));
          done++;
        } else if (flowId) {
          const [f] = await tx
            .select()
            .from(finFlows)
            .where(and(eq(finFlows.id, flowId), eq(finFlows.tenantId, tid)))
            .limit(1);
          if (!f || !f.anomaly) continue;
          await tx.update(finFlows).set({ anomaly: false }).where(eq(finFlows.id, f.id));
          await tx.insert(finAnomalies).values({
            tenantId: tid,
            storeId: f.storeId,
            flowId: f.id,
            docNo: f.refLabel || `流水 #${f.id}`,
            refundCategory: f.category,
            amount: r2(f.amount).toFixed(2),
            refundAt: f.createdAt,
            anomalyNote: f.anomalyNote,
            status: 'done',
            handlerName: actor(req),
            handledAt: new Date(),
            handleNote,
          });
          done++;
        }
      }
    });
    return res.json({ done_count: done });
  }),
);

/* ---------------- 账期 ---------------- */

financeRouter.get(
  '/list-bill-periods',
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const today = q(req, 'today');
    must(/^\d{4}-\d{2}-\d{2}$/.test(today), '日期格式应为 YYYY-MM-DD');
    const partners = await db
      .select()
      .from(finPartners)
      .where(and(eq(finPartners.tenantId, tid), eq(finPartners.active, true)));
    const bills = await db
      .select()
      .from(finBills)
      .where(and(eq(finBills.tenantId, tid), eq(finBills.status, 'open')));
    const billsByPartner = new Map<string, typeof bills>();
    for (const b of bills) {
      if (!b.partnerId) continue;
      const arr = billsByPartner.get(b.partnerId) ?? [];
      arr.push(b);
      billsByPartner.set(b.partnerId, arr);
    }
    const todayMs = new Date(`${today}T00:00:00`).getTime();
    type Row = {
      partner_id: string;
      partner_name: string;
      company_name: string;
      category: string;
      phone: string;
      used_cents: number;
      available_cents: number;
      credit_limit_cents: number;
      overdue_cents: number;
      not_overdue_cents: number;
      period_start: string;
      period_end: string;
      period_days: number;
      remaining_days: number | null;
      status: string;
    };
    const rows: Row[] = [];
    for (const p of partners) {
      const list = billsByPartner.get(p.id) ?? [];
      const creditDays = p.creditDays;
      if (list.length === 0 && r2(p.creditLimit) <= 0 && creditDays <= 0) continue;
      let used = 0;
      let overdue = 0;
      let earliest: (typeof bills)[number] | null = null;
      for (const b of list) {
        const open = round2(r2(b.amount) - r2(b.settledAmount));
        used = round2(used + open);
        if (b.dueDate && b.dueDate < today) overdue = round2(overdue + open);
        if (!earliest || b.createdAt.getTime() < earliest.createdAt.getTime()) earliest = b;
      }
      let periodStart = '';
      let periodEnd = '';
      let remaining: number | null = null;
      if (earliest) {
        periodStart =
          earliest.dueDate && creditDays > 0
            ? dayStr(new Date(new Date(`${earliest.dueDate}T00:00:00`).getTime() - creditDays * 86400000))
            : dayStr(earliest.createdAt);
        periodEnd =
          earliest.dueDate ||
          (creditDays > 0 ? dayStr(new Date(earliest.createdAt.getTime() + creditDays * 86400000)) : '');
        if (periodEnd) remaining = Math.round((new Date(`${periodEnd}T00:00:00`).getTime() - todayMs) / 86400000);
      }
      const status = overdue > 0 ? '已超期' : remaining != null && remaining <= 7 ? '即将超期' : '正常';
      rows.push({
        partner_id: p.id,
        partner_name: p.name,
        company_name: '',
        category: p.kind === 'supplier' ? '供应商' : '客户',
        phone: p.phone,
        used_cents: used,
        available_cents: round2(r2(p.creditLimit) - used),
        credit_limit_cents: r2(p.creditLimit),
        overdue_cents: overdue,
        not_overdue_cents: round2(used - overdue),
        period_start: periodStart,
        period_end: periodEnd,
        period_days: creditDays,
        remaining_days: remaining,
        status,
      });
    }
    const rank = (st: string) => (st === '已超期' ? 0 : st === '即将超期' ? 1 : 2);
    rows.sort((a, b) => rank(a.status) - rank(b.status) || b.overdue_cents - a.overdue_cents);
    const overdueRows = rows.filter((r) => r.status === '已超期');
    return res.json({
      rows,
      overdue_partner_count: overdueRows.length,
      overdue_total_cents: round2(overdueRows.reduce((sum, r) => sum + r.overdue_cents, 0)),
    });
  }),
);

export default financeRouter;
