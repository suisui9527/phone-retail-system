/**
 * subsidy.ts — 国补模块路由（v26 同步）。
 * 挂载（由统筹在 routes.ts 接入）：router.use('/subsidy', subsidyRouter)
 * 金额：接口一律用元（number，2 位小数）；DB 用 numeric(12,2) 元。
 * 附件上传/预览/删除入口已在第九批落地（add/delete-subsidy-attachment，本地存储、登录鉴权），
 * subsidy_attachments 表与查询/附件审核标记逻辑一并保留并在用。
 */
import { and, desc, eq, gte, ilike, inArray, lte, or } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { requireAuth, requireSuper } from '../auth';
import { db } from '../db';
import {
  finBills,
  finPartners,
  finWriteoffs,
  orders,
  products,
  serials,
  stores,
  subsidyAttachments,
  subsidyAutoInvoiceConfigs,
  subsidyCashierMethods,
  subsidyOrders,
  subsidyPolicies,
  subsidyProductConfigs,
  subsidyRules,
  tenants,
} from '../db/schema';
import { assertLinkedOrderFitsSubsidy, express, fail, num, postFlow, round2, tenant, wrap, writeOpLog } from './common';
import { deleteUpload, resolveUploadPath, saveUpload, uploadExists } from './uploads';

export const subsidyRouter = express.Router();
subsidyRouter.use(requireAuth);

/* ---------------- 小帮手 ---------------- */
const s = (v: any): string => (v == null ? '' : String(v).trim());
const idOrNull = (v: any): string | null => (v == null || v === '' ? null : String(v));
const reqId = (v: any, label: string): string => {
  const id = idOrNull(v);
  if (!id) fail(`${label}不能为空`);
  return id as string;
};
const yuan = (v: any): number => round2(num(v));
const iso = (v: any): string | null => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

/** 服务端本地日期 YYYY-MM-DD（有效期校验一律用它，不吃客户端 today）。 */
function localDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function orderNo(prefix: string): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}

async function mustStore(q: any, storeId: string, tid: string) {
  const rows = await q
    .select()
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('门店不存在或不属于当前商户', 403);
  return rows[0];
}

/** 往来单位「国家补贴」（客户）不存在时新建，返回 id。 */
async function findOrCreatePartner(q: any, tid: string, name: string, kind: string): Promise<string | null> {
  const rows = await q
    .select()
    .from(finPartners)
    .where(and(eq(finPartners.tenantId, tid), eq(finPartners.name, name), eq(finPartners.kind, kind)))
    .limit(1);
  if (rows.length) return rows[0].id;
  const [p] = await q.insert(finPartners).values({ tenantId: tid, name, kind }).returning();
  return p ? p.id : null;
}

const RULES_DEFAULTS = {
  attachCheck: true,
  snCheck: true,
  noPremium: true,
  addressRequired: true,
  priceDiffRefund: true,
  discountRefund: true,
  watermarkCamera: false,
  anomalyHours: 24,
  attachNote: '附件需要设备SN码+客户姓名+身份证正反面+手机号码',
};

async function loadRules(q: any, tid: string) {
  const rows = await q.select().from(subsidyRules).where(eq(subsidyRules.tenantId, tid)).limit(1);
  if (!rows.length) return { id: null as string | null, tenantId: tid, ...RULES_DEFAULTS };
  return rows[0];
}

function rulesOut(r: any) {
  return {
    id: r.id,
    attachCheck: !!r.attachCheck,
    snCheck: !!r.snCheck,
    noPremium: !!r.noPremium,
    addressRequired: !!r.addressRequired,
    priceDiffRefund: !!r.priceDiffRefund,
    discountRefund: !!r.discountRefund,
    watermarkCamera: !!r.watermarkCamera,
    anomalyHours: num(r.anomalyHours),
    attachNote: r.attachNote,
  };
}

function computeSubsidy(policy: any, priceYuan: number): { subsidy: number; capped: boolean } {
  let sub =
    policy.mode === 'fixed' ? num(policy.fixedAmount) : round2((priceYuan * num(policy.rateBp)) / 10000);
  let capped = false;
  const cap = num(policy.capAmount);
  if (cap > 0 && sub > cap) {
    sub = cap;
    capped = true;
  }
  return { subsidy: round2(sub), capped };
}

function inValidity(validFrom: string, validTo: string, today: string): boolean {
  if (!today) return true;
  if (validFrom && today < validFrom) return false;
  if (validTo && today > validTo) return false;
  return true;
}

function productConfigMatches(c: any, productId: string | null, category: string): boolean {
  const targets = s(c.targets)
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (c.dimension === 'sku') return !!productId && targets.includes(productId);
  return !!category && targets.includes(category);
}

function policyOut(p: any) {
  return {
    id: p.id,
    name: p.name,
    subsidyType: p.subsidyType,
    mode: p.mode,
    ratePercent: round2(num(p.rateBp) / 100),
    fixedYuan: num(p.fixedAmount),
    capYuan: num(p.capAmount),
    categories: p.categories,
    validFrom: p.validFrom,
    validTo: p.validTo,
    perCustomerLimit: num(p.perCustomerLimit),
    active: !!p.active,
    createdAt: iso(p.createdAt),
  };
}

function methodOut(m: any) {
  return {
    id: m.id,
    cashierType: m.cashierType,
    name: m.name,
    invoiceProfileName: m.invoiceProfileName,
    barcodeCheck: !!m.barcodeCheck,
    active: !!m.active,
    createdAt: iso(m.createdAt),
  };
}

function configOut(c: any, today: string) {
  let effectStatus = 'effective';
  if (!c.active) effectStatus = 'disabled';
  else if (today && c.validFrom && today < c.validFrom) effectStatus = 'not_started';
  else if (today && c.validTo && today > c.validTo) effectStatus = 'expired';
  return {
    id: c.id,
    name: c.name,
    region: c.region,
    validFrom: c.validFrom,
    validTo: c.validTo,
    dimension: c.dimension,
    targets: c.targets,
    active: !!c.active,
    effectStatus,
    createdAt: iso(c.createdAt),
  };
}

function autoInvoiceOut(c: any) {
  return {
    id: c.id,
    templateName: c.templateName,
    autoMode: c.autoMode,
    invoiceType: c.invoiceType,
    invoiceTemplate: c.invoiceTemplate,
    cashierMethodId: c.cashierMethodId,
    cashierMethodName: c.cashierMethodName,
    productCategory: c.productCategory,
    active: !!c.active,
    createdAt: iso(c.createdAt),
  };
}

