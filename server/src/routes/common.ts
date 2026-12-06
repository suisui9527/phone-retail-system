/**
 * common.ts — 新模块路由的共享帮手（v26 同步）。
 * 各模块路由文件（server/src/routes/<module>.ts）统一从这里取 wrap / tenant / 日期与金额工具，
 * 资金流水统一走 postFlow（实现由财务模块在 __POSTFLOW_IMPL__ 处提供）。
 * 约定：接口金额一律用“元”（number，保留 2 位小数），数据库用 numeric(12,2)；只有 orders.trade_in_cents 例外（整数分，与 artifact 一致）。
 */
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import { err, num, requireTenant, round2 } from '../auth';
import { db } from '../db';
import { carrierOrders, mktMemberCoupons, opLogs, orderItems, purchaseReturnItems, purchaseReturns, returnOrders, serials, serialStatusEvents, stores, subsidyOrders, tenantSettings, transferOrders } from '../db/schema';

export { and, desc, eq, gte, inArray, lte, sql };
export { db, err, num, round2 };
export { express };
export type { Request, Response };

export const wrap =
  (fn: (req: Request, res: Response) => Promise<any>) => (req: Request, res: Response) =>
    fn(req, res).catch((e: any) => {
      console.error(e);
      if (res.headersSent) return;
      if (e?.status) return err(res, e.status, e.message || '请求失败');
      // 未知错误不回显原始 message（第二十九批）：DrizzleQueryError 的 message 含完整 SQL，不能漏给前端。
      const code = e?.code ?? e?.cause?.code;
      if (code === '23505') return err(res, 500, '数据重复，请检查后重试');
      if (code === '23503') return err(res, 500, '关联数据不存在或已被删除，请刷新后重试');
      if (code === '22P02') return err(res, 400, '参数格式不正确');
      return err(res, 500, '服务器错误，请稍后重试');
    });

/** 当前租户 id（未登录/未选商户时已向前端返回 403，返回 null）。 */
export const tenant = (req: Request, res: Response): string | null => requireTenant(req, res);

/** 在事务内抛业务错误：wrap 会按 status 返回中文原因。 */
export function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

/* ---------------- 串码规范（全系统统一） ----------------
 * 手机串码：去空白后必须恰好 15 位纯数字。所有会新建 serials 档案的入口
 * （采购入库、待备货采购、回收转销售机、售后转库存等）共用这一组校验；
 * 销售选码 / 调拨填码等只查不建的路径不做格式校验。 */

/** 串码规范化：去掉全部空白字符（空格、换行、制表符）。 */
export function normalizeSerial(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, '');
}

/** 15 位纯数字？ */
export function isValidSerial(v: string): boolean {
  return /^\d{15}$/.test(v);
}

/** 格式校验：任一不合格即抛中文错误并指明是哪个串码。入参应为已规范化的串码。 */
export function assertSerialFormat(list: string[]): void {
  for (const v of list) {
    if (!isValidSerial(v)) fail(`串码 ${v} 不合格：手机串码必须是 15 位纯数字`);
  }
}

/** 同批验重：同一次提交内出现重复串码即抛中文错误并指明串码。 */
export function assertSerialNoDupInBatch(list: string[]): void {
  const seen = new Set<string>();
  for (const v of list) {
    if (seen.has(v)) fail(`串码 ${v} 在本次提交中重复，请检查后重新提交`);
    seen.add(v);
  }
}

/**
 * 与已有档案验重：与本商户 serials 档案重复时抛中文错误（带所在门店与状态），
 * 不让数据库唯一约束抛英文原始错误；唯一约束仍保留作最后防线。
 */
export async function assertSerialsNotArchived(tid: string, list: string[]): Promise<void> {
  const uniq = [...new Set(list)];
  if (!uniq.length) return;
  const rows = await db
    .select()
    .from(serials)
    .where(and(eq(serials.tenantId, tid), inArray(serials.serial, uniq)));
  if (!rows.length) return;
  const r = rows[0];
  const storeRows = await db.select().from(stores).where(eq(stores.id, r.storeId)).limit(1);
  const where = storeRows[0]?.name ? `，所在门店：${storeRows[0].name}` : '';
  const status = r.status === 'sold' ? '已售出' : '在库';
  fail(`串码 ${r.serial} 已有档案（状态：${status}${where}），不能重复建档`);
}

