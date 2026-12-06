import bcrypt from 'bcryptjs';
import { and, desc, eq, gte, ilike, inArray, lte, ne, or, sql } from 'drizzle-orm';
import express, { Request, Response } from 'express';
import {
  assertStoreInTenant,
  checkPassword,
  createSession,
  effectiveTenantId,
  err,
  hashPassword,
  loadSession,
  num,
  parsePermissions,
  parseStoreIdList,
  requireAuth,
  requireSuper,
  requireTenant,
  round2,
  scopeStoreId,
  scopeStoreIds,
  storeInScope,
  SESSION_COOKIE,
  tenantName,
} from './auth';
import { db, pool } from './db';
import {
  accounts,
  costAdjustments,
  finAccounts,
  finDeposits,
  finFlows,
  memberBalanceFlows,
  memberMultiplierEvents,
  memberPointsFlows,
  memberRechargeRules,
  memberTiers,
  members,
  tenantSettings,
  mktBookings,
  mktFlashRecords,
  mktFlashSales,
  mktMemberCoupons,
  orderItems,
  opLogs,
  orderReturnItems,
  orderReturns,
  orders,
  products,
  purchaseItems,
  purchaseReturnItems,
  purchaseReturns,
  purchases,
  recycleCancelFeedbacks,
  recycleOrders,
  recycleStock,
  regions,
  returnOrders,
  roles,
  serials,
  serialStatusEvents,
  stocktakeItems,
  stocktakeOrders,
  staff,
  stock,
  storeAvgCosts,
  stockMovements,
  stores,
  tenants,
  tradeIns,
  transferOrders,
} from './db/schema';
import {
  assertNoActiveSubsidyOrder,
  assertSerialFormat,
  allocateSerials,
  displayNoSale,
  displayNoTransfer,
  getTenantSettingValue,
  assertSerialNoDupInBatch,
  assertSerialsNotArchived,
  fail,
  normalizeSerial,
  postFlow,
  serialStatusLabel,
  setSerialBizStatus,
  writeOpLog,
} from './routes/common';
import {
  applyBookingPickup,
  applyGiftRulesForOrder,
  applyNewMemberRewards,
  calcCouponDiscountYuan,
  couponProductIds,
  getActiveFlashForProducts,
  markMemberCouponUsed,
  marketingRouter,
  recordFlashSale,
  validateMemberCouponForCheckout,
} from './routes/marketing';
import { aftersalesRouter } from './routes/aftersales';
import { assetsRouter } from './routes/assets';
import { carrierRouter } from './routes/carrier';
import { distributionRouter } from './routes/distribution';
import { financeRouter } from './routes/finance';
import { inventoryExtRouter } from './routes/inventory-ext';
import { memberExtRouter } from './routes/member-ext';
import { opsRouter } from './routes/ops';
import { purchaseRouter } from './routes/purchase';
import { recycleRouter } from './routes/recycle';
import { reportsRouter } from './routes/reports';
import { subsidyRouter } from './routes/subsidy';

const router = express.Router();
const wrap = (fn: (req: Request, res: Response) => Promise<any>) => (req: Request, res: Response) =>
  fn(req, res).catch((e: any) => {
    console.error(e);
    if (res.headersSent) return;
    if (e?.status) return err(res, e.status, e.message || '请求失败');
    // 未知错误不回显原始 message（第二十九批）：DrizzleQueryError 的 message 含完整 SQL，不能漏给前端。
    // 按 PG 错误码给可读提示：唯一冲突 23505、外键 23503、参数格式 22P02（如非法 uuid）→ 400。
    const code = e?.code ?? e?.cause?.code;
    if (code === '23505') return err(res, 500, '数据重复，请检查后重试');
    if (code === '23503') return err(res, 500, '关联数据不存在或已被删除，请刷新后重试');
    if (code === '22P02') return err(res, 400, '参数格式不正确');
    return err(res, 500, '服务器错误，请稍后重试');
  });

function isBalancePay(payMethod?: string) {
  return payMethod === 'balance' || payMethod === '余额' || payMethod === 'member_balance' || payMethod === '会员余额';
}
function todayRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
function monthRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { start, end };
}
function orderNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `XS${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}
function transferNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `DB${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}
function returnNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `TH${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}
function stockReturnNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `TK${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}
function purchaseReturnNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `TG${ymd}-${String(Math.floor(100000 + Math.random() * 900000))}`;
}

/** 总仓（第十四批）：每商户一个，系统自动建（懒建）；总仓不对外营业，只参与库存与单据流转。 */
async function ensureWarehouse(tid: string): Promise<any> {
  const rows = await db.select().from(stores).where(and(eq(stores.tenantId, tid), eq(stores.isWarehouse, true))).limit(1);
  if (rows.length) return rows[0];
  const [w] = await db.insert(stores).values({ tenantId: tid, name: '总仓', isWarehouse: true, active: true }).returning();
  return w;
}

/** 被待确认调拨单/退库单占用的串码集合（防同一台货重复发起单据）。 */
async function lockedSerialSet(tid: string): Promise<Set<string>> {
  const out = new Set<string>();
  const t = await db.select().from(transferOrders).where(and(eq(transferOrders.tenantId, tid), eq(transferOrders.status, 'pending')));
  for (const o of t) for (const s of parseSerialList(o.serials)) out.add(s);
  const r = await db.select().from(returnOrders).where(and(eq(returnOrders.tenantId, tid), eq(returnOrders.status, 'pending')));
  for (const o of r) for (const s of parseSerialList(o.serials)) out.add(s);
  return out;
}
async function storeNameOf(storeId: string | null): Promise<string | null> {
  if (!storeId) return null;
  const rows = await db.select().from(stores).where(eq(stores.id, storeId)).limit(1);
  return rows.length ? rows[0].name : null;
}

/** 服务端本地日期 YYYY-MM-DD（券有效期校验用）。 */
function localDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 券适用金额基数：全场=整单小计；指定商品（多选）/品类/品牌=对应行金额（与 marketing.ts 的 calcCouponDiscountYuan 同口径）。 */
function couponBase(coupon: any, lines: { productId: string; category: string; brand?: string; qty: number; priceYuan: number }[]): number {
  let base = 0;
  if (coupon.scope === 'product') {
    const ids = new Set(couponProductIds(coupon));
    base = lines.filter((i) => ids.has(i.productId)).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else if (coupon.scope === 'category') {
    base = lines.filter((i) => i.category === coupon.category).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else if (coupon.scope === 'brand') {
    base = lines.filter((i) => (i.brand ?? '') === (coupon.brand ?? '')).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else {
    base = lines.reduce((a, i) => a + i.priceYuan * i.qty, 0);
  }
  return round2(base);
}

/** 按支付方式找同类型资金账户（附录 C：按支付方式找同类型资金账户）；找不到时返回 undefined，走默认账户。 */
async function accountIdForPayMethod(tx: any, tid: string, payMethod?: string): Promise<string | undefined> {
  const kindMap: Record<string, string> = {
    cash: '现金',
    现金: '现金',
    wechat: '微信',
    微信: '微信',
    alipay: '支付宝',
    支付宝: '支付宝',
    bank: '银行卡',
    银行卡: '银行卡',
    card: '银行卡',
    刷卡: '银行卡',
  };
  const kind = kindMap[String(payMethod || '').trim()];
  if (!kind) return undefined;
  const rows = await tx
    .select()
    .from(finAccounts)
    .where(and(eq(finAccounts.tenantId, tid), eq(finAccounts.kind, kind), eq(finAccounts.active, true)))
    .limit(1);
  return rows.length ? rows[0].id : undefined;
}

/* ---------------- 认证 ---------------- */
router.get(
  '/auth/state',
  wrap(async (req, res) => {
    const count = await db.select({ c: sql<number>`count(*)` }).from(accounts);
    const initialized = num(count[0]?.c) > 0;
    const { loadSession } = await import('./auth');
    const user = await loadSession(req);
    if (!user) return res.json({ initialized, loggedIn: false });
    return res.json({
      initialized,
      loggedIn: true,
      user: {
        username: user.username,
        role: user.role,
        tenantId: user.tenantId,
        tenantName: await tenantName(user.tenantId),
        storeId: user.storeId,
        storeName: await storeNameOf(user.storeId),
        roleId: user.roleId,
        permissions: user.permissions,
        extraStoreIds: user.extraStoreIds,
        expiresAt: user.expiresAt,
        viewingTenantId: user.viewingTenantId,
      },
    });
  }),
);

router.post(
  '/auth/setup',
  wrap(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return err(res, 400, '请输入用户名和密码');
    const count = await db.select({ c: sql<number>`count(*)` }).from(accounts);
    if (num(count[0]?.c) > 0) return err(res, 400, '系统已初始化');
    const [acc] = await db
      .insert(accounts)
      .values({ tenantId: null, username, passwordHash: await hashPassword(password), role: 'super_admin' })
      .returning();
    await createSession(res, { id: acc.id, role: acc.role, tenant_id: acc.tenantId });
    return res.json({ username: acc.username, role: acc.role, tenantId: null, tenantName: null, viewingTenantId: null });
  }),
);

/* 账号绑定的角色权限（第七批）：角色停用/不属于本商户时视为未绑定。 */
async function permissionsOfAccount(acc: { roleId: string | null; tenantId: string | null }) {
  if (!acc.roleId) return null;
  const rr = await db.select().from(roles).where(eq(roles.id, acc.roleId)).limit(1);
  if (!rr.length || !rr[0].active || rr[0].tenantId !== acc.tenantId) return null;
  return parsePermissions(rr[0].permissions);
}

router.post(
  '/auth/login',
  wrap(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return err(res, 401, '账号或密码不正确');
    const rows = await db.select().from(accounts).where(eq(accounts.username, username)).limit(1);
    if (!rows.length) return err(res, 401, '账号或密码不正确');
    if (!(await checkPassword(password, rows[0].passwordHash))) return err(res, 401, '账号或密码不正确');
    if (rows[0].active === false) return err(res, 401, '账号已停用，请联系商户管理员');
    if (rows[0].expiresAt && rows[0].expiresAt.getTime() <= Date.now()) return err(res, 401, '账号已到期，请联系商户管理员');
    await createSession(res, { id: rows[0].id, role: rows[0].role, tenant_id: rows[0].tenantId });
    return res.json({
      username: rows[0].username,
      role: rows[0].role,
      tenantId: rows[0].tenantId,
      tenantName: await tenantName(rows[0].tenantId),
      storeId: rows[0].storeId ?? null,
      storeName: await storeNameOf(rows[0].storeId ?? null),
      roleId: rows[0].roleId ?? null,
      permissions: await permissionsOfAccount(rows[0]),
      extraStoreIds: parseStoreIdList(rows[0].extraStoreIds),
      expiresAt: rows[0].expiresAt ? rows[0].expiresAt.toISOString() : null,
      viewingTenantId: null,
    });
  }),
);

router.post(
  '/auth/change-password',
  requireAuth,
  wrap(async (req, res) => {
    const { oldPassword, newPassword } = req.body || {};
    if (!oldPassword || !newPassword) return err(res, 400, '请填写原密码和新密码');
    const rows = await db.select().from(accounts).where(eq(accounts.id, req.user!.accountId)).limit(1);
    if (!rows.length) return err(res, 401, '请先登录');
    if (!(await checkPassword(oldPassword, rows[0].passwordHash))) return err(res, 401, '原密码不正确');
    await db.update(accounts).set({ passwordHash: await hashPassword(newPassword) }).where(eq(accounts.id, req.user!.accountId));
    return res.json({ ok: true });
  }),
);

router.post(
  '/auth/logout',
  wrap(async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await db.delete((await import('./db/schema')).sessions).where(eq((await import('./db/schema')).sessions.token, token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return res.json({ ok: true });
  }),
);

/* ---------------- 超级管理员 / 平台 ---------------- */
router.use('/platform', requireAuth, requireSuper);
router.use('/tenants', requireAuth, requireSuper);

/* ---------------- 门店账号作用域闸门（第四批） ----------------
 * store_admin 只能访问白名单内的核心链路接口；其余一律 403（宁关勿放）。
 * 白名单之内的门店维度再由各 handler 用 scopeStoreId() 强制收口到本店。 */
const STORE_ADMIN_ALLOW: [string, RegExp][] = [
  ['GET', /^\/stores$/],
  ['GET', /^\/products$/],
  ['GET', /^\/stock$/],
  ['GET', /^\/movements$/],
  ['GET', /^\/purchases$/],
  ['POST', /^\/purchases$/],
  ['PATCH', /^\/purchases\/[^/]+$/],
  ['PATCH', /^\/purchases\/[^/]+\/note$/],
  ['DELETE', /^\/purchases\/[^/]+$/],
  ['DELETE', /^\/stocktakes\/[^/]+$/],
  ['POST', /^\/transfers$/],
  ['GET', /^\/transfer-orders$/],
  ['POST', /^\/transfer-orders\/[^/]+\/(confirm|reject|cancel)$/],
  ['POST', /^\/stocktake$/],
  ['POST', /^\/stocktakes$/],
  ['GET', /^\/stocktakes$/],
  ['GET', /^\/stocktakes\/[^/]+$/],
  ['POST', /^\/stocktakes\/[^/]+\/items$/],
  ['POST', /^\/stocktakes\/[^/]+\/submit$/],
  ['GET', /^\/orders$/],
  ['POST', /^\/orders\/checkout$/],
  ['POST', /^\/orders\/[^/]+\/void$/],
  ['POST', /^\/orders\/[^/]+\/returns$/],
  ['GET', /^\/members$/],
  ['GET', /^\/members\/by-phone\/[^/]+$/],
  ['POST', /^\/members$/], // 收银台现场建会员（会员为商户内共享数据）
  ['GET', /^\/inventory\/list-serials$/],
  ['POST', /^\/inventory\/check-serials$/],
  ['GET', /^\/inventory\/serial-trace$/],
  ['GET', /^\/inventory\/alerts$/], // 库存预警只读（第十五批，handler 内按门店作用域收口）
  ['POST', /^\/return-orders$/], // 退库单：发起与查看、撤销（第十四批；确认/驳回仅管理员，不放行）
  ['GET', /^\/return-orders$/],
  ['POST', /^\/return-orders\/[^/]+\/cancel$/],
  ['GET', /^\/member-tiers$/], // 收银台显示等级倍率（第六批）
  ['GET', /^\/member-settings$/], // 收银台显示积分抵扣比例（第六批）
  ['GET', /^\/purchase\/list-pur-store-requests$/], // 要货单：门店账号可查本店（第二十五批，handler 内按门店作用域收口）
  ['POST', /^\/purchase\/create-pur-store-request$/], // 要货单：门店账号可为本店新建（审核不放行）
  ['POST', /^\/purchase\/update-pur-store-request$/], // 要货单：pending 编辑（仅本店）
  ['POST', /^\/purchase\/cancel-pur-store-request$/], // 要货单：pending 撤销（仅本店）
];
router.use(async (req, res, next) => {
  try {
    const user = await loadSession(req);
    if (user && user.role === 'store_admin') {
      const ok = STORE_ADMIN_ALLOW.some(([m, re]) => m === req.method && re.test(req.path));
      if (!ok) return err(res, 403, '门店账号无权访问该功能');
    }
    // 角色权限矩阵（第七批）：绑了角色的账号（超管除外）在白名单/原有作用域之上再按矩阵收口
    if (user && user.role !== 'super_admin' && user.permissions) {
      const perms = user.permissions;
      const p = req.path;
      const denied = (msg: string) => err(res, 403, msg);
      // 关键操作开关
      if (req.method === 'POST' && /^\/orders\/checkout$/.test(p)) {
        if (!perms.ops.checkout) return denied('当前角色无开单权限');
        if (!perms.ops.price) {
          const items = (req.body || {}).items;
          const disc = num((req.body || {}).discount);
          if (disc > 0) return denied('当前角色无改价权限（不能使用整单优惠）');
          if (Array.isArray(items) && items.length) {
            const ids = [...new Set(items.map((i: any) => String(i.productId || '')).filter(Boolean))];
            if (ids.length) {
              const prods = await db.select().from(products).where(inArray(products.id, ids));
              const retail = new Map(prods.map((x) => [x.id, num(x.retailPrice)]));
              for (const it of items) {
                const rp = retail.get(String(it.productId));
                if (rp !== undefined && num(it.price) !== rp) return denied('当前角色无改价权限（只能按零售价开单）');
              }
            }
          }
        }
      }
      if (req.method === 'POST' && /^\/orders\/[^/]+\/void$/.test(p) && !perms.ops.void) return denied('当前角色无作废权限');
      if (req.method === 'POST' && /^\/orders\/[^/]+\/returns$/.test(p) && !perms.ops.refund) return denied('当前角色无退货权限');
      if (p.includes('export') && !perms.ops.export) return denied('当前角色无导出权限');
      // 模块开关：命中映射且所有候选模块都关 → 拒绝；未命中映射的路径不拦（如 /auth、/dashboard 辅助接口）
      if (!/^\/auth\//.test(p) && !/^\/stores$/.test(p)) {
        for (const [re, mods] of MODULE_ROUTES) {
          if (re.test(p)) {
            if (!mods.some((m) => perms.modules[m] !== false)) return denied('当前角色无权访问该模块');
            // 写操作收口（第二十九批）：读可借相邻模块（如收银借 products 读商品），但 POST/PATCH/DELETE
            // 必须开通资源自身模块（候选列表第一项），防只有 pos 的角色建商品、改会员资料等越权写；
            // POS 的串码校验是查询型 POST，单独豁免。
            const isWrite = req.method !== 'GET' && req.method !== 'HEAD';
            if (isWrite && p !== '/inventory/check-serials' && perms.modules[mods[0]] === false)
              return denied('当前角色无权执行该操作（需开通对应模块）');
            break;
          }
        }
      }
    }
    return next();
  } catch (e) {
    console.error(e);
    return err(res, 500, '服务器错误');
  }
});

/* ---------------- 角色与组织（第七批） ----------------
 * 权限矩阵：{ modules: { <页签key>: bool }, ops: { checkout, void, refund, price, export } }。
 * 预置角色在首次读取时按商户懒创建；不绑角色的账号不收口。 */
const MODULE_ROUTES: [RegExp, string[]][] = [
  [/^\/orders\/checkout$/, ['pos']],
  [/^\/orders(\/|$)/, ['orders', 'pos']],
  [/^\/products/, ['products', 'pos', 'inventory']],
  [/^\/stock(\/|$)/, ['inventory', 'pos']],
  [/^\/movements/, ['inventory']],
  [/^\/purchases/, ['inventory']],
  [/^\/transfers/, ['inventory']],
  [/^\/transfer-orders/, ['inventory']],
  [/^\/return-orders/, ['inventory']],
  [/^\/purchase-returns/, ['inventory']],
  [/^\/stocktake/, ['inventory']],
  [/^\/inventory\//, ['inventory', 'pos']],
  [/^\/members/, ['members', 'pos']],
  [/^\/member-tiers/, ['members', 'pos']],
  [/^\/member-settings/, ['members', 'pos']],
  [/^\/member-recharge-rules/, ['members']],
  [/^\/members-ext\//, ['members']],
  [/^\/staff/, ['manage']],
  [/^\/accounts/, ['manage']],
  [/^\/import/, ['manage']],
  [/^\/regions/, ['manage']],
  [/^\/roles/, ['manage']],
  [/^\/stores\//, ['manage']],
  [/^\/finance\//, ['finance']],
  [/^\/recycle\//, ['recycle']],
  [/^\/carrier\//, ['carrier']],
  [/^\/reports\//, ['reports', 'dashboard']],
  [/^\/dashboard/, ['dashboard', 'reports']],
  [/^\/subsidy\//, ['subsidy']],
  [/^\/distribution\//, ['distribution']],
  [/^\/marketing\//, ['marketing']],
  [/^\/ops\//, ['ops']],
  [/^\/assets\//, ['assets']],
  [/^\/aftersales\//, ['aftersales']],
  [/^\/purchase\//, ['inventory']],
];

const ALL_MODULE_KEYS = ['dashboard', 'pos', 'inventory', 'products', 'members', 'orders', 'manage', 'finance', 'recycle', 'carrier', 'reports', 'subsidy', 'distribution', 'marketing', 'ops', 'assets', 'aftersales'];

function presetPermissions(mods: string[], ops: Partial<{ checkout: boolean; void: boolean; refund: boolean; price: boolean; export: boolean }>) {
  const modules: Record<string, boolean> = {};
  for (const k of ALL_MODULE_KEYS) modules[k] = mods.includes(k);
  return {
    modules,
    ops: { checkout: false, void: false, refund: false, price: false, export: false, ...ops },
  };
}

const PRESET_ROLES: { name: string; permissions: ReturnType<typeof presetPermissions> }[] = [
  { name: '店长', permissions: presetPermissions(ALL_MODULE_KEYS, { checkout: true, void: true, refund: true, price: true, export: true }) },
  { name: '收银员', permissions: presetPermissions(['dashboard', 'pos', 'orders', 'members'], { checkout: true }) },
  { name: '仓管', permissions: presetPermissions(['dashboard', 'inventory', 'products'], { export: true }) },
  { name: '财务', permissions: presetPermissions(['dashboard', 'finance', 'reports'], { export: true }) },
  { name: '售后', permissions: presetPermissions(['dashboard', 'aftersales', 'recycle', 'orders'], { refund: true }) },
];

async function ensureRoles(exec: any, tid: string) {
  let rows = await exec.select().from(roles).where(eq(roles.tenantId, tid)).orderBy(roles.createdAt);
  if (!rows.length) {
    for (const p of PRESET_ROLES) {
      await exec.insert(roles).values({ tenantId: tid, name: p.name, permissions: JSON.stringify(p.permissions), active: true });
    }
    rows = await exec.select().from(roles).where(eq(roles.tenantId, tid)).orderBy(roles.createdAt);
  }
  return rows as (typeof roles.$inferSelect)[];
}

const roleOut = (r: typeof roles.$inferSelect) => ({
  id: r.id,
  name: r.name,
  permissions: parsePermissions(r.permissions) ?? { modules: {}, ops: { checkout: true, void: true, refund: true, price: true, export: true } },
  active: r.active,
  created_at: r.createdAt,
});

function sanitizePermissions(input: any) {
  if (!input || typeof input !== 'object') return null;
  const modules: Record<string, boolean> = {};
  for (const k of ALL_MODULE_KEYS) modules[k] = (input.modules || {})[k] !== false ? (input.modules || {})[k] === true : false;
  // 未明确给出的模块默认关闭（矩阵语义：勾选才有）
  for (const k of ALL_MODULE_KEYS) if (!(k in (input.modules || {}))) modules[k] = false;
  const opsIn = input.ops || {};
  return {
    modules,
    ops: {
      checkout: opsIn.checkout === true,
      void: opsIn.void === true,
      refund: opsIn.refund === true,
      price: opsIn.price === true,
      export: opsIn.export === true,
    },
  };
}

router.get(
  '/roles',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await ensureRoles(db, tid);
    return res.json(rows.map(roleOut));
  }),
);

router.post(
  '/roles',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const name = String(req.body?.name || '').trim();
    if (!name) return err(res, 400, '请填写角色名称');
    const perms = sanitizePermissions(req.body?.permissions);
    if (!perms) return err(res, 400, '权限矩阵不正确');
    const existing = await ensureRoles(db, tid);
    if (existing.some((r) => r.name === name)) return err(res, 400, '角色名称已存在');
    const [row] = await db.insert(roles).values({ tenantId: tid, name, permissions: JSON.stringify(perms), active: true }).returning();
    return res.status(201).json(roleOut(row));
  }),
);

router.patch(
  '/roles/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(roles).where(and(eq(roles.id, req.params.id), eq(roles.tenantId, tid)));
    if (!rows.length) return err(res, 404, '角色不存在');
    const patch: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) return err(res, 400, '角色名称不能为空');
      const dup = await db.select().from(roles).where(and(eq(roles.tenantId, tid), eq(roles.name, name)));
      if (dup.length && dup[0].id !== req.params.id) return err(res, 400, '角色名称已存在');
      patch.name = name;
    }
    if (req.body?.permissions !== undefined) {
      const perms = sanitizePermissions(req.body.permissions);
      if (!perms) return err(res, 400, '权限矩阵不正确');
      patch.permissions = JSON.stringify(perms);
    }
    if (req.body?.active !== undefined) patch.active = !!req.body.active;
    const [row] = await db.update(roles).set(patch).where(eq(roles.id, req.params.id)).returning();
    return res.json(roleOut(row));
  }),
);

router.delete(
  '/roles/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(roles).where(and(eq(roles.id, req.params.id), eq(roles.tenantId, tid)));
    if (!rows.length) return err(res, 404, '角色不存在');
    // 软删除：停用后绑定该角色的账号回落为「未绑定角色」的原有行为
    await db.update(roles).set({ active: false }).where(eq(roles.id, req.params.id));
    return res.json({ ok: true });
  }),
);

/* 大区/小区实体（第七批） */
const regionOut = (r: typeof regions.$inferSelect) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  parent_id: r.parentId,
  created_at: r.createdAt,
});

router.get(
  '/regions',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(regions).where(eq(regions.tenantId, tid)).orderBy(regions.createdAt);
    return res.json(rows.map(regionOut));
  }),
);

router.post(
  '/regions',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const name = String(req.body?.name || '').trim();
    const kind = req.body?.kind === 'district' ? 'district' : 'region';
    if (!name) return err(res, 400, '请填写名称');
    let parentId: string | null = null;
    if (kind === 'district' && req.body?.parentId) {
      const pr = await db.select().from(regions).where(and(eq(regions.id, String(req.body.parentId)), eq(regions.tenantId, tid), eq(regions.kind, 'region')));
      if (!pr.length) return err(res, 400, '所属大区不存在');
      parentId = pr[0].id;
    }
    const [row] = await db.insert(regions).values({ tenantId: tid, name, kind, parentId }).returning();
    return res.status(201).json(regionOut(row));
  }),
);