function attachReviewOf(atts: any[]): string {
  if (!atts.length) return 'none';
  if (atts.some((a) => a.reviewStatus === 'rejected')) return 'rejected';
  if (atts.every((a) => a.reviewStatus === 'approved')) return 'approved';
  return 'pending';
}

function orderOut(r: any, extra: any = {}) {
  return {
    id: r.id,
    storeId: r.storeId,
    storeName: extra.storeName ?? '',
    orderNo: r.orderNo,
    customerName: r.customerName,
    idCard: r.idCard,
    phone: r.phone,
    productId: r.productId,
    productName: r.productName,
    imei: r.imei,
    priceYuan: num(r.price),
    subsidyYuan: num(r.subsidyAmount),
    paidYuan: num(r.paidAmount),
    subsidyType: r.subsidyType,
    policyId: r.policyId,
    policyName: r.policyName,
    linkedOrderId: r.linkedOrderId,
    linkedOrderNo: extra.linkedOrderNo ?? '',
    cashierMethodId: r.cashierMethodId,
    cashierMethodName: r.cashierMethodName,
    cashierType: r.cashierType,
    settleStatus: r.settleStatus,
    declareStatus: r.declareStatus,
    address: r.address,
    staffName: r.staffName,
    status: r.status,
    rejectReason: r.rejectReason,
    billId: r.billId,
    accountId: r.accountId,
    note: r.note,
    attachCount: extra.attachCount ?? 0,
    attachReviewStatus: extra.attachReview ?? 'none',
    createdAt: iso(r.createdAt),
  };
}

/** 批量取订单的附件统计与门店名/关联单号，供列表与详情复用。 */
async function orderExtras(q: any, tid: string, orderRows: any[]) {
  const storeRows = await q.select().from(stores).where(eq(stores.tenantId, tid));
  const storeName = new Map(storeRows.map((x: any) => [x.id, x.name]));
  const ids = orderRows.map((r: any) => r.id);
  const attMap = new Map<string, any[]>();
  const orderNoMap = new Map<string, string>();
  if (ids.length) {
    const atts = await q
      .select()
      .from(subsidyAttachments)
      .where(inArray(subsidyAttachments.orderId, ids));
    for (const a of atts) {
      const list = attMap.get(a.orderId) ?? [];
      list.push(a);
      attMap.set(a.orderId, list);
    }
    const linkedIds = [...new Set(orderRows.map((r: any) => r.linkedOrderId).filter(Boolean))];
    if (linkedIds.length) {
      const linked = await q.select().from(orders).where(inArray(orders.id, linkedIds));
      for (const o of linked) orderNoMap.set(o.id, o.orderNo);
    }
  }
  return orderRows.map((r: any) => {
    const atts = attMap.get(r.id) ?? [];
    return orderOut(r, {
      storeName: storeName.get(r.storeId) ?? '',
      linkedOrderNo: r.linkedOrderId ? orderNoMap.get(r.linkedOrderId) ?? '' : '',
      attachCount: atts.length,
      attachReview: attachReviewOf(atts),
    });
  });
}

async function requireSubsidyOrder(q: any, tid: string, orderId: string) {
  const rows = await q
    .select()
    .from(subsidyOrders)
    .where(and(eq(subsidyOrders.id, orderId), eq(subsidyOrders.tenantId, tid)))
    .limit(1);
  if (!rows.length) fail('国补订单不存在', 404);
  return rows[0];
}

/* ---------------- 补贴政策 ---------------- */
subsidyRouter.get(
  '/list-subsidy-policies',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(subsidyPolicies)
      .where(eq(subsidyPolicies.tenantId, tid))
      .orderBy(desc(subsidyPolicies.createdAt));
    return res.json({ policies: rows.map(policyOut) });
  }),
);

subsidyRouter.post(
  '/save-subsidy-policy',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写政策名称');
    const mode = s(b.mode) || 'percent';
    if (mode !== 'percent' && mode !== 'fixed') fail('补贴方式只能是 percent 或 fixed');
    const ratePercent = yuan(b.ratePercent);
    if (ratePercent < 0 || ratePercent > 100) fail('补贴比例要在 0~100 之间');
    const values = {
      tenantId: tid,
      name,
      subsidyType: s(b.subsidyType),
      mode,
      rateBp: Math.round(ratePercent * 100),
      fixedAmount: yuan(b.fixedYuan).toFixed(2),
      capAmount: yuan(b.capYuan).toFixed(2),
      categories: s(b.categories),
      validFrom: s(b.validFrom),
      validTo: s(b.validTo),
      perCustomerLimit: Math.max(0, Math.floor(num(b.perCustomerLimit))),
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(subsidyPolicies)
        .set(values)
        .where(and(eq(subsidyPolicies.id, id), eq(subsidyPolicies.tenantId, tid)))
        .returning();
      if (!u) fail('政策不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(subsidyPolicies).values(values).returning();
      row = ins;
    }
    return res.json({ policy: policyOut(row) });
  }),
);

subsidyRouter.post(
  '/set-subsidy-policy-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '政策 id');
    const [u] = await db
      .update(subsidyPolicies)
      .set({ active: !!b.active })
      .where(and(eq(subsidyPolicies.id, id), eq(subsidyPolicies.tenantId, tid)))
      .returning();
    if (!u) fail('政策不存在', 404);
    return res.json({ ok: true });
  }),
);

subsidyRouter.post(
  '/calc-subsidy',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const policyId = reqId(b.policyId, '政策 id');
    const priceYuan = yuan(b.priceYuan);
    if (priceYuan <= 0) fail('商品原价要大于 0');
    const rows = await db
      .select()
      .from(subsidyPolicies)
      .where(and(eq(subsidyPolicies.id, policyId), eq(subsidyPolicies.tenantId, tid)))
      .limit(1);
    if (!rows.length) fail('政策不存在', 404);
    const policy = rows[0];
    if (!policy.active) fail('所选政策已停用');
    const { subsidy, capped } = computeSubsidy(policy, priceYuan);
    return res.json({
      subsidyYuan: subsidy,
      paidYuan: round2(priceYuan - subsidy),
      capped,
      capYuan: num(policy.capAmount),
    });
  }),
);

