/**
 * api.ts — 后端 API 契约的唯一入口。
 * 基础：同源 /api，JSON，cookie 会话（fetch 统一 credentials: 'include'）。
 * 所有接口失败返回 {error: '中文原因'}，前端原样展示 error 文本。
 */

export type Role = 'super_admin' | 'tenant_admin' | 'store_admin';

export interface RolePermissions {
  modules: Record<string, boolean>;
  ops: { checkout: boolean; void: boolean; refund: boolean; price: boolean; export: boolean };
}

export interface SysRole {
  id: string;
  name: string;
  permissions: RolePermissions;
  active: boolean;
  created_at?: string;
}

export interface RegionEntity {
  id: string;
  name: string;
  kind: 'region' | 'district';
  parent_id?: string | null;
  created_at?: string;
}

export interface AuthUser {
  username: string;
  role: Role;
  tenantId?: string;
  tenantName?: string;
  storeId?: string | null; // 仅 store_admin：绑定门店
  storeName?: string | null;
  roleId?: string | null; // 绑定的自定义角色（第七批）
  permissions?: RolePermissions | null; // 角色权限矩阵；空 = 不收口
  extraStoreIds?: string[]; // 额外授权门店（第七批）
  expiresAt?: string | null;
  viewingTenantId?: string | null;
}

export interface AuthState {
  initialized: boolean;
  loggedIn: boolean;
  user?: AuthUser;
}

