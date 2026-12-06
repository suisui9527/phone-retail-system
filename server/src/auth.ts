import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db';
import { accounts, sessions } from './db/schema';

export const SESSION_COOKIE = 'rs_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function err(res: Response, status: number, message: string) {
  return res.status(status).json({ error: message });
}

export function num(v: any): number {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 10);
}
export async function checkPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

export interface RolePermissions {
  modules: Record<string, boolean>;
  ops: { checkout: boolean; void: boolean; refund: boolean; price: boolean; export: boolean };
}

export interface AuthUser {
  accountId: string;
  username: string;
  role: string;
  tenantId: string | null;
  storeId: string | null; // 仅 store_admin 有值：绑定的门店
  roleId: string | null; // 绑定的自定义角色（第七批）；空 = 不按矩阵收口
  permissions: RolePermissions | null; // 角色权限矩阵（已解析）；空 = 不收口
  extraStoreIds: string[]; // 额外授权门店（第七批）
  expiresAt: string | null; // 账号到期时间 ISO；空 = 不到期
  viewingTenantId: string | null;
  sessionId: string;
}

export function parsePermissions(raw: string | null | undefined): RolePermissions | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return null;
    const ops = (p as any).ops || {};
    return {
      modules: ((p as any).modules || {}) as Record<string, boolean>,
      ops: {
        checkout: ops.checkout !== false,
        void: ops.void !== false,
        refund: ops.refund !== false,
        price: ops.price !== false,
        export: ops.export !== false,
      },
    };
  } catch {
    return null;
  }
}

export function parseStoreIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function createSession(res: Response, account: { id: string; role: string; tenant_id: string | null }) {
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const [s] = await db
    .insert(sessions)
    .values({
      token,
      accountId: account.id,
      role: account.role,
      tenantId: account.tenant_id,
      viewingTenantId: null,
      expiresAt,
    })
    .returning();
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    maxAge: SESSION_TTL_MS,
    path: '/',
    sameSite: 'lax',
    // 注意：本站目前是纯 HTTP 访问（IP 直连、无 HTTPS），Secure cookie 会被浏览器直接丢弃，
    // 导致登录成功也进不去系统。等以后上了 HTTPS 再改回 secure: true。
    secure: false,
  });
  return s;
}

export async function loadSession(req: Request): Promise<AuthUser | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const rows = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.token, token), gt(sessions.expiresAt, new Date())))
    .limit(1);
  if (!rows.length) return null;
  const s = rows[0];
  const acc = await db.select().from(accounts).where(eq(accounts.id, s.accountId)).limit(1);
  if (!acc.length) return null;
  if (acc[0].active === false) return null; // 已停用账号：已有会话一并失效
  if (acc[0].expiresAt && acc[0].expiresAt.getTime() <= Date.now()) return null; // 已到期账号：会话失效（第七批）
  // 角色权限矩阵（第七批）：绑了启用中的角色才带出 permissions
  let permissions: RolePermissions | null = null;
  if (acc[0].roleId) {
    const { roles } = await import('./db/schema');
    const rr = await db.select().from(roles).where(eq(roles.id, acc[0].roleId)).limit(1);
    if (rr.length && rr[0].active && rr[0].tenantId === acc[0].tenantId) {
      permissions = parsePermissions(rr[0].permissions);
    }
  }
  return {
    accountId: acc[0].id,
    username: acc[0].username,
    role: acc[0].role,
    tenantId: acc[0].tenantId,
    storeId: acc[0].storeId ?? null,
    roleId: acc[0].roleId ?? null,
    permissions,
    extraStoreIds: parseStoreIdList(acc[0].extraStoreIds),
    expiresAt: acc[0].expiresAt ? acc[0].expiresAt.toISOString() : null,
    viewingTenantId: s.viewingTenantId,
    sessionId: s.id,
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await loadSession(req);
    if (!user) return err(res, 401, '请先登录');
    req.user = user;
    next();
  } catch (e) {
    console.error(e);
    return err(res, 500, '服务器错误');
  }
}

export function requireSuper(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return err(res, 401, '请先登录');
  if (req.user.role !== 'super_admin') return err(res, 403, '仅超级管理员可操作');
  next();
}

/** 租户作用域：tenant_admin / store_admin 用自身 tenantId；super_admin 必须已 view-tenant。*/
export function effectiveTenantId(req: Request): string | null {
  const u = req.user!;
  if (u.role === 'tenant_admin' || u.role === 'store_admin') return u.tenantId;
  if (u.role === 'super_admin') return u.viewingTenantId;
  return null;
}

/** 门店账号作用域：store_admin 返回其绑定门店 id，其他角色返回 null（不限制）。 */
export function scopeStoreId(req: Request): string | null {
  const u = req.user;
  if (u && u.role === 'store_admin') return u.storeId ?? null;
  return null;
}

/** 门店账号可达门店集合（第七批多店授权）：本店 + 额外授权门店；其他角色返回 null（不限制）。 */
export function scopeStoreIds(req: Request): string[] | null {
  const u = req.user;
  if (u && u.role === 'store_admin') {
    const ids = [u.storeId || '', ...(u.extraStoreIds || [])].filter(Boolean);
    return [...new Set(ids)];
  }
  return null;
}

/** 某门店是否在当前账号可达范围内（非门店账号恒 true）。 */
export function storeInScope(req: Request, storeId: string): boolean {
  const set = scopeStoreIds(req);
  return !set || set.includes(storeId);
}

export function requireTenant(req: Request, res: Response): string | null {
  const tid = effectiveTenantId(req);
  if (!tid) {
    err(res, 403, '请先选择要查看的商户');
    return null;
  }
  return tid;
}

/** 校验 body 中的 tenantId/storeId 等是否属于当前租户；跨租户一律 403。 */
export async function assertStoreInTenant(storeId: string, tenantId: string): Promise<boolean> {
  const { stores } = await import('./db/schema');
  const rows = await db
    .select()
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.tenantId, tenantId)))
    .limit(1);
  return rows.length > 0;
}

export async function tenantName(tenantId: string | null): Promise<string | null> {
  if (!tenantId) return null;
  const { tenants } = await import('./db/schema');
  const rows = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return rows.length ? rows[0].name : null;
}
