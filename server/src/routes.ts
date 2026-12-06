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
  num,
  requireAuth,
  requireSuper,
  requireTenant,
  round2,
  SESSION_COOKIE,
  tenantName,
} from './auth';
import { db, pool } from './db';
import {
  accounts,
  finAccounts,
  finDeposits,
  finFlows,
  members,
  mktBookings,
  mktFlashRecords,
  mktFlashSales,
  mktMemberCoupons,
  orderItems,
  orders,
  products,
  purchaseItems,
  purchases,
  recycleCancelFeedbacks,
  recycleOrders,
  recycleStock,
  serials,
  staff,
  stock,
  stockMovements,
  stores,
  tenants,
  tradeIns,
} from './db/schema';
import {
  assertSerialFormat,
  assertSerialNoDupInBatch,
  assertSerialsNotArchived,
  fail,
  normalizeSerial,
  postFlow,
} from './routes/common';
import {
  applyBookingPickup,
  applyGiftRulesForOrder,
  applyNewMemberRewards,
  calcCouponDiscountYuan,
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
    const msg = e?.code === '23505' ? '数据重复，请检查后重试' : e?.message || '服务器错误';
    return err(res, 500, msg);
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

/** 服务端本地日期 YYYY-MM-DD（券有效期校验用）。 */
function localDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 券适用金额基数：全场=整单小计；指定商品/品类=对应行金额（与 marketing.ts 的 calcCouponDiscountYuan 同口径）。 */
function couponBase(coupon: any, lines: { productId: string; category: string; qty: number; priceYuan: number }[]): number {
  let base = 0;
  if (coupon.scope === 'product') {
    base = lines.filter((i) => i.productId === coupon.productId).reduce((a, i) => a + i.priceYuan * i.qty, 0);
  } else if (coupon.scope === 'category') {
    base = lines.filter((i) => i.category === coupon.category).reduce((a, i) => a + i.priceYuan * i.qty, 0);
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

router.post(
  '/auth/login',
  wrap(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return err(res, 401, '账号或密码不正确');
    const rows = await db.select().from(accounts).where(eq(accounts.username, username)).limit(1);
    if (!rows.length) return err(res, 401, '账号或密码不正确');
    if (!(await checkPassword(password, rows[0].passwordHash))) return err(res, 401, '账号或密码不正确');
    await createSession(res, { id: rows[0].id, role: rows[0].role, tenant_id: rows[0].tenantId });
    return res.json({
      username: rows[0].username,
      role: rows[0].role,
      tenantId: rows[0].tenantId,
      tenantName: await tenantName(rows[0].tenantId),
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
    return res.json({
      tenants: num(tc[0]?.c),
      tenantCount: num(tc[0]?.c),
      stores: num(sc[0]?.c),
      storeCount: num(sc[0]?.c),
      totalSalesToday: todaySales,
      todaySales,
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
    const [s] = await db.insert(stores).values({ tenantId: tid, name, address: address || null, phone: phone || null, region: (req.body || {}).region || null, district: (req.body || {}).district || null, active: true }).returning();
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
    const { name, address, phone, active, region, district } = req.body || {};
    const [s] = await db
      .update(stores)
      .set({ ...(name !== undefined ? { name } : {}), ...(address !== undefined ? { address } : {}), ...(phone !== undefined ? { phone } : {}), ...(active !== undefined ? { active: !!active } : {}), ...(region !== undefined ? { region: region || null } : {}), ...(district !== undefined ? { district: district || null } : {}) })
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
    return res.json(rows.map((p) => ({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice) })));
  }),
);
router.post(
  '/products',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { name, spec, barcode, brand, category, costPrice, retailPrice, serialManaged, serial_managed } = req.body || {};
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
        retailPrice: String(round2(num(retailPrice))),
        serialManaged: !!(serialManaged ?? serial_managed ?? false),
        active: true,
      })
      .returning();
    return res.status(201).json({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice) });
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
    const { name, spec, barcode, brand, category, costPrice, retailPrice, serialManaged, serial_managed, active } = req.body || {};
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
        ...(retailPrice !== undefined ? { retailPrice: String(round2(num(retailPrice))) } : {}),
        ...(serialManaged !== undefined || serial_managed !== undefined ? { serialManaged: !!(serialManaged ?? serial_managed) } : {}),
        ...(active !== undefined ? { active: !!active } : {}),
      })
      .where(eq(products.id, req.params.id))
      .returning();
    return res.json({ ...p, costPrice: num(p.costPrice), retailPrice: num(p.retailPrice) });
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
    const storeId = storeIdRaw === 'all' ? '' : storeIdRaw;
    if (storeId && !(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    const prods = await db.select().from(products).where(eq(products.tenantId, tid)).orderBy(products.name);
    const storeConds = [eq(stores.tenantId, tid)];
    if (storeId) storeConds.push(eq(stores.id, storeId));
    const storeRows = await db.select().from(stores).where(and(...storeConds));
    const stockConds = [eq(stock.tenantId, tid)];
    if (storeId) stockConds.push(eq(stock.storeId, storeId));
    const stockRows = await db.select().from(stock).where(and(...stockConds));
    const serialConds = [eq(serials.tenantId, tid), eq(serials.status, 'in_stock')];
    if (storeId) serialConds.push(eq(serials.storeId, storeId));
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

/* 采购入库 */
router.post(
  '/purchases',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { storeId, supplier, remark, items } = req.body || {};
    if (!storeId) return err(res, 400, '请选择门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
    if (!Array.isArray(items) || !items.length) return err(res, 400, '采购明细不能为空');
    // 先校验全部明细（串号数量、串码规范、重复串号），再进事务
    const allSerials: string[] = [];
    for (const it of items) {
      if (!it.productId || !Number.isInteger(it.qty) || it.qty <= 0) return err(res, 400, '采购明细不正确');
      const pr = await db
        .select()
        .from(products)
        .where(and(eq(products.id, it.productId), eq(products.tenantId, tid)))
        .limit(1);
      if (!pr.length) return err(res, 403, '商品不属于当前商户');
      const ss: string[] = (Array.isArray(it.serials) ? it.serials : [])
        .map((x: any) => normalizeSerial(x))
        .filter(Boolean);
      if (pr[0].serialManaged) {
        if (ss.length !== it.qty) return err(res, 400, `串号商品 ${pr[0].name} 的串号数量必须等于采购数量`);
        it.serials = ss; // 规范化后的串码再落库
        allSerials.push(...ss);
      }
    }
    // 串码统一校验：15 位纯数字 → 本次提交内验重 → 与已有档案验重（重复会指明串码与所在门店/状态）
    assertSerialFormat(allSerials);
    assertSerialNoDupInBatch(allSerials);
    await assertSerialsNotArchived(tid, allSerials);
    const totalCost = round2(items.reduce((a: number, it: any) => a + it.qty * num(it.costPrice), 0));
    const result = await db.transaction(async (tx) => {
      const [pur] = await tx
        .insert(purchases)
        .values({ tenantId: tid, storeId, supplier: supplier || null, remark: remark || null, totalCost: String(totalCost), createdBy: req.user!.accountId })
        .returning();
      for (const it of items) {
        await tx.insert(purchaseItems).values({ purchaseId: pur.id, productId: it.productId, qty: it.qty, costPrice: String(round2(num(it.costPrice))) });
        await adjustStock(tx, tid, storeId, it.productId, it.qty);
        const ss: string[] = Array.isArray(it.serials) ? it.serials : [];
        for (const s of ss) {
          await tx.insert(serials).values({ tenantId: tid, storeId, productId: it.productId, serial: s, status: 'in_stock', purchaseId: pur.id });
          await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId: it.productId, type: 'purchase', qtyChange: 1, serial: s, refId: pur.id, remark: null });
        }
        if (!ss.length) {
          await tx.insert(stockMovements).values({ tenantId: tid, storeId, productId: it.productId, type: 'purchase', qtyChange: it.qty, serial: null, refId: pur.id, remark: null });
        }
      }
      return pur;
    });
    return res.status(201).json({ ...result, totalCost: num(result.totalCost) });
  }),
);