/** 查询参数里的毫秒时间戳 → Date；0 / 缺失返回 undefined。 */
export function msToDate(v: unknown): Date | undefined {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n) || n <= 0) return undefined;
  return new Date(n);
}

/** 通用时间范围：fromMs / toMs（毫秒时间戳），兼容 from / to。 */
export function parseRange(req: Request): { from?: Date; to?: Date } {
  return { from: msToDate(req.query.fromMs ?? req.query.from), to: msToDate(req.query.toMs ?? req.query.to) };
}

export function todayRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export function monthRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { start, end };
}

/** 本地本月 1 号 0 点的毫秒时间戳（平台汇总接口用）。 */
export function monthStartMs(): number {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), 1).getTime();
}

/** 本地今日 0 点的毫秒时间戳（平台汇总接口用）。 */
export function dayStartMs(): number {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

/* ---------------- 资金流水 postFlow ----------------
 * 契约（各模块统一调用，财务模块在 __POSTFLOW_IMPL__ 处实现）：
 * - amount 为元（正数），direction 决定收支方向；
 * - accountId 不传时，用商户默认资金账户（没有则自动建一个“现金账户”）；
 * - 同时自动生成一张凭证（借/贷科目按 debitSubject / creditSubject，没有则按类别默认科目）；
 * - 在调用方事务内执行（传 tx），与业务写操作同进同退。
 */
export interface FlowInput {
  tenantId: string;
  storeId?: string | null;
  accountId?: string | null; // undefined=未传，用默认资金账户；null=明确不指定账户（往来调整/结算等纯记账流水）
  category: string; // 如 '收银收款' | '采购付款' | '会员充值' | '运营商佣金支出' ……
  direction: 'in' | 'out';
  amount: number; // 元，正数
  sourceType?: string | null; // 如 'order' | 'purchase' | 'receipt' ……
  sourceId?: string | null;
  refLabel?: string | null; // 关联单据号等展示用标签
  remark?: string | null;
  debitSubject?: string | null; // 借方科目代码
  creditSubject?: string | null; // 贷方科目代码
  anomaly?: boolean; // 标记支付异常
  settled?: boolean; // false=待结算（到账结算用）；默认 true
}

/* ---------------- 科目映射（规格书附录 C，与 artifact postFlow 逐行核对） ---------------- */

/** 资金账户类型 → 资金科目。 */
const ACCOUNT_SUBJECT: Record<string, { code: string; name: string }> = {
  现金: { code: '1001', name: '库存现金' },
  银行卡: { code: '1002', name: '银行存款' },
  微信: { code: '1012', name: '其他货币资金' },
  支付宝: { code: '1012', name: '其他货币资金' },
  会员余额: { code: '2241', name: '其他应付款' },
  其他: { code: '1012', name: '其他货币资金' },
};

/** 按流水类别给出对方科目（借贷的另一边）；未列出的类别默认 6602 管理费用。 */
function counterSubjectFor(category: string): { code: string; name: string } {
  switch (category) {
    case '销售收款': return { code: '6001', name: '主营业务收入' };
    case '手动收款': return { code: '6301', name: '营业外收入' };
    case '其他收入': return { code: '6301', name: '营业外收入' };
    case '会员充值': return { code: '2241', name: '其他应付款' };
    case '会员余额消费': return { code: '6001', name: '主营业务收入' };
    case '订金': return { code: '2203', name: '预收账款' };
    case '订金退回': return { code: '2203', name: '预收账款' };
    case '核销收款': return { code: '1122', name: '应收账款' };
    case '核销付款': return { code: '2202', name: '应付账款' };
    case '采购付款': return { code: '2202', name: '应付账款' };
    case '回收付款': return { code: '1405', name: '库存商品' };
    case '回收退款': return { code: '1405', name: '库存商品' };
    case '回收转售收款': return { code: '6001', name: '主营业务收入' };
    case '回收退货退款': return { code: '1405', name: '库存商品' };
    case '回收增值支出': return { code: '1405', name: '库存商品' };
    case '运营商业务收款': return { code: '6001', name: '主营业务收入' };
    case '运营商业务退款': return { code: '6001', name: '主营业务收入' };
    case '运营商佣金支出': return { code: '6602', name: '管理费用' };
    case '运营商佣金冲回': return { code: '6602', name: '管理费用' };
    case '运营商达量奖励': return { code: '6602', name: '管理费用' };
    case '国补到账': return { code: '1122', name: '应收账款' };
    case '分销收款': return { code: '6001', name: '主营业务收入' };
    case '分销退款': return { code: '6001', name: '主营业务收入' };
    case '分销价保支出': return { code: '6602', name: '管理费用' };
    case '分销返利支出': return { code: '6602', name: '管理费用' };
    case '采购返利确认': return { code: '1122', name: '应收账款' };
    case '采购价保确认': return { code: '1122', name: '应收账款' };
    case '销售激励支出': return { code: '6602', name: '管理费用' };
    case '资产购入': return { code: '1601', name: '固定资产' };
    case '固定资产折旧': return { code: '6602', name: '管理费用' };
    case '资产维修支出': return { code: '6602', name: '管理费用' };
    case '资产报废损失': return { code: '6711', name: '营业外支出' };
    case '资产售出收入': return { code: '6301', name: '营业外收入' };
    case '办公用品购入': return { code: '6602', name: '管理费用' };
    case '乐捐收入': return { code: '6301', name: '营业外收入' };
    case '乐捐支出': return { code: '6711', name: '营业外支出' };
    case '维修收款': return { code: '6001', name: '主营业务收入' };
    case '厂家买断结算': return { code: '1122', name: '应收账款' };
    case '维修配件支出': return { code: '6602', name: '管理费用' };
    case '旧件转售收入': return { code: '6301', name: '营业外收入' };
    case '价格保护支出': return { code: '6602', name: '管理费用' };
    case '结算手续费': return { code: '6603', name: '财务费用' };
    case '物流费用': return { code: '6602', name: '管理费用' };
    case '往来调整': return { code: '1122', name: '应收账款' };
    case '往来结算': return { code: '1122', name: '应收账款' };
    case '费用支出': return { code: '6602', name: '管理费用' };
    case '手动付款': return { code: '6602', name: '管理费用' };
    case '其他支出': return { code: '6711', name: '营业外支出' };
    case '退款': return { code: '6001', name: '主营业务收入' };
    default: return { code: '6602', name: '管理费用' };
  }
}

/** 通用科目（商户首次使用时自动带入；artifact 默认 14 条 + 附录 C 出现的 1601/6603）。 */
export const DEFAULT_SUBJECTS: { code: string; name: string; kind: string }[] = [
  { code: '1001', name: '库存现金', kind: '资产' },
  { code: '1002', name: '银行存款', kind: '资产' },
  { code: '1012', name: '其他货币资金', kind: '资产' },
  { code: '1122', name: '应收账款', kind: '资产' },
  { code: '1405', name: '库存商品', kind: '资产' },
  { code: '1601', name: '固定资产', kind: '资产' },
  { code: '2202', name: '应付账款', kind: '负债' },
  { code: '2203', name: '预收账款', kind: '负债' },
  { code: '2241', name: '其他应付款', kind: '负债' },
  { code: '6001', name: '主营业务收入', kind: '收入' },
  { code: '6301', name: '营业外收入', kind: '收入' },
  { code: '6401', name: '主营业务成本', kind: '成本' },
  { code: '6601', name: '销售费用', kind: '费用' },
  { code: '6602', name: '管理费用', kind: '费用' },
  { code: '6603', name: '财务费用', kind: '费用' },
  { code: '6711', name: '营业外支出', kind: '费用' },
];

/** 商户首次使用财务时自动带入一套通用科目（科目表为空时才插）。 */
export async function ensureDefaultSubjects(tx: any, tenantId: string): Promise<void> {
  const { finSubjects } = await import('../db/schema');
  const rows = await tx.select().from(finSubjects).where(eq(finSubjects.tenantId, tenantId)).limit(1);
  if (rows.length > 0) return;
  for (const d of DEFAULT_SUBJECTS) {
    await tx.insert(finSubjects).values({ tenantId, code: d.code, name: d.name, parentCode: '', kind: d.kind });
  }
}

/** 按科目代码查商户科目名（凭证用）；查不到时用映射默认名，仍查不到用代码本身。 */
async function subjectName(tx: any, tenantId: string, code: string, fallback: string): Promise<string> {
  const { finSubjects } = await import('../db/schema');
  const rows = await tx
    .select()
    .from(finSubjects)
    .where(and(eq(finSubjects.tenantId, tenantId), eq(finSubjects.code, code)))
    .limit(1);
  if (rows[0]) return rows[0].name;
  return fallback || code;
}

/** 写一笔资金流水并自动生成一张凭证，返回流水 id。金额必须为正数（元）。 */
export async function postFlow(
  tx: any,
  input: FlowInput,
): Promise<{ flowId: string }> {
  const { finAccounts, finFlows, vouchers } = await import('../db/schema');
  const amount = round2(num(input.amount));
  if (!(amount > 0)) fail('记账金额必须大于 0');
  await ensureDefaultSubjects(tx, input.tenantId);
  // 解析资金账户：undefined → 默认账户；null → 明确不指定（纯记账流水）；有值 → 校验归属
  let accountId: string | null = null;
  let acctKind = '现金';
  if (input.accountId === undefined) {
    const def = await ensureDefaultAccount(tx, input.tenantId);
    accountId = def.id;
    const acc = await tx.select().from(finAccounts).where(eq(finAccounts.id, accountId)).limit(1);
    if (acc[0]) acctKind = acc[0].kind;
  } else if (input.accountId) {
    accountId = input.accountId;
    const acc = await tx
      .select()
      .from(finAccounts)
      .where(and(eq(finAccounts.id, accountId), eq(finAccounts.tenantId, input.tenantId)))
      .limit(1);
    if (!acc[0]) fail('资金账户不存在或不属于当前商户');
    acctKind = acc[0].kind;
  }
  const settled = input.settled !== false;
  const [flow] = await tx
    .insert(finFlows)
    .values({
      tenantId: input.tenantId,
      storeId: input.storeId ?? null,
      accountId,
      direction: input.direction,
      amount: amount.toFixed(2),
      category: input.category,
      refType: input.sourceType ?? '',
      refId: input.sourceId ?? null,
      refLabel: input.refLabel ?? '',
      note: input.remark ?? '',
      settled,
      settledAmount: settled ? amount.toFixed(2) : '0',
      settleState: '',
      anomaly: input.anomaly === true,
      anomalyNote: '',
    })
    .returning();
  if (!flow) fail('资金流水写入失败，请重试');
  // 凭证：资金 in → 借资金科目、贷对方科目；out 反之。
  // debitSubject/creditSubject 显式传入时直接用（借=debitSubject，贷=creditSubject）；否则按类别默认科目。
  const acctSub = ACCOUNT_SUBJECT[acctKind] ?? ACCOUNT_SUBJECT['现金']!;
  const counter = counterSubjectFor(input.category);
  const isIn = input.direction === 'in';
  const debitCode = input.debitSubject || (isIn ? acctSub.code : counter.code);
  const creditCode = input.creditSubject || (isIn ? counter.code : acctSub.code);
  const debitName = await subjectName(tx, input.tenantId, debitCode, debitCode === acctSub.code ? acctSub.name : counter.name);
  const creditName = await subjectName(tx, input.tenantId, creditCode, creditCode === acctSub.code ? acctSub.name : counter.name);
  const summary = `${input.category}${input.refLabel ? ` · ${input.refLabel}` : ''}${input.remark ? ` · ${input.remark}` : ''}`;
  await tx.insert(vouchers).values({
    tenantId: input.tenantId,
    flowId: flow.id,
    voucherNo: `PZ-${flow.id}`,
    subjectCode: debitCode,
    subjectName: debitName,
    counterCode: creditCode,
    counterName: creditName,
    summary,
    debit: amount.toFixed(2),
    credit: amount.toFixed(2),
  });
  return { flowId: flow.id };
}

/** 返回商户默认资金账户（没有则自动建一个“现金账户”并设为默认）。 */
export async function ensureDefaultAccount(tx: any, tenantId: string): Promise<{ id: string }> {
  const { finAccounts } = await import('../db/schema');
  const rows = await tx
    .select()
    .from(finAccounts)
    .where(and(eq(finAccounts.tenantId, tenantId), eq(finAccounts.active, true)))
    .orderBy(finAccounts.id);
  // 优先同名/现金类账户，否则取最早的启用账户
  const hit = rows.find((a: any) => a.name === '现金账户') ?? rows.find((a: any) => a.kind === '现金') ?? rows[0];
  if (hit) return { id: hit.id };
  const [created] = await tx
    .insert(finAccounts)
    .values({ tenantId, name: '现金账户', kind: '现金', opening: '0', active: true })
    .returning();
  if (!created) fail('默认资金账户创建失败，请重试');
  return { id: created.id };
}

/* ---------------- 串码业务状态（第十九批） ---------------- */

/** 串码有效状态标签：账面 status + 业务态 biz_status 合成（映射关系以此为准）。
 *  已报损：biz=scrapped 或 status=missing（盘点盘亏）；已退供应商：status=returned；
 *  售后中：biz=aftersales（在库/已售均可）；在途：biz=in_transit（调拨/退库待确认）；
 *  退货中：biz=returning（采购退货待确认）；已售出：status=sold；在库：其余。 */
export function serialStatusLabel(status: string, bizStatus: string): string {
  if (bizStatus === 'scrapped' || status === 'missing') return '已报损';
  if (status === 'returned') return '已退供应商';
  if (bizStatus === 'aftersales') return '售后中';
  if (bizStatus === 'in_transit') return '在途';
  if (bizStatus === 'returning') return '退货中';
  if (status === 'sold') return '已售出';
  return '在库';
}

/** 置串码业务状态：与现值不同才更新 serials.biz_status 并写一条状态事件（串码轨迹可查）。
 *  q 可为 db 或事务；找不到串码档案时静默跳过（售后单的串码可能未在本系统建档）。 */
export async function setSerialBizStatus(
  q: any,
  tid: string,
  serialText: string,
  next: string,
  opts: { sourceType?: string; sourceId?: string | null; remark?: string | null } = {},
): Promise<void> {
  if (!serialText) return;
  const rows = await q
    .select()
    .from(serials)
    .where(and(eq(serials.tenantId, tid), eq(serials.serial, serialText)))
    .limit(1);
  if (!rows.length) return;
  const rec = rows[0];
  const cur = rec.bizStatus ?? '';
  if (cur === next) return;
  await q.update(serials).set({ bizStatus: next }).where(eq(serials.id, rec.id));
  await q.insert(serialStatusEvents).values({
    tenantId: tid,
    serialId: rec.id,
    serial: rec.serial,
    fromLabel: serialStatusLabel(rec.status, cur),
    toLabel: serialStatusLabel(rec.status, next),
    sourceType: opts.sourceType ?? '',
    sourceId: opts.sourceId ?? null,
    remark: opts.remark ?? null,
  });
}

/** 串码可售校验（第二十八批复盘补齐）：与 POS 结账同口径——
 *  biz_status 非空（售后中/在途/退货中/已报损）一律拦截；陈列机禁售开关打开时陈列机拦截。
 *  供分销出库/分销换货换出/以旧换新等非 POS 售卖通道共用，避免被隔离的机器从旁路售出
 *  （此前这些通道只查 status='in_stock'，能把退货隔离机、在途锁定机直接卖掉）。 */
export async function assertSerialSellable(q: any, tid: string, row: any): Promise<void> {
  const biz = row.bizStatus ?? '';
  if (biz) {
    if (biz === 'aftersales') {
      fail(`串码 ${row.serial} 是退货/售后待处理机器，暂不能销售；退货机请先做「退货机转库存」确认后再销售`);
    }
    fail(`串码 ${row.serial} 当前状态为「${serialStatusLabel(row.status, biz)}」，暂不能销售`);
  }
  if ((row.unitType ?? 'sale') === 'display' && (await displayNoSale(q, tid))) {
    fail(`串码 ${row.serial} 是陈列机，商户已设置禁止销售陈列机；如需出售请先转回销售机`);
  }
}

/* ---------------- 国补订单硬限制守卫（第三十批，第五轮深挖对齐九讯云《国补订单明细》） ----------------
 * 九讯云口径：国补订单无法进行退货/换货、不能加赠品、不能追加运营商业务。
 * 我方国补以 subsidy_orders 申报单（linked_order_id 关联销售单）承载，故守卫落在
 * 「销售单是否已挂有效国补申报单」上：已取消/已驳回的申报单不再锁定销售单。 */

/** 查销售单挂着的有效国补申报单（status 非 cancelled/rejected）；无则返回 null。 */
export async function activeSubsidyOrderForSalesOrder(q: any, tid: string, salesOrderId: string): Promise<any | null> {
  const rows = await q
    .select()
    .from(subsidyOrders)
    .where(and(eq(subsidyOrders.tenantId, tid), eq(subsidyOrders.linkedOrderId, salesOrderId)));
  return rows.find((r: any) => r.status !== 'cancelled' && r.status !== 'rejected') ?? null;
}

/** 退货/换货/作废/追加运营商业务前的硬拦截：销售单挂有有效国补申报单即抛错。 */
export async function assertNoActiveSubsidyOrder(q: any, tid: string, salesOrderId: string, actionLabel: string): Promise<void> {
  const sub = await activeSubsidyOrderForSalesOrder(q, tid, salesOrderId);
  if (sub) {
    fail(`该销售订单已关联国补订单 ${sub.orderNo}，按国补规则不能${actionLabel}；如确需处理，请先取消或驳回该国补订单后再操作`);
  }
}

/** 国补申报关联销售单时的构成校验（建单事务内调用）：
 *  ① 同一销售单只能有一份有效国补申报（一单一种国补收银方式，防重复申报）；
 *  ② 销售单只能包含 1 个商品且数量为 1，且与申报商品一致；
 *  ③ 不能有赠品行（单价 0 的行）与已发放的买即赠券；
 *  ④ 不能挂着进行中的运营商业务单。
 *  返回销售单的行明细，供 SN 自动带出复用。 */
export async function assertLinkedOrderFitsSubsidy(
  q: any,
  tid: string,
  linkedOrderId: string,
  productId: string | null,
  excludeSubsidyOrderId?: string,
): Promise<any[]> {
  const dupRows = await q
    .select()
    .from(subsidyOrders)
    .where(and(eq(subsidyOrders.tenantId, tid), eq(subsidyOrders.linkedOrderId, linkedOrderId)));
  const dup = dupRows.find((r: any) => r.status !== 'cancelled' && r.status !== 'rejected' && r.id !== excludeSubsidyOrderId);
  if (dup) {
    fail(`该销售订单已关联国补订单 ${dup.orderNo}：一张销售单只能有一份国补申报（只能使用一种国补收银方式），不能重复申报`);
  }
  const items = await q.select().from(orderItems).where(eq(orderItems.orderId, linkedOrderId));
  if (items.length !== 1 || Number(items[0].qty) !== 1) {
    fail('国补订单只能包含 1 个商品且数量为 1：所关联的销售订单包含多件/多行商品，不能作为国补订单申报');
  }
  if (productId && items[0].productId !== productId) {
    fail('申报商品与所关联销售订单的商品不一致，请核对后重新选择');
  }
  if (Number(items[0].price) <= 0) {
    fail('国补订单不能包含赠品行：所关联销售订单的商品行金额为 0（赠品），不能作为国补订单申报');
  }
  const giftCoupons = await q
    .select()
    .from(mktMemberCoupons)
    .where(and(eq(mktMemberCoupons.tenantId, tid), eq(mktMemberCoupons.grantOrderId, linkedOrderId), eq(mktMemberCoupons.source, 'gift'), eq(mktMemberCoupons.status, 'unused')));
  if (giftCoupons.length) {
    fail('国补订单不能加赠品：该销售订单已发放买即赠券，请先在会员券中停用这些赠券后再申报');
  }
  const carrierRows = await q
    .select()
    .from(carrierOrders)
    .where(and(eq(carrierOrders.tenantId, tid), eq(carrierOrders.linkedOrderId, linkedOrderId), eq(carrierOrders.status, 'active')));
  if (carrierRows.length) {
    fail(`国补订单不能追加运营商业务：该销售订单已关联运营商业务单 ${carrierRows[0].orderNo}，不能作为国补订单申报`);
  }
  return items;
}

/** 商户级键值配置读取（tenant_settings）。 */
export async function getTenantSettingValue(q: any, tid: string, key: string): Promise<string> {
  const rows = await q.select().from(tenantSettings).where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, key))).limit(1);
  return rows.length ? String(rows[0].value ?? '') : '';
}