/* ---------------- 国补订单 ---------------- */
subsidyRouter.post(
  '/create-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const storeId = reqId(b.storeId, '门店 id');
    const customerName = s(b.customerName);
    if (!customerName) fail('请填写客户姓名');
    const idCard = s(b.idCard);
    if (!idCard) fail('请填写身份证号');
    const priceYuan = yuan(b.priceYuan);
    if (priceYuan <= 0) fail('商品原价要大于 0');
    // 有效期校验一律用服务端当天日期：不吃客户端 today、为空也不跳过校验
    const today = localDateStr();
    const productId = idOrNull(b.productId);
    const linkedOrderId = idOrNull(b.linkedOrderId);
    const cashierMethodId = idOrNull(b.cashierMethodId);

    const created = await db.transaction(async (tx) => {
      await mustStore(tx, storeId, tid);
      // 收银方式驱动：必须选已配置且启用的国补收银方式
      const methodRows = await tx
        .select()
        .from(subsidyCashierMethods)
        .where(and(eq(subsidyCashierMethods.tenantId, tid), eq(subsidyCashierMethods.active, true)));
      if (!methodRows.length) {
        fail('还没有配置任何国补收银方式，无法建国补订单。请先到「国补配置 → 国补收银方式」里新增并启用一个收银方式。');
      }
      const cashierMethod = cashierMethodId
        ? methodRows.find((m: any) => m.id === cashierMethodId) ?? null
        : null;
      if (!cashierMethod) fail('请选择一个已启用的国补收银方式：只有用了配置好的国补收款方式的订单才进入国补流程');
      // 国补订单规则（建单时生效）
      const rules = await loadRules(tx, tid);
      let imei = s(b.imei);
      // SN 校验：未填 SN 且有关联销售单时，先走下方构成校验并按销售单自动带出，带不出再拦截
      if (rules.snCheck && !imei && !linkedOrderId) fail('国补规则「SN校验」已开启：建单必须填写商品串号（SN）');
      if (rules.addressRequired && !s(b.address)) fail('国补规则「客户地址录入」已开启：建单必须填写客户地址');
      let productName = s(b.productName);
      let productCategory = '';
      if (productId) {
        const p = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, productId), eq(products.tenantId, tid)))
          .limit(1);
        if (!p.length) fail('所选商品不存在', 404);
        if (!productName) productName = `${p[0].name}${p[0].spec ? ` ${p[0].spec}` : ''}`;
        productCategory = p[0].category;
      }
      if (!productName) fail('请选择购买商品或填写商品名称');
      if (linkedOrderId) {
        const o = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.id, linkedOrderId), eq(orders.tenantId, tid)))
          .limit(1);
        if (!o.length) fail('关联的销售订单不存在', 404);
        // 国补硬限制（第三十批，对齐九讯云）：一单一份申报、只能 1 商品×1 件、禁赠品、禁运营商业务
        const linkedItems = await assertLinkedOrderFitsSubsidy(tx, tid, linkedOrderId, productId);
        // SN 自动带出（第三十批）：明细 SN 为空时，按关联销售单的出库串码（即采购入库 SN）带出
        if (!imei) {
          const itemSerials = String(linkedItems[0].serial ?? '')
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean);
          if (itemSerials.length === 1) {
            imei = itemSerials[0];
          } else {
            const sold = await tx
              .select()
              .from(serials)
              .where(and(eq(serials.tenantId, tid), eq(serials.orderId, linkedOrderId), eq(serials.productId, linkedItems[0].productId)));
            if (sold.length === 1) imei = sold[0].serial;
          }
        }
        if (rules.snCheck && !imei) fail('国补规则「SN校验」已开启：建单必须填写商品串号（SN），关联销售单也未能自动带出');
      }
      let policy: any = null;
      let subsidyType = s(b.subsidyType);
      let subsidyYuan: number;
      const policyId = idOrNull(b.policyId);
      if (policyId) {
        const rows = await tx
          .select()
          .from(subsidyPolicies)
          .where(and(eq(subsidyPolicies.id, policyId), eq(subsidyPolicies.tenantId, tid)))
          .limit(1);
        policy = rows[0] ?? null;
        if (!policy) fail('所选政策不存在', 404);
        if (!policy.active) fail('所选政策已停用，不能用于新订单');
        if (!inValidity(policy.validFrom, policy.validTo, today)) {
          fail(`政策「${policy.name}」不在有效期内（${policy.validFrom || '不限'} ~ ${policy.validTo || '不限'}）`);
        }
        if (s(policy.categories)) {
          const cats = s(policy.categories)
            .split(/[,，、]/)
            .map((x) => x.trim())
            .filter(Boolean);
          if (productCategory && !cats.includes(productCategory)) {
            fail(`政策「${policy.name}」只适用于：${cats.join('、')}，所选商品类别是「${productCategory}」`);
          }
        }
        if (!subsidyType) subsidyType = policy.subsidyType;
        if (b.subsidyYuan != null && b.subsidyYuan !== '') {
          subsidyYuan = yuan(b.subsidyYuan);
          // 手工补贴额不得绕过政策比例：上限 = 按政策算出的补贴额 min(比例/定额, 单件上限)
          const allowed = computeSubsidy(policy, priceYuan).subsidy;
          if (subsidyYuan > allowed) {
            fail(`补贴金额超过按政策计算的补贴额 ${allowed} 元（比例/定额与单件上限 ${num(policy.capAmount)} 元取低），请调低后再提交`);
          }
        } else {
          subsidyYuan = computeSubsidy(policy, priceYuan).subsidy;
        }
        // 限购校验：同一身份证 + 同一政策，已驳回/已取消的不占名额
        if (num(policy.perCustomerLimit) > 0) {
          const usedRows = await tx
            .select()
            .from(subsidyOrders)
            .where(
              and(
                eq(subsidyOrders.tenantId, tid),
                eq(subsidyOrders.policyId, policy.id),
                eq(subsidyOrders.idCard, idCard),
              ),
            );
          const activeUsed = usedRows.filter((u: any) => u.status !== 'rejected' && u.status !== 'cancelled').length;
          if (activeUsed >= num(policy.perCustomerLimit)) {
            fail(`该客户已享受政策「${policy.name}」${activeUsed} 次，达到每人限购 ${num(policy.perCustomerLimit)} 件，不能重复享受`);
          }
        }
      } else {
        if (b.subsidyYuan == null || b.subsidyYuan === '') fail('未选政策时请填写补贴金额');
        subsidyYuan = yuan(b.subsidyYuan);
      }
      if (subsidyYuan < 0 || subsidyYuan > priceYuan) fail('补贴金额不能超过商品原价');
      // 禁止溢价销售：补贴后售价（客户实付）不得高于原价，即补贴金额必须大于 0
      if (rules.noPremium && subsidyYuan <= 0) {
        fail('国补规则「禁止溢价销售」已开启：补贴后售价不得高于原价，本单补贴金额为 0，请核对政策或补贴金额');
      }
      // 补贴商品配置校验：有启用中的配置时，商品必须命中至少一条当前生效的配置
      const cfgRows = await tx
        .select()
        .from(subsidyProductConfigs)
        .where(and(eq(subsidyProductConfigs.tenantId, tid), eq(subsidyProductConfigs.active, true)));
      if (cfgRows.length > 0) {
        const effective = cfgRows.filter((c: any) => inValidity(c.validFrom, c.validTo, today));
        const hit = effective.some((c: any) => productConfigMatches(c, productId, productCategory));
        if (!hit) {
          fail(`商品「${productName}」不在补贴范围内：没有命中当前生效的补贴商品配置，请先核对「国补配置 → 补贴商品配置」`);
        }
      }
      const [row] = await tx
        .insert(subsidyOrders)
        .values({
          tenantId: tid,
          storeId,
          orderNo: orderNo('GB'),
          customerName,
          idCard,
          phone: s(b.phone),
          productId,
          productName,
          imei,
          price: priceYuan.toFixed(2),
          subsidyAmount: subsidyYuan.toFixed(2),
          paidAmount: round2(priceYuan - subsidyYuan).toFixed(2),
          subsidyType,
          policyId: policy ? policy.id : null,
          policyName: policy ? policy.name : '',
          linkedOrderId,
          cashierMethodId: cashierMethod.id,
          cashierMethodName: cashierMethod.name,
          cashierType: cashierMethod.cashierType,
          address: s(b.address),
          staffName: s(b.staffName),
          status: 'draft',
          note: s(b.note),
        })
        .returning();
      if (!row) fail('添加失败，请重试');
      return row;
    });
    const out = await orderExtras(db, tid, [created]);
    return res.json({ order: out[0] });
  }),
);