export interface Tenant {
  id: string;
  name: string;
  contact?: string;
  phone?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface PlatformStats {
  tenantCount?: number;
  storeCount?: number;
  totalSales?: number;
  monthSales?: number;
  todaySales?: number;
  totalOrders?: number;
  memberCount?: number;
  [key: string]: unknown;
}

export interface Store {
  id: string;
  name: string;
  address?: string;
  phone?: string;
  tenantId?: string;
  status?: string;
  active?: boolean;
  /** 总仓标记（第十四批）：总仓不对外营业、不出现在 POS/门店账号绑定选项，仅参与库存流转 */
  isWarehouse?: boolean;
  /** 门店大区（报表维度文本，保存实体时由服务端同步） */
  region?: string;
  /** 门店小区（同上） */
  district?: string;
  regionId?: string | null;
  districtId?: string | null;
  [key: string]: unknown;
}

export interface Staff {
  id: string;
  name: string;
  role?: string;
  storeId?: string;
  storeName?: string;
  phone?: string;
  status?: string;
  active?: boolean;
  /** 工号（staff 表 employee_no 列；POST/PATCH /staff 已接收并回显，审计 2026-12-06 核实） */
  employeeNo?: string;
  /** 识别码（recog_code 列，同上） */
  recogCode?: string;
  [key: string]: unknown;
}

export interface Product {
  id: string;
  name: string;
  spec?: string;
  barcode?: string;
  brand?: string;
  category?: string;
  costPrice?: number;
  assessCostPrice?: number | null; // 考核成本价（第八批）；空 = 按实际成本
  price?: number;
  retailPrice?: number;
  serialManaged?: boolean;
  hasSerial?: boolean;
  status?: string;
  active?: boolean;
  [key: string]: unknown;
}

export interface Member {
  id: string;
  name: string;
  phone: string;
  tier?: string;
  points?: number;
  balance?: number;
  totalSpent?: number;
  [key: string]: unknown;
}

export interface OrderItem {
  id?: string;
  productId?: string;
  productName?: string;
  spec?: string;
  qty: number;
  price: number;
  serial?: string;
  /** 已退数量（第五批部分退货） */
  returned_qty?: number;
  [key: string]: unknown;
}

export interface OrderReturnItem {
  order_item_id: string;
  product_id: string;
  qty: number;
  refund_amount: number;
  serials: string[];
}

export interface OrderReturn {
  id: string;
  return_no: string;
  refund_total: number;
  cash_refund: number;
  reason?: string;
  created_at?: string;
  items: OrderReturnItem[];
}

/** 待转库存退货机（第二十七批）：销售退货回库后被隔离的串码，确认转库存后恢复可售。 */
export interface ReturnedSerial {
  id: string;
  serial: string;
  product_id: string;
  product_name: string;
  store_id: string;
  store_name: string;
  return_id: string | null;
  return_no: string;
  returned_at: string;
}

export interface MemberTier {
  id: string;
  name: string;
  threshold: number;
  pointsMultiplier: number;
  sortOrder: number;
  active: boolean;
}

export interface MemberRechargeRule {
  id: string;
  thresholdAmount: number;
  giftAmount: number;
  active: boolean;
}

export interface Order {
  id: string;
  orderNo?: string;
  storeId?: string;
  storeName?: string;
  /** 会员 id（订单列表接口只返回 id 不带姓名/电话，前端按 id 映射展示） */
  memberId?: string | null;
  total?: number;
  amount?: number;
  status?: string;
  payMethod?: string;
  createdAt?: string;
  items?: OrderItem[];
  memberName?: string;
  memberPhone?: string;
  /** 部分退货累计退款（第五批） */
  refund_total?: number;
  returns?: OrderReturn[];
  /** 收银员快照（checkout 带 staffId 后服务端写入） */
  staffName?: string;
  staffCode?: string;
  [key: string]: unknown;
}

export interface Purchase {
  id: string;
  storeId?: string;
  storeName?: string;
  supplier?: string;
  remark?: string;
  totalCost?: number;
  status?: string; // done 已入库 | pending 待审核 | rejected 已驳回（第八批）
  auditedBy?: string | null;
  auditedAt?: string | null;
  createdAt?: string;
  items?: { productId?: string; productName?: string; qty: number; costPrice: number; serials?: string[] }[];
  [key: string]: unknown;
}

export interface StocktakeOrder {
  id: string;
  stocktake_no: string;
  store_id: string;
  store_name: string;
  status: 'draft' | 'pending' | 'confirmed' | 'rejected';
  created_at?: string;
}

export interface StocktakeDetail extends StocktakeOrder {
  items: {
    id: string;
    product_id: string;
    product_name: string;
    serial_managed: boolean;
    system_qty: number;
    counted_qty: number | null;
    serials: string[];
    counted_serials: string[];
  }[];
}

export interface StockRow {
  productId: string;
  productName?: string;
  spec?: string;
  storeId?: string;
  storeName?: string;
  qty: number;
  serials?: string[];
  [key: string]: unknown;
}

export interface Movement {
  id: string;
  type?: string;
  /** 流水接口返回原始行：只有 productId/storeId/qtyChange，名称由前端按 id 映射 */
  productId?: string;
  storeId?: string;
  qtyChange?: number;
  productName?: string;
  storeName?: string;
  qty?: number;
  serial?: string;
  createdAt?: string;
  remark?: string;
  [key: string]: unknown;
}

export interface TransferOrder {
  id: string;
  transfer_no: string;
  from_store_id: string;
  from_store_name: string;
  to_store_id: string;
  to_store_name: string;
  product_id: string;
  product_name: string;
  qty: number;
  serials: string[];
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  created_by?: string | null;
  created_by_name?: string;
  confirmed_by?: string | null;
  confirmed_by_name?: string;
  confirmed_at?: string | null;
  created_at?: string;
  note?: string;
  can_confirm?: boolean;
  can_reject?: boolean;
  can_cancel?: boolean;
  [key: string]: unknown;
}

/** 退库单（第十四批）：门店 → 总仓，管理员确认收货才过户 */
export interface ReturnOrder {
  id: string;
  return_no: string;
  from_store_id: string;
  from_store_name: string;
  to_store_id: string;
  to_store_name: string;
  product_id: string;
  product_name: string;
  qty: number;
  serials: string[];
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  created_by_name?: string;
  confirmed_by_name?: string;
  confirmed_at?: string | null;
  created_at?: string;
  note?: string;
  can_confirm?: boolean;
  can_reject?: boolean;
  can_cancel?: boolean;
  [key: string]: unknown;
}

/** 采购退货单（第十四批） */
export interface PurchaseReturnItem {
  product_id: string;
  product_name: string;
  qty: number;
  serials: string[];
  return_price: number;
  cost_price: number;
  amount: number;
}
export interface PurchaseReturnOrder {
  id: string;
  return_no: string;
  supplier: string;
  store_id: string;
  store_name: string;
  total_amount: number;
  account_id?: string | null;
  account_name?: string;
  status: 'pending' | 'done' | 'cancelled';
  created_by_name?: string;
  confirmed_at?: string | null;
  created_at?: string;
  note?: string;
  items: PurchaseReturnItem[];
  can_confirm?: boolean;
  can_cancel?: boolean;
  [key: string]: unknown;
}

export interface StoreAccount {
  id: string;
  username: string;
  store_id?: string | null;
  store_name?: string;
  role_id?: string | null;
  role_name?: string;
  extra_store_ids?: string[];
  extra_store_names?: string[];
  expires_at?: string | null;
  active?: boolean;
  created_at?: string;
  [key: string]: unknown;
}

export interface SerialTraceProfile {
  serial: string;
  product_id: string;
  product_name: string;
  store_id: string;
  store_name: string;
  status: string;
  status_label: string;
  created_at: string;
  purchase_id: string | null;
  purchase_supplier: string | null;
  purchase_at: string | null;
  order_id: string | null;
  order_no: string | null;
  sold_at: string | null;
  buyer_name: string | null;
}

export interface SerialTraceEvent {
  time: string;
  type: string;
  store_name: string;
  ref_label: string;
  remark: string;
}

export interface SerialTraceResult {
  found: boolean;
  profile: SerialTraceProfile;
  timeline: SerialTraceEvent[];
}

export interface DashboardData {
  todaySales: number;
  todayOrders: number;
  monthSales: number;
  stockValue: number;
  inStockUnits: number;
  onSaleProducts: number;
  memberCount: number;
  lowStock: { productName: string; storeName: string; qty: number }[];
}

export interface ImportResult {
  success: number;
  failed: number;
  errors: { row: number; reason: string }[];
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    ...init,
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : typeof data === 'string' && data
          ? data
          : `请求失败（${res.status}）`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

const get = <T,>(path: string) => request<T>(path);
const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const patch = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const put = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

/** 通用请求入口（新模块页面用）：与上面 api 对象同一契约（同源 /api，cookie 会话，失败抛 ApiError）。 */
export const apiRaw = { get, post, patch, del };

/** 数组型接口的容错：后端可能直接返回数组，也可能包在 {data/list/items} 里。 */
export function asArray<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['data', 'list', 'items', 'rows']) {
      if (Array.isArray(o[k])) return o[k] as T[];
    }
  }
  return [];
}