/** 机器类型（第二十一批）：内置三类 + 商户可在 unit_type_options 配置里扩展 {key,label}。 */
export const BUILTIN_UNIT_TYPES: { key: string; label: string }[] = [
  { key: 'sale', label: '销售机' },
  { key: 'display', label: '陈列机' },
  { key: 'spare', label: '备用机' },
];

export async function unitTypeOptions(q: any, tid: string): Promise<{ key: string; label: string }[]> {
  const raw = await getTenantSettingValue(q, tid, 'unit_type_options');
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) {
        const opts = arr
          .filter((x: any) => x && typeof x.key === 'string' && x.key)
          .map((x: any) => ({ key: String(x.key), label: String(x.label || x.key) }));
        if (opts.length) return opts;
      }
    } catch { /* 配置损坏时回退内置 */ }
  }
  return BUILTIN_UNIT_TYPES;
}

export async function unitTypeLabel(q: any, tid: string, key: string): Promise<string> {
  const opts = await unitTypeOptions(q, tid);
  return opts.find((o) => o.key === key)?.label ?? key;
}

/** 陈列机禁售开关（默认开）：'0' 才关闭。 */
export async function displayNoSale(q: any, tid: string): Promise<boolean> {
  return (await getTenantSettingValue(q, tid, 'display_no_sale')) !== '0';
}