subsidyRouter.get(
  '/list-subsidy-orders',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(subsidyOrders.tenantId, tid)];
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(subsidyOrders.storeId, String(q.storeId)));
    if (s(q.status)) conds.push(eq(subsidyOrders.status, s(q.status)));
    if (s(q.cashierType)) conds.push(eq(subsidyOrders.cashierType, s(q.cashierType)));
    if (s(q.settleStatus)) conds.push(eq(subsidyOrders.settleStatus, s(q.settleStatus)));
    if (s(q.declareStatus)) conds.push(eq(subsidyOrders.declareStatus, s(q.declareStatus)));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(subsidyOrders.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(subsidyOrders.createdAt, new Date(toMs)));
    if (s(q.keyword)) {
      const kw = `%${s(q.keyword)}%`;
      conds.push(
        or(
          ilike(subsidyOrders.orderNo, kw),
          ilike(subsidyOrders.customerName, kw),
          ilike(subsidyOrders.phone, kw),
          ilike(subsidyOrders.idCard, kw),
          ilike(subsidyOrders.productName, kw),
          ilike(subsidyOrders.imei, kw),
          ilike(subsidyOrders.cashierMethodName, kw),
        ),
      );
    }
    const limit = Math.min(500, Math.max(1, Math.floor(num(q.limit) || 200)));
    const rows = await db
      .select()
      .from(subsidyOrders)
      .where(and(...conds))
      .orderBy(desc(subsidyOrders.createdAt))
      .limit(limit);
    let out = await orderExtras(db, tid, rows);
    if (s(q.attachReview)) out = out.filter((o: any) => o.attachReviewStatus === s(q.attachReview));
    return res.json({ orders: out });
  }),
);

subsidyRouter.post(
  '/submit-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const orderId = reqId((req.body || {}).orderId, '订单 id');
    await db.transaction(async (tx) => {
      const order = await requireSubsidyOrder(tx, tid, orderId);
      if (order.status !== 'draft') fail('只有待提交的订单可以提交');
      const rules = await loadRules(tx, tid);
      if (rules.attachCheck) {
        const atts = await tx
          .select({ kind: subsidyAttachments.kind })
          .from(subsidyAttachments)
          .where(and(eq(subsidyAttachments.tenantId, tid), eq(subsidyAttachments.orderId, order.id)));
        if (!atts.length) {
          fail(`国补规则「订单附件校验」已开启：附件不全的订单不能提交审核，请先上传附件（${rules.attachNote}）`);
        }
        if (!atts.some((a: any) => String(a.kind).includes('身份证'))) {
          fail(`国补规则「订单附件校验」已开启：附件里缺身份证照片，不能提交审核（${rules.attachNote}）`);
        }
      }
      await tx.update(subsidyOrders).set({ status: 'submitted' }).where(eq(subsidyOrders.id, order.id));
    });
    return res.json({ ok: true });
  }),
);