export const api = {
  // ---- 认证 ----
  authState: () => get<AuthState>('/api/auth/state'),
  setup: (username: string, password: string) =>
    post<AuthState>('/api/auth/setup', { username, password }),
  login: (username: string, password: string) =>
    post<AuthState>('/api/auth/login', { username, password }),
  logout: () => post<void>('/api/auth/logout'),
  changePassword: (oldPassword: string, newPassword: string) =>
    post<{ ok: boolean }>('/api/auth/change-password', { oldPassword, newPassword }),

  // ---- 超管平台 ----
  platformStats: () => get<PlatformStats>('/api/platform/stats'),
  tenants: () => get<Tenant[]>('/api/tenants'),
  createTenant: (body: {
    name: string;
    contact: string;
    phone: string;
    firstStoreName: string;
    adminUsername: string;
    adminPassword: string;
  }) => post<Tenant>('/api/tenants', body),
  resetTenantAdmin: (tenantId: string, password: string) =>
    post<void>(`/api/tenants/${tenantId}/reset-admin`, { password }),
  viewTenant: (tenantId: string) => post<AuthState>('/api/platform/view-tenant', { tenantId }),
  exitView: () => post<AuthState>('/api/platform/exit-view'),

  // ---- 概览 ----
  dashboard: (storeId: string) => get<DashboardData>(`/api/dashboard?storeId=${encodeURIComponent(storeId)}`),

  // ---- 门店 / 员工 / 商品 / 会员 ----
  stores: () => get<Store[]>('/api/stores'),
  createStore: (body: { name: string; address?: string; phone?: string; region?: string; district?: string; regionId?: string | null; districtId?: string | null }) =>
    post<Store>('/api/stores', body),
  updateStore: (id: string, body: Partial<Store>) => patch<Store>(`/api/stores/${id}`, body),
  staff: () => get<Staff[]>('/api/staff'),
  createStaff: (body: { name: string; role: string; storeId?: string; phone?: string; employeeNo?: string; recogCode?: string }) =>
    post<Staff>('/api/staff', body),
  updateStaff: (id: string, body: Partial<Staff>) => patch<Staff>(`/api/staff/${id}`, body),
  products: (search = '') =>
    get<Product[]>(`/api/products${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createProduct: (body: {
    name: string;
    spec?: string;
    barcode?: string;
    brand?: string;
    category: string;
    costPrice: number;
    retailPrice: number;
    serialManaged: boolean;
    assessCostPrice?: number | null;
  }) => post<Product>('/api/products', body),
  updateProduct: (id: string, body: Partial<Product>) => patch<Product>(`/api/products/${id}`, body),
  members: (search = '') =>
    get<Member[]>(`/api/members${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createMember: (body: { name: string; phone: string; tier: string }) =>
    post<Member>('/api/members', body),
  updateMember: (id: string, body: Partial<Member>) => patch<Member>(`/api/members/${id}`, body),
  rechargeMember: (id: string, amount: number) =>
    post<Member & { gift_amount?: number }>(`/api/members/${id}/recharge`, { amount }),
  memberTiers: () => get<MemberTier[]>('/api/member-tiers'),
  createMemberTier: (body: { name: string; threshold: number; pointsMultiplier: number }) =>
    post<MemberTier>('/api/member-tiers', body),
  updateMemberTier: (id: string, body: Partial<{ name: string; threshold: number; pointsMultiplier: number; active: boolean }>) =>
    patch<MemberTier>(`/api/member-tiers/${id}`, body),
  deleteMemberTier: (id: string) => del<{ ok: boolean }>(`/api/member-tiers/${id}`),
  memberSettings: () =>
    get<{ points_per_yuan_off: number; points_max_pct: number | null; points_max_yuan: number | null; points_min_order_yuan: number | null; member_day: number | null; member_day_multiplier: number | null }>('/api/member-settings'),
  saveMemberSettings: (pointsPerYuanOff: number, caps?: { pointsMaxPct?: number | '' | null; pointsMaxYuan?: number | '' | null; pointsMinOrderYuan?: number | '' | null; memberDay?: number | '' | null; memberDayMultiplier?: number | '' | null }) =>
    put<{ points_per_yuan_off: number; points_max_pct: number | null; points_max_yuan: number | null; points_min_order_yuan: number | null; member_day: number | null; member_day_multiplier: number | null }>('/api/member-settings', { pointsPerYuanOff, ...(caps ?? {}) }),
  multiplierEvents: () => get<{ events: Record<string, unknown>[] }>('/api/member-multiplier-events'),
  createMultiplierEvent: (body: { name: string; multiplier: number; startDate: string; endDate: string }) =>
    post<Record<string, unknown>>('/api/member-multiplier-events', body),
  updateMultiplierEvent: (id: string, body: { active?: boolean; name?: string; multiplier?: number }) =>
    patch<Record<string, unknown>>(`/api/member-multiplier-events/${id}`, body),
  memberRechargeRules: () => get<MemberRechargeRule[]>('/api/member-recharge-rules'),
  createMemberRechargeRule: (body: { thresholdAmount: number; giftAmount: number }) =>
    post<MemberRechargeRule>('/api/member-recharge-rules', body),
  updateMemberRechargeRule: (id: string, body: Partial<{ thresholdAmount: number; giftAmount: number; active: boolean }>) =>
    patch<MemberRechargeRule>(`/api/member-recharge-rules/${id}`, body),
  deleteMemberRechargeRule: (id: string) => del<{ ok: boolean }>(`/api/member-recharge-rules/${id}`),
  memberBalanceFlows: (id: string) =>
    get<{ id: string; delta: number; principal: number; gift: number; balanceAfter: number; source: string; note: string; createdAt?: string }[]>(`/api/members/${id}/balance-flows`),
  memberByPhone: (phone: string) => get<Member>(`/api/members/by-phone/${encodeURIComponent(phone)}`),

  // ---- 订单 / 采购 / 库存 ----
  orders: (storeId = 'all') => get<Order[]>(`/api/orders?storeId=${encodeURIComponent(storeId)}`),
  checkout: (body: {
    storeId: string;
    items: { productId: string; qty: number; price: number; serial?: string }[];
    memberPhone?: string;
    discount?: number;
    pointsUsed?: number;
    payMethod: string;
    /** 当班收银员 id（订单写 staffName/staffCode 快照） */
    staffId?: string;
    /** 会员持券核销（营销） */
    memberCouponId?: string;
    /** 订金预订提货抵扣（营销） */
    bookingId?: string;
    /** 业务日期 YYYY-MM-DD：后端明确不采用客户端日期（券有效期一律用服务端本地日期防绕过），传了也被忽略 */
    today?: string;
  }) => post<{ orderNo: string; pointsEarned: number; total: number; cashDue?: number; giftCoupons?: { name: string; count?: number }[]; tierMultiplier?: number; pointsPerYuanOff?: number }>('/api/orders/checkout', body),
  voidOrder: (id: string) => post<void>(`/api/orders/${id}/void`),
  createOrderReturn: (
    orderId: string,
    body: { items: { orderItemId: string; qty: number; serials?: string[] }[]; reason?: string },
  ) =>
    post<{ ok: boolean; returnNo: string; refundTotal: number; cashRefund: number }>(
      `/api/orders/${orderId}/returns`,
      body,
    ),
  orderReturns: (orderId: string) => get<OrderReturn[]>(`/api/orders/${orderId}/returns`),
  purchases: (storeId = 'all') =>
    get<Purchase[]>(`/api/purchases?storeId=${encodeURIComponent(storeId)}`),
  createPurchase: (body: {
    storeId: string;
    supplier: string;
    remark?: string;
    items: { productId: string; qty: number; costPrice: number; serials: string[] }[];
  }) => post<Purchase>('/api/purchases', body),
  stock: (storeId = 'all') => get<StockRow[]>(`/api/stock?storeId=${encodeURIComponent(storeId)}`),
  transfer: (body: { fromStoreId: string; toStoreId: string; productId: string; qty: number; serial?: string; serials?: string[] }) =>
    post<{ ok: boolean; transfer_order: TransferOrder }>('/api/transfers', body),
  transferOrders: (scope: 'all' | 'pending_mine' | 'created_mine' = 'all') =>
    get<TransferOrder[]>(`/api/transfer-orders?scope=${encodeURIComponent(scope)}`),
  confirmTransferOrder: (id: string) => post<{ ok: boolean }>(`/api/transfer-orders/${id}/confirm`, {}),
  rejectTransferOrder: (id: string) => post<{ ok: boolean }>(`/api/transfer-orders/${id}/reject`, {}),
  cancelTransferOrder: (id: string) => post<{ ok: boolean }>(`/api/transfer-orders/${id}/cancel`, {}),
  storeAccounts: () => get<StoreAccount[]>('/api/accounts/store-accounts'),
  createStoreAccount: (body: { username: string; password: string; storeId: string; roleId?: string | null; extraStoreIds?: string[]; expiresAt?: string | null }) =>
    post<{ id: string; username: string }>('/api/accounts/store-accounts', body),
  updateStoreAccount: (id: string, body: { storeId?: string; roleId?: string | null; extraStoreIds?: string[]; expiresAt?: string | null }) =>
    patch<{ ok: boolean }>(`/api/accounts/store-accounts/${id}`, body),
  setStoreAccountActive: (id: string, active: boolean) =>
    post<{ ok: boolean }>(`/api/accounts/store-accounts/${id}/active`, { active }),
  resetStoreAccountPassword: (id: string, password: string) =>
    post<{ ok: boolean }>(`/api/accounts/store-accounts/${id}/reset-password`, { password }),
  roles: () => get<SysRole[]>('/api/roles'),
  createRole: (body: { name: string; permissions: RolePermissions }) => post<SysRole>('/api/roles', body),
  updateRole: (id: string, body: Partial<{ name: string; permissions: RolePermissions; active: boolean }>) =>
    patch<SysRole>(`/api/roles/${id}`, body),
  deleteRole: (id: string) => del<{ ok: boolean }>(`/api/roles/${id}`),
  regions: () => get<RegionEntity[]>('/api/regions'),
  createRegion: (body: { name: string; kind: 'region' | 'district'; parentId?: string | null }) =>
    post<RegionEntity>('/api/regions', body),
  updateRegion: (id: string, body: Partial<{ name: string; parentId: string | null }>) =>
    patch<RegionEntity>(`/api/regions/${id}`, body),
  deleteRegion: (id: string) => del<{ ok: boolean }>(`/api/regions/${id}`),
  stocktake: (body: { storeId: string; productId: string; qty: number }) =>
    post<void>('/api/stocktake', body),
  auditPurchase: (id: string, approve: boolean) =>
    post<{ ok: boolean; status: string }>(`/api/purchases/${id}/audit`, { approve }),
  updatePurchase: (id: string, body: { supplier?: string; remark?: string; items: { productId: string; qty: number; costPrice: number; serials?: string[] }[] }) =>
    patch<{ ok: boolean }>(`/api/purchases/${id}`, body),
  updatePurchaseNote: (id: string, body: { supplier?: string; remark?: string }) =>
    patch<{ ok: boolean }>(`/api/purchases/${id}/note`, body),
  deletePurchase: (id: string) => del<{ ok: boolean }>(`/api/purchases/${id}`),
  deleteStocktake: (id: string) => del<{ ok: boolean }>(`/api/stocktakes/${id}`),
  stocktakes: (storeId = 'all') => get<StocktakeOrder[]>(`/api/stocktakes?storeId=${encodeURIComponent(storeId)}`),
  createStocktake: (storeId: string) => post<{ id: string; stocktake_no: string }>('/api/stocktakes', { storeId }),
  stocktakeDetail: (id: string) => get<StocktakeDetail>(`/api/stocktakes/${id}`),
  saveStocktakeItems: (id: string, items: { itemId: string; countedQty?: number; countedSerials?: string[] }[]) =>
    post<{ ok: boolean }>(`/api/stocktakes/${id}/items`, { items }),
  submitStocktake: (id: string) => post<{ ok: boolean }>(`/api/stocktakes/${id}/submit`, {}),
  confirmStocktake: (id: string) => post<{ ok: boolean }>(`/api/stocktakes/${id}/confirm`, {}),
  rejectStocktake: (id: string) => post<{ ok: boolean }>(`/api/stocktakes/${id}/reject`, {}),
  serialTraces: (serials: string) =>
    get<{ results: Record<string, unknown>[] }>(`/api/inventory/serial-traces?serials=${encodeURIComponent(serials)}`),
  transferInTransit: () =>
    get<{ rows: Record<string, unknown>[]; total_orders: number }>('/api/inventory/transfer-in-transit'),
  staleStock: (days?: number) =>
    get<{ days: number; rows: Record<string, unknown>[] }>(`/api/inventory/stale-stock${days ? `?days=${days}` : ''}`),
  returnOrders: () => get<ReturnOrder[]>('/api/return-orders'),
  createReturnOrder: (body: { fromStoreId: string; productId: string; qty?: number; serials?: string[]; note?: string }) =>
    post<{ ok: boolean; return_order: ReturnOrder }>('/api/return-orders', body),
  confirmReturnOrder: (id: string) => post<{ ok: boolean }>(`/api/return-orders/${id}/confirm`, {}),
  rejectReturnOrder: (id: string) => post<{ ok: boolean }>(`/api/return-orders/${id}/reject`, {}),
  cancelReturnOrder: (id: string) => post<{ ok: boolean }>(`/api/return-orders/${id}/cancel`, {}),
  purchaseReturns: () => get<PurchaseReturnOrder[]>('/api/purchase-returns'),
  createPurchaseReturn: (body: { supplier: string; storeId: string; accountId?: string | null; note?: string; items: { productId: string; qty?: number; serials?: string[]; returnPrice?: number }[] }) =>
    post<{ ok: boolean; purchase_return: PurchaseReturnOrder }>('/api/purchase-returns', body),
  confirmPurchaseReturn: (id: string) => post<{ ok: boolean }>(`/api/purchase-returns/${id}/confirm`, {}),
  cancelPurchaseReturn: (id: string) => post<{ ok: boolean }>(`/api/purchase-returns/${id}/cancel`, {}),
  inventoryAlerts: (storeId = 'all') =>
    get<{
      stale: Record<string, unknown>[];
      safety: Record<string, unknown>[];
      thresholds: { global_days: number; store_overrides: { store_id: string; store_name: string; days: number }[]; product_overrides: { product_id: string; product_name: string; days: number }[] };
      totals: { stale_units: number; safety_items: number; total_alerts: number };
    }>(`/api/inventory/alerts?storeId=${encodeURIComponent(storeId)}`),
  saveStaleThreshold: (body: { kind: 'global' | 'store' | 'product'; targetId?: string; days?: number | null }) =>
    post<{ ok: boolean; days?: number; cleared?: boolean }>('/api/inventory/stale-threshold', body),
  staleSetting: () => get<{ stale_days: number }>('/api/inventory/stale-setting'),
  saveStaleSetting: (staleDays: number) => put<{ stale_days: number }>('/api/inventory/stale-setting', { staleDays }),
  movements: (storeId = 'all', productId = '') =>
    get<Movement[]>(
      `/api/movements?storeId=${encodeURIComponent(storeId)}${productId ? `&productId=${encodeURIComponent(productId)}` : ''}`,
    ),
  serialTrace: (serial: string) =>
    get<SerialTraceResult>(`/api/inventory/serial-trace?serial=${encodeURIComponent(serial)}`),
  serialsByStatus: (status: string, storeId = '', unitType = '') =>
    get<{ serials: Record<string, unknown>[] }>(
      `/api/inventory/serials-by-status?status=${encodeURIComponent(status)}${storeId ? `&storeId=${encodeURIComponent(storeId)}` : ''}${unitType ? `&unitType=${encodeURIComponent(unitType)}` : ''}`,
    ),
  allocateSerials: (storeId: string, productId: string, qty: number, exclude: string[] = []) =>
    get<{ serials: string[]; short: boolean }>(
      `/api/inventory/allocate-serials?storeId=${encodeURIComponent(storeId)}&productId=${encodeURIComponent(productId)}&qty=${qty}${exclude.length ? `&exclude=${encodeURIComponent(exclude.join(','))}` : ''}`,
    ),
  unitTypeSettings: () =>
    get<{ options: { key: string; label: string }[]; display_no_sale: boolean; display_no_transfer: boolean }>('/api/inventory/unit-type-settings'),
  saveUnitTypeSettings: (body: { options?: { key: string; label: string }[]; displayNoSale?: boolean; displayNoTransfer?: boolean }) =>
    post<{ ok: boolean }>('/api/inventory/unit-type-settings', body),
  createTypeConversion: (body: { storeId: string; toType: string; serials: string[]; note?: string }) =>
    post<{ ok: boolean; id: string; conv_no: string }>('/api/inventory/create-type-conversion', body),
  typeConversions: (status = '') =>
    get<{ conversions: Record<string, unknown>[] }>(`/api/inventory/list-type-conversions${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  auditTypeConversion: (id: string, approve: boolean) =>
    post<{ ok: boolean; status: string }>('/api/inventory/audit-type-conversion', { id, approve }),
  changeSerial: (body: { oldSerial: string; newSerial: string; reason: string }) =>
    post<{ ok: boolean; old_serial: string; new_serial: string }>('/api/inventory/change-serial', body),
  // 退货机转库存（第二十七批，售后模块接口，库存/售后两页共用）
  returnedSerials: (storeId?: string) =>
    get<{ serials: ReturnedSerial[] }>(`/api/aftersales/list-returned-serials${storeId && storeId !== 'all' ? `?storeId=${encodeURIComponent(storeId)}` : ''}`),
  releaseReturnedSerials: (serials: string[]) =>
    post<{ ok: boolean; released: number }>('/api/aftersales/release-returned-serials', { serials }),
  storeRequests: (status = '', storeId = '') =>
    get<{ requests: Record<string, unknown>[] }>(
      `/api/purchase/list-pur-store-requests?limit=100${status ? `&status=${encodeURIComponent(status)}` : ''}${storeId ? `&storeId=${encodeURIComponent(storeId)}` : ''}`,
    ),
  createStoreRequest: (body: { storeId: string; productId: string; qty: number; reason?: string; note?: string }) =>
    post<Record<string, unknown>>('/api/purchase/create-pur-store-request', body),
  updateStoreRequest: (body: { id: string; qty?: number; reason?: string; note?: string }) =>
    post<{ ok: boolean }>('/api/purchase/update-pur-store-request', body),
  cancelStoreRequest: (id: string) => post<{ ok: boolean }>('/api/purchase/cancel-pur-store-request', { id }),
  auditStoreRequests: (body: { ids: string[]; decision: 'approve' | 'reject'; auditNote?: string; quantities?: { id: string; qty: number }[] }) =>
    post<{ ok: boolean; approved: number; rejected: number }>('/api/purchase/audit-pur-store-requests', body),
  checkSerials: (serials: string[]) =>
    post<{ existing: { serial: string; status: string }[] }>('/api/inventory/check-serials', { serials }),

  // ---- 导入 ----
  importCsv: (type: 'products' | 'members' | 'stock', body: { storeId?: string; csv: string }) =>
    post<ImportResult>(`/api/import/${type}`, body),
  importTemplate: async (type: 'products' | 'members' | 'stock'): Promise<string> => {
    const res = await fetch(`/api/import/templates/${type}`, { credentials: 'include' });
    if (!res.ok) {
      const text = await res.text();
      let msg = `下载模板失败（${res.status}）`;
      try {
        const j = JSON.parse(text);
        if (j && typeof j.error === 'string') msg = j.error;
      } catch {
        if (text) msg = text;
      }
      throw new ApiError(msg, res.status);
    }
    return res.text();
  },
};

export const PAY_METHODS = ['现金', '微信', '支付宝', '银行卡', '会员余额', '其他'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

export const MEMBER_TIERS = ['普通会员', '银卡会员', '金卡会员', '钻石会员'] as const;
export const PRODUCT_CATEGORIES = ['手机', '平板', '配件', '穿戴设备', '服务', '其他'] as const;

/** 积分规则：消费 1 元积 1 分；100 积分抵 1 元。 */
export const POINTS_PER_YUAN = 1;
export const POINTS_PER_YUAN_OFF = 100;

/** 金额格式化：¥1,234.56 */
export function fmtMoney(n: number | undefined | null): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtInt(n: number | undefined | null): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return v.toLocaleString('zh-CN');
}

export default api;