router.patch(
  '/regions/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(regions).where(and(eq(regions.id, req.params.id), eq(regions.tenantId, tid)));
    if (!rows.length) return err(res, 404, '区域不存在');
    const patch: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) return err(res, 400, '名称不能为空');
      patch.name = name;
    }
    if (req.body?.parentId !== undefined && rows[0].kind === 'district') {
      if (!req.body.parentId) patch.parentId = null;
      else {
        const pr = await db.select().from(regions).where(and(eq(regions.id, String(req.body.parentId)), eq(regions.tenantId, tid), eq(regions.kind, 'region')));
        if (!pr.length) return err(res, 400, '所属大区不存在');
        patch.parentId = pr[0].id;
      }
    }
    const [row] = await db.update(regions).set(patch).where(eq(regions.id, req.params.id)).returning();
    // 改名同步门店文本维度（报表按文本聚合）
    if (patch.name) {
      if (row.kind === 'region') await db.update(stores).set({ region: row.name }).where(and(eq(stores.tenantId, tid), eq(stores.regionId, row.id)));
      else await db.update(stores).set({ district: row.name }).where(and(eq(stores.tenantId, tid), eq(stores.districtId, row.id)));
    }
    return res.json(regionOut(row));
  }),
);

router.delete(
  '/regions/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(regions).where(and(eq(regions.id, req.params.id), eq(regions.tenantId, tid)));
    if (!rows.length) return err(res, 404, '区域不存在');
    const row = rows[0];
    if (row.kind === 'region') {
      const children = await db.select().from(regions).where(and(eq(regions.tenantId, tid), eq(regions.parentId, row.id)));
      if (children.length) return err(res, 400, '该大区下还有小区，请先处理小区归属');
      await db.update(stores).set({ regionId: null }).where(and(eq(stores.tenantId, tid), eq(stores.regionId, row.id)));
    } else {
      await db.update(stores).set({ districtId: null }).where(and(eq(stores.tenantId, tid), eq(stores.districtId, row.id)));
    }
    await db.delete(regions).where(eq(regions.id, row.id));
    return res.json({ ok: true });
  }),
);

router.get(
  '/platform/stats',
  wrap(async (_req, res) => {
    const { start: ts, end: te } = todayRange();
    const { start: ms, end: me } = monthRange();
    const [tc, sc, mc, oc] = await Promise.all([
      db.select({ c: sql<number>`count(*)` }).from(tenants),
      db.select({ c: sql<number>`count(*)` }).from(stores),
      db.select({ c: sql<number>`count(*)` }).from(members),
      db.select({ c: sql<number>`count(*)` }).from(orders),
    ]);
    const sumOrders = async (a: Date, b: Date) => {
      const r = await db
        .select({ s: sql<string>`coalesce(sum(total),0)` })
        .from(orders)
        .where(and(eq(orders.status, 'paid'), gte(orders.createdAt, a), lte(orders.createdAt, b)));
      return num(r[0]?.s);
    };
    const sv = await db
      .select({ s: sql<string>`coalesce(sum(${stock.qty} * ${products.costPrice}),0)` })
      .from(stock)
      .innerJoin(products, eq(stock.productId, products.id));
    const todaySales = round2(await sumOrders(ts, te));
    const monthSales = round2(await sumOrders(ms, me));
    const allSalesRows = await db
      .select({ s: sql<string>`coalesce(sum(total),0)` })
      .from(orders)
      .where(eq(orders.status, 'paid'));
    const totalSales = round2(num(allSalesRows[0]?.s));
    return res.json({
      tenants: num(tc[0]?.c),
      tenantCount: num(tc[0]?.c),
      stores: num(sc[0]?.c),
      storeCount: num(sc[0]?.c),
      totalSalesToday: todaySales,
      todaySales,
      totalSales,
      totalSalesMonth: monthSales,
      monthSales,
      totalStockValue: round2(num(sv[0]?.s)),
      memberCount: num(mc[0]?.c),
      totalOrders: num(oc[0]?.c),
    });
  }),
);

router.get(
  '/tenants',
  wrap(async (_req, res) => {
    const rows = await db.select().from(tenants).orderBy(desc(tenants.createdAt));
    const out: any[] = [];
    for (const t of rows) {
      const ss = await db.select().from(stores).where(eq(stores.tenantId, t.id));
      out.push({ ...t, stores: ss });
    }
    return res.json(out);
  }),
);

router.post(
  '/tenants',
  wrap(async (req, res) => {
    const { name, contact, phone, firstStoreName, adminUsername, adminPassword } = req.body || {};
    if (!name || !firstStoreName || !adminUsername || !adminPassword)
      return err(res, 400, '请填写商户名称、首家门店、管理员用户名和密码');
    const exists = await db.select().from(accounts).where(eq(accounts.username, adminUsername)).limit(1);
    if (exists.length) return err(res, 400, '该管理员用户名已存在');
    const result = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tenants).values({ name, contact: contact || null, phone: phone || null }).returning();
      const [s] = await tx
        .insert(stores)
        .values({ tenantId: t.id, name: firstStoreName, address: null, phone: phone || null, active: true })
        .returning();
      const [a] = await tx
        .insert(accounts)
        .values({ tenantId: t.id, username: adminUsername, passwordHash: await hashPassword(adminPassword), role: 'tenant_admin' })
        .returning();
      return { tenant: t, store: s, admin: { id: a.id, username: a.username } };
    });
    return res.status(201).json(result);
  }),
);

router.post(
  '/tenants/:id/reset-admin',
  wrap(async (req, res) => {
    const { password } = req.body || {};
    if (!password) return err(res, 400, '请输入新密码');
    const t = await db.select().from(tenants).where(eq(tenants.id, req.params.id)).limit(1);
    if (!t.length) return err(res, 404, '商户不存在');
    const admins = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.tenantId, req.params.id), eq(accounts.role, 'tenant_admin')));
    if (!admins.length) return err(res, 404, '该商户暂无管理员账号');
    await db
      .update(accounts)
      .set({ passwordHash: await hashPassword(password) })
      .where(eq(accounts.id, admins[0].id));
    return res.json({ ok: true, username: admins[0].username });
  }),
);

router.post(
  '/platform/view-tenant',
  wrap(async (req, res) => {
    const { tenantId } = req.body || {};
    if (!tenantId) return err(res, 400, '请选择商户');
    const t = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!t.length) return err(res, 404, '商户不存在');
    const { sessions } = await import('./db/schema');
    await db.update(sessions).set({ viewingTenantId: tenantId }).where(eq(sessions.id, req.user!.sessionId));
    return res.json({ ok: true, tenantId, tenantName: t[0].name });
  }),
);

router.post(
  '/platform/exit-view',
  wrap(async (req, res) => {
    const { sessions } = await import('./db/schema');
    await db.update(sessions).set({ viewingTenantId: null }).where(eq(sessions.id, req.user!.sessionId));
    return res.json({ ok: true });
  }),
);

/* ---------------- 租户接口（均需登录 + 租户作用域） ---------------- */
const tenant = (req: Request, res: Response): string | null => requireTenant(req, res);

/* ---------------- 门店登录账号管理（第四批，商户管理员维护） ---------------- */
function denyStoreAdmin(req: Request, res: Response): boolean {
  if (req.user!.role === 'store_admin') {
    err(res, 403, '门店账号无权管理账号');
    return true;
  }
  return false;
}
router.get(
  '/accounts/store-accounts',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.tenantId, tid), eq(accounts.role, 'store_admin')))
      .orderBy(desc(accounts.createdAt));
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const names = new Map(storeRows.map((s) => [s.id, s.name]));
    const roleRows = await db.select().from(roles).where(eq(roles.tenantId, tid));
    const roleNames = new Map(roleRows.map((r) => [r.id, r.name]));
    return res.json(
      rows.map((a) => ({
        id: a.id,
        username: a.username,
        store_id: a.storeId,
        store_name: a.storeId ? (names.get(a.storeId) ?? '') : '',
        role_id: a.roleId,
        role_name: a.roleId ? (roleNames.get(a.roleId) ?? '') : '',
        extra_store_ids: parseStoreIdList(a.extraStoreIds),
        extra_store_names: parseStoreIdList(a.extraStoreIds).map((id) => names.get(id) ?? ''),
        expires_at: a.expiresAt ? a.expiresAt.toISOString() : null,
        active: a.active,
        created_at: a.createdAt,
      })),
    );
  }),
);

/** 校验门店账号的可选字段（角色/额外授权门店/到期时间），返回规范化值或抛中文错误。 */
async function validateAccountExtras(tid: string, body: any, boundStoreId: string) {
  let roleId: string | null = null;
  if (body.roleId) {
    const rr = await db.select().from(roles).where(and(eq(roles.id, String(body.roleId)), eq(roles.tenantId, tid)));
    if (!rr.length) throw Object.assign(new Error('所选角色不存在'), { status: 400 });
    roleId = rr[0].id;
  }
  let extraStoreIds: string[] = [];
  if (body.extraStoreIds !== undefined) {
    if (!Array.isArray(body.extraStoreIds)) throw Object.assign(new Error('额外授权门店格式不正确'), { status: 400 });
    for (const id of body.extraStoreIds) {
      const sid = String(id);
      if (sid === boundStoreId) continue; // 本店无需重复授权
      if (!(await assertStoreInTenant(sid, tid))) throw Object.assign(new Error('额外授权门店不属于当前商户'), { status: 400 });
      const es = await db.select().from(stores).where(eq(stores.id, sid)).limit(1);
      if (es.length && es[0].isWarehouse) throw Object.assign(new Error('总仓不能作为门店账号的授权门店'), { status: 400 });
      if (!extraStoreIds.includes(sid)) extraStoreIds.push(sid);
    }
  }
  let expiresAt: Date | null = null;
  if (body.expiresAt) {
    const d = new Date(String(body.expiresAt));
    if (Number.isNaN(d.getTime())) throw Object.assign(new Error('到期时间格式不正确'), { status: 400 });
    expiresAt = d;
  }
  return { roleId, extraStoreIds, expiresAt };
}

router.post(
  '/accounts/store-accounts',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const { username, password, storeId } = req.body || {};
    if (!username || !password) return err(res, 400, '请填写登录账号和密码');
    if (!storeId) return err(res, 400, '请选择绑定门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const bindStore = await db.select().from(stores).where(eq(stores.id, storeId)).limit(1);
    if (bindStore.length && bindStore[0].isWarehouse) return err(res, 400, '总仓不能绑定门店账号');
    const exists = await db.select().from(accounts).where(eq(accounts.username, username)).limit(1);
    if (exists.length) return err(res, 400, '该登录账号已存在');
    let extras: Awaited<ReturnType<typeof validateAccountExtras>>;
    try {
      extras = await validateAccountExtras(tid, req.body || {}, storeId);
    } catch (e: any) {
      return err(res, e.status || 400, e.message);
    }
    const [a] = await db
      .insert(accounts)
      .values({
        tenantId: tid,
        username,
        passwordHash: await hashPassword(password),
        role: 'store_admin',
        storeId,
        roleId: extras.roleId,
        extraStoreIds: JSON.stringify(extras.extraStoreIds),
        expiresAt: extras.expiresAt,
        active: true,
      })
      .returning();
    return res.status(201).json({ id: a.id, username: a.username });
  }),
);

/* 编辑门店账号：绑定门店 / 角色 / 额外授权门店 / 到期时间（第七批） */
router.patch(
  '/accounts/store-accounts/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, req.params.id), eq(accounts.tenantId, tid), eq(accounts.role, 'store_admin')))
      .limit(1);
    if (!rows.length) return err(res, 404, '门店账号不存在');
    const acc = rows[0];
    const patch: Record<string, unknown> = {};
    let boundStoreId = acc.storeId || '';
    if (req.body?.storeId !== undefined) {
      if (!req.body.storeId) return err(res, 400, '请选择绑定门店');
      if (!(await assertStoreInTenant(String(req.body.storeId), tid))) return err(res, 403, '门店不属于当前商户');
      const bs = await db.select().from(stores).where(eq(stores.id, String(req.body.storeId))).limit(1);
      if (bs.length && bs[0].isWarehouse) return err(res, 400, '总仓不能绑定门店账号');
      boundStoreId = String(req.body.storeId);
      patch.storeId = boundStoreId;
    }
    try {
      if (req.body?.roleId !== undefined || req.body?.extraStoreIds !== undefined || req.body?.expiresAt !== undefined) {
        const extras = await validateAccountExtras(tid, {
          roleId: req.body?.roleId !== undefined ? req.body.roleId : acc.roleId,
          extraStoreIds: req.body?.extraStoreIds !== undefined ? req.body.extraStoreIds : parseStoreIdList(acc.extraStoreIds),
          expiresAt: req.body?.expiresAt !== undefined ? req.body.expiresAt : acc.expiresAt,
        }, boundStoreId);
        if (req.body?.roleId !== undefined) patch.roleId = extras.roleId;
        if (req.body?.extraStoreIds !== undefined) patch.extraStoreIds = JSON.stringify(extras.extraStoreIds);
        if (req.body?.expiresAt !== undefined) patch.expiresAt = extras.expiresAt;
      }
    } catch (e: any) {
      return err(res, e.status || 400, e.message);
    }
    if (req.body?.expiresAt === null || req.body?.expiresAt === '') patch.expiresAt = null; // 明确清空到期
    await db.update(accounts).set(patch).where(eq(accounts.id, acc.id));
    return res.json({ ok: true });
  }),
);
router.post(
  '/accounts/store-accounts/:id/active',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, req.params.id), eq(accounts.tenantId, tid), eq(accounts.role, 'store_admin')))
      .limit(1);
    if (!rows.length) return err(res, 404, '门店账号不存在');
    await db.update(accounts).set({ active: !!(req.body || {}).active }).where(eq(accounts.id, rows[0].id));
    return res.json({ ok: true });
  }),
);
router.post(
  '/accounts/store-accounts/:id/reset-password',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const { password } = req.body || {};
    if (!password) return err(res, 400, '请输入新密码');
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, req.params.id), eq(accounts.tenantId, tid), eq(accounts.role, 'store_admin')))
      .limit(1);
    if (!rows.length) return err(res, 404, '门店账号不存在');
    await db.update(accounts).set({ passwordHash: await hashPassword(password) }).where(eq(accounts.id, rows[0].id));
    return res.json({ ok: true, username: rows[0].username });
  }),
);

router.get(
  '/dashboard',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = (req.query.storeId as string) || 'all';
    const { start: ts, end: te } = todayRange();
    const { start: ms, end: me } = monthRange();
    const storeCond = storeId !== 'all' ? eq(orders.storeId, storeId) : undefined;
    const sumFor = async (a: Date, b: Date) => {
      const conds = [eq(orders.tenantId, tid), eq(orders.status, 'paid'), gte(orders.createdAt, a), lte(orders.createdAt, b)];
      if (storeCond) conds.push(storeCond);
      const r = await db
        .select({ s: sql<string>`coalesce(sum(total),0)`, c: sql<number>`count(*)` })
        .from(orders)
        .where(and(...conds));
      return { sum: round2(num(r[0]?.s)), count: num(r[0]?.c) };
    };
    const today = await sumFor(ts, te);
    const month = await sumFor(ms, me);
    const stockConds = [eq(stock.tenantId, tid)];
    if (storeId !== 'all') stockConds.push(eq(stock.storeId, storeId));
    const sv = await db
      .select({ v: sql<string>`coalesce(sum(${stock.qty} * ${products.costPrice}),0)`, u: sql<number>`coalesce(sum(${stock.qty}),0)` })
      .from(stock)
      .innerJoin(products, eq(stock.productId, products.id))
      .where(and(...stockConds));
    const pc = await db
      .select({ c: sql<number>`count(*)` })
      .from(products)
      .where(and(eq(products.tenantId, tid), eq(products.active, true)));
    const mc = await db.select({ c: sql<number>`count(*)` }).from(members).where(eq(members.tenantId, tid));
    const low = await db
      .select({ productName: products.name, storeName: stores.name, qty: stock.qty })
      .from(stock)
      .innerJoin(products, eq(stock.productId, products.id))
      .innerJoin(stores, eq(stock.storeId, stores.id))
      .where(and(eq(stock.tenantId, tid), lte(stock.qty, 2), ...(storeId !== 'all' ? [eq(stock.storeId, storeId)] : [])))
      .orderBy(stock.qty);
    return res.json({
      todaySales: today.sum,
      todayOrders: today.count,
      monthSales: month.sum,
      stockValue: round2(num(sv[0]?.v)),
      inStockUnits: num(sv[0]?.u),
      onSaleProducts: num(pc[0]?.c),
      memberCount: num(mc[0]?.c),
      lowStock: low,
    });
  }),
);

/* 门店 */
router.get(
  '/stores',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    await ensureWarehouse(tid); // 总仓懒建（第十四批）：每个商户自动有一个总仓
    return res.json(await db.select().from(stores).where(eq(stores.tenantId, tid)).orderBy(stores.createdAt));
  }),
);
router.post(
  '/stores',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { name, address, phone } = req.body || {};
    if (!name) return err(res, 400, '请填写门店名称');
    // 大区/小区实体（第七批）：传 regionId/districtId 时以实体为准并同步文本维度
    let regionText: string | null = (req.body || {}).region || null;
    let districtText: string | null = (req.body || {}).district || null;
    let regionId: string | null = null;
    let districtId: string | null = null;
    if ((req.body || {}).regionId) {
      const rr = await db.select().from(regions).where(and(eq(regions.id, String(req.body.regionId)), eq(regions.tenantId, tid), eq(regions.kind, 'region')));
      if (!rr.length) return err(res, 400, '所选大区不存在');
      regionId = rr[0].id;
      regionText = rr[0].name;
    }
    if ((req.body || {}).districtId) {
      const dr = await db.select().from(regions).where(and(eq(regions.id, String(req.body.districtId)), eq(regions.tenantId, tid), eq(regions.kind, 'district')));
      if (!dr.length) return err(res, 400, '所选小区不存在');
      districtId = dr[0].id;
      districtText = dr[0].name;
    }
    const [s] = await db.insert(stores).values({ tenantId: tid, name, address: address || null, phone: phone || null, region: regionText, district: districtText, regionId, districtId, active: true }).returning();
    return res.status(201).json(s);
  }),
);
router.patch(
  '/stores/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(stores).where(and(eq(stores.id, req.params.id), eq(stores.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该门店');
    const { name, address, phone, active, region, district, regionId, districtId } = req.body || {};
    const patch: Record<string, unknown> = {
      ...(name !== undefined ? { name } : {}),
      ...(address !== undefined ? { address } : {}),
      ...(phone !== undefined ? { phone } : {}),
      ...(active !== undefined ? { active: !!active } : {}),
      ...(region !== undefined ? { region: region || null } : {}),
      ...(district !== undefined ? { district: district || null } : {}),
    };
    if (regionId !== undefined) {
      if (!regionId) {
        patch.regionId = null;
        patch.region = null;
      } else {
        const rr = await db.select().from(regions).where(and(eq(regions.id, String(regionId)), eq(regions.tenantId, tid), eq(regions.kind, 'region')));
        if (!rr.length) return err(res, 400, '所选大区不存在');
        patch.regionId = rr[0].id;
        patch.region = rr[0].name;
      }
    }
    if (districtId !== undefined) {
      if (!districtId) {
        patch.districtId = null;
        patch.district = null;
      } else {
        const dr = await db.select().from(regions).where(and(eq(regions.id, String(districtId)), eq(regions.tenantId, tid), eq(regions.kind, 'district')));
        if (!dr.length) return err(res, 400, '所选小区不存在');
        patch.districtId = dr[0].id;
        patch.district = dr[0].name;
      }
    }
    const [s] = await db
      .update(stores)
      .set(patch)
      .where(eq(stores.id, req.params.id))
      .returning();
    return res.json(s);
  }),
);

/* 员工 */
router.get(
  '/staff',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(staff.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(staff.storeId, req.query.storeId as string));
    return res.json(await db.select().from(staff).where(and(...conds)).orderBy(staff.createdAt));
  }),
);
router.post(
  '/staff',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { name, role, phone, storeId, employeeNo, recogCode } = req.body || {};
    if (!name) return err(res, 400, '请填写员工姓名');
    if (role && role !== 'admin' && role !== 'clerk') return err(res, 400, '员工角色不正确');
    if (storeId && !(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const [s] = await db
      .insert(staff)
      .values({ tenantId: tid, storeId: storeId || null, name, role: role || 'clerk', phone: phone || null, employeeNo: employeeNo || null, recogCode: recogCode || null, active: true })
      .returning();
    return res.status(201).json(s);
  }),
);
router.patch(
  '/staff/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(staff).where(and(eq(staff.id, req.params.id), eq(staff.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该员工');
    const { name, role, phone, storeId, active, employeeNo, recogCode } = req.body || {};
    if (role && role !== 'admin' && role !== 'clerk') return err(res, 400, '员工角色不正确');
    if (storeId && !(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const [s] = await db
      .update(staff)
      .set({
        ...(name !== undefined ? { name } : {}),
        ...(role !== undefined ? { role } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(storeId !== undefined ? { storeId: storeId || null } : {}),
        ...(active !== undefined ? { active: !!active } : {}),
        ...(employeeNo !== undefined ? { employeeNo: employeeNo || null } : {}),
        ...(recogCode !== undefined ? { recogCode: recogCode || null } : {}),
      })
      .where(eq(staff.id, req.params.id))
      .returning();
    return res.json(s);
  }),
);

/* 商品 */
router.get(
  '/products',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const search = (req.query.search as string) || '';
    const conds = [eq(products.tenantId, tid)];
    if (search) conds.push(or(ilike(products.name, `%${search}%`), ilike(products.barcode, `%${search}%`), ilike(products.brand, `%${search}%`))!);
    const rows = await db.select().from(products).where(and(...conds)).orderBy(desc(products.createdAt));
    return res.json(rows.map((p) => ({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice), assessCostPrice: p.assessCostPrice == null ? null : num(p.assessCostPrice) })));
  }),
);
router.post(
  '/products',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { name, spec, barcode, brand, category, costPrice, retailPrice, serialManaged, serial_managed, assessCostPrice } = req.body || {};
    if (!name) return err(res, 400, '请填写商品名称');
    const cats = ['手机', '平板', '配件', '穿戴设备', '服务', '其他'];
    if (category && !cats.includes(category)) return err(res, 400, '商品分类不正确');
    if (barcode) {
      const dup = await db.select().from(products).where(and(eq(products.tenantId, tid), eq(products.barcode, barcode))).limit(1);
      if (dup.length) return err(res, 400, '该条码已存在');
    }
    const [p] = await db
      .insert(products)
      .values({
        tenantId: tid,
        name,
        spec: spec || null,
        barcode: barcode || null,
        brand: brand || null,
        category: category || '其他',
        costPrice: String(round2(num(costPrice))),
        assessCostPrice: assessCostPrice === undefined || assessCostPrice === null || assessCostPrice === '' ? null : String(round2(num(assessCostPrice))),
        retailPrice: String(round2(num(retailPrice))),
        serialManaged: !!(serialManaged ?? serial_managed ?? false),
        active: true,
      })
      .returning();
    return res.status(201).json({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice), assessCostPrice: p.assessCostPrice == null ? null : num(p.assessCostPrice) });
  }),
);
router.patch(
  '/products/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(products).where(and(eq(products.id, req.params.id), eq(products.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该商品');
    const { name, spec, barcode, brand, category, costPrice, retailPrice, serialManaged, serial_managed, active, assessCostPrice } = req.body || {};
    if (barcode) {
      const dup = await db
        .select()
        .from(products)
        .where(and(eq(products.tenantId, tid), eq(products.barcode, barcode), ne(products.id, req.params.id)))
        .limit(1);
      if (dup.length) return err(res, 400, '该条码已存在');
    }
    const [p] = await db
      .update(products)
      .set({
        ...(name !== undefined ? { name } : {}),
        ...(spec !== undefined ? { spec } : {}),
        ...(barcode !== undefined ? { barcode: barcode || null } : {}),
        ...(brand !== undefined ? { brand } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(costPrice !== undefined ? { costPrice: String(round2(num(costPrice))) } : {}),
        ...(assessCostPrice !== undefined
          ? { assessCostPrice: assessCostPrice === null || assessCostPrice === '' ? null : String(round2(num(assessCostPrice))) }
          : {}),
        ...(retailPrice !== undefined ? { retailPrice: String(round2(num(retailPrice))) } : {}),
        ...(serialManaged !== undefined || serial_managed !== undefined ? { serialManaged: !!(serialManaged ?? serial_managed) } : {}),
        ...(active !== undefined ? { active: !!active } : {}),
      })
      .where(eq(products.id, req.params.id))
      .returning();
    return res.json({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice), assessCostPrice: p.assessCostPrice == null ? null : num(p.assessCostPrice) });
  }),
);