subsidyRouter.post(
  '/review-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '订单 id');
    const decision = s(b.decision);
    if (decision !== 'approve' && decision !== 'reject') fail('decision 只能是 approve 或 reject');
    const note = s(b.note);
    await db.transaction(async (tx) => {
      const order = await requireSubsidyOrder(tx, tid, orderId);
      // 驳回回退：已通过（approved）的订单可经本接口驳回退回 submitted，同步作废审核生成的应收单
      if (order.status === 'approved' && decision === 'reject') {
        if (order.billId) {
          const billRows = await tx
            .select()
            .from(finBills)
            .where(and(eq(finBills.id, order.billId), eq(finBills.tenantId, tid)))
            .limit(1);
          const bill = billRows[0];
          if (bill && bill.status !== 'voided') {
            // finBills 状态取值 open|settled|voided（finance.ts 作废口径：open 且无核销才可置 voided）
            if (bill.status !== 'open' || num(bill.settledAmount) > 0) {
              fail('这笔订单的补贴应收单已核销，不能驳回回退，请先到财务处理该应收单');
            }
            await tx.update(finBills).set({ status: 'voided' }).where(eq(finBills.id, bill.id));
          }
        }
        await tx
          .update(subsidyOrders)
          .set({ status: 'submitted', billId: null, rejectReason: '' })
          .where(eq(subsidyOrders.id, order.id));
        // 附件审核态同步回退：已通过的附件回到待审核，等重新审核时再判定
        await tx
          .update(subsidyAttachments)
          .set({ reviewStatus: 'pending', reviewNote: '' })
          .where(
            and(eq(subsidyAttachments.orderId, order.id), eq(subsidyAttachments.reviewStatus, 'approved')),
          );
        return;
      }
      if (order.status !== 'submitted') fail('只有已提交（待审核）的订单可以审核');
      if (decision === 'reject') {
        if (!note) fail('驳回必须填写原因');
        await tx
          .update(subsidyOrders)
          .set({ status: 'rejected', rejectReason: note })
          .where(eq(subsidyOrders.id, order.id));
        await tx
          .update(subsidyAttachments)
          .set({ reviewStatus: 'rejected', reviewNote: note })
          .where(
            and(eq(subsidyAttachments.orderId, order.id), eq(subsidyAttachments.reviewStatus, 'pending')),
          );
      } else {
        // 附件审核时规则同样生效：附件校验开启且附件不全时不能通过
        const rules = await loadRules(tx, tid);
        if (rules.attachCheck) {
          const atts = await tx
            .select({ kind: subsidyAttachments.kind })
            .from(subsidyAttachments)
            .where(and(eq(subsidyAttachments.tenantId, tid), eq(subsidyAttachments.orderId, order.id)));
          if (!atts.length || !atts.some((a: any) => String(a.kind).includes('身份证'))) {
            fail(`国补规则「订单附件校验」已开启：附件不全的订单不能审核通过（${rules.attachNote}）`);
          }
        }
        // 审核通过：补贴款记入财务应收（往来单位「国家补贴」），进入待结算
        const partnerId = await findOrCreatePartner(tx, tid, '国家补贴', 'customer');
        const [bill] = await tx
          .insert(finBills)
          .values({
            tenantId: tid,
            storeId: order.storeId,
            partnerId,
            partnerName: '国家补贴',
            kind: 'receivable',
            amount: num(order.subsidyAmount).toFixed(2),
            source: 'subsidy',
            sourceId: order.id,
            note: `国补订单 ${order.orderNo}${order.policyName ? ` · ${order.policyName}` : ''}`,
          })
          .returning();
        if (!bill) fail('生成补贴应收失败，请重试');
        await tx
          .update(subsidyOrders)
          .set({ status: 'approved', billId: bill.id, rejectReason: '' })
          .where(eq(subsidyOrders.id, order.id));
        await tx
          .update(subsidyAttachments)
          .set({ reviewStatus: 'approved', reviewNote: note })
          .where(
            and(eq(subsidyAttachments.orderId, order.id), eq(subsidyAttachments.reviewStatus, 'pending')),
          );
      }
    });
    return res.json({ ok: true });
  }),
);

subsidyRouter.post(
  '/receive-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '订单 id');
    const accountId = idOrNull(b.accountId);
    await db.transaction(async (tx) => {
      const order = await requireSubsidyOrder(tx, tid, orderId);
      if (order.status !== 'approved') fail('只有已审核（待结算）的订单可以标记到账');
      if (!order.billId) fail('这笔订单还没有生成补贴应收单');
      const bills = await tx
        .select()
        .from(finBills)
        .where(and(eq(finBills.id, order.billId), eq(finBills.tenantId, tid)))
        .limit(1);
      const bill = bills[0];
      if (!bill) fail('对应的财务应收单不存在', 404);
      // 应收单非 open 时不再静默跳过：只有已全额核销才放行，未核销完一律拦截报错
      if (bill.status !== 'open' && num(bill.settledAmount) < num(bill.amount)) {
        fail(`对应的财务应收单状态异常（当前 ${bill.status}，已核销 ${num(bill.settledAmount)} 元 / 应收 ${num(bill.amount)} 元），不能标记到账，请先到财务处理`);
      }
      if (bill.status === 'open') {
        const remaining = round2(num(bill.amount) - num(bill.settledAmount));
        if (remaining > 0) {
          const [w] = await tx
            .insert(finWriteoffs)
            .values({
              tenantId: tid,
              billId: bill.id,
              accountId,
              amount: remaining.toFixed(2),
              note: `国补订单 ${order.orderNo} 补贴到账`,
            })
            .returning();
          if (!w) fail('核销失败，请重试');
          await tx
            .update(finBills)
            .set({ settledAmount: num(bill.amount).toFixed(2), status: 'settled' })
            .where(eq(finBills.id, bill.id));
          await postFlow(tx, {
            tenantId: tid,
            storeId: order.storeId,
            accountId,
            category: '国补到账',
            direction: 'in',
            amount: remaining,
            sourceType: 'subsidy',
            sourceId: order.id,
            remark: `补贴到账核销${order.policyName ? ` · ${order.policyName}` : ''}`,
          });
        }
      }
      await tx
        .update(subsidyOrders)
        .set({ status: 'received', accountId, settleStatus: 'settled' })
        .where(eq(subsidyOrders.id, order.id));
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 附件查询 ---------------- */
subsidyRouter.get(
  '/list-subsidy-attachments',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const orderId = reqId((req.query as any).orderId, '订单 id');
    await requireSubsidyOrder(db, tid, orderId);
    const rows = await db
      .select()
      .from(subsidyAttachments)
      .where(and(eq(subsidyAttachments.tenantId, tid), eq(subsidyAttachments.orderId, orderId)))
      .orderBy(desc(subsidyAttachments.createdAt));
    return res.json({
      attachments: rows.map((r: any) => ({
        id: r.id,
        orderId: r.orderId,
        kind: r.kind,
        fileName: r.fileName,
        blobKey: r.blobKey,
        url: r.blobKey,
        reviewStatus: r.reviewStatus,
        reviewNote: r.reviewNote,
        createdAt: iso(r.createdAt),
        has_file: uploadExists(r.blobKey),
        file_url: `/api/subsidy/attachment-file?id=${r.id}`,
      })),
    });
  }),
);

/* ---------------- 附件上传/预览/删除（第九批：本地存储，登录鉴权） ---------------- */

const ATTACH_KINDS = ['发票照片', '身份证照片', '旧机回收证明', '其他'];

subsidyRouter.post(
  '/add-subsidy-attachment',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body ?? {};
    const orderId = reqId(b.orderId, '订单 id');
    const attachOrder = await requireSubsidyOrder(db, tid, orderId);
    // 附件事后增删门禁：审核通过/已到账后附件已定版，禁止再新增
    if (attachOrder.status === 'approved' || attachOrder.status === 'received') {
      fail('订单已审核通过，附件已定版，不能再新增附件；如需增补请先驳回回退后再操作');
    }
    const kind = ATTACH_KINDS.includes(s(b.kind)) ? s(b.kind) : '其他';
    const dataBase64 = s(b.dataBase64 || b.data_base64);
    if (!dataBase64) fail('请选择要上传的图片文件');
    const buf = Buffer.from(dataBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buf.length === 0) fail('文件内容为空');
    if (buf.length > 10 * 1024 * 1024) fail('单个文件不能超过 10MB');
    let ext = '';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = '.jpg';
    else if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ext = '.png';
    else fail('只支持 jpg / png 图片');
    const key = saveUpload('subsidy', tid, ext, buf);
    const fileName = s(b.fileName || b.file_name) || `附件${ext}`;
    const [row] = await db
      .insert(subsidyAttachments)
      .values({ tenantId: tid, orderId, kind, blobKey: key, fileName, reviewStatus: 'pending' })
      .returning();
    return res.json({
      attachment: {
        id: row.id,
        orderId: row.orderId,
        kind: row.kind,
        fileName: row.fileName,
        reviewStatus: row.reviewStatus,
        reviewNote: row.reviewNote,
        createdAt: iso(row.createdAt),
        has_file: true,
        file_url: `/api/subsidy/attachment-file?id=${row.id}`,
      },
    });
  }),
);