/** 陈列机禁调拨开关（默认开）：'0' 才关闭。 */
export async function displayNoTransfer(q: any, tid: string): Promise<boolean> {
  return (await getTenantSettingValue(q, tid, 'display_no_transfer')) !== '0';
}

/* ---------------- 强制配串（第二十批，用户强制规则） ---------------- */

function parseSerialsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** 被待确认单据锁定的串码集合：调拨/退库 pending 单的 serials + 采购退货 pending 单明细 serials。 */
export async function lockedSerialSetCommon(q: any, tid: string): Promise<Set<string>> {
  const out = new Set<string>();
  const [t, r] = await Promise.all([
    q.select().from(transferOrders).where(and(eq(transferOrders.tenantId, tid), eq(transferOrders.status, 'pending'))),
    q.select().from(returnOrders).where(and(eq(returnOrders.tenantId, tid), eq(returnOrders.status, 'pending'))),
  ]);
  for (const o of [...t, ...r]) for (const s of parseSerialsJson(o.serials)) out.add(s);
  const prs = await q.select().from(purchaseReturns).where(and(eq(purchaseReturns.tenantId, tid), eq(purchaseReturns.status, 'pending')));
  if (prs.length) {
    const items = await q.select().from(purchaseReturnItems).where(inArray(purchaseReturnItems.returnId, prs.map((x: any) => x.id)));
    for (const it of items) for (const s of parseSerialsJson(it.serials)) out.add(s);
  }
  return out;
}