/* 库存查询：每行一个商品 × 门店；串号商品额外给在库串号数组 */
router.get(
  '/stock',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeIdRaw = (req.query.storeId as string) || '';
    const scopeSet = scopeStoreIds(req);
    let storeId = storeIdRaw === 'all' ? '' : storeIdRaw;
    if (scopeSet && storeId && !scopeSet.includes(storeId)) return err(res, 403, '门店账号只能查看本店或授权门店');
    if (storeId && !(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const prods = await db.select().from(products).where(eq(products.tenantId, tid)).orderBy(products.name);
    const storeConds = [eq(stores.tenantId, tid)];
    if (storeId) storeConds.push(eq(stores.id, storeId));
    else if (scopeSet) storeConds.push(inArray(stores.id, scopeSet));
    const storeRows = await db.select().from(stores).where(and(...storeConds));
    const stockConds = [eq(stock.tenantId, tid)];
    if (storeId) stockConds.push(eq(stock.storeId, storeId));
    else if (scopeSet) stockConds.push(inArray(stock.storeId, scopeSet));
    const stockRows = await db.select().from(stock).where(and(...stockConds));
    const serialConds = [eq(serials.tenantId, tid), eq(serials.status, 'in_stock')];
    if (storeId) serialConds.push(eq(serials.storeId, storeId));
    else if (scopeSet) serialConds.push(inArray(serials.storeId, scopeSet));
    const serialRows = await db.select().from(serials).where(and(...serialConds));
    const rows: any[] = [];
    for (const p of prods) {
      for (const s of storeRows) {
        const st = stockRows.find((x) => x.productId === p.id && x.storeId === s.id);
        const row: any = {
          productId: p.id,
          productName: p.name,
          barcode: p.barcode,
          category: p.category,
          serialManaged: p.serialManaged,
          storeId: s.id,
          storeName: s.name,
          qty: st ? st.qty : 0,
          spec: p.spec,
          brand: p.brand,
          costPrice: num(p.costPrice),
          retailPrice: num(p.retailPrice),
        };
        if (p.serialManaged) {
          row.serials = serialRows.filter((x) => x.productId === p.id && x.storeId === s.id).map((x) => x.serial);
        }
        rows.push(row);
      }
    }
    return res.json(rows);
  }),
);

async function adjustStock(tx: any, tid: string, storeId: string, productId: string, delta: number) {
  const rows = await tx
    .select()
    .from(stock)
    .where(and(eq(stock.storeId, storeId), eq(stock.productId, productId)))
    .limit(1);
  if (!rows.length) {
    if (delta < 0) throw Object.assign(new Error('库存不足'), { status: 400 });
    await tx.insert(stock).values({ tenantId: tid, storeId, productId, qty: delta });
    return delta;
  }
  const next = rows[0].qty + delta;
  if (next < 0) throw Object.assign(new Error('库存不足'), { status: 400 });
  await tx.update(stock).set({ qty: next }).where(eq(stock.id, rows[0].id));
  return next;
}

/* 移动加权平均成本（第十七批）：门店级，维护在 store_avg_costs。
 * 带成本入库后调用（须在 adjustStock 之后，库存数已是入库后数量）：
 *   新均价 = (旧均价×旧库存 + 入库单价×入库数量) ÷ 入库后库存；旧库存 ≤ 0 时直接取入库单价。
 * 无均价行时以商品当前成本价作为旧均价兜底（存量已由迁移 0017 播种，正常不触发）。
 * 出库类变动（销售、采购退货、盘亏）不改均价；调拨入库按调出店均价加权（见 executeTransfer）；
 * 销售退货回库按退回行结转成本加权（见退货接口）；盘盈按当前均价入账（均价不变）。 */
async function bumpAvgCost(tx: any, tid: string, storeId: string, productId: string, qtyIn: number, unitCost: number) {
  if (!Number.isFinite(qtyIn) || qtyIn <= 0) return;
  const st = await tx
    .select()
    .from(stock)
    .where(and(eq(stock.storeId, storeId), eq(stock.productId, productId)))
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
  const next = oldQty <= 0 ? round4(unitCost) : round4((oldAvg * oldQty + unitCost * qtyIn) / newQty);
  if (rows.length) {
    await tx.update(storeAvgCosts).set({ avgCost: String(next), updatedAt: new Date() }).where(eq(storeAvgCosts.id, rows[0].id));
  } else {
    await tx.insert(storeAvgCosts).values({ tenantId: tid, storeId, productId, avgCost: String(next) });
  }
}

/** 读门店移动加权平均成本；无记录返回 null（调用方走原回退链）。 */
async function getAvgCost(tx: any, storeId: string, productId: string): Promise<number | null> {
  const rows = await tx
    .select()
    .from(storeAvgCosts)
    .where(and(eq(storeAvgCosts.storeId, storeId), eq(storeAvgCosts.productId, productId)))
    .limit(1);
  return rows.length ? num(rows[0].avgCost) : null;
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

/* 成本结转（第五批）：算一行商品的实际成本合计（元）。
 * 串码机逐台取该串码入库批次（purchase_items）的成本，再减该串码累计价保/成本调整
 * （第十八批，实际成本 = 采购成本 − 供应商价保 − 成本调整）；非串码机第十七批起改取门店
 * 移动加权平均成本（store_avg_costs），无均价记录时回退最近入库批次成本
 * （同店优先，其次全商户最近一批），再查不到回退商品当前成本价。
 * 结账时写入 order_items.cost_total 快照，报表毛利读快照，不再用当前价回算历史。 */
async function lineCostSnapshot(
  tx: any,
  tid: string,
  storeId: string,
  productId: string,
  qty: number,
  serialList: string[],
): Promise<number> {
  const prod = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
  const fallback = num(prod[0]?.costPrice);
  if (serialList.length) {
    let sum = 0;
    for (const s of serialList) {
      const sr = await tx
        .select()
        .from(serials)
        .where(and(eq(serials.tenantId, tid), eq(serials.serial, s)))
        .limit(1);
      let unit = fallback;
      if (sr.length && sr[0].purchaseId) {
        const pi = await tx
          .select()
          .from(purchaseItems)
          .where(and(eq(purchaseItems.purchaseId, sr[0].purchaseId), eq(purchaseItems.productId, productId)))
          .limit(1);
        if (pi.length) unit = num(pi[0].costPrice);
      }
      // 价保/成本调整（第十八批）：单台实际成本 = 入库批次成本 − 该串码累计调减（不低于 0）
      const adjRows = await tx
        .select({ a: costAdjustments.amount })
        .from(costAdjustments)
        .where(and(eq(costAdjustments.tenantId, tid), eq(costAdjustments.kind, 'serial'), eq(costAdjustments.serial, s)));
      const adjSum = adjRows.reduce((a: number, r: any) => a + num(r.a), 0);
      if (adjSum > 0) unit = Math.max(0, round2(unit - adjSum));
      sum = round2(sum + unit);
    }
    return sum;
  }
  const avg = await getAvgCost(tx, storeId, productId);
  if (avg != null) return round2(avg * qty);
  const latestBatch = async (sameStore: boolean): Promise<number | null> => {
    const conds = [eq(purchases.tenantId, tid), eq(purchaseItems.productId, productId)];
    if (sameStore) conds.push(eq(purchases.storeId, storeId));
    const rows = await tx
      .select({ c: purchaseItems.costPrice })
      .from(purchaseItems)
      .innerJoin(purchases, eq(purchaseItems.purchaseId, purchases.id))
      .where(and(...conds))
      .orderBy(desc(purchases.createdAt))
      .limit(1);
    return rows.length ? num(rows[0].c) : null;
  };
  const unit = (await latestBatch(true)) ?? (await latestBatch(false)) ?? fallback;
  return round2(unit * qty);
}

/** 考核成本结转（第八批双成本）：商品设了考核成本价 → 数量 × 考核价；未设 → 与实际成本一致。 */
async function assessCostFor(tx: any, productId: string, qty: number, actualTotal: number): Promise<number> {
  const prod = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
  const assess = prod[0]?.assessCostPrice;
  if (assess == null) return actualTotal;
  return round2(num(assess) * qty);
}

/* ---------------- 会员等级/积分配置（第六批） ----------------
 * 成长值 = 累计消费 totalSpent；结账后自动升、只升不降；赚分按等级倍率；
 * 积分抵扣比例为商户级配置 points_per_yuan_off（默认 100 积分抵 1 元）。 */
const DEFAULT_MEMBER_TIERS: { name: string; threshold: number; multiplier: number; sortOrder: number }[] = [
  { name: '普通会员', threshold: 0, multiplier: 1, sortOrder: 1 },
  { name: '银卡会员', threshold: 2000, multiplier: 1.2, sortOrder: 2 },
  { name: '金卡会员', threshold: 10000, multiplier: 1.5, sortOrder: 3 },
  { name: '钻石会员', threshold: 30000, multiplier: 2, sortOrder: 4 },
];

async function ensureMemberTiers(exec: any, tid: string) {
  let rows = await exec.select().from(memberTiers).where(eq(memberTiers.tenantId, tid)).orderBy(memberTiers.threshold);
  if (!rows.length) {
    for (const d of DEFAULT_MEMBER_TIERS) {
      await exec.insert(memberTiers).values({
        tenantId: tid,
        name: d.name,
        threshold: String(d.threshold),
        pointsMultiplier: String(d.multiplier),
        sortOrder: d.sortOrder,
        active: true,
      });
    }
    rows = await exec.select().from(memberTiers).where(eq(memberTiers.tenantId, tid)).orderBy(memberTiers.threshold);
  }
  return rows as (typeof memberTiers.$inferSelect)[];
}

async function getPointsPerYuanOff(exec: any, tid: string): Promise<number> {
  const rows = await exec
    .select()
    .from(tenantSettings)
    .where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, 'points_per_yuan_off')))
    .limit(1);
  const v = rows.length ? Math.floor(Number(rows[0].value)) : NaN;
  return Number.isFinite(v) && v >= 1 && v <= 100000 ? v : 100;
}

async function setTenantSetting(exec: any, tid: string, key: string, value: string) {
  const rows = await exec
    .select()
    .from(tenantSettings)
    .where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, key)))
    .limit(1);
  if (rows.length) await exec.update(tenantSettings).set({ value }).where(eq(tenantSettings.id, rows[0].id));
  else await exec.insert(tenantSettings).values({ tenantId: tid, key, value });
}

/** 按累计消费算应得等级（启用中、门槛达标的最高一档）。 */
function tierForSpent(tiers: (typeof memberTiers.$inferSelect)[], totalSpent: number) {
  let best: (typeof memberTiers.$inferSelect) | null = null;
  for (const t of tiers) {
    if (!t.active) continue;
    if (num(t.threshold) <= totalSpent && (!best || num(t.threshold) > num(best.threshold))) best = t;
  }
  return best;
}

/** 只升不降：应得等级门槛高于当前等级门槛时才换；当前等级不在配置中则不动。 */
function upgradedTierName(tiers: (typeof memberTiers.$inferSelect)[], currentName: string, totalSpent: number): string {
  const best = tierForSpent(tiers, totalSpent);
  if (!best || best.name === currentName) return currentName;
  const cur = tiers.find((t) => t.name === currentName);
  if (!cur) return currentName;
  return num(best.threshold) > num(cur.threshold) ? best.name : currentName;
}

async function writeBalanceFlow(
  tx: any,
  tid: string,
  memberId: string,
  delta: number,
  principal: number,
  gift: number,
  balanceAfter: number,
  source: string,
  note: string,
) {
  await tx.insert(memberBalanceFlows).values({
    tenantId: tid,
    memberId,
    delta: String(round2(delta)),
    principal: String(round2(principal)),
    gift: String(round2(gift)),
    balanceAfter: String(round2(balanceAfter)),
    source,
    note,
  });
}

/** 积分流水（第二十八批补齐）：此前只有任务奖励写 member_points_flows，
 *  销售抵扣/赠送、作废/退货冲回、手工调整都只改 members.points 不留痕，会员积分明细查不到主线变动。
 *  delta 为实际变动（可正可负），balanceAfter 为变动后的积分余额。 */
async function writePointsFlow(
  tx: any,
  tid: string,
  memberId: string,
  delta: number,
  balanceAfter: number,
  source: string,
  note: string,
) {
  if (!delta) return;
  await tx.insert(memberPointsFlows).values({
    tenantId: tid,
    memberId,
    delta: Math.trunc(delta),
    balanceAfter: Math.trunc(balanceAfter),
    source,
    note,
  });
}

/* 采购入库执行（第八批抽出共用）：写明细、调库存、串码建档 + 逐台流水。
 * 普通入库立即调用；门店账号提交的待审核单在审核通过时调用同一函数。 */
async function executePurchaseInbound(tx: any, tid: string, pur: any, items: any[]) {
  for (const it of items) {
    const ss: string[] = Array.isArray(it.serials) ? it.serials : [];
    await tx.insert(purchaseItems).values({
      purchaseId: pur.id,
      productId: it.productId,
      qty: it.qty,
      costPrice: String(round2(num(it.costPrice))),
      serials: JSON.stringify(ss),
    });
    await adjustStock(tx, tid, pur.storeId, it.productId, it.qty);
    await bumpAvgCost(tx, tid, pur.storeId, it.productId, it.qty, num(it.costPrice));
    for (const s of ss) {
      await tx.insert(serials).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, serial: s, status: 'in_stock', purchaseId: pur.id });
      await tx.insert(stockMovements).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, type: 'purchase', qtyChange: 1, serial: s, refId: pur.id, remark: null });
    }
    if (!ss.length) {
      await tx.insert(stockMovements).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, type: 'purchase', qtyChange: it.qty, serial: null, refId: pur.id, remark: null });
    }
  }
}

/* 采购明细校验（提交与审核共用）：商品归属、串号数量、串码规范、本批验重、与已有档案验重。 */
async function validatePurchaseItems(tid: string, items: any[]): Promise<string | null> {
  const allSerials: string[] = [];
  for (const it of items) {
    if (!it.productId || !Number.isInteger(it.qty) || it.qty <= 0) return '采购明细不正确';
    const pr = await db
      .select()
      .from(products)
      .where(and(eq(products.id, it.productId), eq(products.tenantId, tid)))
      .limit(1);
    if (!pr.length) return '商品不属于当前商户';
    const ss: string[] = (Array.isArray(it.serials) ? it.serials : [])
      .map((x: any) => normalizeSerial(x))
      .filter(Boolean);
    if (pr[0].serialManaged) {
      if (ss.length !== it.qty) return `串号商品 ${pr[0].name} 的串号数量必须等于采购数量`;
      it.serials = ss;
      allSerials.push(...ss);
    }
  }
  try {
    assertSerialFormat(allSerials);
    assertSerialNoDupInBatch(allSerials);
    await assertSerialsNotArchived(tid, allSerials);
  } catch (e: any) {
    return e.message || '串码校验失败';
  }
  return null;
}

/* 采购入库：商户管理员自建单直接入库；门店账号提交先 pending，审核通过才入库（第八批轻量审核）。 */
router.post(
  '/purchases',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, supplier, remark, items } = req.body || {};
    if (!storeId) return err(res, 400, '请选择门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!storeInScope(req, storeId)) return err(res, 403, '门店账号只能入本店或授权门店库存');
    if (!Array.isArray(items) || !items.length) return err(res, 400, '采购明细不能为空');
    const invalid = await validatePurchaseItems(tid, items);
    if (invalid) return err(res, 400, invalid);
    const totalCost = round2(items.reduce((a: number, it: any) => a + it.qty * num(it.costPrice), 0));
    const isStoreAccount = req.user!.role === 'store_admin';
    const result = await db.transaction(async (tx) => {
      const [pur] = await tx
        .insert(purchases)
        .values({
          tenantId: tid,
          storeId,
          supplier: supplier || null,
          remark: remark || null,
          totalCost: String(totalCost),
          status: isStoreAccount ? 'pending' : 'done',
          createdBy: req.user!.accountId,
        })
        .returning();
      if (isStoreAccount) {
        // 待审核：只存明细（含串码），不调库存、不建档
        for (const it of items) {
          await tx.insert(purchaseItems).values({
            purchaseId: pur.id,
            productId: it.productId,
            qty: it.qty,
            costPrice: String(round2(num(it.costPrice))),
            serials: JSON.stringify(Array.isArray(it.serials) ? it.serials : []),
          });
        }
      } else {
        await executePurchaseInbound(tx, tid, pur, items);
      }
      return pur;
    });
    return res.status(201).json({ ...result, totalCost: num(result.totalCost), pending: isStoreAccount });
  }),
);

/* 采购单审核（第八批）：仅商户管理员；通过 → 走原入库事务；驳回 → 置 rejected，均不改已入库数据。 */
router.post(
  '/purchases/:id/audit',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(purchases).where(and(eq(purchases.id, req.params.id), eq(purchases.tenantId, tid)));
    if (!rows.length) return err(res, 404, '采购单不存在');
    const pur = rows[0];
    if (pur.status !== 'pending') return err(res, 400, '只有待审核的采购单可以审核');
    const approve = (req.body || {}).approve !== false;
    if (!approve) {
      // 条件更新（第二十八批）：仅待审核可驳回，防并发重复处理
      const flipped = await db
        .update(purchases)
        .set({ status: 'rejected', auditedBy: req.user!.accountId, auditedAt: new Date() })
        .where(and(eq(purchases.id, pur.id), eq(purchases.status, 'pending')))
        .returning({ id: purchases.id });
      if (!flipped.length) return err(res, 400, '该采购单已被审核处理，请刷新后重试');
      return res.json({ ok: true, status: 'rejected' });
    }
    const itemRows = await db.select().from(purchaseItems).where(eq(purchaseItems.purchaseId, pur.id));
    const items = itemRows.map((i) => ({
      productId: i.productId,
      qty: i.qty,
      costPrice: num(i.costPrice),
      serials: parseSerialList(i.serials),
    }));
    // 审核时重新校验串码（提交后可能已被其他单据建档）
    const recheck = await validatePurchaseItems(tid, items.map((i) => ({ ...i })));
    if (recheck) return err(res, 400, `审核未通过：${recheck}`);
    await db.transaction(async (tx) => {
      // 幂等（第二十八批）：事务内先按「待审核」条件抢占状态，并发重复审核时第二个事务抢不到、整单回滚，防重复入库
      const flipped = await tx
        .update(purchases)
        .set({ status: 'done', auditedBy: req.user!.accountId, auditedAt: new Date() })
        .where(and(eq(purchases.id, pur.id), eq(purchases.status, 'pending')))
        .returning({ id: purchases.id });
      if (!flipped.length) fail('该采购单已被审核处理，请刷新后重试');
      // 入库只写库存/串码/流水（明细行已存在，不重复插入）
      for (const it of items) {
        const ss: string[] = Array.isArray(it.serials) ? it.serials : [];
        await adjustStock(tx, tid, pur.storeId, it.productId, it.qty);
        await bumpAvgCost(tx, tid, pur.storeId, it.productId, it.qty, num(it.costPrice));
        for (const s of ss) {
          await tx.insert(serials).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, serial: s, status: 'in_stock', purchaseId: pur.id });
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, type: 'purchase', qtyChange: 1, serial: s, refId: pur.id, remark: null });
        }
        if (!ss.length) {
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: pur.storeId, productId: it.productId, type: 'purchase', qtyChange: it.qty, serial: null, refId: pur.id, remark: null });
        }
      }
      await tx
        .update(purchases)
        .set({ status: 'done', auditedBy: req.user!.accountId, auditedAt: new Date() })
        .where(eq(purchases.id, pur.id));
    });
    return res.json({ ok: true, status: 'done' });
  }),
);

/* 采购单编辑/删除（第十一批）：待审核可改明细与删除；已入库只能改供应商/备注等非关键字段。 */
router.patch(
  '/purchases/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(purchases).where(and(eq(purchases.id, req.params.id), eq(purchases.tenantId, tid)));
    if (!rows.length) return err(res, 404, '采购单不存在');
    const pur = rows[0];
    if (!storeInScope(req, pur.storeId)) return err(res, 403, '门店账号只能编辑本店或授权门店的采购单');
    if (pur.status !== 'pending') return err(res, 400, '采购单已生效（已入库/已驳回），不能改明细；请驳回后重开，或只改供应商/备注');
    const b = (req.body || {}) as any;
    if (!Array.isArray(b.items) || !b.items.length) return err(res, 400, '采购明细不能为空');
    const items = b.items.map((it: any) => ({
      productId: String(it.productId || ''),
      qty: Math.floor(num(it.qty)),
      costPrice: num(it.costPrice),
      serials: Array.isArray(it.serials) ? it.serials.map((x: any) => normalizeSerial(x)).filter(Boolean) : [],
    }));
    if (items.some((i: any) => !i.productId || i.qty < 1 || !(i.costPrice > 0))) {
      return err(res, 400, '采购明细不正确：每行都要选商品，数量与进价必须大于 0');
    }
    const invalid = await validatePurchaseItems(tid, items);
    if (invalid) return err(res, 400, invalid);
    const totalCost = round2(items.reduce((sum, i) => sum + i.qty * i.costPrice, 0));
    await db.transaction(async (tx) => {
      await tx.delete(purchaseItems).where(eq(purchaseItems.purchaseId, pur.id));
      for (const it of items) {
        await tx.insert(purchaseItems).values({
          purchaseId: pur.id,
          productId: it.productId,
          qty: it.qty,
          costPrice: String(it.costPrice),
          serials: JSON.stringify(it.serials ?? []),
        });
      }
      await tx
        .update(purchases)
        .set({
          supplier: b.supplier != null ? String(b.supplier) : pur.supplier,
          remark: b.remark != null ? String(b.remark) : pur.remark,
          totalCost: String(totalCost),
        })
        .where(eq(purchases.id, pur.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: req.user!.accountId,
        action: 'edit',
        targetType: 'purchase',
        targetId: pur.id,
        summary: `编辑待审核采购单明细（供应商 ${b.supplier ?? pur.supplier ?? ''}，总成本 ${totalCost} 元）`,
      });
    });
    return res.json({ ok: true });
  }),
);

router.patch(
  '/purchases/:id/note',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(purchases).where(and(eq(purchases.id, req.params.id), eq(purchases.tenantId, tid)));
    if (!rows.length) return err(res, 404, '采购单不存在');
    const pur = rows[0];
    if (!storeInScope(req, pur.storeId)) return err(res, 403, '门店账号只能编辑本店或授权门店的采购单');
    const b = (req.body || {}) as any;
    const set: any = {};
    if (b.supplier != null) set.supplier = String(b.supplier);
    if (b.remark != null) set.remark = String(b.remark);
    if (!Object.keys(set).length) return err(res, 400, '没有要修改的字段');
    await db.update(purchases).set(set).where(eq(purchases.id, pur.id));
    await writeOpLog(db, {
      tenantId: tid,
      accountId: req.user!.accountId,
      action: 'edit',
      targetType: 'purchase',
      targetId: pur.id,
      summary: `修改采购单非关键字段：${Object.keys(set).join('、')}`,
    });
    return res.json({ ok: true });
  }),
);