subsidyRouter.get(
  '/attachment-file',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const id = reqId((req.query as any).id, '附件 id');
    const [row] = await db
      .select()
      .from(subsidyAttachments)
      .where(and(eq(subsidyAttachments.tenantId, tid), eq(subsidyAttachments.id, id)))
      .limit(1);
    if (!row) fail('附件不存在', 404);
    const abs = resolveUploadPath(row.blobKey);
    if (!uploadExists(row.blobKey)) fail('附件文件不存在（可能已被清理）', 404);
    return res.sendFile(abs);
  }),
);

subsidyRouter.post(
  '/delete-subsidy-attachment',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body ?? {};
    const id = reqId(b.attachmentId ?? b.id, '附件 id');
    const [row] = await db
      .select()
      .from(subsidyAttachments)
      .where(and(eq(subsidyAttachments.tenantId, tid), eq(subsidyAttachments.id, id)))
      .limit(1);
    if (!row) fail('附件不存在', 404);
    // 附件事后增删门禁：订单提交后附件进入审核链，禁止删除；通过/到账后更不允许
    const delOrder = await requireSubsidyOrder(db, tid, row.orderId);
    if (delOrder.status === 'approved' || delOrder.status === 'received') {
      fail('订单已审核通过，附件已定版，不能删除附件；如需调整请先驳回回退后再操作');
    }
    if (delOrder.status === 'submitted') {
      fail('订单已提交审核，附件不能删除；如需调整请先驳回或退回草稿后再操作');
    }
    deleteUpload(row.blobKey);
    await db.delete(subsidyAttachments).where(eq(subsidyAttachments.id, id));
    return res.json({ ok: true });
  }),
);

subsidyRouter.get(
  '/get-subsidy-stats',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const q = req.query as any;
    const conds: any[] = [eq(subsidyOrders.tenantId, tid)];
    if (q.storeId && String(q.storeId) !== 'all') conds.push(eq(subsidyOrders.storeId, String(q.storeId)));
    const fromMs = num(q.fromMs);
    const toMs = num(q.toMs);
    if (fromMs > 0) conds.push(gte(subsidyOrders.createdAt, new Date(fromMs)));
    if (toMs > 0) conds.push(lte(subsidyOrders.createdAt, new Date(toMs)));
    const rows = await db.select().from(subsidyOrders).where(and(...conds));
    const sum = (list: any[], key: string) => round2(list.reduce((a, r) => a + num(r[key]), 0));
    const byStoreMap = new Map<string, any>();
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const storeName = new Map(storeRows.map((x: any) => [x.id, x.name]));
    for (const r of rows) {
      const k = r.storeId;
      const cur = byStoreMap.get(k) ?? {
        storeId: k,
        storeName: storeName.get(k) ?? '',
        orderCount: 0,
        subsidyYuan: 0,
        receivedYuan: 0,
        pendingYuan: 0,
      };
      cur.orderCount += 1;
      cur.subsidyYuan = round2(cur.subsidyYuan + num(r.subsidyAmount));
      if (r.status === 'received') cur.receivedYuan = round2(cur.receivedYuan + num(r.subsidyAmount));
      if (r.status === 'approved') cur.pendingYuan = round2(cur.pendingYuan + num(r.subsidyAmount));
      byStoreMap.set(k, cur);
    }
    return res.json({
      orderCount: rows.length,
      subsidyYuan: sum(rows, 'subsidyAmount'),
      receivedYuan: sum(rows.filter((r: any) => r.status === 'received'), 'subsidyAmount'),
      pendingYuan: sum(rows.filter((r: any) => r.status === 'approved'), 'subsidyAmount'),
      paidYuan: sum(rows, 'paidAmount'),
      draftCount: rows.filter((r: any) => r.status === 'draft').length,
      submittedCount: rows.filter((r: any) => r.status === 'submitted').length,
      approvedCount: rows.filter((r: any) => r.status === 'approved').length,
      receivedCount: rows.filter((r: any) => r.status === 'received').length,
      rejectedCount: rows.filter((r: any) => r.status === 'rejected').length,
      byStore: [...byStoreMap.values()],
    });
  }),
);

/* ---------------- 国补收银方式 ---------------- */
subsidyRouter.get(
  '/list-subsidy-cashier-methods',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(subsidyCashierMethods)
      .where(eq(subsidyCashierMethods.tenantId, tid))
      .orderBy(desc(subsidyCashierMethods.createdAt));
    return res.json({ methods: rows.map(methodOut) });
  }),
);

subsidyRouter.post(
  '/save-subsidy-cashier-method',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const cashierType = s(b.cashierType);
    if (!cashierType) fail('请填写收银类型');
    const name = s(b.name);
    if (!name) fail('请填写收银方式名称');
    const values = {
      tenantId: tid,
      cashierType,
      name,
      invoiceProfileName: s(b.invoiceProfileName),
      barcodeCheck: !!b.barcodeCheck,
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(subsidyCashierMethods)
        .set(values)
        .where(and(eq(subsidyCashierMethods.id, id), eq(subsidyCashierMethods.tenantId, tid)))
        .returning();
      if (!u) fail('收银方式不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(subsidyCashierMethods).values(values).returning();
      row = ins;
    }
    return res.json({ method: methodOut(row) });
  }),
);