router.get(
  '/purchases',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(purchases.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(purchases.storeId, req.query.storeId as string));
    const rows = await db.select().from(purchases).where(and(...conds)).orderBy(desc(purchases.createdAt));
    const out: any[] = [];
    for (const p of rows) {
      const items = await db.select().from(purchaseItems).where(eq(purchaseItems.purchaseId, p.id));
      out.push({ ...p, totalCost: num(p.totalCost), items: items.map((i) => ({ ...i, costPrice: num(i.costPrice) })) });
    }
    return res.json(out);
  }),
);

/* 调拨 */
router.post(
  '/transfers',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const { fromStoreId, toStoreId, productId, qty, serial, serials: serialsIn } = req.body || {};
    if (!fromStoreId || !toStoreId || !productId) return err(res, 400, '请填写调出门店、调入门店和商品');
    if (fromStoreId === toStoreId) return err(res, 400, '调出门店与调入门店不能相同');
    if (!(await assertStoreInTenant(fromStoreId, tid)) || !(await assertStoreInTenant(toStoreId, tid)))
      return err(res, 403, '门店不属于当前商户');
    const pr = await db.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tid))).limit(1);
    if (!pr.length) return err(res, 403, '商品不属于当前商户');
    const ss: string[] = Array.isArray(serialsIn) ? serialsIn : serial ? [serial] : [];
    const q = pr[0].serialManaged ? ss.length : Number(qty);
    if (!q || q <= 0) return err(res, 400, '调拨数量不正确');
    if (pr[0].serialManaged && !ss.length) return err(res, 400, '串号商品请指定串号');
    await db.transaction(async (tx) => {
      if (pr[0].serialManaged) {
        for (const s of ss) {
          const row = await tx
            .select()
            .from(serials)
            .where(and(eq(serials.tenantId, tid), eq(serials.serial, s), eq(serials.status, 'in_stock'), eq(serials.storeId, fromStoreId)))
            .limit(1);
          if (!row.length) throw Object.assign(new Error(`串号 ${s} 不在调出门店库存中`), { status: 400 });
          await tx.update(serials).set({ storeId: toStoreId }).where(eq(serials.id, row[0].id));
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: fromStoreId, productId, type: 'transfer_out', qtyChange: -1, serial: s, refId: null, remark: null });
          await tx.insert(stockMovements).values({ tenantId: tid, storeId: toStoreId, productId, type: 'transfer_in', qtyChange: 1, serial: s, refId: null, remark: null });
        }
        await adjustStock(tx, tid, fromStoreId, productId, -ss.length);
        await adjustStock(tx, tid, toStoreId, productId, ss.length);
      } else {
        await adjustStock(tx, tid, fromStoreId, productId, -q);
        await adjustStock(tx, tid, toStoreId, productId, q);
        await tx.insert(stockMovements).values({ tenantId: tid, storeId: fromStoreId, productId, type: 'transfer_out', qtyChange: -q, serial: null, refId: null, remark: null });
        await tx.insert(stockMovements).values({ tenantId: tid, storeId: toStoreId, productId, type: 'transfer_in', qtyChange: q, serial: null, refId: null, remark: null });
      }
    }).catch((e: any) => {
      throw e;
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

router.get(
  '/movements',
  requireAuth,
  wrap(async (req, res) => {
    const tid = tenant(req, res);
    if (!tid) return;
    const conds = [eq(stockMovements.tenantId, tid)];
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(stockMovements.storeId, req.query.storeId as string));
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
    if (req.query.storeId && req.query.storeId !== 'all') conds.push(eq(orders.storeId, req.query.storeId as string));
    const rows = await db.select().from(orders).where(and(...conds)).orderBy(desc(orders.createdAt));
    const out: any[] = [];
    for (const o of rows) {
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      out.push({ ...o, subtotal: num(o.subtotal), discount: num(o.discount), total: num(o.total), items: items.map((i) => ({ ...i, price: num(i.price) })) });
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
    const { storeId, items, memberPhone, discount, pointsUsed, payMethod, memberCouponId, bookingId, today, staffId } = req.body || {};
    if (!storeId) return err(res, 400, '请选择门店');
    if (!(await assertStoreInTenant(storeId, tid))) return err(res, 403, '门店不属于当前商户');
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
    const flashRemain = new Map<string, { flashId: string; flashPriceYuan: number; remain: number }>();
    for (const f of flashes) flashRemain.set(f.productId, { flashId: f.flashId, flashPriceYuan: f.flashPriceYuan, remain: f.remainingQty });
    // 校验商品 / 库存 / 串号，并按抢购价拆分行（抢购行与原价行分开记）
    const effLines: { productId: string; category: string; qty: number; priceYuan: number; serials: string[] }[] = [];
    const flashUsed: { flashId: string; qty: number }[] = [];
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
        }
      } else {
        const st = await db.select().from(stock).where(and(eq(stock.storeId, storeId), eq(stock.productId, it.productId))).limit(1);
        if (!st.length || st[0].qty < it.qty) return err(res, 400, `商品 ${pr[0].name} 库存不足`);
      }
      const fl = flashRemain.get(String(it.productId));
      const nFlash = fl ? Math.min(fl.remain, it.qty) : 0;
      if (fl && nFlash > 0) fl.remain -= nFlash;
      if (nFlash > 0 && fl) {
        effLines.push({ productId: it.productId, category: pr[0].category || '', qty: nFlash, priceYuan: fl.flashPriceYuan, serials: ss.slice(0, nFlash) });
        flashUsed.push({ flashId: fl.flashId, qty: nFlash });
      }
      if (it.qty - nFlash > 0) {
        effLines.push({ productId: it.productId, category: pr[0].category || '', qty: it.qty - nFlash, priceYuan: round2(num(it.price)), serials: ss.slice(nFlash) });
      }
    }
    let subtotal = 0;
    for (const l of effLines) subtotal = round2(subtotal + l.qty * l.priceYuan);
    if (disc < 0 || disc > subtotal) return err(res, 400, '优惠金额不正确');
    // 2. 优惠券核销（小计之后、积分抵现之前）
    let couponDiscount = 0;
    if (memberCouponId) {
      const todayStr = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : localDateStr();
      const { coupon } = await validateMemberCouponForCheckout(db, tid, String(memberCouponId), member.id, todayStr);
      const base = couponBase(coupon, effLines);
      if (base <= 0) return err(res, 400, '购物车里没有这张券适用的商品');
      if (num(coupon.thresholdAmount) > 0 && base < num(coupon.thresholdAmount))
        return err(res, 400, `这张券需满 ${num(coupon.thresholdAmount)} 元才能用（当前适用金额 ${base} 元）`);
      couponDiscount = calcCouponDiscountYuan(coupon, effLines);
      if (couponDiscount <= 0) return err(res, 400, '这张优惠券算不出抵扣金额');
    }
    const totalDiscount = round2(disc + couponDiscount);
    if (totalDiscount > subtotal) return err(res, 400, '优惠金额不正确');
    const pointsDiscount = round2(ptsUsed / 100);
    const total = round2(subtotal - totalDiscount - pointsDiscount);
    if (total < 0) return err(res, 400, '应付金额不能为负');
    if (ptsUsed > 0) {
      if (!member) return err(res, 400, '使用积分需先选择会员');
      if (ptsUsed > member.points) return err(res, 400, '会员积分不足');
      if (pointsDiscount > subtotal - totalDiscount) return err(res, 400, '积分抵现不得超过应付金额');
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
    const pointsEarned = Math.floor(total);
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
          total: String(total),
          payMethod: payMethod || 'cash',
          status: 'paid',
          createdBy: req.user!.accountId,
        })
        .returning();
      for (const l of effLines) {
        await tx.insert(orderItems).values({ orderId: o.id, productId: l.productId, qty: l.qty, price: String(round2(l.priceYuan)), serial: l.serials.length ? l.serials.join(',') : null });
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
        await tx
          .update(members)
          .set({
            points: Math.max(0, member.points - ptsUsed + pointsEarned),
            balance: isBalancePay(payMethod) ? String(round2(num(member.balance) - cashDue)) : member.balance,
            totalSpent: String(round2(num(member.totalSpent) + total)),
          })
          .where(eq(members.id, member.id));
      }
      if (memberCouponId) await markMemberCouponUsed(tx, String(memberCouponId), o.id);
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
      return { orderNo: no, pointsEarned, total, cashDue, giftCoupons };
    });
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
    if (o.status !== 'paid') return err(res, 400, '仅已支付订单可作废');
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
          await tx
            .update(members)
            .set({
              points: Math.max(0, m[0].points + o.pointsUsed - o.pointsEarned),
              balance: isBalancePay(o.payMethod || '') ? String(round2(num(m[0].balance) + num(o.total) - num(o.depositAmount))) : m[0].balance,
              totalSpent: String(Math.max(0, round2(num(m[0].totalSpent) - num(o.total)))),
            })
            .where(eq(members.id, o.memberId));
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
    const tiers = ['普通会员', '银卡会员', '金卡会员', '钻石会员'];
    if (tier && !tiers.includes(tier)) return err(res, 400, '会员等级不正确');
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
    const [m] = await db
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
    const [m] = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(members)
        .set({ balance: String(round2(num(rows[0].balance) + num(amount))) })
        .where(eq(members.id, req.params.id))
        .returning();
      await postFlow(tx, {
        tenantId: tid,
        storeId: null,
        accountId: undefined,
        direction: 'in',
        amount: round2(num(amount)),
        category: '会员充值',
        sourceType: 'member_recharge',
        sourceId: updated.id,
        refLabel: updated.phone,
        remark: `会员 ${updated.name} 充值`,
      });
      return [updated];
    });
    return res.json({ ...m, balance: num(m.balance), totalSpent: num(m.totalSpent) });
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
    const tiers = ['普通会员', '银卡会员', '金卡会员', '钻石会员'];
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
          await db.insert(members).values({
            tenantId: tid, name, phone, tier: tier || '普通会员',
            points: Number(points) || 0, balance: String(round2(num(balance))), totalSpent: '0',
          });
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