router.delete(
  '/purchases/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(purchases).where(and(eq(purchases.id, req.params.id), eq(purchases.tenantId, tid)));
    if (!rows.length) return err(res, 404, '采购单不存在');
    const pur = rows[0];
    if (!storeInScope(req, pur.storeId)) return err(res, 403, '门店账号只能删除本店或授权门店的采购单');
    if (pur.status !== 'pending') return err(res, 400, '只有待审核的采购单可以删除；已入库的单据请走驳回/备注说明');
    await db.transaction(async (tx) => {
      await tx.delete(purchaseItems).where(eq(purchaseItems.purchaseId, pur.id));
      await tx.delete(purchases).where(eq(purchases.id, pur.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: req.user!.accountId,
        action: 'delete',
        targetType: 'purchase',
        targetId: pur.id,
        summary: `删除待审核采购单（供应商 ${pur.supplier ?? ''}，总成本 ${num(pur.totalCost)} 元）`,
      });
    });
    return res.json({ ok: true });
  }),
);

/* 操作日志查询（第十一批，商户管理员） */
router.get(
  '/op-logs',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db
      .select()
      .from(opLogs)
      .where(eq(opLogs.tenantId, tid))
      .orderBy(desc(opLogs.createdAt))
      .limit(200);
    return res.json({
      logs: rows.map((r) => ({
        id: r.id,
        action: r.action,
        target_type: r.targetType,
        target_id: r.targetId,
        summary: r.summary,
        created_at: r.createdAt,
      })),
    });
  }),
);

router.get(
  '/purchases',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(purchases.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(inArray(purchases.storeId, scopeSet));
    else if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purchases.storeId, req.query.storeId as string));
    const rows = await db.select().from(purchases).where(and(...conds)).orderBy(desc(purchases.createdAt));
    const out: any[] = [];
    for (const p of rows) {
      const items = await db.select().from(purchaseItems).where(eq(purchaseItems.purchaseId, p.id));
      out.push({ ...p, totalCost: num(p.totalCost), items: items.map((i) => ({ ...i, costPrice: num(i.costPrice), serials: parseSerialList(i.serials) })) });
    }
    return res.json(out);
  }),
);

/* 调拨（第四批起改为确认流：发起只建调拨单，不挪库存；调入店确认后才生效） */

function parseSerialList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

/** 真正执行挪库：串号逐台改门店 + transfer_out/in 流水 + 两店库存增减。仅确认调拨单时调用。 */
async function executeTransfer(
  tx: any,
  tid: string,
  o: { fromStoreId: string; toStoreId: string; productId: string; serialManaged: boolean; serialList: string[]; qty: number; refId: string | null },
) {
  if (o.serialManaged) {
    for (const s of o.serialList) {
      const row = await tx
        .select()
        .from(serials)
        .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, o.fromStoreId)))
        .limit(1);
      if (!row.length) throw Object.assign(new Error(`串号 ${s} 已不在调出门店库存中，无法确认调拨`), { status: 400 });
      await tx.update(serials).set({ storeId: o.toStoreId }).where(eq(serials.id, row[0].id));
      await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.fromStoreId, productId: o.productId, type: 'transfer_out', qtyChange: -1, serial: s, refId: o.refId, remark: null });
      await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.toStoreId, productId: o.productId, type: 'transfer_in', qtyChange: 1, serial: s, refId: o.refId, remark: null });
    }
    await adjustStock(tx, tid, o.fromStoreId, o.productId, -o.serialList.length);
    await adjustStock(tx, tid, o.toStoreId, o.productId, o.serialList.length);
  } else {
    await adjustStock(tx, tid, o.fromStoreId, o.productId, -o.qty);
    await adjustStock(tx, tid, o.toStoreId, o.productId, o.qty);
    await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.fromStoreId, productId: o.productId, type: 'transfer_out', qtyChange: -o.qty, serial: null, refId: o.refId, remark: null });
    await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.toStoreId, productId: o.productId, type: 'transfer_in', qtyChange: o.qty, serial: null, refId: o.refId, remark: null });
  }
  // 调入店均价按调出店均价加权（第十七批）：全商户成本池不因调拨失真；调出店均价不变。
  const srcAvg = await getAvgCost(tx, o.fromStoreId, o.productId);
  if (srcAvg != null) {
    await bumpAvgCost(tx, tid, o.toStoreId, o.productId, o.serialManaged ? o.serialList.length : o.qty, srcAvg);
  }
}

async function transferOrderOutList(tid: string, rows: any[], req: Request) {
  const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  const storeNames = new Map(storeRows.map((s) => [s.id, s.name]));
  const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
  const prodNames = new Map(prodRows.map((p) => [p.id, p.name]));
  const accRows = await db.select().from(accounts).where(eq(accounts.tenantId, tid));
  const accNames = new Map(accRows.map((a) => [a.id, a.username]));
  const scopeSet = scopeStoreIds(req);
  const isAdmin = req.user!.role !== 'store_admin';
  return rows.map((r) => {
    const canHandle = r.status === 'pending' && (isAdmin || (scopeSet ? scopeSet.includes(r.toStoreId) : false));
    return {
      id: r.id,
      transfer_no: r.transferNo,
      from_store_id: r.fromStoreId,
      from_store_name: storeNames.get(r.fromStoreId) ?? '',
      to_store_id: r.toStoreId,
      to_store_name: storeNames.get(r.toStoreId) ?? '',
      product_id: r.productId,
      product_name: prodNames.get(r.productId) ?? '',
      qty: r.qty,
      serials: parseSerialList(r.serials),
      status: r.status,
      created_by: r.createdBy,
      created_by_name: r.createdBy ? (accNames.get(r.createdBy) ?? '') : '',
      confirmed_by: r.confirmedBy,
      confirmed_by_name: r.confirmedBy ? (accNames.get(r.confirmedBy) ?? '') : '',
      confirmed_at: r.confirmedAt,
      created_at: r.createdAt,
      note: r.note,
      can_confirm: canHandle,
      can_reject: canHandle,
      can_cancel: r.status === 'pending' && (isAdmin || r.createdBy === req.user!.accountId),
    };
  });
}

/* 发起调拨：只建单（pending），不挪库存、不写流水 */
router.post(
  '/transfers',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { fromStoreId, toStoreId, productId, qty, serial, serials: serialsIn, remark } = req.body || {};
    if (!fromStoreId || !toStoreId || !productId) return err(res, 400, '请填写调出门店、调入门店和商品');
    if (fromStoreId === toStoreId) return err(res, 400, '调出门店与调入门店不能相同');
    if (!storeInScope(req, fromStoreId)) return err(res, 403, '门店账号只能从本店或授权门店发起调拨');
    if (!(await assertStoreInTenant(fromStoreId, tid)) || !(await assertStoreInTenant(toStoreId, tid)))
      return err(res, 403, '门店不属于当前商户');
    const pr = await db.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tid))).limit(1);
    if (!pr.length) return err(res, 403, '商品不属于当前商户');
    const ss: string[] = (Array.isArray(serialsIn) ? serialsIn : serial ? [serial] : [])
      .map((x: any) => normalizeSerial(x))
      .filter(Boolean);
    const q = pr[0].serialManaged ? ss.length : Number(qty);
    if (!q || q <= 0) return err(res, 400, '调拨数量不正确');
    if (pr[0].serialManaged) {
      if (!ss.length) return err(res, 400, '串号商品请指定串号');
      assertSerialNoDupInBatch(ss);
      const noTransferDisplay = await displayNoTransfer(db, tid);
      for (const s of ss) {
        const row = await db
          .select()
          .from(serials)
          .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, fromStoreId), eq(serials.productId, productId)))
          .limit(1);
        if (!row.length) return err(res, 400, `串号 ${s} 不在调出门店库存中`);
        // 陈列机禁调拨（第二十一批，商户开关默认开）
        if (noTransferDisplay && (row[0].unitType ?? 'sale') === 'display') {
          return err(res, 400, `串号 ${s} 是陈列机，商户已设置禁止调拨陈列机；如需调拨请先转回销售机`);
        }
      }
      const pend = await db
        .select()
        .from(transferOrders)
        .where(and(eq(transferOrders.tenantId, tid), eq(transferOrders.status, 'pending')));
      for (const p of pend) {
        const occupied = parseSerialList(p.serials);
        for (const s of ss) {
          if (occupied.includes(s)) return err(res, 400, `串号 ${s} 已在调拨单 ${p.transferNo} 中待确认，不能重复发起`);
        }
      }
    } else {
      const st = await db.select().from(stock).where(and(eq(stock.storeId, fromStoreId), eq(stock.productId, productId))).limit(1);
      if (!st.length || st[0].qty < q) return err(res, 400, '调出门店库存不足');
    }
    let no = transferNo();
    for (let i = 0; i < 5; i++) {
      const ex = await db.select().from(transferOrders).where(eq(transferOrders.transferNo, no)).limit(1);
      if (!ex.length) break;
      no = transferNo();
    }
    const [row] = await db
      .insert(transferOrders)
      .values({
        tenantId: tid,
        transferNo: no,
        fromStoreId,
        toStoreId,
        productId,
        qty: pr[0].serialManaged ? ss.length : q,
        serials: pr[0].serialManaged ? JSON.stringify(ss) : '',
        status: 'pending',
        createdBy: req.user!.accountId,
        note: remark || '',
      })
      .returning();
    // 待确认期间串码置「在途」（第十九批）：账面仍在调出店，业务态锁定待确认
    if (pr[0].serialManaged) {
      for (const s of ss) {
        await setSerialBizStatus(db, tid, s, 'in_transit', { sourceType: 'transfer', sourceId: row.id, remark: `调拨单 ${no} 待确认` });
      }
    }
    const [out] = await transferOrderOutList(tid, [row], req);
    return res.status(201).json({ ok: true, transfer_order: out });
  }),
);

/* 调拨单列表：门店账号只看与本店相关（调出或调入）的单 */
router.get(
  '/transfer-orders',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const scope = String(req.query.scope || 'all');
    const conds = [eq(transferOrders.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(or(inArray(transferOrders.fromStoreId, scopeSet), inArray(transferOrders.toStoreId, scopeSet))!);
    if (scope === 'pending_mine') {
      conds.push(eq(transferOrders.status, 'pending'));
      if (scopeSet) conds.push(inArray(transferOrders.toStoreId, scopeSet));
    } else if (scope === 'created_mine') {
      conds.push(eq(transferOrders.createdBy, req.user!.accountId));
    } else if (req.query.status) {
      conds.push(eq(transferOrders.status, String(req.query.status)));
    }
    const rows = await db.select().from(transferOrders).where(and(...conds)).orderBy(desc(transferOrders.createdAt)).limit(200);
    return res.json(await transferOrderOutList(tid, rows, req));
  }),
);

async function loadPendingTransfer(req: Request, res: Response, tid: string) {
  const rows = await db
    .select()
    .from(transferOrders)
    .where(and(eq(transferOrders.id, req.params.id), eq(transferOrders.tenantId, tid)))
    .limit(1);
  if (!rows.length) {
    err(res, 404, '调拨单不存在');
    return null;
  }
  if (rows[0].status !== 'pending') {
    err(res, 400, '该调拨单已处理，不能重复操作');
    return null;
  }
  return rows[0];
}

/* 确认调拨：调入店门店账号或商户管理员（可代确认）。确认时再验一次串码并执行挪库。 */
router.post(
  '/transfer-orders/:id/confirm',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadPendingTransfer(req, res, tid);
    if (!o) return;
    if (!storeInScope(req, o.toStoreId)) return err(res, 403, '只有调入门店（或其授权账号）可确认该调拨单');
    const pr = await db.select().from(products).where(eq(products.id, o.productId)).limit(1);
    const serialList = parseSerialList(o.serials);
    await db.transaction(async (tx) => {
      // 幂等（第二十八批）：先按「待确认」条件抢占状态，防并发重复确认导致数量商品重复调拨
      const flipped = await tx
        .update(transferOrders)
        .set({ status: 'confirmed', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(transferOrders.id, o.id), eq(transferOrders.status, 'pending')))
        .returning({ id: transferOrders.id });
      if (!flipped.length) fail('该调拨单已被确认处理，请刷新后重试');
      await executeTransfer(tx, tid, {
        fromStoreId: o.fromStoreId,
        toStoreId: o.toStoreId,
        productId: o.productId,
        serialManaged: pr.length ? pr[0].serialManaged : serialList.length > 0,
        serialList,
        qty: o.qty,
        refId: o.id,
      });
      await tx
        .update(transferOrders)
        .set({ status: 'confirmed', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(eq(transferOrders.id, o.id));
      for (const s of serialList) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'transfer', sourceId: o.id, remark: `调拨单 ${o.transferNo} 已确认到店` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* 驳回调拨：权限同确认；驳回不动任何库存 */
router.post(
  '/transfer-orders/:id/reject',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadPendingTransfer(req, res, tid);
    if (!o) return;
    if (!storeInScope(req, o.toStoreId)) return err(res, 403, '只有调入门店（或其授权账号）可驳回该调拨单');
    // 原子驳回（本批补齐）：事务内按「待确认」条件抢占状态 + 同事务清串码业务态，防并发重复处理
    await db.transaction(async (tx) => {
      const flipped = await tx
        .update(transferOrders)
        .set({ status: 'rejected', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(transferOrders.id, o.id), eq(transferOrders.status, 'pending')))
        .returning({ id: transferOrders.id });
      if (!flipped.length) fail('该调拨单已被处理，请刷新后重试');
      for (const s of parseSerialList(o.serials)) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'transfer', sourceId: o.id, remark: `调拨单 ${o.transferNo} 已驳回` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* 撤销调拨：发起人本人或商户管理员；撤销不动任何库存 */
router.post(
  '/transfer-orders/:id/cancel',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadPendingTransfer(req, res, tid);
    if (!o) return;
    if (req.user!.role === 'store_admin' && o.createdBy !== req.user!.accountId) return err(res, 403, '只能撤销自己发起的调拨单');
    // 原子撤销（本批补齐）：事务内按「待确认」条件抢占状态 + 同事务清串码业务态，防并发重复处理
    await db.transaction(async (tx) => {
      const flipped = await tx
        .update(transferOrders)
        .set({ status: 'cancelled', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(transferOrders.id, o.id), eq(transferOrders.status, 'pending')))
        .returning({ id: transferOrders.id });
      if (!flipped.length) fail('该调拨单已被处理，请刷新后重试');
      for (const s of parseSerialList(o.serials)) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'transfer', sourceId: o.id, remark: `调拨单 ${o.transferNo} 已撤销` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 退库单（第十四批）：门店退货回总仓，确认流同调拨 ---------------- */

async function returnOrderOutList(tid: string, rows: any[], req: Request) {
  const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  const storeNames = new Map(storeRows.map((s) => [s.id, s.name]));
  const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
  const prodNames = new Map(prodRows.map((p) => [p.id, p.name]));
  const accRows = await db.select().from(accounts).where(eq(accounts.tenantId, tid));
  const accNames = new Map(accRows.map((a) => [a.id, a.username]));
  const isAdmin = req.user!.role !== 'store_admin';
  return rows.map((r) => ({
    id: r.id,
    return_no: r.returnNo,
    from_store_id: r.fromStoreId,
    from_store_name: storeNames.get(r.fromStoreId) ?? '',
    to_store_id: r.toStoreId,
    to_store_name: storeNames.get(r.toStoreId) ?? '总仓',
    product_id: r.productId,
    product_name: prodNames.get(r.productId) ?? '',
    qty: r.qty,
    serials: parseSerialList(r.serials),
    status: r.status,
    created_by_name: r.createdBy ? (accNames.get(r.createdBy) ?? '') : '',
    confirmed_by_name: r.confirmedBy ? (accNames.get(r.confirmedBy) ?? '') : '',
    confirmed_at: r.confirmedAt,
    created_at: r.createdAt,
    note: r.note,
    can_confirm: r.status === 'pending' && isAdmin,
    can_reject: r.status === 'pending' && isAdmin,
    can_cancel: r.status === 'pending' && (isAdmin || r.createdBy === req.user!.accountId),
  }));
}

/* 发起退库：只建单（pending），不挪库存；目标固定为总仓 */
router.post(
  '/return-orders',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { fromStoreId, productId, qty, serial, serials: serialsIn, remark } = req.body || {};
    if (!fromStoreId || !productId) return err(res, 400, '请填写退库门店和商品');
    if (!storeInScope(req, fromStoreId)) return err(res, 403, '门店账号只能从本店或授权门店发起退库');
    if (!(await assertStoreInTenant(fromStoreId, tid))) return err(res, 403, '门店不属于当前商户');
    const fromStore = await db.select().from(stores).where(eq(stores.id, fromStoreId)).limit(1);
    if (fromStore.length && fromStore[0].isWarehouse) return err(res, 400, '总仓是退库目标，不能从总仓发起退库');
    const warehouse = await ensureWarehouse(tid);
    const pr = await db.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tid))).limit(1);
    if (!pr.length) return err(res, 403, '商品不属于当前商户');
    const ss: string[] = (Array.isArray(serialsIn) ? serialsIn : serial ? [serial] : [])
      .map((x: any) => normalizeSerial(x))
      .filter(Boolean);
    const q = pr[0].serialManaged ? ss.length : Number(qty);
    if (!q || q <= 0) return err(res, 400, '退库数量不正确');
    const locked = await lockedSerialSet(tid);
    if (pr[0].serialManaged) {
      if (!ss.length) return err(res, 400, '串号商品请指定串号');
      assertSerialNoDupInBatch(ss);
      for (const s of ss) {
        const row = await db
          .select()
          .from(serials)
          .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, fromStoreId), eq(serials.productId, productId)))
          .limit(1);
        if (!row.length) return err(res, 400, `串号 ${s} 不在退库门店库存中`);
        if (locked.has(s)) return err(res, 400, `串号 ${s} 已在待确认的调拨/退库单中，不能重复发起`);
      }
    } else {
      const st = await db.select().from(stock).where(and(eq(stock.storeId, fromStoreId), eq(stock.productId, productId))).limit(1);
      if (!st.length || st[0].qty < q) return err(res, 400, '退库门店库存不足');
    }
    let no = stockReturnNo();
    for (let i = 0; i < 5; i++) {
      const ex = await db.select().from(returnOrders).where(eq(returnOrders.returnNo, no)).limit(1);
      if (!ex.length) break;
      no = stockReturnNo();
    }
    const [row] = await db
      .insert(returnOrders)
      .values({
        tenantId: tid,
        returnNo: no,
        fromStoreId,
        toStoreId: warehouse.id,
        productId,
        qty: pr[0].serialManaged ? ss.length : q,
        serials: pr[0].serialManaged ? JSON.stringify(ss) : '',
        status: 'pending',
        createdBy: req.user!.accountId,
        note: remark || '',
      })
      .returning();
    if (pr[0].serialManaged) {
      for (const s of ss) {
        await setSerialBizStatus(db, tid, s, 'in_transit', { sourceType: 'return_order', sourceId: row.id, remark: `退库单 ${no} 待确认` });
      }
    }
    const [out] = await returnOrderOutList(tid, [row], req);
    return res.status(201).json({ ok: true, return_order: out });
  }),
);

/* 退库单列表：门店账号只看本店（及授权店）发起的 */
router.get(
  '/return-orders',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(returnOrders.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(inArray(returnOrders.fromStoreId, scopeSet));
    if (req.query.status) conds.push(eq(returnOrders.status, String(req.query.status)));
    const rows = await db.select().from(returnOrders).where(and(...conds)).orderBy(desc(returnOrders.createdAt)).limit(200);
    return res.json(await returnOrderOutList(tid, rows, req));
  }),
);

async function loadPendingReturn(req: Request, res: Response, tid: string) {
  const rows = await db
    .select()
    .from(returnOrders)
    .where(and(eq(returnOrders.id, req.params.id), eq(returnOrders.tenantId, tid)))
    .limit(1);
  if (!rows.length) {
    err(res, 404, '退库单不存在');
    return null;
  }
  if (rows[0].status !== 'pending') {
    err(res, 400, '该退库单已处理，不能重复操作');
    return null;
  }
  return rows[0];
}

/* 确认退库（代总仓收货）：仅商户管理员；确认时复验串码并复用调拨过户执行 */
router.post(
  '/return-orders/:id/confirm',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const o = await loadPendingReturn(req, res, tid);
    if (!o) return;
    const pr = await db.select().from(products).where(eq(products.id, o.productId)).limit(1);
    const serialList = parseSerialList(o.serials);
    await db.transaction(async (tx) => {
      // 幂等（第二十八批）：先按「待确认」条件抢占状态，防并发重复确认导致数量商品重复退库
      const flipped = await tx
        .update(returnOrders)
        .set({ status: 'confirmed', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(returnOrders.id, o.id), eq(returnOrders.status, 'pending')))
        .returning({ id: returnOrders.id });
      if (!flipped.length) fail('该退库单已被确认处理，请刷新后重试');
      await executeTransfer(tx, tid, {
        fromStoreId: o.fromStoreId,
        toStoreId: o.toStoreId,
        productId: o.productId,
        serialManaged: pr.length ? pr[0].serialManaged : serialList.length > 0,
        serialList,
        qty: o.qty,
        refId: o.id,
      });
      await tx
        .update(returnOrders)
        .set({ status: 'confirmed', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(eq(returnOrders.id, o.id));
      for (const s of serialList) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'return_order', sourceId: o.id, remark: `退库单 ${o.returnNo} 已确认入总仓` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* 驳回退库：仅商户管理员；不动库存 */
router.post(
  '/return-orders/:id/reject',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const o = await loadPendingReturn(req, res, tid);
    if (!o) return;
    // 原子驳回（本批补齐）：事务内按「待确认」条件抢占状态 + 同事务清串码业务态，防并发重复处理
    await db.transaction(async (tx) => {
      const flipped = await tx
        .update(returnOrders)
        .set({ status: 'rejected', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(returnOrders.id, o.id), eq(returnOrders.status, 'pending')))
        .returning({ id: returnOrders.id });
      if (!flipped.length) fail('该退库单已被处理，请刷新后重试');
      for (const s of parseSerialList(o.serials)) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'return_order', sourceId: o.id, remark: `退库单 ${o.returnNo} 已驳回` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* 撤销退库：发起人本人或商户管理员；不动库存 */
router.post(
  '/return-orders/:id/cancel',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadPendingReturn(req, res, tid);
    if (!o) return;
    if (req.user!.role === 'store_admin' && o.createdBy !== req.user!.accountId) return err(res, 403, '只能撤销自己发起的退库单');
    // 原子撤销（本批补齐）：事务内按「待确认」条件抢占状态 + 同事务清串码业务态，防并发重复处理
    await db.transaction(async (tx) => {
      const flipped = await tx
        .update(returnOrders)
        .set({ status: 'cancelled', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(returnOrders.id, o.id), eq(returnOrders.status, 'pending')))
        .returning({ id: returnOrders.id });
      if (!flipped.length) fail('该退库单已被处理，请刷新后重试');
      for (const s of parseSerialList(o.serials)) {
        await setSerialBizStatus(tx, tid, s, '', { sourceType: 'return_order', sourceId: o.id, remark: `退库单 ${o.returnNo} 已撤销` });
      }
    });
    return res.json({ ok: true });
  }),
);

/* ---------------- 采购退货 / 退供应商（第十四批）：仅商户管理员 ---------------- */

/** 串码的入库成本：优先它自己的入库批次，其次该商品最近一次入库批次，再退商品成本价。 */
async function serialInboundCost(tid: string, serialRow: any, productId: string): Promise<number> {
  if (serialRow.purchaseId) {
    const it = await db
      .select()
      .from(purchaseItems)
      .where(and(eq(purchaseItems.purchaseId, serialRow.purchaseId), eq(purchaseItems.productId, productId)))
      .limit(1);
    if (it.length) return num(it[0].costPrice);
  }
  return latestInboundCost(tid, productId);
}
async function latestInboundCost(tid: string, productId: string): Promise<number> {
  const rows = await db
    .select({ costPrice: purchaseItems.costPrice })
    .from(purchaseItems)
    .innerJoin(purchases, eq(purchaseItems.purchaseId, purchases.id))
    .where(and(eq(purchases.tenantId, tid), eq(purchaseItems.productId, productId), eq(purchases.status, 'done')))
    .orderBy(desc(purchases.createdAt))
    .limit(1);
  if (rows.length) return num(rows[0].costPrice);
  const p = await db.select().from(products).where(eq(products.id, productId)).limit(1);
  return p.length ? num(p[0].costPrice) : 0;
}

async function purchaseReturnOut(tid: string, rows: any[]) {
  const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
  const storeNames = new Map(storeRows.map((s) => [s.id, s.name]));
  const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
  const prodNames = new Map(prodRows.map((p) => [p.id, p.name]));
  const out: any[] = [];
  for (const r of rows) {
    const items = await db.select().from(purchaseReturnItems).where(eq(purchaseReturnItems.returnId, r.id));
    out.push({
      id: r.id,
      return_no: r.returnNo,
      supplier: r.supplier,
      store_id: r.storeId,
      store_name: storeNames.get(r.storeId) ?? '',
      total_amount: num(r.totalAmount),
      account_id: r.accountId,
      status: r.status,
      note: r.note,
      created_at: r.createdAt,
      confirmed_at: r.confirmedAt,
      items: items.map((i) => ({
        id: i.id,
        product_id: i.productId,
        product_name: prodNames.get(i.productId) ?? '',
        qty: i.qty,
        return_price: num(i.returnPrice),
        cost_price: num(i.costPrice),
        serials: parseSerialList(i.serials),
      })),
    });
  }
  return out;
}

/* 新建采购退货单：只建单（pending），确认执行才出库 */
router.post(
  '/purchase-returns',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const { supplier, storeId, accountId, note, items } = req.body || {};
    if (!storeId) return err(res, 400, '请选择出库门店（可为总仓）');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!Array.isArray(items) || !items.length) return err(res, 400, '退货明细不能为空');
    if (accountId) {
      const acc = await db.select().from(finAccounts).where(and(eq(finAccounts.id, String(accountId)), eq(finAccounts.tenantId, tid))).limit(1);
      if (!acc.length) return err(res, 400, '退款入账账户不存在');
    }
    const locked = await lockedSerialSet(tid);
    const normItems: any[] = [];
    let total = 0;
    for (const it of items) {
      const productId = String(it.productId || '');
      const pr = await db.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tid))).limit(1);
      if (!pr.length) return err(res, 400, '退货明细里有不属于当前商户的商品');
      const ss: string[] = (Array.isArray(it.serials) ? it.serials : [])
        .map((x: any) => normalizeSerial(x))
        .filter(Boolean);
      if (pr[0].serialManaged) {
        if (!ss.length) return err(res, 400, `串号商品「${pr[0].name}」请逐台选择要退的串码`);
        assertSerialNoDupInBatch(ss);
        let costSum = 0;
        for (const s of ss) {
          const row = await db
            .select()
            .from(serials)
            .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, storeId), eq(serials.productId, productId)))
            .limit(1);
          if (!row.length) return err(res, 400, `串号 ${s} 不在出库门店库存中`);
          if (locked.has(s)) return err(res, 400, `串号 ${s} 已在待确认的调拨/退库单中，不能重复发起`);
          costSum += await serialInboundCost(tid, row[0], productId);
        }
        const cost = ss.length ? round2(costSum / ss.length) : 0;
        const price = it.returnPrice != null && it.returnPrice !== '' ? round2(num(it.returnPrice)) : cost;
        if (!(price >= 0)) return err(res, 400, '退货价不正确');
        total = round2(total + price * ss.length);
        normItems.push({ productId, qty: ss.length, returnPrice: price, costPrice: cost, serials: ss });
      } else {
        const q = Math.floor(num(it.qty));
        if (!q || q <= 0) return err(res, 400, `商品「${pr[0].name}」退货数量不正确`);
        const st = await db.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, productId))).limit(1);
        if (!st.length || st[0].qty < q) return err(res, 400, `商品「${pr[0].name}」库存不足`);
        const cost = await latestInboundCost(tid, productId);
        const price = it.returnPrice != null && it.returnPrice !== '' ? round2(num(it.returnPrice)) : cost;
        if (!(price >= 0)) return err(res, 400, '退货价不正确');
        total = round2(total + price * q);
        normItems.push({ productId, qty: q, returnPrice: price, costPrice: cost, serials: [] });
      }
    }
    let no = purchaseReturnNo();
    for (let i = 0; i < 5; i++) {
      const ex = await db.select().from(purchaseReturns).where(eq(purchaseReturns.returnNo, no)).limit(1);
      if (!ex.length) break;
      no = purchaseReturnNo();
    }
    const doc = await db.transaction(async (tx) => {
      const [r] = await tx
        .insert(purchaseReturns)
        .values({
          tenantId: tid,
          returnNo: no,
          supplier: supplier || null,
          storeId,
          totalAmount: String(total),
          accountId: accountId ? String(accountId) : null,
          status: 'pending',
          createdBy: req.user!.accountId,
          note: note || '',
        })
        .returning();
      for (const it of normItems) {
        await tx.insert(purchaseReturnItems).values({
          returnId: r.id,
          productId: it.productId,
          qty: it.qty,
          returnPrice: String(it.returnPrice),
          costPrice: String(it.costPrice),
          serials: JSON.stringify(it.serials),
        });
        for (const s of it.serials) {
          await setSerialBizStatus(tx, tid, s, 'returning', { sourceType: 'purchase_return', sourceId: r.id, remark: `采购退货单 ${no} 待确认` });
        }
      }
      return r;
    });
    const [out] = await purchaseReturnOut(tid, [doc]);
    return res.status(201).json({ ok: true, purchase_return: out });
  }),
);