subsidyRouter.post(
  '/set-subsidy-cashier-method-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '收银方式 id');
    const [u] = await db
      .update(subsidyCashierMethods)
      .set({ active: !!b.active })
      .where(and(eq(subsidyCashierMethods.id, id), eq(subsidyCashierMethods.tenantId, tid)))
      .returning();
    if (!u) fail('收银方式不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 国补订单规则 ---------------- */
subsidyRouter.get(
  '/get-subsidy-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rules = await loadRules(db, tid);
    return res.json({ rules: rulesOut(rules) });
  }),
);

subsidyRouter.post(
  '/save-subsidy-rules',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const anomalyHours = Math.floor(num(b.anomalyHours));
    if (anomalyHours < 1 || anomalyHours > 8760) fail('异常标记时间要在 1~8760 小时之间');
    const attachNote = s(b.attachNote);
    if (!attachNote) fail('请填写附件上传说明');
    const values = {
      tenantId: tid,
      attachCheck: !!b.attachCheck,
      snCheck: !!b.snCheck,
      noPremium: !!b.noPremium,
      addressRequired: !!b.addressRequired,
      priceDiffRefund: !!b.priceDiffRefund,
      discountRefund: !!b.discountRefund,
      watermarkCamera: !!b.watermarkCamera,
      anomalyHours,
      attachNote,
    };
    const existing = await db.select().from(subsidyRules).where(eq(subsidyRules.tenantId, tid)).limit(1);
    let row: any;
    if (existing.length) {
      const [u] = await db
        .update(subsidyRules)
        .set(values)
        .where(eq(subsidyRules.id, existing[0].id))
        .returning();
      row = u;
    } else {
      const [ins] = await db.insert(subsidyRules).values(values).returning();
      row = ins;
    }
    return res.json({ rules: rulesOut(row) });
  }),
);

/* ---------------- 补贴商品配置 ---------------- */
subsidyRouter.get(
  '/list-subsidy-product-configs',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const today = s((req.query as any).today);
    const rows = await db
      .select()
      .from(subsidyProductConfigs)
      .where(eq(subsidyProductConfigs.tenantId, tid))
      .orderBy(desc(subsidyProductConfigs.createdAt));
    return res.json({ configs: rows.map((r: any) => configOut(r, today)) });
  }),
);

subsidyRouter.post(
  '/save-subsidy-product-config',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = s(b.name);
    if (!name) fail('请填写配置名称');
    const dimension = s(b.dimension) || 'category';
    if (dimension !== 'category' && dimension !== 'sku') fail('维度只能是 category 或 sku');
    const targets = s(b.targets);
    if (!targets) fail('请填写适用商品或分类');
    const values = {
      tenantId: tid,
      name,
      region: s(b.region),
      validFrom: s(b.validFrom),
      validTo: s(b.validTo),
      dimension,
      targets,
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(subsidyProductConfigs)
        .set(values)
        .where(and(eq(subsidyProductConfigs.id, id), eq(subsidyProductConfigs.tenantId, tid)))
        .returning();
      if (!u) fail('配置不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(subsidyProductConfigs).values(values).returning();
      row = ins;
    }
    return res.json({ config: configOut(row, '') });
  }),
);

subsidyRouter.post(
  '/set-subsidy-product-config-active',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const id = reqId(b.id, '配置 id');
    const [u] = await db
      .update(subsidyProductConfigs)
      .set({ active: !!b.active })
      .where(and(eq(subsidyProductConfigs.id, id), eq(subsidyProductConfigs.tenantId, tid)))
      .returning();
    if (!u) fail('配置不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 自动开票配置（仅作记录，不自动对外开票） ---------------- */
subsidyRouter.get(
  '/list-subsidy-auto-invoice-configs',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(subsidyAutoInvoiceConfigs)
      .where(eq(subsidyAutoInvoiceConfigs.tenantId, tid))
      .orderBy(desc(subsidyAutoInvoiceConfigs.createdAt));
    return res.json({ configs: rows.map(autoInvoiceOut) });
  }),
);

subsidyRouter.post(
  '/save-subsidy-auto-invoice-config',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const templateName = s(b.templateName);
    if (!templateName) fail('请填写模板名称');
    const autoMode = s(b.autoMode) || 'none';
    if (autoMode !== 'auto' && autoMode !== 'none') fail('自动开票设置只能是 auto 或 none');
    const cashierMethodId = idOrNull(b.cashierMethodId);
    let cashierMethodName = '';
    if (cashierMethodId) {
      const m = await db
        .select()
        .from(subsidyCashierMethods)
        .where(and(eq(subsidyCashierMethods.id, cashierMethodId), eq(subsidyCashierMethods.tenantId, tid)))
        .limit(1);
      if (!m.length) fail('所选国补收银方式不存在', 404);
      cashierMethodName = m[0].name;
    }
    const values = {
      tenantId: tid,
      templateName,
      autoMode,
      invoiceType: s(b.invoiceType),
      invoiceTemplate: s(b.invoiceTemplate),
      cashierMethodId,
      cashierMethodName,
      productCategory: s(b.productCategory),
    };
    const id = idOrNull(b.id);
    let row: any;
    if (id) {
      const [u] = await db
        .update(subsidyAutoInvoiceConfigs)
        .set(values)
        .where(and(eq(subsidyAutoInvoiceConfigs.id, id), eq(subsidyAutoInvoiceConfigs.tenantId, tid)))
        .returning();
      if (!u) fail('配置不存在', 404);
      row = u;
    } else {
      const [ins] = await db.insert(subsidyAutoInvoiceConfigs).values(values).returning();
      row = ins;
    }
    return res.json({ config: autoInvoiceOut(row) });
  }),
);

subsidyRouter.post(
  '/delete-subsidy-auto-invoice-config',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const id = reqId((req.body || {}).id, '配置 id');
    const [d] = await db
      .delete(subsidyAutoInvoiceConfigs)
      .where(and(eq(subsidyAutoInvoiceConfigs.id, id), eq(subsidyAutoInvoiceConfigs.tenantId, tid)))
      .returning();
    if (!d) fail('配置不存在', 404);
    return res.json({ ok: true });
  }),
);