/** 系统配串：该店该商品在库、业务态为空、未被待确认单锁定的串码，按入库时间（库龄）从长到短取前 qty 台。
 *  POS 展示与结账校验共用同一口径，保证「显示的分配」与「服务端认的分配」一致。 */
export async function allocateSerials(
  q: any,
  tid: string,
  storeId: string,
  productId: string,
  qty: number,
  exclude: string[] = [],
): Promise<string[]> {
  if (qty <= 0) return [];
  const locked = await lockedSerialSetCommon(q, tid);
  const ex = new Set(exclude);
  const noSaleDisplay = await displayNoSale(q, tid);
  const rows = await q
    .select()
    .from(serials)
    .where(
      and(
        eq(serials.tenantId, tid),
        eq(serials.storeId, storeId),
        eq(serials.productId, productId),
        eq(serials.status, 'in_stock'),
        eq(serials.bizStatus, ''),
      ),
    )
    .orderBy(serials.createdAt);
  const picked: string[] = [];
  for (const r of rows) {
    if (locked.has(r.serial) || ex.has(r.serial)) continue;
    // 陈列机禁售时不参与配串（与结账拦截同口径，第二十一批）
    if (noSaleDisplay && (r.unitType ?? 'sale') === 'display') continue;
    picked.push(r.serial);
    if (picked.length >= qty) break;
  }
  return picked;
}

/* ---------------- 操作日志（第十一批） ---------------- */

/** 单据编辑/删除/作废留痕：写 op_logs（失败不阻断主流程）。q 可为 db 或事务。 */
export async function writeOpLog(
  q: any,
  opts: { tenantId: string; accountId?: string | null; action: string; targetType: string; targetId?: string | null; summary: string },
): Promise<void> {
  try {
    await q.insert(opLogs).values({
      tenantId: opts.tenantId,
      accountId: opts.accountId ?? null,
      action: opts.action,
      targetType: opts.targetType,
      targetId: opts.targetId ?? null,
      summary: opts.summary.slice(0, 500),
    });
  } catch {
    /* 日志失败不影响业务 */
  }
}