router.get(
  '/purchase-returns',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const conds = [eq(purchaseReturns.tenantId, tid)];
    if (req.query.status) conds.push(eq(purchaseReturns.status, String(req.query.status)));
    const rows = await db.select().from(purchaseReturns).where(and(...conds)).orderBy(desc(purchaseReturns.createdAt)).limit(200);
    return res.json(await purchaseReturnOut(tid, rows));
  }),
);

/* 确认执行采购退货：出库 + 串码置 returned + 轨迹流水；指定了退款账户才记资金流水 */
router.post(
  '/purchase-returns/:id/confirm',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(purchaseReturns).where(and(eq(purchaseReturns.id, req.params.id), eq(purchaseReturns.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 404, '采购退货单不存在');
    const doc = rows[0];
    if (doc.status !== 'pending') return err(res, 400, '该采购退货单已处理，不能重复操作');
    const items = await db.select().from(purchaseReturnItems).where(eq(purchaseReturnItems.returnId, doc.id));
    if (!items.length) return err(res, 400, '退货明细为空');
    await db.transaction(async (tx) => {
      // 幂等（第二十八批）：先按「待确认」条件抢占状态，防并发重复确认导致数量商品重复出库/重复记退款流水
      const flipped = await tx
        .update(purchaseReturns)
        .set({ status: 'done', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(and(eq(purchaseReturns.id, doc.id), eq(purchaseReturns.status, 'pending')))
        .returning({ id: purchaseReturns.id });
      if (!flipped.length) fail('该采购退货单已被处理，请刷新后重试');
      for (const it of items) {
        const ss = parseSerialList(it.serials);
        if (ss.length) {
          for (const s of ss) {
            const row = await tx
              .select()
              .from(serials)
              .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, doc.storeId)))
              .limit(1);
            if (!row.length) throw Object.assign(new Error(`串号 ${s} 已不在出库门店库存中，无法执行退货`), { status: 400 });
            await tx.update(serials).set({ status: 'returned', bizStatus: '' }).where(eq(serials.id, row[0].id));
            await tx.insert(serialStatusEvents).values({
              tenantId: tid, serialId: row[0].id, serial: s,
              fromLabel: '退货中', toLabel: '已退供应商',
              sourceType: 'purchase_return', sourceId: doc.id,
              remark: `采购退货单 ${doc.returnNo} 已执行，退回供应商`,
            });
            await tx.insert(stockMovements).values({ tenantId: tid, storeId: doc.storeId, productId: it.productId, type: 'purchase_return', qtyChange: -1, serial: s, refId: doc.id, remark: `退供应商${doc.supplier ? `：${doc.supplier}` : ''}` });
          }
          await adjustStock(tx, tid, doc.storeId, it.productId, -ss.length);
        } else {
          const st = await tx.select().from(stock).where(and(eq(stock.storeId, doc.storeId), eq(stock.productId, it.productId))).limit(1);
          if (!st.length || st[0].qty < it.qty) throw Object.assign(new Error('库存不足，无法执行退货'), { status: 400 });
          await adjustStock(tx, tid, doc.storeId, it.productId, -it.qty);
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: doc.storeId, productId: it.productId, type: 'purchase_return', qtyChange: -it.qty, serial: null, refId: doc.id, remark: `退供应商${doc.supplier ? `：${doc.supplier}` : ''}` });
        }
      }
      if (doc.accountId && num(doc.totalAmount) > 0) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: doc.storeId,
          accountId: doc.accountId,
          direction: 'in',
          amount: num(doc.totalAmount),
          category: '采购退货退款',
          sourceType: 'purchase_return',
          sourceId: doc.id,
          refLabel: doc.returnNo,
          remark: `退供应商${doc.supplier ? `：${doc.supplier}` : ''}`,
        });
      }
      await tx
        .update(purchaseReturns)
        .set({ status: 'done', confirmedBy: req.user!.accountId, confirmedAt: new Date() })
        .where(eq(purchaseReturns.id, doc.id));
    });
    return res.json({ ok: true });
  }),
);

/* 撤销采购退货单：仅 pending 可撤销，不动库存 */
router.post(
  '/purchase-returns/:id/cancel',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const rows = await db.select().from(purchaseReturns).where(and(eq(purchaseReturns.id, req.params.id), eq(purchaseReturns.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 404, '采购退货单不存在');
    if (rows[0].status !== 'pending') return err(res, 400, '只有待确认的采购退货单可以撤销');
    // 原子撤销（本批补齐）：事务内按「待确认」条件抢占状态 + 同事务清串码业务态，防并发重复处理
    await db.transaction(async (tx) => {
      const flipped = await tx
        .update(purchaseReturns)
        .set({ status: 'cancelled' })
        .where(and(eq(purchaseReturns.id, rows[0].id), eq(purchaseReturns.status, 'pending')))
        .returning({ id: purchaseReturns.id });
      if (!flipped.length) fail('该采购退货单已被处理，请刷新后重试');
      const cancelItems = await tx.select().from(purchaseReturnItems).where(eq(purchaseReturnItems.returnId, rows[0].id));
      for (const it of cancelItems) {
        for (const s of parseSerialList(it.serials)) {
          await setSerialBizStatus(tx, tid, s, '', { sourceType: 'purchase_return', sourceId: rows[0].id, remark: `采购退货单 ${rows[0].returnNo} 已撤销` });
        }
      }
    });
    return res.json({ ok: true });
  }),
);

/* 盘点 */
router.post(
  '/stocktake',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, productId, qty } = req.body || {};
    if (!storeId || !productId || !Number.isInteger(qty) || qty < 0) return err(res, 400, '请填写门店、商品和盘点数量');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!storeInScope(req, storeId)) return err(res, 403, '门店账号只能盘点本店或授权门店库存');
    const pr = await db.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tid))).limit(1);
    if (!pr.length) return err(res, 403, '商品不属于当前商户');
    if (pr[0].serialManaged) return err(res, 400, '串号商品不允许盘点数量，请以串号为准');
    const result = await db.transaction(async (tx) => {
      const rows = await tx.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, productId))).limit(1);
      const oldQty = rows.length ? rows[0].qty : 0;
      if (!rows.length) await tx.insert(stock).values({ tenantId: tid, storeId, productId, qty });
      else await tx.update(stock).set({ qty }).where(eq(stock.id, rows[0].id));
      await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId, type: 'stocktake', qtyChange: qty - oldQty, serial: null, refId: null, remark: `盘点：${oldQty} → ${qty}` });
      return { oldQty, qty };
    });
    return res.json({ ok: true, ...result });
  }),
);

/* ---------------- 盘点单（第八批）：录盘点结果 → 提交 → 审核确认后才调账 ---------------- */
function stocktakeNo(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `PD${ymd}${Math.floor(100000 + Math.random() * 900000)}`;
}

const stocktakeOut = (o: typeof stocktakeOrders.$inferSelect, storeName: string) => ({
  id: o.id,
  stocktake_no: o.stocktakeNo,
  store_id: o.storeId,
  store_name: storeName,
  status: o.status,
  created_by: o.createdBy,
  audited_by: o.auditedBy,
  audited_at: o.auditedAt,
  created_at: o.createdAt,
});

async function loadStocktake(tid: string, id: string) {
  const rows = await db.select().from(stocktakeOrders).where(and(eq(stocktakeOrders.id, id), eq(stocktakeOrders.tenantId, tid)));
  return rows[0] || null;
}

router.get(
  '/stocktakes',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(stocktakeOrders.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(inArray(stocktakeOrders.storeId, scopeSet));
    else if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(stocktakeOrders.storeId, req.query.storeId as string));
    const rows = await db.select().from(stocktakeOrders).where(and(...conds)).orderBy(desc(stocktakeOrders.createdAt)).limit(200);
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const names = new Map(storeRows.map((s) => [s.id, s.name]));
    return res.json(rows.map((o) => stocktakeOut(o, names.get(o.storeId) ?? '')));
  }),
);

router.post(
  '/stocktakes',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const storeId = String((req.body || {}).storeId || '');
    if (!storeId) return err(res, 400, '请选择门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!storeInScope(req, storeId)) return err(res, 403, '门店账号只能盘点本店或授权门店');
    // 盘点互斥（第二十七批）：同门店同时只能有一张未完结盘点单（草稿/待确认），不分角色
    const openTakes = await db
      .select()
      .from(stocktakeOrders)
      .where(and(eq(stocktakeOrders.tenantId, tid), eq(stocktakeOrders.storeId, storeId), inArray(stocktakeOrders.status, ['draft', 'pending'])))
      .orderBy(desc(stocktakeOrders.createdAt))
      .limit(1);
    if (openTakes.length) {
      return err(res, 400, `该门店还有未完结的盘点单 ${openTakes[0].stocktakeNo}，请先处理完（确认或驳回/删除）后再新建盘点`);
    }
    const order = await db.transaction(async (tx) => {
      const [o] = await tx
        .insert(stocktakeOrders)
        .values({ tenantId: tid, stocktakeNo: stocktakeNo(), storeId, status: 'draft', createdBy: req.user!.accountId })
        .returning();
      const stockRows = await tx.select().from(stock).where(and(eq(stock.tenantId, tid), eq(stock.storeId, storeId)));
      const serialRows = await tx
        .select()
        .from(serials)
        .where(and(eq(serials.tenantId, tid), eq(serials.storeId, storeId), eq(serials.status, 'in_stock')));
      const prodIds = new Set<string>([...stockRows.map((r) => r.productId), ...serialRows.map((r) => r.productId)]);
      for (const pid of prodIds) {
        const st = stockRows.find((r) => r.productId === pid);
        const sers = serialRows.filter((r) => r.productId === pid).map((r) => r.serial);
        await tx.insert(stocktakeItems).values({
          stocktakeId: o.id,
          productId: pid,
          systemQty: st ? st.qty : sers.length,
          countedQty: null,
          serials: JSON.stringify(sers),
          countedSerials: '',
        });
      }
      return o;
    });
    return res.status(201).json({ id: order.id, stocktake_no: order.stocktakeNo, status: order.status });
  }),
);

router.get(
  '/stocktakes/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能查看本店或授权门店盘点单');
    const items = await db.select().from(stocktakeItems).where(eq(stocktakeItems.stocktakeId, o.id));
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
    const prodById = new Map(prodRows.map((p) => [p.id, p]));
    const storeRows = await db.select().from(stores).where(eq(stores.tenantId, tid));
    const names = new Map(storeRows.map((s) => [s.id, s.name]));
    return res.json({
      ...stocktakeOut(o, names.get(o.storeId) ?? ''),
      items: items.map((i) => ({
        id: i.id,
        product_id: i.productId,
        product_name: prodById.get(i.productId)?.name ?? '',
        serial_managed: !!prodById.get(i.productId)?.serialManaged,
        system_qty: i.systemQty,
        counted_qty: i.countedQty,
        serials: parseSerialList(i.serials),
        counted_serials: parseSerialList(i.countedSerials),
      })),
    });
  }),
);

router.post(
  '/stocktakes/:id/items',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能盘点本店或授权门店');
    if (o.status !== 'draft') return err(res, 400, '只有草稿状态的盘点单可以录入结果');
    const items = (req.body || {}).items;
    if (!Array.isArray(items)) return err(res, 400, '盘点结果格式不正确');
    for (const it of items) {
      const patch: Record<string, unknown> = {};
      if (it.countedQty !== undefined) {
        const q = Math.floor(Number(it.countedQty));
        if (!Number.isFinite(q) || q < 0) return err(res, 400, '实盘数量不正确');
        patch.countedQty = q;
      }
      if (it.countedSerials !== undefined) {
        const list = (Array.isArray(it.countedSerials) ? it.countedSerials : [])
          .map((x: any) => normalizeSerial(x))
          .filter(Boolean);
        assertSerialFormat(list);
        patch.countedSerials = JSON.stringify([...new Set(list)]);
        patch.countedQty = list.length;
      }
      if (Object.keys(patch).length) {
        await db
          .update(stocktakeItems)
          .set(patch)
          .where(and(eq(stocktakeItems.id, String(it.itemId)), eq(stocktakeItems.stocktakeId, o.id)));
      }
    }
    return res.json({ ok: true });
  }),
);

router.post(
  '/stocktakes/:id/submit',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能提交本店或授权门店盘点单');
    if (o.status !== 'draft') return err(res, 400, '只有草稿状态的盘点单可以提交');
    const items = await db.select().from(stocktakeItems).where(eq(stocktakeItems.stocktakeId, o.id));
    if (items.some((i) => i.countedQty == null)) return err(res, 400, '还有商品未录入实盘结果，请先补齐');
    // 原子提交（本批补齐）：按「草稿」条件抢占状态，防并发重复提交
    const flipped = await db
      .update(stocktakeOrders)
      .set({ status: 'pending' })
      .where(and(eq(stocktakeOrders.id, o.id), eq(stocktakeOrders.status, 'draft')))
      .returning({ id: stocktakeOrders.id });
    if (!flipped.length) return err(res, 400, '该盘点单已被提交处理，请刷新后重试');
    return res.json({ ok: true, status: 'pending' });
  }),
);

router.post(
  '/stocktakes/:id/confirm',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (o.status !== 'pending') return err(res, 400, '只有待审核的盘点单可以确认');
    const items = await db.select().from(stocktakeItems).where(eq(stocktakeItems.stocktakeId, o.id));
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tid));
    const prodById = new Map(prodRows.map((p) => [p.id, p]));
    await db.transaction(async (tx) => {
      // 幂等（第二十八批）：先按「待审核」条件抢占状态，防并发重复确认导致差异被重复调账
      const flipped = await tx
        .update(stocktakeOrders)
        .set({ status: 'confirmed', auditedBy: req.user!.accountId, auditedAt: new Date() })
        .where(and(eq(stocktakeOrders.id, o.id), eq(stocktakeOrders.status, 'pending')))
        .returning({ id: stocktakeOrders.id });
      if (!flipped.length) fail('该盘点单已被确认处理，请刷新后重试');
      for (const it of items) {
        const p = prodById.get(it.productId);
        if (!p) continue;
        if (p.serialManaged) {
          const expected = parseSerialList(it.serials);
          const counted = parseSerialList(it.countedSerials);
          // 实盘串码必须有档案、属于本盘点行商品且在本店在库（在其他门店/已售出/无档案/串货 → 整单确认失败）
          for (const cs of counted) {
            const sr = await tx
              .select()
              .from(serials)
              .where(and(eq(serials.tenantId, tid), eq(serials.serial, cs)))
              .limit(1);
            if (!sr.length) throw Object.assign(new Error(`串码 ${cs} 没有档案，无法确认盘点`), { status: 400 });
            if (sr[0].productId !== it.productId) {
              throw Object.assign(new Error(`串码 ${cs} 不属于本盘点行的商品，无法确认盘点`), { status: 400 });
            }
            if (sr[0].status !== 'in_stock' || sr[0].storeId !== o.storeId) {
              throw Object.assign(new Error(`串码 ${cs} 不在本店在库（当前状态 ${sr[0].status}），无法确认盘点`), { status: 400 });
            }
          }
          // 盘盈拦截（本批补齐）：实盘多出账面（counted 有、expected 无）的串码无建档/盘盈通道，明确报错，不再静默忽略
          const expectedSet = new Set(expected);
          const extra = counted.filter((x) => !expectedSet.has(x));
          if (extra.length) {
            throw Object.assign(new Error(`串码 ${extra.join('、')} 不在账面库存中（盘盈），系统暂无盘盈建档通道，请先核对串码或走采购入库后再盘点`), { status: 400 });
          }
          const countedSet = new Set(counted);
          const missing = expected.filter((x) => !countedSet.has(x));
          for (const ms of missing) {
            await tx
              .update(serials)
              .set({ status: 'missing', bizStatus: 'scrapped' })
              .where(and(eq(serials.tenantId, tid), eq(serials.serial, ms)));
            const msRow = await tx.select().from(serials).where(and(eq(serials.tenantId, tid), eq(serials.serial, ms))).limit(1);
            await tx.insert(serialStatusEvents).values({
              tenantId: tid, serialId: msRow.length ? msRow[0].id : null, serial: ms,
              fromLabel: '在库', toLabel: '已报损',
              sourceType: 'stocktake', sourceId: o.id,
              remark: `盘点单 ${o.stocktakeNo} 确认盘亏`,
            });
            await tx.insert(stockMovements).values({
              tenantId: tid, storeId: o.storeId, productId: it.productId, type: 'stocktake',
              qtyChange: -1, serial: ms, refId: o.id, remark: `盘点缺失 ${o.stocktakeNo}`,
            });
          }
          if (missing.length) await adjustStock(tx, tid, o.storeId, it.productId, -missing.length);
        } else {
          const counted = it.countedQty ?? it.systemQty;
          const delta = counted - it.systemQty;
          if (delta !== 0) {
            await adjustStock(tx, tid, o.storeId, it.productId, delta);
            await tx.insert(stockMovements).values({
              tenantId: tid, storeId: o.storeId, productId: it.productId, type: 'stocktake',
              qtyChange: delta, serial: null, refId: o.id, remark: `盘点 ${o.stocktakeNo}：${it.systemQty} → ${counted}`,
            });
          }
        }
      }
      await tx
        .update(stocktakeOrders)
        .set({ status: 'confirmed', auditedBy: req.user!.accountId, auditedAt: new Date() })
        .where(eq(stocktakeOrders.id, o.id));
    });
    return res.json({ ok: true, status: 'confirmed' });
  }),
);

router.post(
  '/stocktakes/:id/reject',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    if (denyStoreAdmin(req, res)) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (o.status !== 'pending') return err(res, 400, '只有待审核的盘点单可以驳回');
    // 原子驳回（本批补齐）：按「待审核」条件抢占状态，防与确认并发重复处理
    const flipped = await db
      .update(stocktakeOrders)
      .set({ status: 'rejected', auditedBy: req.user!.accountId, auditedAt: new Date() })
      .where(and(eq(stocktakeOrders.id, o.id), eq(stocktakeOrders.status, 'pending')))
      .returning({ id: stocktakeOrders.id });
    if (!flipped.length) return err(res, 400, '该盘点单已被处理，请刷新后重试');
    return res.json({ ok: true, status: 'rejected' });
  }),
);

/* 盘点单删除（第十一批）：仅草稿可删（未提交、未调账）。 */
router.delete(
  '/stocktakes/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const o = await loadStocktake(tid, req.params.id);
    if (!o) return err(res, 404, '盘点单不存在');
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能删除本店或授权门店的盘点单');
    if (o.status !== 'draft') return err(res, 400, '只有草稿状态的盘点单可以删除；已提交的请让管理员驳回');
    await db.transaction(async (tx) => {
      await tx.delete(stocktakeItems).where(eq(stocktakeItems.stocktakeId, o.id));
      await tx.delete(stocktakeOrders).where(eq(stocktakeOrders.id, o.id));
      await writeOpLog(tx, {
        tenantId: tid,
        accountId: req.user!.accountId,
        action: 'delete',
        targetType: 'stocktake',
        targetId: o.id,
        summary: `删除草稿盘点单 ${o.stocktakeNo}`,
      });
    });
    return res.json({ ok: true });
  }),
);

/* 库龄积压阈值配置（第八批）：天数存 tenant_settings.stale_days，默认 90 */
router.get(
  '/inventory/stale-setting',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(tenantSettings)
      .where(and(eq(tenantSettings.tenantId, tid), eq(tenantSettings.key, 'stale_days')))
      .limit(1);
    const v = rows.length ? Math.floor(Number(rows[0].value)) : NaN;
    return res.json({ stale_days: Number.isFinite(v) && v > 0 ? v : 90 });
  }),
);