/* ---------------- 结算/申报进度 ---------------- */
subsidyRouter.post(
  '/set-subsidy-order-progress',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const orderId = reqId(b.orderId, '订单 id');
    const settleStatus = b.settleStatus != null ? s(b.settleStatus) : null;
    const declareStatus = b.declareStatus != null ? s(b.declareStatus) : null;
    if (settleStatus && !['unsettled', 'settling', 'settled'].includes(settleStatus)) {
      fail('结算状态只能是 unsettled / settling / settled');
    }
    if (declareStatus && !['undeclared', 'declared', 'passed', 'failed'].includes(declareStatus)) {
      fail('申报状态只能是 undeclared / declared / passed / failed');
    }
    const order = await requireSubsidyOrder(db, tid, orderId);
    // 结算状态：settled 只能由 receive 到账流程产生，本接口禁止直接置位
    if (settleStatus === 'settled') {
      fail('结算状态不能在此直接置为已结算，只能通过补贴到账（标记到账）流程产生');
    }
    if (settleStatus && order.status !== 'approved' && order.status !== 'received') {
      fail('只有已审核通过或已到账的订单才能设置结算进度');
    }
    // 申报状态只许单向推进：undeclared → declared → passed/failed；同态重复设置幂等放行，回退/跳级报错
    if (declareStatus) {
      const cur = s(order.declareStatus) || 'undeclared';
      if (declareStatus !== cur) {
        const allowedNext: Record<string, string[]> = {
          undeclared: ['declared'],
          declared: ['passed', 'failed'],
          passed: [],
          failed: [],
        };
        if (!(allowedNext[cur] ?? []).includes(declareStatus)) {
          fail(`申报状态不能从「${cur}」改为「${declareStatus}」，只允许按 未申报→已申报→通过/不通过 单向推进`);
        }
      }
    }
    const patch: any = {};
    if (settleStatus) patch.settleStatus = settleStatus;
    if (declareStatus) patch.declareStatus = declareStatus;
    if (Object.keys(patch).length) {
      await db.update(subsidyOrders).set(patch).where(eq(subsidyOrders.id, order.id));
    }
    return res.json({ ok: true });
  }),
);

/* ---------------- 全平台国补汇总（仅超级管理员） ---------------- */
subsidyRouter.get(
  '/get-platform-subsidy-stats',
  requireSuper,
  wrap(async (_req: Request, res: Response) => {
    const allTenants = await db.select().from(tenants);
    const allOrders = await db.select().from(subsidyOrders);
    const perTenant = allTenants.map((t: any) => {
      const rows = allOrders.filter((o: any) => o.tenantId === t.id);
      const sum = (list: any[]) => round2(list.reduce((a, r) => a + num(r.subsidyAmount), 0));
      return {
        tenantId: t.id,
        tenantName: t.name,
        orderCount: rows.length,
        subsidyYuan: sum(rows),
        receivedYuan: sum(rows.filter((r: any) => r.status === 'received')),
        pendingYuan: sum(rows.filter((r: any) => r.status === 'approved')),
      };
    });
    const total = (key: string) => round2(perTenant.reduce((a, r) => a + num((r as any)[key]), 0));
    return res.json({
      totalCount: perTenant.reduce((a, r) => a + r.orderCount, 0),
      totalSubsidyYuan: total('subsidyYuan'),
      totalReceivedYuan: total('receivedYuan'),
      totalPendingYuan: total('pendingYuan'),
      tenants: perTenant,
    });
  }),
);

/* ---------------- 驳回退回重提 ---------------- */
subsidyRouter.post(
  '/return-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body ?? {};
    const orderId = reqId(b.orderId ?? b.id, '订单 id');
    await db.transaction(async (tx) => {
      const order = await requireSubsidyOrder(tx, tid, orderId);
      if (order.status !== 'rejected') fail('只有已驳回的国补订单可以退回重提');
      // 退回草稿重提：主状态回 draft，驳回原因与附件审核态一并重置，避免驳回成为死单
      await tx
        .update(subsidyOrders)
        .set({ status: 'draft', rejectReason: '' })
        .where(eq(subsidyOrders.id, order.id));
      await tx
        .update(subsidyAttachments)
        .set({ reviewStatus: 'pending', reviewNote: '' })
        .where(eq(subsidyAttachments.orderId, order.id));
    });
    const order = await requireSubsidyOrder(db, tid, orderId);
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'edit',
      targetType: 'subsidy_order',
      targetId: order.id,
      summary: `国补订单 ${order.orderNo} 驳回退回草稿重提`,
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 单据编辑/取消（第十一批） ---------------- */

subsidyRouter.post(
  '/update-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body ?? {};
    const orderId = reqId(b.orderId ?? b.id, '订单 id');
    const order = await requireSubsidyOrder(db, tid, orderId);
    const set: any = {};
    if (b.customerName != null) set.customerName = s(b.customerName);
    if (b.phone != null) set.phone = s(b.phone);
    if (b.address != null) set.address = s(b.address);
    if (b.note != null) set.note = s(b.note);
    if (!Object.keys(set).length) fail('没有要修改的字段');
    await db.update(subsidyOrders).set(set).where(eq(subsidyOrders.id, order.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'edit',
      targetType: 'subsidy_order',
      targetId: order.id,
      summary: `编辑国补订单 ${order.orderNo} 非关键字段：${Object.keys(set).join('、')}`,
    });
    return res.json({ ok: true });
  }),
);

subsidyRouter.post(
  '/cancel-subsidy-order',
  wrap(async (req: Request, res: Response) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body ?? {};
    const orderId = reqId(b.orderId ?? b.id, '订单 id');
    const order = await requireSubsidyOrder(db, tid, orderId);
    if (order.status === 'received') fail('国补款已到账核销，不能取消；如需处理请走财务冲账');
    if (order.status === 'approved') fail('国补订单已审核通过，不能直接取消；请先驳回后再取消');
    if (order.status === 'rejected') fail('国补订单已驳回，无需取消');
    if ((order as any).status === 'cancelled') fail('国补订单已取消');
    await db.update(subsidyOrders).set({ status: 'cancelled' }).where(eq(subsidyOrders.id, order.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: (req as any).user?.accountId ?? null,
      action: 'cancel',
      targetType: 'subsidy_order',
      targetId: order.id,
      summary: `取消国补订单 ${order.orderNo}（原状态 ${order.status}）`,
    });
    return res.json({ ok: true });
  }),
);