router.put(
  '/inventory/stale-setting',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const v = Math.floor(Number((req.body || {}).staleDays ?? (req.body || {}).stale_days ?? NaN));
    if (!Number.isFinite(v) || v < 1 || v > 3650) return err(res, 400, '积压阈值天数不正确（1–3650）');
    await setTenantSetting(db, tid, 'stale_days', String(v));
    return res.json({ stale_days: v });
  }),
);

router.get(
  '/movements',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(stockMovements.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(inArray(stockMovements.storeId, scopeSet));
    else if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(stockMovements.storeId, req.query.storeId as string));
    if (req.query.productId) conds.push(eq(stockMovements.productId, req.query.productId as string));
    return res.json(await db.select().from(stockMovements).where(and(...conds)).orderBy(desc(stockMovements.createdAt)).limit(500));
  }),
);

/* 订单 */
router.get(
  '/orders',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(orders.tenantId, tid)];
    const scopeSet = scopeStoreIds(req);
    if (scopeSet) conds.push(inArray(orders.storeId, scopeSet));
    else if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(orders.storeId, req.query.storeId as string));
    const rows = await db.select().from(orders).where(and(...conds)).orderBy(desc(orders.createdAt));
    // 退货记录（第五批）：随订单一并带出，含每行已退数量
    const orderIds = rows.map((o) => o.id);
    const retRows = orderIds.length
      ? await db.select().from(orderReturns).where(inArray(orderReturns.orderId, orderIds)).orderBy(desc(orderReturns.createdAt))
      : [];
    const retItemRows = retRows.length
      ? await db.select().from(orderReturnItems).where(inArray(orderReturnItems.returnId, retRows.map((r) => r.id)))
      : [];
    const retItemsByReturn = new Map<string, any[]>();
    const returnedQtyByItem = new Map<string, number>();
    for (const ri of retItemRows) {
      const arr = retItemsByReturn.get(ri.returnId) ?? [];
      arr.push(ri);
      retItemsByReturn.set(ri.returnId, arr);
      returnedQtyByItem.set(ri.orderItemId, (returnedQtyByItem.get(ri.orderItemId) ?? 0) + ri.qty);
    }
    const retsByOrder = new Map<string, any[]>();
    for (const r of retRows) {
      const arr = retsByOrder.get(r.orderId) ?? [];
      arr.push({
        id: r.id,
        return_no: r.returnNo,
        refund_total: num(r.refundTotal),
        cash_refund: num(r.cashRefund),
        reason: r.reason,
        created_at: r.createdAt,
        items: (retItemsByReturn.get(r.id) ?? []).map((ri) => ({
          order_item_id: ri.orderItemId,
          product_id: ri.productId,
          qty: ri.qty,
          refund_amount: num(ri.refundAmount),
          serials: parseSerialList(ri.serials),
        })),
      });
      retsByOrder.set(r.orderId, arr);
    }
    const out: any[] = [];
    for (const o of rows) {
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      const rets = retsByOrder.get(o.id) ?? [];
      out.push({
        ...o,
        subtotal: num(o.subtotal),
        discount: num(o.discount),
        total: num(o.total),
        refund_total: round2(rets.reduce((a, r) => a + r.refund_total, 0)),
        returns: rets,
        items: items.map((i) => ({ ...i, price: num(i.price), returned_qty: returnedQtyByItem.get(i.id) ?? 0 })),
      });
    }
    return res.json(out);
  }),
);

router.post(
  '/orders/checkout',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, items, memberPhone, discount, pointsUsed, payMethod, memberCouponId, bookingId, staffId } = req.body || {};
    if (!storeId) return err(res, 400, '请选择门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!storeInScope(req, storeId)) return err(res, 403, '门店账号只能在本店或授权门店开单');
    const checkoutStore = await db.select().from(stores).where(eq(stores.id, storeId)).limit(1);
    if (checkoutStore.length && checkoutStore[0].isWarehouse) return err(res, 400, '总仓不对外营业，不能开单销售');
    if (!Array.isArray(items) || !items.length) return err(res, 400, '订单明细不能为空');
    const disc = round2(num(discount));
    const ptsUsed = Number(pointsUsed) || 0;
    if (!Number.isInteger(ptsUsed) || ptsUsed < 0) return err(res, 400, '积分使用数量不正确');
    // 会员先查：抢购每人限购与优惠券核销都需要会员
    let member: any = null;
    if (memberPhone) {
      const m = await db.select().from(members).where(and(eq(members.tenantId, tid), eq(members.phone, memberPhone))).limit(1);
      if (m.length) member = m[0];
    }
    if (memberCouponId && !member) return err(res, 400, '使用优惠券需先选择会员');
    // 收银当班店员快照（收银店员选择；不传则留空）
    let staffName: string | null = null;
    let staffCode: string | null = null;
    if (staffId) {
      const sRows = await db.select().from(staff).where(and(eq(staff.id, String(staffId)), eq(staff.tenantId, tid))).limit(1);
      if (!sRows.length) return err(res, 400, '店员不存在');
      staffName = sRows[0].name;
      staffCode = sRows[0].employeeNo || null;
    }
    // 1. 抢购价结算（算小计之前）：同商品多行分摊剩余额度
    const productIds = [...new Set(items.map((it: any) => String(it.productId)))];
    const flashes = await getActiveFlashForProducts(db, tid, productIds, Date.now(), member ? member.id : null);
    const flashRemain = new Map<string, { flashId: string; flashPriceYuan: number; remain: number; allowPoints: boolean }>();
    for (const f of flashes) flashRemain.set(f.productId, { flashId: f.flashId, flashPriceYuan: f.flashPriceYuan, remain: f.remainingQty, allowPoints: !!f.allowPoints });
    // 限时购「不允许积分抵扣」活动的抢购行金额（第三十批）：这部分金额不进积分抵扣基数
    let flashNoPointsAmt = 0;
    // 校验商品 / 库存 / 串号，并按抢购价拆分行（抢购行与原价行分开记）
    const effLines: { productId: string; category: string; brand: string; qty: number; priceYuan: number; serials: string[] }[] = [];
    const flashUsed: { flashId: string; qty: number }[] = [];
    // 强制配串（第二十批）：同单同商品多行时，后一行在前面已分配的基础上续配
    const allocatedByProduct = new Map<string, string[]>();
    const serialOverrides: { productName: string; expected: string[]; submitted: string[]; reason: string }[] = [];
    const noSaleDisplay = await displayNoSale(db, tid);
    for (const it of items) {
      if (!it.productId || !Number.isInteger(it.qty) || it.qty <= 0 || num(it.price) < 0) return err(res, 400, '订单明细不正确');
      const pr = await db.select().from(products).where(and(eq(products.id, it.productId), eq(products.tenantId, tid))).limit(1);
      if (!pr.length) return err(res, 403, '商品不属于当前商户');
      const ss: string[] = Array.isArray(it.serials) ? it.serials : it.serial ? [it.serial] : [];
      if (pr[0].serialManaged) {
        if (ss.length !== it.qty) return err(res, 400, `串号商品 ${pr[0].name} 每台必须指定在库串号`);
        for (const s of ss) {
          const row = await db
            .select()
            .from(serials)
            .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, storeId), eq(serials.productId, it.productId)))
            .limit(1);
          if (!row.length) return err(res, 400, `串号 ${s} 不在库`);
          // 业务态硬拦截（第二十七批）：biz_status 非空的串码一律不能销售，管理员改配也不能绕过。
          // 尤其销售退货回库的机器带 aftersales 态，必须先在「退货机转库存」确认后才可再售。
          const biz = row[0].bizStatus ?? '';
          if (biz) {
            if (biz === 'aftersales') {
              return err(res, 400, `串号 ${s} 是退货/售后待处理机器，暂不能销售；退货机请先做「退货机转库存」确认后再销售`);
            }
            return err(res, 400, `串号 ${s} 当前状态为「${serialStatusLabel(row[0].status, biz)}」，暂不能销售`);
          }
          // 陈列机禁售（第二十一批，商户开关默认开）
          if (noSaleDisplay && (row[0].unitType ?? 'sale') === 'display') {
            return err(res, 400, `串号 ${s} 是陈列机，商户已设置禁止销售陈列机；如需出售请先转回销售机`);
          }
        }
        // 强制配串校验：提交串码必须与系统按库龄分配的一致（扫码录入别的串码同样拦截）；
        // 仅商户管理员可改配，且必须填改配原因（结账成功后写操作日志）。
        const priorAllocated = allocatedByProduct.get(String(it.productId)) ?? [];
        const expected = await allocateSerials(db, tid, storeId, String(it.productId), ss.length, priorAllocated);
        allocatedByProduct.set(String(it.productId), [...priorAllocated, ...expected]);
        const sameSet = expected.length === ss.length && expected.every((x) => ss.includes(x));
        if (!sameSet) {
          const reason = typeof it.serialOverrideReason === 'string' ? it.serialOverrideReason.trim() : '';
          if (req.user!.role !== 'store_admin' && reason) {
            serialOverrides.push({ productName: pr[0].name, expected, submitted: [...ss], reason });
          } else {
            return err(res, 400, `串码须按系统分配取机：商品「${pr[0].name}」应取 ${expected.join('、') || '（无可用串码）'}（库龄最长优先），不能改用 ${ss.join('、')}；如确需改配，请由商户管理员操作并填写改配原因`);
          }
        }
      } else {
        const st = await db.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, it.productId))).limit(1);
        if (!st.length || st[0].qty < it.qty) return err(res, 400, `商品 ${pr[0].name} 库存不足`);
      }
      const fl = flashRemain.get(String(it.productId));
      const nFlash = fl ? Math.min(fl.remain, it.qty) : 0;
      if (fl && nFlash > 0) fl.remain -= nFlash;
      if (nFlash > 0 && fl) {
        effLines.push({ productId: it.productId, category: pr[0].category || '', brand: pr[0].brand || '', qty: nFlash, priceYuan: fl.flashPriceYuan, serials: ss.slice(0, nFlash) });
        flashUsed.push({ flashId: fl.flashId, qty: nFlash });
        if (!fl.allowPoints) flashNoPointsAmt = round2(flashNoPointsAmt + nFlash * fl.flashPriceYuan);
      }
      if (it.qty - nFlash > 0) {
        effLines.push({ productId: it.productId, category: pr[0].category || '', brand: pr[0].brand || '', qty: it.qty - nFlash, priceYuan: round2(num(it.price)), serials: ss.slice(nFlash) });
      }
    }
    let subtotal = 0;
    for (const l of effLines) subtotal = round2(subtotal + l.qty * l.priceYuan);
    if (disc < 0 || disc > subtotal) return err(res, 400, '优惠金额不正确');
    // 2. 优惠券核销（小计之后、积分抵现之前）
    let couponDiscount = 0;
    if (memberCouponId) {
      // 券有效期一律用服务端本地日期（本批修复）：不接受客户端传入的 today，防改日期绕过有效期
      const todayStr = localDateStr();
      const { coupon } = await validateMemberCouponForCheckout(db, tid, String(memberCouponId), member.id, todayStr);
      const base = couponBase(coupon, effLines);
      if (base <= 0) {
        // 使用产品限制不满足时给明确中文提示（第十六批）
        if (coupon.scope === 'product') return err(res, 400, '这张券只能用于购买指定商品');
        if (coupon.scope === 'category') return err(res, 400, '这张券只能用于购买指定品类的商品');
        if (coupon.scope === 'brand') return err(res, 400, '这张券只能用于购买指定品牌的商品');
        return err(res, 400, '购物车里没有这张券适用的商品');
      }
      if (num(coupon.thresholdAmount) > 0 && base < num(coupon.thresholdAmount))
        return err(res, 400, `这张券需满 ${num(coupon.thresholdAmount)} 元才能用（当前适用金额 ${base} 元）`);
      couponDiscount = calcCouponDiscountYuan(coupon, effLines);
      if (couponDiscount <= 0) return err(res, 400, '这张优惠券算不出抵扣金额');
    }
    const totalDiscount = round2(disc + couponDiscount);
    if (totalDiscount > subtotal) return err(res, 400, '优惠金额不正确');
    // 积分抵扣比例：商户级配置（第六批，默认 100 积分抵 1 元），本单比例写快照
    const pointsPerYuanOff = await getPointsPerYuanOff(db, tid);
    const pointsDiscount = round2(ptsUsed / pointsPerYuanOff);
    const total = round2(subtotal - totalDiscount - pointsDiscount);
    if (total < 0) return err(res, 400, '应付金额不能为负');
    if (ptsUsed > 0) {
      if (!member) return err(res, 400, '使用积分需先选择会员');
      if (ptsUsed > member.points) return err(res, 400, '会员积分不足');
      if (pointsDiscount > subtotal - totalDiscount) return err(res, 400, '积分抵现不得超过应付金额');
      // 优惠顺序与上限（第二十三批）：先券后积分——积分抵扣基数 = 小计 − 手工优惠 − 券抵扣；
      // 商户可配上限比例（占基数 %）与单笔封顶（元），未配置时不启用（沿用旧行为）。
      const pointsBase = round2(subtotal - totalDiscount);
      // 限时购积分开关（第三十批，对齐九讯云限时购「是否允许使用积分抵扣」默认否）：
      // 未开启的抢购行金额从抵扣基数中剔除，积分最多只能抵其余商品金额（手工优惠/券先按整单口径，属保守近似）。
      if (flashNoPointsAmt > 0) {
        const deductibleBase = Math.max(0, round2(pointsBase - flashNoPointsAmt));
        if (pointsDiscount > deductibleBase + 1e-9) {
          return err(res, 400, `本单含未开启积分抵扣的抢购商品（抢购金额 ${flashNoPointsAmt} 元），积分最多可抵 ${deductibleBase} 元，请减少使用积分`);
        }
      }
      const caps = await getPointsCaps(db, tid);
      // 最小订单金额门槛（第二十七批）：抵扣基数低于门槛时本单不能使用积分抵扣
      if (caps.minOrder != null && pointsBase < caps.minOrder) {
        return err(res, 400, `订单满 ${caps.minOrder} 元才能使用积分抵扣（当前订单金额 ${pointsBase} 元）`);
      }
      let capOff = Number.POSITIVE_INFINITY;
      if (caps.pct != null) capOff = Math.min(capOff, round2((pointsBase * caps.pct) / 100));
      if (caps.yuan != null) capOff = Math.min(capOff, caps.yuan);
      if (pointsDiscount > capOff + 1e-9) {
        return err(res, 400, `积分抵扣超过上限：本单抵扣基数 ${pointsBase} 元，最多可抵 ${capOff} 元${caps.pct != null ? `（上限比例 ${caps.pct}%）` : ''}${caps.yuan != null ? `（单笔封顶 ${caps.yuan} 元）` : ''}，请减少使用积分`);
      }
    }
    // 3. 订金提货抵扣（应付之后、收款之前）
    let depositApplied = 0;
    if (bookingId) {
      const bRows = await db.select().from(mktBookings).where(and(eq(mktBookings.id, String(bookingId)), eq(mktBookings.tenantId, tid))).limit(1);
      if (!bRows.length) return err(res, 400, '订金预订单不存在');
      const bk = bRows[0];
      if (bk.status !== 'booked') return err(res, 400, '这张预订单已经提货或退款了');
      if (bk.storeId !== storeId) return err(res, 400, '预订单门店与本单门店不一致');
      if (bk.memberId && !member) return err(res, 400, '本单预订单登记了会员，请先选择会员');
      if (bk.memberId && member && bk.memberId !== member.id) return err(res, 400, '预订单会员与本单会员不一致');
      depositApplied = round2(num(bk.depositAmount));
      if (depositApplied > total) return err(res, 400, `订金 ${depositApplied} 元大于本单应付 ${total} 元，请先调整订单内容再提货`);
    }
    const cashDue = round2(total - depositApplied);
    if (member && isBalancePay(payMethod) && num(member.balance) < cashDue) return err(res, 400, '会员余额不足');
    if (!member && isBalancePay(payMethod)) return err(res, 400, '余额支付需先选择会员');
    // 赚分按会员等级倍率（第六批）；结账后按累计消费自动升级（只升不降）
    const tiers = member ? await ensureMemberTiers(db, tid) : [];
    const memberTierRow = member ? tiers.find((t) => t.name === member.tier && t.active) : undefined;
    const tierMultiplier = memberTierRow ? num(memberTierRow.pointsMultiplier) : 1;
    // 赚分倍率取最高（第二十四批）：等级 / 会员日 / 活动 三者取 max；成长值（累计消费）不乘倍率
    const earnMult = member
      ? await resolveEarnMultiplier(db, tid, tierMultiplier, member.tier || '普通会员', localDateStr())
      : { multiplier: 1, source: '' };
    const memberMultiplier = earnMult.multiplier;
    const pointsEarned = Math.floor(total * memberMultiplier);
    const result = await db.transaction(async (tx) => {
      let no = orderNo();
      for (let i = 0; i < 5; i++) {
        const ex = await tx.select().from(orders).where(eq(orders.orderNo, no)).limit(1);
        if (!ex.length) break;
        no = orderNo();
      }
      const [o] = await tx
        .insert(orders)
        .values({
          tenantId: tid,
          storeId,
          orderNo: no,
          memberId: member ? member.id : null,
          subtotal: String(subtotal),
          discount: String(totalDiscount),
          couponAmount: String(couponDiscount),
          depositAmount: String(depositApplied),
          staffName,
          staffCode,
          pointsUsed: ptsUsed,
          pointsEarned,
          pointsRateOff: ptsUsed > 0 ? pointsPerYuanOff : null,
          total: String(total),
          payMethod: payMethod || 'cash',
          status: 'paid',
          createdBy: req.user!.accountId,
        })
        .returning();
      for (const l of effLines) {
        // 成本快照：实际成本按串码批次/最近批次结转（第五批）；考核成本按商品考核价结转（第八批，未设考核价时与实际一致）
        const lineCost = await lineCostSnapshot(tx, tid, storeId, l.productId, l.qty, l.serials);
        const lineAssess = await assessCostFor(tx, l.productId, l.qty, lineCost);
        await tx.insert(orderItems).values({
          orderId: o.id,
          productId: l.productId,
          qty: l.qty,
          price: String(round2(l.priceYuan)),
          serial: l.serials.length ? l.serials.join(',') : null,
          costTotal: String(lineCost),
          assessCostTotal: String(lineAssess),
        });
      }
      for (const it of items) {
        await adjustStock(tx, tid, storeId, it.productId, -it.qty);
        const ss: string[] = Array.isArray(it.serials) ? it.serials : it.serial ? [it.serial] : [];
        for (const s of ss) {
          await tx.update(serials).set({ status: 'sold', orderId: o.id }).where(and(eq(serials.tenantId, tid), eq(serials.serial, s)));
          await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId: it.productId, type: 'sale', qtyChange: -1, serial: s, refId: o.id, remark: null });
        }
        if (!ss.length) {
          await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId: it.productId, type: 'sale', qtyChange: -it.qty, serial: null, refId: o.id, remark: null });
        }
      }
      if (member) {
        const newTotalSpent = round2(num(member.totalSpent) + total);
        const newBalance = isBalancePay(payMethod) ? round2(num(member.balance) - cashDue) : num(member.balance);
        await tx
          .update(members)
          .set({
            points: Math.max(0, member.points - ptsUsed + pointsEarned),
            balance: String(newBalance),
            totalSpent: String(newTotalSpent),
            tier: upgradedTierName(tiers, member.tier, newTotalSpent),
          })
          .where(eq(members.id, member.id));
        if (isBalancePay(payMethod) && cashDue > 0) {
          await writeBalanceFlow(tx, tid, member.id, -cashDue, -cashDue, 0, newBalance, 'consume', `收银消费 · 订单 ${no}`);
        }
        // 积分流水（第二十八批）：抵扣与赠送分行记录，余额衔接
        if (ptsUsed > 0) {
          await writePointsFlow(tx, tid, member.id, -ptsUsed, member.points - ptsUsed, '消费抵扣', `收银抵扣 · 订单 ${no}`);
        }
        if (pointsEarned > 0) {
          await writePointsFlow(tx, tid, member.id, pointsEarned, Math.max(0, member.points - ptsUsed + pointsEarned), '消费赠送', `消费赠送积分 · 订单 ${no}`);
        }
      }
      if (memberCouponId) {
        // 券核销抢占（本批修复）：事务内按「未使用」条件更新，防并发双核销；抢不到整单回滚
        const claimed = await tx
          .update(mktMemberCoupons)
          .set({ status: 'used', usedOrderId: o.id, usedAt: Date.now() })
          .where(and(eq(mktMemberCoupons.id, String(memberCouponId)), eq(mktMemberCoupons.status, 'unused')))
          .returning({ id: mktMemberCoupons.id });
        if (!claimed.length) fail('这张优惠券已被使用或已失效，无法结账，请刷新后重试');
      }
      if (bookingId) {
        const applied = await applyBookingPickup(tx, tid, String(bookingId), o.id);
        if (round2(applied) !== depositApplied) throw Object.assign(new Error('订金抵扣金额不一致，请重试'), { status: 400 });
      }
      for (const f of flashUsed) await recordFlashSale(tx, tid, f.flashId, o.id, member ? member.id : null, f.qty);
      // 4. 买即赠券自动发券（结算成功后，仅会员单）
      let giftCoupons: string[] = [];
      if (member) giftCoupons = await applyGiftRulesForOrder(tx, tid, o.id, member.id, subtotal, effLines.map((l) => ({ productId: l.productId })));
      // 记账：实收记销售收款，会员余额支付记会员余额消费（订金已在预订时入账，不重复记）
      if (cashDue > 0) {
        const isBal = isBalancePay(payMethod);
        await postFlow(tx, {
          tenantId: tid,
          storeId,
          accountId: isBal ? null : await accountIdForPayMethod(tx, tid, payMethod),
          direction: 'in',
          amount: cashDue,
          category: isBal ? '会员余额消费' : '销售收款',
          sourceType: 'order',
          sourceId: o.id,
          refLabel: no,
          remark: `${payMethod || 'cash'}收款${depositApplied > 0 ? ` · 订金抵扣 ${depositApplied}` : ''}${couponDiscount > 0 ? ` · 券抵扣 ${couponDiscount}` : ''}`,
        });
      }
      return { orderNo: no, pointsEarned, total, cashDue, giftCoupons, tierMultiplier: memberMultiplier, multiplierSource: earnMult.source, pointsPerYuanOff };
    });
    // 改配留痕（第二十批）：结账成功后逐条写操作日志
    for (const ov of serialOverrides) {
      await writeOpLog(db, {
        tenantId: tid,
        accountId: req.user!.accountId,
        action: 'serial_reassign',
        targetType: 'order',
        summary: `改配串码 订单 ${result.orderNo} · ${ov.productName}：应取 ${ov.expected.join('、')}，实际取 ${ov.submitted.join('、')}，原因：${ov.reason}（操作人 ${req.user!.username}）`,
      });
    }
    return res.status(201).json(result);
  }),
);
router.post(
  '/orders/:id/void',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该订单');
    const o = rows[0];
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能作废本店或授权门店订单');
    if (o.status !== 'paid') return err(res, 400, '仅已支付订单可作废');
    // 第十一批补漏：已有部分退货的订单不能整单作废（作废按整单回滚会与退货回滚重复记账）。
    const priorReturns = await db.select().from(orderReturns).where(eq(orderReturns.orderId, o.id));
    if (priorReturns.length) {
      return err(res, 400, '该订单已有部分退货记录，不能整单作废；如需处理剩余商品请继续走部分退货，账目问题请联系商户管理员核账');
    }
    // 国补硬限制（第三十批）：挂有有效国补申报单的销售单不能作废（国补订单不可退/换）
    await assertNoActiveSubsidyOrder(db, tid, o.id, '作废');
    await db.transaction(async (tx) => {
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      for (const it of items) {
        await adjustStock(tx, tid, o.storeId, it.productId, it.qty);
        await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.storeId, productId: it.productId, type: 'void', qtyChange: it.qty, serial: it.serial, refId: o.id, remark: null });
      }
      const sold = await tx.select().from(serials).where(and(eq(serials.orderId, o.id), eq(serials.status, 'sold')));
      for (const s of sold) {
        await tx.update(serials).set({ status: 'in_stock', orderId: null }).where(eq(serials.id, s.id));
      }
      if (o.memberId) {
        const m = await tx.select().from(members).where(eq(members.id, o.memberId)).limit(1);
        if (m.length) {
          const balBack = isBalancePay(o.payMethod || '') ? round2(num(o.total) - num(o.depositAmount)) : 0;
          const newBal = round2(num(m[0].balance) + balBack);
          await tx
            .update(members)
            .set({
              points: Math.max(0, m[0].points + o.pointsUsed - o.pointsEarned),
              balance: isBalancePay(o.payMethod || '') ? String(newBal) : m[0].balance,
              totalSpent: String(Math.max(0, round2(num(m[0].totalSpent) - num(o.total)))),
            })
            .where(eq(members.id, o.memberId));
          if (balBack > 0) {
            await writeBalanceFlow(tx, tid, o.memberId, balBack, balBack, 0, newBal, 'refund', `订单作废退回余额 · ${o.orderNo}`);
          }
          // 积分流水（第二十八批）：作废冲回按实际净变动记一行
          const voidNewPoints = Math.max(0, m[0].points + o.pointsUsed - o.pointsEarned);
          await writePointsFlow(tx, tid, o.memberId, voidNewPoints - m[0].points, voidNewPoints, '订单作废冲回', `订单作废 · ${o.orderNo}`);
        }
      }
      // 1. 反向冲流水：冲回本单收银时记的入账流水（余额支付的纯记账流水一并冲回）
      const inFlows = await tx
        .select()
        .from(finFlows)
        .where(and(eq(finFlows.refType, 'order'), eq(finFlows.refId, o.id), eq(finFlows.direction, 'in')));
      for (const f of inFlows) {
        await postFlow(tx, {
          tenantId: tid,
          storeId: o.storeId,
          accountId: f.accountId ?? null,
          direction: 'out',
          amount: num(f.amount),
          category: f.category,
          sourceType: 'order',
          sourceId: o.id,
          refLabel: o.orderNo,
          remark: `作废冲回 · ${o.orderNo}`,
        });
      }
      // 2. 恢复本单核销的优惠券
      await tx
        .update(mktMemberCoupons)
        .set({ status: 'unused', usedOrderId: null, usedAt: null })
        .where(and(eq(mktMemberCoupons.usedOrderId, o.id), eq(mktMemberCoupons.status, 'used')));
      // 3. 回收本单赠送且未使用的买即赠券（已核销的不回收）
      await tx
        .delete(mktMemberCoupons)
        .where(and(eq(mktMemberCoupons.grantOrderId, o.id), eq(mktMemberCoupons.source, 'gift'), eq(mktMemberCoupons.status, 'unused')));
      // 4. 抢购回滚：soldQty 扣回并删除成交记录
      const flashRecs = await tx.select().from(mktFlashRecords).where(eq(mktFlashRecords.orderId, o.id));
      for (const r of flashRecs) {
        const fRows = await tx.select().from(mktFlashSales).where(eq(mktFlashSales.id, r.flashId)).limit(1);
        if (fRows.length) {
          await tx
            .update(mktFlashSales)
            .set({ soldQty: Math.max(0, num(fRows[0].soldQty) - num(r.qty)) })
            .where(eq(mktFlashSales.id, r.flashId));
        }
        await tx.delete(mktFlashRecords).where(eq(mktFlashRecords.id, r.id));
      }
      // 5. 订金提货回滚：预订单回到待提货，订金台账回到 held
      const picked = await tx.select().from(mktBookings).where(and(eq(mktBookings.orderId, o.id), eq(mktBookings.status, 'picked')));
      for (const bk of picked) {
        await tx.update(mktBookings).set({ status: 'booked', orderId: null }).where(eq(mktBookings.id, bk.id));
        if (bk.depositId) await tx.update(finDeposits).set({ status: 'held' }).where(eq(finDeposits.id, bk.depositId));
      }
      // 6. 以旧换新联动：取消关联回收单（规则同 /cancel-recycle-order；以旧换新未实际付过回收款的不记退款流水）
      const tins = await tx.select().from(tradeIns).where(eq(tradeIns.orderId, o.id));
      for (const tin of tins) {
        const roRows = await tx
          .select()
          .from(recycleOrders)
          .where(and(eq(recycleOrders.id, tin.recycleOrderId), eq(recycleOrders.tenantId, tid)))
          .limit(1);
        if (!roRows.length) continue;
        const ro = roRows[0];
        if (ro.status === 'cancelled') continue;
        if (ro.status === 'resold') fail('以旧换新旧机已转售，无法作废本单', 400);
        const units = await tx.select().from(recycleStock).where(eq(recycleStock.recycleOrderId, ro.id));
        for (const u of units) {
          if (u.status === 'converted') fail('以旧换新旧机已转为销售机，无法作废本单', 400);
          if (u.status === 'in_stock') await tx.update(recycleStock).set({ status: 'removed' }).where(eq(recycleStock.id, u.id));
        }
        await tx.update(recycleOrders).set({ status: 'cancelled', cancelReason: '销售单作废' }).where(eq(recycleOrders.id, ro.id));
        const paidFlows = await tx
          .select()
          .from(finFlows)
          .where(
            and(
              eq(finFlows.refType, 'recycle'),
              eq(finFlows.refId, ro.id),
              eq(finFlows.category, '回收付款'),
              eq(finFlows.direction, 'out'),
            ),
          )
          .limit(1);
        if (paidFlows.length && num(ro.price) > 0) {
          await postFlow(tx, {
            tenantId: tid,
            storeId: ro.storeId,
            accountId: ro.accountId ?? null,
            direction: 'in',
            amount: num(ro.price),
            category: '回收退款',
            sourceType: 'recycle',
            sourceId: ro.id,
            remark: `取消回收冲回 · 销售单 ${o.orderNo} 作废`,
          });
        }
        const exFb = await tx.select().from(recycleCancelFeedbacks).where(eq(recycleCancelFeedbacks.recycleOrderId, ro.id)).limit(1);
        if (!exFb.length) {
          let fbMemberId: string | null = null;
          let fbMemberLevel = '';
          if (ro.customerPhone) {
            const mm = await tx
              .select()
              .from(members)
              .where(and(eq(members.tenantId, tid), eq(members.phone, ro.customerPhone)))
              .limit(1);
            if (mm.length) {
              fbMemberId = mm[0].id;
              fbMemberLevel = mm[0].tier || '';
            }
          }
          await tx.insert(recycleCancelFeedbacks).values({
            tenantId: tid,
            recycleOrderId: ro.id,
            storeId: ro.storeId,
            memberId: fbMemberId,
            memberPhone: ro.customerPhone || '',
            memberLevel: fbMemberLevel,
            orderNo: ro.orderNo,
            amount: String(round2(num(ro.price))),
            qty: 1,
            adderName: '',
            orderedAt: ro.createdAt,
          });
        }
      }
      await tx.update(orders).set({ status: 'voided' }).where(eq(orders.id, o.id));
    });
    return res.json({ ok: true });
  }),
);
/* 部分退货（第五批）：按订单行退货，建单即生效。
 * 退款按「行金额占整单小计比例」分摊整单优惠与积分抵扣，用累计法计算，
 * 保证同一订单多次部分退货累计不超、全部退完时恰好退全额。
 * 含订金抵扣的订单：订金部分不随退货返还（订金在预订时已单独入账），实际退款按
 * （总额 − 订金）同比例计算；以旧换新订单不走部分退货（旧机联动复杂，请整单作废）。 */
router.post(
  '/orders/:id/returns',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该订单');
    const o = rows[0];
    if (!storeInScope(req, o.storeId)) return err(res, 403, '门店账号只能退本店或授权门店订单');
    if (o.status !== 'paid') return err(res, 400, '仅已支付订单可退货');
    const tins = await db.select().from(tradeIns).where(eq(tradeIns.orderId, o.id));
    if (tins.length) return err(res, 400, '以旧换新订单暂不支持部分退货，请整单作废处理');
    // 国补硬限制（第三十批）：挂有有效国补申报单的销售单不能退货
    await assertNoActiveSubsidyOrder(db, tid, o.id, '退货');
    const reqItems = (req.body || {}).items;
    if (!Array.isArray(reqItems) || !reqItems.length) return err(res, 400, '请选择要退货的订单行');
    const reason = String((req.body || {}).reason || '').slice(0, 500);
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
    const itemById = new Map(items.map((i) => [i.id, i]));
    const priorRets = await db.select().from(orderReturns).where(eq(orderReturns.orderId, o.id));
    const priorItems = priorRets.length
      ? await db.select().from(orderReturnItems).where(inArray(orderReturnItems.returnId, priorRets.map((r) => r.id)))
      : [];
    const priorQtyByItem = new Map<string, number>();
    const priorSerialsByItem = new Map<string, Set<string>>();
    let priorLineAmt = 0;
    for (const pi of priorItems) {
      priorQtyByItem.set(pi.orderItemId, (priorQtyByItem.get(pi.orderItemId) ?? 0) + pi.qty);
      priorLineAmt = round2(priorLineAmt + num(pi.lineAmount));
      const set = priorSerialsByItem.get(pi.orderItemId) ?? new Set<string>();
      for (const s of parseSerialList(pi.serials)) set.add(s);
      priorSerialsByItem.set(pi.orderItemId, set);
    }
    // 校验并整理本次退货行
    type RetLine = { item: (typeof items)[number]; qty: number; serials: string[]; lineAmount: number };
    const lines: RetLine[] = [];
    const seenItem = new Set<string>();
    for (const ri of reqItems) {
      const item = itemById.get(String(ri?.orderItemId || ''));
      if (!item) return err(res, 400, '退货行不属于该订单');
      if (seenItem.has(item.id)) return err(res, 400, '同一订单行请合并为一行提交');
      seenItem.add(item.id);
      const qty = Number(ri?.qty);
      if (!Number.isInteger(qty) || qty <= 0) return err(res, 400, '退货数量不正确');
      const already = priorQtyByItem.get(item.id) ?? 0;
      if (already + qty > item.qty) return err(res, 400, `商品行可退数量不足（已退 ${already}，本行共 ${item.qty}）`);
      const itemSerials = item.serial ? item.serial.split(',').map((x) => x.trim()).filter(Boolean) : [];
      let retSerials: string[] = [];
      if (itemSerials.length) {
        retSerials = (Array.isArray(ri?.serials) ? ri.serials : []).map((x: any) => normalizeSerial(x)).filter(Boolean);
        if (retSerials.length !== qty) return err(res, 400, '串号商品退货必须逐台指定退回的串码');
        const returned = priorSerialsByItem.get(item.id) ?? new Set<string>();
        for (const s of retSerials) {
          if (!itemSerials.includes(s)) return err(res, 400, `串码 ${s} 不属于该订单行`);
          if (returned.has(s)) return err(res, 400, `串码 ${s} 已经退过了`);
        }
      }
      lines.push({ item, qty, serials: retSerials, lineAmount: round2(num(item.price) * qty) });
    }
    const S = num(o.subtotal);
    const T = num(o.total);
    const cashBase = round2(T - num(o.depositAmount));
    const cumShare = (base: number, cumAmt: number) => (S > 0 ? round2((base * cumAmt) / S) : 0);
    const thisLineAmt = round2(lines.reduce((a, l) => a + l.lineAmount, 0));
    const cumAfter = round2(priorLineAmt + thisLineAmt);
    const refundTotal = round2(cumShare(T, cumAfter) - cumShare(T, priorLineAmt));
    const cashRefund = round2(cumShare(cashBase, cumAfter) - cumShare(cashBase, priorLineAmt));
    const cumPts = (p: number, cumAmt: number) => (S > 0 ? Math.round((p * cumAmt) / S) : 0);
    const pointsUsedBack = cumPts(o.pointsUsed, cumAfter) - cumPts(o.pointsUsed, priorLineAmt);
    const pointsEarnedBack = cumPts(o.pointsEarned, cumAfter) - cumPts(o.pointsEarned, priorLineAmt);
    let no = returnNo();
    for (let i = 0; i < 5; i++) {
      const ex = await db.select().from(orderReturns).where(eq(orderReturns.returnNo, no)).limit(1);
      if (!ex.length) break;
      no = returnNo();
    }
    const result = await db.transaction(async (tx) => {
      const [ret] = await tx
        .insert(orderReturns)
        .values({
          tenantId: tid,
          returnNo: no,
          orderId: o.id,
          storeId: o.storeId,
          memberId: o.memberId,
          refundTotal: String(refundTotal),
          cashRefund: String(cashRefund),
          pointsUsedBack,
          pointsEarnedBack,
          reason,
          createdBy: req.user!.accountId,
        })
        .returning();
      // 本单退款按行金额分摊到各行（最后一行兜底差额，保证合计恰等于 refundTotal）
      let allocated = 0;
      for (let idx = 0; idx < lines.length; idx++) {
        const l = lines[idx]!;
        const lineRefund =
          idx === lines.length - 1
            ? round2(refundTotal - allocated)
            : thisLineAmt > 0
              ? round2((refundTotal * l.lineAmount) / thisLineAmt)
              : 0;
        allocated = round2(allocated + lineRefund);
        // 退回成本：有行成本快照时串码行与非串码行同法，按原订单行快照累计比例结转；快照缺失时才回退重算（串码逐台取批次成本）。考核成本同理结转。
        let retCost: number;
        let retAssess: number;
        if (l.item.costTotal != null) {
          const already = priorQtyByItem.get(l.item.id) ?? 0;
          const cumCost = (q: number) => round2((num(l.item.costTotal) * q) / l.item.qty);
          retCost = round2(cumCost(already + l.qty) - cumCost(already));
          if (l.item.assessCostTotal != null) {
            const cumAssess = (q: number) => round2((num(l.item.assessCostTotal) * q) / l.item.qty);
            retAssess = round2(cumAssess(already + l.qty) - cumAssess(already));
          } else {
            retAssess = retCost;
          }
        } else {
          retCost = await lineCostSnapshot(tx, tid, o.storeId, l.item.productId, l.qty, l.serials);
          retAssess = await assessCostFor(tx, l.item.productId, l.qty, retCost);
        }
        await tx.insert(orderReturnItems).values({
          returnId: ret.id,
          orderItemId: l.item.id,
          productId: l.item.productId,
          qty: l.qty,
          price: String(num(l.item.price)),
          lineAmount: String(l.lineAmount),
          refundAmount: String(lineRefund),
          serials: l.serials.length ? JSON.stringify(l.serials) : '',
          costTotal: String(retCost),
          assessCostTotal: String(retAssess),
        });
        await adjustStock(tx, tid, o.storeId, l.item.productId, l.qty);
        // 退货回库按退回行结转成本加权回均价（第十七批，仅非串码行）
        if (!l.serials.length && l.qty > 0) {
          await bumpAvgCost(tx, tid, o.storeId, l.item.productId, l.qty, round4(retCost / l.qty));
        }
        if (l.serials.length) {
          for (const s of l.serials) {
            // 退货机隔离（第二十七批）：回库先置「售后中」业务态——库存数量照常回库，
            // 但配串天然跳过（allocateSerials 只配业务态为空的串码）、结账硬拦截，
            // 必须经「退货机转库存」确认后才恢复可售，避免退回的问题机被直接再卖。
            await setSerialBizStatus(tx, tid, s, 'aftersales', { sourceType: 'order_return', sourceId: ret.id, remark: `销售退货 ${no} 回库，待转库存确认` });
            await tx
              .update(serials)
              .set({ status: 'in_stock', orderId: null })
              .where(and(eq(serials.tenantId, tid), eq(serials.serial, s)));
            await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.storeId, productId: l.item.productId, type: 'return', qtyChange: 1, serial: s, refId: ret.id, remark: `退货 ${no}` });
          }
        } else {
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: o.storeId, productId: l.item.productId, type: 'return', qtyChange: l.qty, serial: null, refId: ret.id, remark: `退货 ${no}` });
        }
      }
      if (o.memberId) {
        const m = await tx.select().from(members).where(eq(members.id, o.memberId)).limit(1);
        if (m.length) {
          const balPay = isBalancePay(o.payMethod || '');
          const newBal = balPay ? round2(num(m[0].balance) + cashRefund) : num(m[0].balance);
          await tx
            .update(members)
            .set({
              points: Math.max(0, m[0].points + pointsUsedBack - pointsEarnedBack),
              balance: balPay ? String(newBal) : m[0].balance,
              totalSpent: String(Math.max(0, round2(num(m[0].totalSpent) - refundTotal))),
            })
            .where(eq(members.id, o.memberId));
          if (balPay && cashRefund > 0) {
            await writeBalanceFlow(tx, tid, o.memberId, cashRefund, cashRefund, 0, newBal, 'refund', `部分退货退款回充 · ${no}`);
          }
          // 积分流水（第二十八批）：部分退货冲回按实际净变动记一行
          const retNewPoints = Math.max(0, m[0].points + pointsUsedBack - pointsEarnedBack);
          await writePointsFlow(tx, tid, o.memberId, retNewPoints - m[0].points, retNewPoints, '退货冲回', `部分退货 · ${no}`);
        }
      }
      if (cashRefund > 0) {
        const inFlows = await tx
          .select()
          .from(finFlows)
          .where(and(eq(finFlows.refType, 'order'), eq(finFlows.refId, o.id), eq(finFlows.direction, 'in')))
          .limit(1);
        await postFlow(tx, {
          tenantId: tid,
          storeId: o.storeId,
          accountId: inFlows.length ? (inFlows[0].accountId ?? null) : null,
          direction: 'out',
          amount: cashRefund,
          category: inFlows.length ? inFlows[0].category : '退款',
          sourceType: 'order_return',
          sourceId: ret.id,
          refLabel: o.orderNo,
          remark: `部分退货退款 · ${no}`,
        });
      }
      // 退满返券（本批修复）：本次退货后各行累计退货量都达到原量（整单实质退完）时，
      // 比照整单作废口径恢复本单核销券为未使用，并回收本单赠送且未使用的买即赠券（已核销的不回收）。
      const thisQtyByItem = new Map<string, number>();
      for (const l of lines) thisQtyByItem.set(l.item.id, (thisQtyByItem.get(l.item.id) ?? 0) + l.qty);
      const fullyReturned = items.every((it) => (priorQtyByItem.get(it.id) ?? 0) + (thisQtyByItem.get(it.id) ?? 0) >= it.qty);
      if (fullyReturned) {
        await tx
          .update(mktMemberCoupons)
          .set({ status: 'unused', usedOrderId: null, usedAt: null })
          .where(and(eq(mktMemberCoupons.usedOrderId, o.id), eq(mktMemberCoupons.status, 'used')));
        await tx
          .delete(mktMemberCoupons)
          .where(and(eq(mktMemberCoupons.grantOrderId, o.id), eq(mktMemberCoupons.source, 'gift'), eq(mktMemberCoupons.status, 'unused')));
      }
      return { returnNo: no, refundTotal, cashRefund };
    });
    return res.status(201).json({ ok: true, ...result });
  }),
);

/* 订单退货记录（单订单） */
router.get(
  '/orders/:id/returns',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该订单');
    const rets = await db
      .select()
      .from(orderReturns)
      .where(eq(orderReturns.orderId, req.params.id))
      .orderBy(desc(orderReturns.createdAt));
    const out: any[] = [];
    for (const r of rets) {
      const items = await db.select().from(orderReturnItems).where(eq(orderReturnItems.returnId, r.id));
      out.push({
        id: r.id,
        return_no: r.returnNo,
        refund_total: num(r.refundTotal),
        cash_refund: num(r.cashRefund),
        reason: r.reason,
        created_at: r.createdAt,
        items: items.map((i) => ({
          order_item_id: i.orderItemId,
          product_id: i.productId,
          qty: i.qty,
          price: num(i.price),
          refund_amount: num(i.refundAmount),
          serials: parseSerialList(i.serials),
        })),
      });
    }
    return res.json(out);
  }),
);
/* 会员 */
router.get(
  '/members',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const search = (req.query.search as string) || '';
    const conds = [eq(members.tenantId, tid)];
    if (search) conds.push(or(ilike(members.name, `%${search}%`), ilike(members.phone, `%${search}%`))!);
    const rows = await db.select().from(members).where(and(...conds)).orderBy(desc(members.createdAt));
    return res.json(rows.map((m) => ({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent) })));
  }),
);
router.get(
  '/members/by-phone/:phone',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(members).where(and(eq(members.tenantId, tid), eq(members.phone, req.params.phone))).limit(1);
    if (!rows.length) return err(res, 404, '会员不存在');
    const m = rows[0];
    return res.json({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent) });
  }),
);
router.post(
  '/members',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { name, phone, tier, referrerId } = req.body || {};
    if (!name || !phone) return err(res, 400, '请填写会员姓名和手机号');
    const tierRows = await ensureMemberTiers(db, tid);
    if (tier && !tierRows.some((t) => t.name === tier)) return err(res, 400, '会员等级不正确');
    const dup = await db.select().from(members).where(and(eq(members.tenantId, tid), eq(members.phone, phone))).limit(1);
    if (dup.length) return err(res, 400, '该手机号已注册会员');
    const { m, notes } = await db.transaction(async (tx) => {
      const [mm] = await tx
        .insert(members)
        .values({ tenantId: tid, name, phone, tier: tier || '普通会员', points: 0, balance: '0', totalSpent: '0' })
        .returning();
      // 新人礼 + 好朋友计划（推荐人 id 由 referrerId 入参传入，查无此人时只发新人礼）
      let referrerMemberId: string | null = null;
      if (referrerId) {
        const rr = await tx
          .select()
          .from(members)
          .where(and(eq(members.id, String(referrerId)), eq(members.tenantId, tid)))
          .limit(1);
        if (rr.length) referrerMemberId = rr[0].id;
      }
      const rewardNotes = await applyNewMemberRewards(tx, tid, mm.id, referrerMemberId);
      return { m: mm, notes: rewardNotes };
    });
    return res.status(201).json({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent), rewardNotes: notes });
  }),
);
router.patch(
  '/members/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(members).where(and(eq(members.id, req.params.id), eq(members.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该会员');
    const { name, phone, tier, points, balance } = req.body || {};
    if (phone && phone !== rows[0].phone) {
      const dup = await db.select().from(members).where(and(eq(members.tenantId, tid), eq(members.phone, phone), ne(members.id, req.params.id))).limit(1);
      if (dup.length) return err(res, 400, '该手机号已注册会员');
    }
    // 事务化（本批修复）：改档与积分/余额流水同进同退；事务内重查会员行算差额，防并发下差额算错、流水与余额脱节
    const m = await db.transaction(async (tx) => {
      const cur = await tx.select().from(members).where(and(eq(members.id, req.params.id), eq(members.tenantId, tid))).limit(1);
      if (!cur.length) fail('无权操作该会员', 403);
      const [updated] = await tx
        .update(members)
        .set({
          ...(name !== undefined ? { name } : {}),
          ...(phone !== undefined ? { phone } : {}),
          ...(tier !== undefined ? { tier } : {}),
          ...(points !== undefined ? { points: Number(points) } : {}),
          ...(balance !== undefined ? { balance: String(round2(num(balance))) } : {}),
        })
        .where(eq(members.id, req.params.id))
        .returning();
      // 直改留痕（第二十八批）：手工改积分/余额必须同步写流水，否则两本账查不到变动来源
      if (points !== undefined && Number(points) !== cur[0].points) {
        await writePointsFlow(tx, tid, req.params.id, Number(points) - cur[0].points, Number(points), '手工调整', '会员档案手工调整积分');
      }
      if (balance !== undefined && round2(num(balance)) !== round2(num(cur[0].balance))) {
        const d = round2(num(balance) - num(cur[0].balance));
        await writeBalanceFlow(tx, tid, req.params.id, d, d, 0, round2(num(balance)), 'adjust', '会员档案手工调整余额');
      }
      return updated;
    });
    return res.json({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent) });
  }),
);
router.post(
  '/members/:id/recharge',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { amount } = req.body || {};
    if (!num(amount) || num(amount) <= 0) return err(res, 400, '充值金额不正确');
    const rows = await db.select().from(members).where(and(eq(members.id, req.params.id), eq(members.tenantId, tid))).limit(1);
    if (!rows.length) return err(res, 403, '无权操作该会员');
    const amt = round2(num(amount));
    // 充赠阶梯（第六批）：命中多档时取赠送额最高的一档，不叠加
    const rules = await db
      .select()
      .from(memberRechargeRules)
      .where(and(eq(memberRechargeRules.tenantId, tid), eq(memberRechargeRules.active, true)));
    let gift = 0;
    for (const r of rules) {
      if (num(r.thresholdAmount) <= amt && num(r.giftAmount) > gift) gift = num(r.giftAmount);
    }
    const [m] = await db.transaction(async (tx) => {
      const newBal = round2(num(rows[0].balance) + amt + gift);
      const [updated] = await tx
        .update(members)
        .set({ balance: String(newBal) })
        .where(eq(members.id, req.params.id))
        .returning();
      await writeBalanceFlow(tx, tid, updated.id, round2(amt + gift), amt, gift, newBal, 'recharge', gift > 0 ? `储值充值（本金 ${amt} + 赠送 ${gift}）` : '储值充值');
      // 资金流水只记本金实收（赠送额是商户让利，不算现金收入）
      await postFlow(tx, {
        tenantId: tid,
        storeId: null,
        accountId: undefined,
        direction: 'in',
        amount: amt,
        category: '会员充值',
        sourceType: 'member_recharge',
        sourceId: updated.id,
        refLabel: updated.phone,
        remark: `会员 ${updated.name} 充值${gift > 0 ? `（含赠送 ${gift} 元）` : ''}`,
      });
      return [updated];
    });
    return res.json({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent), gift_amount: gift });
  }),
);

/* ---------------- 会员等级 / 积分 / 充赠配置（第六批） ---------------- */
const tierOut = (t: typeof memberTiers.$inferSelect) => ({
  ...t,
  threshold: num(t.threshold),
  pointsMultiplier: num(t.pointsMultiplier),
});

router.get(
  '/member-tiers',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await ensureMemberTiers(db, tid);
    return res.json(rows.map(tierOut));
  }),
);

router.post(
  '/member-tiers',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const name = String(req.body?.name || '').trim();
    const threshold = round2(Number(req.body?.threshold ?? NaN));
    const multiplier = Number(req.body?.pointsMultiplier ?? NaN);
    if (!name) return err(res, 400, '请填写等级名称');
    if (!Number.isFinite(threshold) || threshold < 0) return err(res, 400, '成长值门槛不正确');
    if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 100) return err(res, 400, '积分倍率不正确');
    const tiers = await ensureMemberTiers(db, tid);
    if (tiers.some((t) => t.name === name)) return err(res, 400, '等级名称已存在');
    const [row] = await db
      .insert(memberTiers)
      .values({
        tenantId: tid,
        name,
        threshold: String(threshold),
        pointsMultiplier: String(multiplier),
        sortOrder: Math.floor(Number(req.body?.sortOrder ?? tiers.length + 1)) || tiers.length + 1,
        active: true,
      })
      .returning();
    return res.status(201).json(tierOut(row));
  }),
);

router.patch(
  '/member-tiers/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberTiers).where(and(eq(memberTiers.id, req.params.id), eq(memberTiers.tenantId, tid)));
    if (!rows.length) return err(res, 404, '等级不存在');
    const patch: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name) return err(res, 400, '等级名称不能为空');
      const dup = await db.select().from(memberTiers).where(and(eq(memberTiers.tenantId, tid), eq(memberTiers.name, name)));
      if (dup.length && dup[0].id !== req.params.id) return err(res, 400, '等级名称已存在');
      patch.name = name;
    }
    if (req.body?.threshold !== undefined) {
      const v = round2(Number(req.body.threshold));
      if (!Number.isFinite(v) || v < 0) return err(res, 400, '成长值门槛不正确');
      patch.threshold = String(v);
    }
    if (req.body?.pointsMultiplier !== undefined) {
      const v = Number(req.body.pointsMultiplier);
      if (!Number.isFinite(v) || v <= 0 || v > 100) return err(res, 400, '积分倍率不正确');
      patch.pointsMultiplier = String(v);
    }
    if (req.body?.sortOrder !== undefined) patch.sortOrder = Math.floor(Number(req.body.sortOrder)) || 0;
    if (req.body?.active !== undefined) patch.active = !!req.body.active;
    const oldName = rows[0].name;
    const [row] = await db.update(memberTiers).set(patch).where(eq(memberTiers.id, req.params.id)).returning();
    // 改名同步会员档案（等级以名称关联）
    if (patch.name && patch.name !== oldName) {
      await db.update(members).set({ tier: String(patch.name) }).where(and(eq(members.tenantId, tid), eq(members.tier, oldName)));
    }
    return res.json(tierOut(row));
  }),
);

router.delete(
  '/member-tiers/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberTiers).where(and(eq(memberTiers.id, req.params.id), eq(memberTiers.tenantId, tid)));
    if (!rows.length) return err(res, 404, '等级不存在');
    const tiers = await ensureMemberTiers(db, tid);
    if (tiers.filter((t) => t.active).length <= 1 && rows[0].active) return err(res, 400, '至少保留一个启用的等级');
    // 软删除：置停用；持有该等级的会员不自动降级，赚分倍率回退 1
    await db.update(memberTiers).set({ active: false }).where(eq(memberTiers.id, req.params.id));
    return res.json({ ok: true });
  }),
);

router.get(
  '/member-settings',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const pointsPerYuanOff = await getPointsPerYuanOff(db, tid);
    const caps = await getPointsCaps(db, tid);
    const dayRaw = await getTenantSettingValue(db, tid, 'member_day_of_month');
    const dayMultRaw = await getTenantSettingValue(db, tid, 'member_day_multiplier');
    return res.json({
      points_per_yuan_off: pointsPerYuanOff, points_max_pct: caps.pct, points_max_yuan: caps.yuan,
      points_min_order_yuan: caps.minOrder,
      member_day: dayRaw === '' ? null : Math.floor(Number(dayRaw)),
      member_day_multiplier: dayMultRaw === '' ? null : Number(dayMultRaw),
    });
  }),
);

/** 赚分倍率取最高（第二十四批）：等级倍率 / 会员日倍率（每月固定一天）/ 活动倍率（起止日期内）
 *  三者取 max，并返回命中的来源。平局时先列出的来源优先（等级 → 会员日 → 活动）。
 *  口径：倍率只作用于「积分」，成长值（累计消费）不乘倍率——与第六批以来现状一致。 */
async function resolveEarnMultiplier(
  exec: any,
  tid: string,
  tierMultiplier: number,
  tierName: string,
  todayStr: string,
): Promise<{ multiplier: number; source: string }> {
  const candidates: { m: number; source: string }[] = [{ m: tierMultiplier, source: `等级倍率（${tierName}）` }];
  const dayRaw = await getTenantSettingValue(exec, tid, 'member_day_of_month');
  const dayMultRaw = await getTenantSettingValue(exec, tid, 'member_day_multiplier');
  const day = dayRaw === '' ? null : Math.floor(Number(dayRaw));
  const dayMult = dayMultRaw === '' ? null : Number(dayMultRaw);
  if (day != null && dayMult != null && Number.isFinite(dayMult) && dayMult > 0 && Number(todayStr.slice(8, 10)) === day) {
    candidates.push({ m: dayMult, source: '会员日倍率' });
  }
  const events = await exec
    .select()
    .from(memberMultiplierEvents)
    .where(and(eq(memberMultiplierEvents.tenantId, tid), eq(memberMultiplierEvents.active, true)));
  for (const ev of events) {
    const sd = String(ev.startDate).slice(0, 10);
    const ed = String(ev.endDate).slice(0, 10);
    if (sd <= todayStr && todayStr <= ed) {
      candidates.push({ m: num(ev.multiplier), source: `活动倍率（${ev.name}）` });
    }
  }
  let best = candidates[0];
  for (const c of candidates) if (c.m > best.m) best = c;
  return { multiplier: best.m, source: best.source };
}

/** 积分抵扣上限（第二十三批）：points_max_pct = 最高占抵扣基数比例(%)；points_max_yuan = 单笔封顶(元)。
 *  未配置（空）返回 null，表示不启用该项上限（沿用旧行为）。
 *  minOrder（第二十七批）：points_min_order_yuan = 使用积分抵扣的最低抵扣基数(元)，空 = 不限制
 *  （口径对齐九讯云：积分使用有订单金额门槛，基数仍为先券后积分的抵扣基数）。 */
async function getPointsCaps(exec: any, tid: string): Promise<{ pct: number | null; yuan: number | null; minOrder: number | null }> {
  const [pctRaw, yuanRaw, minRaw] = await Promise.all([
    getTenantSettingValue(exec, tid, 'points_max_pct'),
    getTenantSettingValue(exec, tid, 'points_max_yuan'),
    getTenantSettingValue(exec, tid, 'points_min_order_yuan'),
  ]);
  const pct = pctRaw === '' ? null : Number(pctRaw);
  const yuan = yuanRaw === '' ? null : Number(yuanRaw);
  const minOrder = minRaw === '' ? null : Number(minRaw);
  return {
    pct: pct != null && Number.isFinite(pct) ? pct : null,
    yuan: yuan != null && Number.isFinite(yuan) ? yuan : null,
    minOrder: minOrder != null && Number.isFinite(minOrder) ? minOrder : null,
  };
}

router.put(
  '/member-settings',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const v = Math.floor(Number(req.body?.pointsPerYuanOff ?? req.body?.points_per_yuan_off ?? NaN));
    if (!Number.isFinite(v) || v < 1 || v > 100000) return err(res, 400, '积分抵扣比例不正确（多少积分抵 1 元，1–100000）');
    await setTenantSetting(db, tid, 'points_per_yuan_off', String(v));
    // 积分抵扣上限（第二十三批）：传了才改；传空字符串/null 表示清除（不启用上限）
    if (req.body && ('pointsMaxPct' in req.body || 'points_max_pct' in req.body)) {
      const raw = req.body.pointsMaxPct ?? req.body.points_max_pct;
      if (raw === '' || raw === null) await setTenantSetting(db, tid, 'points_max_pct', '');
      else {
        const pct = Number(raw);
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) return err(res, 400, '积分抵扣上限比例不正确（0–100%）');
        await setTenantSetting(db, tid, 'points_max_pct', String(pct));
      }
    }
    if (req.body && ('pointsMaxYuan' in req.body || 'points_max_yuan' in req.body)) {
      const raw = req.body.pointsMaxYuan ?? req.body.points_max_yuan;
      if (raw === '' || raw === null) await setTenantSetting(db, tid, 'points_max_yuan', '');
      else {
        const yuan = round2(Number(raw));
        if (!Number.isFinite(yuan) || yuan < 0) return err(res, 400, '积分抵扣单笔封顶金额不正确');
        await setTenantSetting(db, tid, 'points_max_yuan', String(yuan));
      }
    }
    // 积分抵扣最小订单金额（第二十七批）：传了才改；传空字符串/null 表示清除（不限制）
    if (req.body && ('pointsMinOrderYuan' in req.body || 'points_min_order_yuan' in req.body)) {
      const raw = req.body.pointsMinOrderYuan ?? req.body.points_min_order_yuan;
      if (raw === '' || raw === null) await setTenantSetting(db, tid, 'points_min_order_yuan', '');
      else {
        const yuan = round2(Number(raw));
        if (!Number.isFinite(yuan) || yuan < 0) return err(res, 400, '积分抵扣最小订单金额不正确');
        await setTenantSetting(db, tid, 'points_min_order_yuan', String(yuan));
      }
    }
    // 会员日（第二十四批）：每月固定一天 + 当日赚分倍率；传了才改，传空清除
    if (req.body && ('memberDay' in req.body || 'member_day' in req.body)) {
      const raw = req.body.memberDay ?? req.body.member_day;
      if (raw === '' || raw === null) await setTenantSetting(db, tid, 'member_day_of_month', '');
      else {
        const d = Math.floor(Number(raw));
        if (!Number.isFinite(d) || d < 1 || d > 31) return err(res, 400, '会员日不正确（每月 1–31 号）');
        await setTenantSetting(db, tid, 'member_day_of_month', String(d));
      }
    }
    if (req.body && ('memberDayMultiplier' in req.body || 'member_day_multiplier' in req.body)) {
      const raw = req.body.memberDayMultiplier ?? req.body.member_day_multiplier;
      if (raw === '' || raw === null) await setTenantSetting(db, tid, 'member_day_multiplier', '');
      else {
        const m = Number(raw);
        if (!Number.isFinite(m) || m <= 0 || m > 100) return err(res, 400, '会员日倍率不正确（大于 0）');
        await setTenantSetting(db, tid, 'member_day_multiplier', String(m));
      }
    }
    const caps = await getPointsCaps(db, tid);
    const dayRaw = await getTenantSettingValue(db, tid, 'member_day_of_month');
    const dayMultRaw = await getTenantSettingValue(db, tid, 'member_day_multiplier');
    return res.json({
      points_per_yuan_off: v, points_max_pct: caps.pct, points_max_yuan: caps.yuan,
      points_min_order_yuan: caps.minOrder,
      member_day: dayRaw === '' ? null : Math.floor(Number(dayRaw)),
      member_day_multiplier: dayMultRaw === '' ? null : Number(dayMultRaw),
    });
  }),
);

/* ---------------- 倍率活动（第二十四批） ---------------- */

const multEventOut = (r: typeof memberMultiplierEvents.$inferSelect) => ({
  id: r.id, name: r.name, multiplier: num(r.multiplier),
  start_date: String(r.startDate).slice(0, 10), end_date: String(r.endDate).slice(0, 10),
  active: r.active, created_at: r.createdAt,
});

router.get(
  '/member-multiplier-events',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberMultiplierEvents).where(eq(memberMultiplierEvents.tenantId, tid)).orderBy(desc(memberMultiplierEvents.createdAt));
    return res.json({ events: rows.map(multEventOut) });
  }),
);

router.post(
  '/member-multiplier-events',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const multiplier = Number(b.multiplier);
    const startDate = String(b.startDate || b.start_date || '');
    const endDate = String(b.endDate || b.end_date || '');
    if (!name) return err(res, 400, '请填写活动名称');
    if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 100) return err(res, 400, '活动倍率不正确（大于 0）');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return err(res, 400, '请填写活动起止日期');
    if (endDate < startDate) return err(res, 400, '结束日期不能早于开始日期');
    const [row] = await db.insert(memberMultiplierEvents).values({
      tenantId: tid, name, multiplier: String(multiplier), startDate, endDate, active: true,
    }).returning();
    return res.status(201).json(multEventOut(row));
  }),
);

router.patch(
  '/member-multiplier-events/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberMultiplierEvents).where(and(eq(memberMultiplierEvents.id, req.params.id), eq(memberMultiplierEvents.tenantId, tid)));
    if (!rows.length) return err(res, 404, '倍率活动不存在');
    const set: Record<string, unknown> = {};
    if (req.body?.active != null) set.active = !!req.body.active;
    if (req.body?.name) set.name = String(req.body.name).trim();
    if (req.body?.multiplier != null) {
      const m = Number(req.body.multiplier);
      if (!Number.isFinite(m) || m <= 0 || m > 100) return err(res, 400, '活动倍率不正确（大于 0）');
      set.multiplier = String(m);
    }
    if (!Object.keys(set).length) return res.json(multEventOut(rows[0]));
    const [row] = await db.update(memberMultiplierEvents).set(set).where(eq(memberMultiplierEvents.id, rows[0].id)).returning();
    return res.json(multEventOut(row));
  }),
);

const rechargeRuleOut = (r: typeof memberRechargeRules.$inferSelect) => ({
  ...r,
  thresholdAmount: num(r.thresholdAmount),
  giftAmount: num(r.giftAmount),
});

router.get(
  '/member-recharge-rules',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberRechargeRules).where(eq(memberRechargeRules.tenantId, tid)).orderBy(memberRechargeRules.thresholdAmount);
    return res.json(rows.map(rechargeRuleOut));
  }),
);

router.post(
  '/member-recharge-rules',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const thresholdAmount = round2(Number(req.body?.thresholdAmount ?? NaN));
    const giftAmount = round2(Number(req.body?.giftAmount ?? NaN));
    if (!Number.isFinite(thresholdAmount) || thresholdAmount <= 0) return err(res, 400, '请填写充值门槛金额');
    if (!Number.isFinite(giftAmount) || giftAmount <= 0) return err(res, 400, '请填写赠送金额');
    const [row] = await db
      .insert(memberRechargeRules)
      .values({ tenantId: tid, thresholdAmount: String(thresholdAmount), giftAmount: String(giftAmount), active: true })
      .returning();
    return res.status(201).json(rechargeRuleOut(row));
  }),
);

router.patch(
  '/member-recharge-rules/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberRechargeRules).where(and(eq(memberRechargeRules.id, req.params.id), eq(memberRechargeRules.tenantId, tid)));
    if (!rows.length) return err(res, 404, '充赠规则不存在');
    const patch: Record<string, unknown> = {};
    if (req.body?.thresholdAmount !== undefined) {
      const v = round2(Number(req.body.thresholdAmount));
      if (!Number.isFinite(v) || v <= 0) return err(res, 400, '充值门槛金额不正确');
      patch.thresholdAmount = String(v);
    }
    if (req.body?.giftAmount !== undefined) {
      const v = round2(Number(req.body.giftAmount));
      if (!Number.isFinite(v) || v <= 0) return err(res, 400, '赠送金额不正确');
      patch.giftAmount = String(v);
    }
    if (req.body?.active !== undefined) patch.active = !!req.body.active;
    const [row] = await db.update(memberRechargeRules).set(patch).where(eq(memberRechargeRules.id, req.params.id)).returning();
    return res.json(rechargeRuleOut(row));
  }),
);

router.delete(
  '/member-recharge-rules/:id',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db.select().from(memberRechargeRules).where(and(eq(memberRechargeRules.id, req.params.id), eq(memberRechargeRules.tenantId, tid)));
    if (!rows.length) return err(res, 404, '充赠规则不存在');
    await db.delete(memberRechargeRules).where(eq(memberRechargeRules.id, req.params.id));
    return res.json({ ok: true });
  }),
);

/* 会员余额流水（第六批：本金/赠送分开记账） */
router.get(
  '/members/:id/balance-flows',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const rows = await db
      .select()
      .from(memberBalanceFlows)
      .where(and(eq(memberBalanceFlows.tenantId, tid), eq(memberBalanceFlows.memberId, req.params.id)))
      .orderBy(desc(memberBalanceFlows.createdAt))
      .limit(200);
    return res.json(rows.map((r) => ({ ...r, delta: num(r.delta), principal: num(r.principal), gift: num(r.gift), balanceAfter: num(r.balanceAfter) })));
  }),
);
/* 导入 / 模板 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = '';
  let inQ = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { cur.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      cur.push(field); field = '';
      if (cur.length > 1 || cur[0] !== '') rows.push(cur);
      cur = [];
    } else field += c;
  }
  if (field !== '' || cur.length) { cur.push(field); rows.push(cur); }
  return rows.map((r) => r.map((v) => v.trim()));
}

const TEMPLATES: Record<string, string> = {
  products: '商品名称,条码,品牌,分类,规格,成本价,零售价,串号管理\n',
  members: '姓名,手机号,等级,积分,余额\n',
  stock: '条码,商品名称,规格,数量\n',
};

router.get(
  '/import/templates/:type',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const t = TEMPLATES[req.params.type];
    if (!t) return err(res, 404, '模板类型不正确');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return res.send(t);
  }),
);

router.post(
  '/import/:type',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const type = req.params.type;
    if (!['products', 'members', 'stock'].includes(type)) return err(res, 400, '导入类型不正确');
    const { storeId, csv } = req.body || {};
    if (!csv) return err(res, 400, '请提供 CSV 内容');
    if (type === 'stock' && !storeId) return err(res, 400, '库存导入必须选择门店');
    if (type === 'stock' && storeId && !(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const rows = parseCsv(csv);
    if (!rows.length) return err(res, 400, 'CSV 内容为空');
    const header = rows[0];
    const expected: Record<string, string[]> = {
      products: ['商品名称', '条码', '品牌', '分类', '规格', '成本价', '零售价', '串号管理'],
      members: ['姓名', '手机号', '等级', '积分', '余额'],
      stock: ['条码', '商品名称', '规格', '数量'],
    };
    if (header.join(',') !== expected[type].join(',')) return err(res, 400, '表头不正确，请使用模板表头');
    const errors: { row: number; reason: string }[] = [];
    let success = 0;
    const cats = ['手机', '平板', '配件', '穿戴设备', '服务', '其他'];
    const tierRows = await ensureMemberTiers(db, tid);
    const tiers = tierRows.map((t) => t.name);
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rowNo = i + 1;
      try {
        if (type === 'products') {
          const [name, barcode, brand, category, spec, cost, retail, serialFlag] = r;
          if (!name) throw new Error('商品名称为空');
          if (category && !cats.includes(category)) throw new Error('分类不正确');
          if (barcode) {
            const dup = await db.select().from(products).where(and(eq(products.tenantId, tid), eq(products.barcode, barcode))).limit(1);
            if (dup.length) throw new Error('条码已存在');
          }
          await db.insert(products).values({
            tenantId: tid, name, spec: spec || null, barcode: barcode || null, brand: brand || null,
            category: category || '其他', costPrice: String(round2(num(cost))), retailPrice: String(round2(num(retail))),
            serialManaged: serialFlag === '是' || serialFlag === '1' || serialFlag?.toLowerCase() === 'true', active: true,
          });
        } else if (type === 'members') {
          const [name, phone, tier, points, balance] = r;
          if (!name || !phone) throw new Error('姓名或手机号为空');
          if (tier && !tiers.includes(tier)) throw new Error('等级不正确');
          const dup = await db.select().from(members).where(and(eq(members.tenantId, tid), eq(members.phone, phone))).limit(1);
          if (dup.length) throw new Error('手机号已注册');
          const initPoints = Number(points) || 0;
          const initBalance = round2(num(balance));
          const [createdMember] = await db.insert(members).values({
            tenantId: tid, name, phone, tier: tier || '普通会员',
            points: initPoints, balance: String(initBalance), totalSpent: '0',
          }).returning();
          // 期初流水（本批修复）：导入带入的积分/余额同步补期初流水，避免两本账查不到来源
          if (initPoints > 0) {
            await writePointsFlow(db, tid, createdMember.id, initPoints, initPoints, '期初导入', '会员导入期初积分');
          }
          if (initBalance > 0) {
            await writeBalanceFlow(db, tid, createdMember.id, initBalance, initBalance, 0, initBalance, '期初导入', '会员导入期初余额');
          }
        } else {
          const [barcode, _pname, _spec, qtyStr] = r;
          if (!barcode) throw new Error('条码为空');
          const qty = Number(qtyStr);
          if (!Number.isInteger(qty) || qty < 0) throw new Error('数量不正确');
          const pr = await db.select().from(products).where(and(eq(products.tenantId, tid), eq(products.barcode, barcode))).limit(1);
          if (!pr.length) throw new Error('按条码找不到商品，请先导入商品');
          if (pr[0].serialManaged) throw new Error('串号管理商品请走采购入库，不接受库存导入');
          await db.transaction(async (tx) => {
            const old = await tx.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, pr[0].id))).limit(1);
            if (!old.length) await tx.insert(stock).values({ tenantId: tid, storeId, productId: pr[0].id, qty });
            else await tx.update(stock).set({ qty: old[0].qty + qty }).where(eq(stock.id, old[0].id));
            await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId: pr[0].id, type: 'opening', qtyChange: qty, serial: null, refId: null, remark: '库存导入' });
          });
        }
        success++;
      } catch (e: any) {
        errors.push({ row: rowNo, reason: e?.message || '导入失败' });
      }
    }
    return res.json({ success, failed: errors.length, errors });
  }),
);

/* ---------------- 新模块挂载（v26 同步；各模块路由文件只导出 Router） ---------------- */
// 路径不带模块前缀的文件按模块前缀挂载；路径已含前缀的文件用 onlyUnder 按前缀挂载——
// 直接 router.use(子路由) 会让子路由的 router.use(requireAuth) 拦截所有 /api 请求（含 /api/health），
// 所以只在路径属于该模块前缀时才进入子路由。
function onlyUnder(prefix: string, sub: express.Router) {
  return (req: Request, res: Response, next: express.NextFunction) => {
    if (req.path.startsWith(prefix)) return sub(req, res, next);
    return next();
  };
}
router.use('/finance', financeRouter);
router.use('/recycle', recycleRouter);
router.use('/aftersales', aftersalesRouter);
router.use('/carrier', carrierRouter);
router.use('/reports', reportsRouter);
router.use('/subsidy', subsidyRouter);
router.use('/distribution', distributionRouter);
router.use('/marketing', marketingRouter);
router.use(onlyUnder('/ops/', opsRouter));
router.use(onlyUnder('/assets/', assetsRouter));
router.use(onlyUnder('/purchase/', purchaseRouter));
router.use(onlyUnder('/inventory/', inventoryExtRouter));
router.use(onlyUnder('/members-ext/', memberExtRouter));

export default router;
