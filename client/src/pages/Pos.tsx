import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import api, {
  apiRaw,
  asArray,
  fmtMoney,
  MEMBER_TIERS,
  PAY_METHODS,
  type Member,
  type Product,
  type Staff,
  type StockRow,
  type Store,
  type AuthUser,
} from '../api';
import { Empty, Modal } from '../components/ui';

type R = Record<string, unknown>;
function rs(r: R, ...keys: string[]): string {
  for (const k of keys) {
    const v = r[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number') return String(v);
  }
  return '';
}
function rn(r: R, ...keys: string[]): number {
  for (const k of keys) {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return 0;
}
function todayLocal(): string {
  return new Date().toLocaleDateString('en-CA');
}

interface CartLine {
  key: string;
  productId: string;
  name: string;
  spec?: string;
  category?: string;
  brand?: string;
  price: number;
  qty: number;
  serial?: string;
  serialManaged: boolean;
  serialOverrideReason?: string; // 管理员改配原因（第二十批）
}

function isSerialManaged(p: Product): boolean {
  return p.serialManaged === true || p.hasSerial === true;
}
function unitPrice(p: Product): number {
  return typeof p.retailPrice === 'number' ? p.retailPrice : typeof p.price === 'number' ? p.price : 0;
}
function isActive(p: Product): boolean {
  if (typeof p.active === 'boolean') return p.active;
  if (typeof p.status === 'string') return p.status !== 'disabled' && p.status !== '停用';
  return true;
}

export default function PosPage(props: {
  stores: Store[];
  storeId: string;
  onStoreChange: (id: string) => void;
  toast: (m: string) => void;
}) {
  const { stores, storeId, onStoreChange, toast } = props;
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [stockRows, setStockRows] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [cart, setCart] = useState<CartLine[]>([]);
  // 强制配串（第二十批）：打开的是「系统分配结果」弹窗，而非自由选串
  const [serialPicker, setSerialPicker] = useState<{ product: Product; allocated: string } | null>(null);
  const [allocating, setAllocating] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [reassignSerial, setReassignSerial] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [auth, setAuth] = useState<AuthUser | null>(null);
  useEffect(() => {
    api.authState().then((st) => setAuth(st.user ?? null)).catch(() => undefined);
  }, []);
  const isAdmin = auth?.role !== 'store_admin';

  const [memberPhone, setMemberPhone] = useState('');
  const [member, setMember] = useState<Member | null>(null);
  const [memberMsg, setMemberMsg] = useState('');
  const [showRegister, setShowRegister] = useState(false);
  const [regName, setRegName] = useState('');
  const [regTier, setRegTier] = useState<string>(MEMBER_TIERS[0]);

  const [discount, setDiscount] = useState('');
  const [pointsUsed, setPointsUsed] = useState('');
  const [payMethod, setPayMethod] = useState<string>('微信');

  // 当班店员（checkout 带 staffId，订单写 staffName/staffCode 快照）
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [staffId, setStaffId] = useState('');
  // 会员持券核销 / 订金预订提货（营销 checkout 集成点）
  const [memberCoupons, setMemberCoupons] = useState<R[]>([]);
  const [memberCouponId, setMemberCouponId] = useState('');
  const [bookings, setBookings] = useState<R[]>([]);
  const [bookingId, setBookingId] = useState('');

  const [checkingOut, setCheckingOut] = useState(false);
  const [pointsRate, setPointsRate] = useState(100);
  const [pointsCaps, setPointsCaps] = useState<{ pct: number | null; yuan: number | null; minOrder: number | null }>({ pct: null, yuan: null, minOrder: null });
  const [tierMults, setTierMults] = useState<Record<string, number>>({});
  const [success, setSuccess] = useState<{
    orderNo: string;
    pointsEarned: number;
    total: number;
    cashDue?: number;
    giftCoupons?: string[];
    tierMultiplier?: number;
    multiplierSource?: string;
  } | null>(null);

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeStoreId = storeId === 'all' ? '' : storeId;
  const activeStore = stores.find((s) => s.id === activeStoreId);

  const loadProducts = useCallback(async (q: string) => {
    setLoading(true);
    setError('');
    try {
      const list = asArray<Product>(await api.products(q));
      setProducts(list.filter(isActive));
    } catch (e) {
      setError(e instanceof Error ? e.message : '商品加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadStock = useCallback(async (sid: string) => {
    if (!sid) {
      setStockRows([]);
      return;
    }
    try {
      setStockRows(asArray<StockRow>(await api.stock(sid)));
    } catch {
      setStockRows([]);
    }
  }, []);

  useEffect(() => {
    void loadProducts('');
  }, [loadProducts]);
  useEffect(() => {
    void loadStock(activeStoreId);
  }, [activeStoreId, loadStock]);
  useEffect(() => {
    api
      .staff()
      .then((s) => setStaffList(asArray<Staff>(s)))
      .catch(() => setStaffList([]));
    // 积分抵扣比例 + 等级倍率（第六批配置）
    api.memberSettings().then((s) => {
      setPointsRate(s.points_per_yuan_off || 100);
      setPointsCaps({ pct: s.points_max_pct ?? null, yuan: s.points_max_yuan ?? null, minOrder: s.points_min_order_yuan ?? null });
    }).catch(() => undefined);
    api
      .memberTiers()
      .then((rows) => {
        const m: Record<string, number> = {};
        for (const t of rows) if (t.active) m[t.name] = t.pointsMultiplier;
        setTierMults(m);
      })
      .catch(() => undefined);
  }, []);
  // 挂上会员后，拉取该会员可用的券与待提货订金预订
  useEffect(() => {
    if (!member) {
      setMemberCoupons([]);
      setMemberCouponId('');
      setBookings([]);
      setBookingId('');
      return;
    }
    const today = todayLocal();
    void apiRaw
      .get<R>(`/api/marketing/list-member-coupons?memberId=${encodeURIComponent(member.id)}&status=unused&today=${today}&limit=100`)
      .then((r) => setMemberCoupons(asArray<R>((r as R)?.coupons)))
      .catch(() => setMemberCoupons([]));
    void apiRaw
      .get<R>(`/api/marketing/list-bookings?memberId=${encodeURIComponent(member.id)}&status=booked&limit=100`)
      .then((r) => setBookings(asArray<R>((r as R)?.bookings)))
      .catch(() => setBookings([]));
  }, [member]);

  const storeStaff = staffList.filter((s) => !activeStoreId || !s.storeId || s.storeId === activeStoreId);

  const onSearchChange = (v: string) => {
    setSearch(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => void loadProducts(v.trim()), 300);
  };

  const stockByProduct = useMemo(() => {
    const map = new Map<string, StockRow>();
    for (const r of stockRows) map.set(r.productId, r);
    return map;
  }, [stockRows]);

  const availableSerials = useCallback(
    (productId: string): string[] => {
      const row = stockByProduct.get(productId);
      const all = row?.serials || [];
      const used = new Set(cart.filter((c) => c.productId === productId && c.serial).map((c) => c.serial!));
      return all.filter((s) => !used.has(s));
    },
    [stockByProduct, cart],
  );

  const addProduct = (p: Product) => {
    if (!activeStoreId) {
      toast('请先选择一家门店');
      return;
    }
    if (isSerialManaged(p)) {
      // 系统按库龄最长自动配串（第二十批）：购物车已占用的串码依次往后排；配串请求中防重复点击
      if (allocating) return;
      const exclude = cart.filter((c) => c.productId === p.id && c.serial).map((c) => c.serial!);
      setAllocating(true);
      api
        .allocateSerials(activeStoreId, p.id, 1, exclude)
        .then((r) => {
          if (!r.serials.length) {
            toast('该商品在本店暂无可分配串码（在库不足，或都在待确认单据中锁定）');
            return;
          }
          setShowReassign(false);
          setReassignSerial('');
          setReassignReason('');
          setSerialPicker({ product: p, allocated: r.serials[0] });
        })
        .catch((e) => toast(e instanceof Error ? e.message : '配串失败'))
        .finally(() => setAllocating(false));
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.productId === p.id && !c.serial);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          key: `${p.id}-${Date.now()}`,
          productId: p.id,
          name: p.name,
          spec: p.spec,
          category: p.category,
          brand: p.brand,
          price: unitPrice(p),
          qty: 1,
          serialManaged: false,
        },
      ];
    });
  };

  const pickSerial = (p: Product, serial: string, overrideReason?: string) => {
    setCart((prev) => [
      ...prev,
      {
        key: `${p.id}-${serial}`,
        productId: p.id,
        name: p.name,
        spec: p.spec,
        category: p.category,
        brand: p.brand,
        price: unitPrice(p),
        qty: 1,
        serial,
        serialManaged: true,
        ...(overrideReason ? { serialOverrideReason: overrideReason } : {}),
      },
    ]);
    setSerialPicker(null);
  };

  const updateQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0),
    );
  };
  const updatePrice = (key: string, price: number) => {
    setCart((prev) => prev.map((c) => (c.key === key ? { ...c, price } : c)));
  };
  const removeLine = (key: string) => setCart((prev) => prev.filter((c) => c.key !== key));

  const subtotal = cart.reduce((s, c) => s + c.price * c.qty, 0);
  const discountNum = Math.max(0, Number(discount) || 0);
  const pointsNum = Math.max(0, Math.floor(Number(pointsUsed) || 0));
  const pointsOff = Math.round((pointsNum / pointsRate) * 100) / 100;
  // 先券后积分预演（第二十三批）：抵扣基数 = 小计 − 优惠 − 券抵扣（券抵扣在服务端核算，
  // 前端预演按未扣券口径估算并标注，服务端为最终校验）；上限取比例/封顶两者更小者。
  const pointsBasePreview = Math.max(0, subtotal - discountNum);
  let pointsCapOff = Number.POSITIVE_INFINITY;
  if (pointsCaps.pct != null) pointsCapOff = Math.min(pointsCapOff, Math.round(((pointsBasePreview * pointsCaps.pct) / 100) * 100) / 100);
  if (pointsCaps.yuan != null) pointsCapOff = Math.min(pointsCapOff, pointsCaps.yuan);
  const pointsCapped = Number.isFinite(pointsCapOff) && pointsOff > pointsCapOff;
  // 最小订单金额门槛（第二十七批）：抵扣基数未达门槛时本单不能用积分，预演按 0 抵扣并红字提示
  const pointsBelowMin = pointsCaps.minOrder != null && pointsBasePreview < pointsCaps.minOrder;
  const effPointsOff = pointsBelowMin ? 0 : pointsCapped ? pointsCapOff : pointsOff;
  const maxPointsUsable = Number.isFinite(pointsCapOff) ? Math.floor(pointsCapOff * pointsRate) : null;
  const memberMult = member ? tierMults[member.tier || '普通会员'] ?? 1 : 1;
  const total = Math.max(0, subtotal - discountNum - effPointsOff);

  const lookupMember = async () => {
    const phone = memberPhone.trim();
    if (!phone) {
      setMemberMsg('请先填写会员手机号');
      return;
    }
    setMemberMsg('查询中…');
    try {
      const m = await api.memberByPhone(phone);
      setMember(m);
      setMemberMsg('');
      setShowRegister(false);
    } catch (e) {
      setMember(null);
      setMemberMsg(e instanceof Error ? e.message : '未找到该会员');
      setShowRegister(true);
    }
  };

  const registerMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!regName.trim()) {
      setMemberMsg('请填写会员姓名');
      return;
    }
    try {
      const m = await api.createMember({ name: regName.trim(), phone: memberPhone.trim(), tier: regTier });
      setMember(m);
      setShowRegister(false);
      setMemberMsg('');
      toast('会员登记成功');
    } catch (err) {
      setMemberMsg(err instanceof Error ? err.message : '登记失败');
    }
  };

  const checkout = async () => {
    if (!activeStoreId) {
      toast('请先选择一家门店');
      return;
    }
    if (cart.length === 0) {
      toast('购物车是空的，请先加入商品');
      return;
    }
    if (pointsNum > 0 && !member) {
      toast('使用积分抵现需先挂会员');
      return;
    }
    if (member && pointsNum > (member.points || 0)) {
      toast(`该会员仅有 ${member.points || 0} 积分`);
      return;
    }
    setCheckingOut(true);
    try {
      const res = await api.checkout({
        storeId: activeStoreId,
        items: cart.map((c) => ({
          productId: c.productId,
          qty: c.qty,
          price: c.price,
          ...(c.serial ? { serial: c.serial } : {}),
          ...(c.serialOverrideReason ? { serialOverrideReason: c.serialOverrideReason } : {}),
        })),
        ...(member ? { memberPhone: member.phone } : {}),
        ...(discountNum > 0 ? { discount: discountNum } : {}),
        ...(pointsNum > 0 ? { pointsUsed: pointsNum } : {}),
        payMethod,
        ...(staffId ? { staffId } : {}),
        ...(memberCouponId ? { memberCouponId, today: todayLocal() } : {}),
        ...(bookingId ? { bookingId, today: todayLocal() } : {}),
      });
      setSuccess({
        orderNo: res.orderNo,
        pointsEarned: res.pointsEarned ?? 0,
        total: res.total ?? total,
        ...(typeof res.tierMultiplier === 'number' ? { tierMultiplier: res.tierMultiplier } : {}),
        ...(typeof (res as R).multiplierSource === 'string' && (res as R).multiplierSource ? { multiplierSource: String((res as R).multiplierSource) } : {}),
        ...(typeof res.cashDue === 'number' ? { cashDue: res.cashDue } : {}),
        ...(Array.isArray(res.giftCoupons) && res.giftCoupons.length > 0
          ? { giftCoupons: res.giftCoupons.map((g) => (typeof g === 'string' ? g : g.name || '')) }
          : {}),
      });
      setCart([]);
      setDiscount('');
      setPointsUsed('');
      setPayMethod('微信');
      setMemberCouponId('');
      setBookingId('');
      void loadStock(activeStoreId);
    } catch (e) {
      toast(e instanceof Error ? e.message : '结算失败');
    } finally {
      setCheckingOut(false);
    }
  };

  const continueBilling = () => {
    setSuccess(null);
    setMember(null);
    setMemberPhone('');
    setMemberMsg('');
    setMemberCoupons([]);
    setMemberCouponId('');
    setBookings([]);
    setBookingId('');
  };

  return (
    <div>
      <h1 className="page-title">收银</h1>
      <p className="page-sub">
        {activeStore ? `当前门店：${activeStore.name}` : '请先选择一家门店进行收银'}
      </p>

      {!activeStore && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="field">
            <label htmlFor="pos-store">选择收银门店</label>
            <select
              id="pos-store"
              className="select"
              value=""
              onChange={(e) => onStoreChange(e.target.value)}
            >
              <option value="" disabled>
                请选择门店
              </option>
              {stores.filter((s) => !s.isWarehouse).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          {stores.length === 0 && <Empty text="暂无门店，请先在「管理」中新增门店。" />}
        </div>
      )}

      {error && <div className="error-box">{error}</div>}

      <div className="pos-layout">
        <div>
          <div className="toolbar">
            <input
              className="input"
              style={{ maxWidth: 360 }}
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索商品：名称 / 规格 / 品牌 / 条码"
            />
          </div>
          {loading ? (
            <div className="empty">正在加载商品…</div>
          ) : products.length === 0 ? (
            <Empty text="暂无商品，请先在「商品」中新增，或换个关键词试试。" />
          ) : (
            <div className="product-grid">
              {products.map((p) => {
                const row = stockByProduct.get(p.id);
                const serial = isSerialManaged(p);
                const inStock = serial ? (row?.serials?.length ?? 0) : (row?.qty ?? null);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="product-card"
                    onClick={() => addProduct(p)}
                    disabled={!activeStoreId}
                  >
                    <span className="name">{p.name}</span>
                    <span className="spec">
                      {[p.spec, p.brand].filter(Boolean).join(' · ') || '—'}
                    </span>
                    <span className="spec">{serial ? '串号管理' : p.category || ''}</span>
                    <span className="price">{fmtMoney(unitPrice(p))}</span>
                    <span className="spec">
                      {inStock === null ? '库存未知' : serial ? `在库 ${inStock} 台` : `在库 ${inStock} 件`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="cart">
          <h3 style={{ marginBottom: 10 }}>购物车</h3>
          {cart.length === 0 ? (
            <Empty text="购物车是空的，点击左侧商品加入。" />
          ) : (
            cart.map((c) => (
              <div className="cart-item" key={c.key}>
                <div className="row1">
                  <span className="bold">
                    {c.name}
                    {c.serial && <span className="muted small"> · IMEI {c.serial}</span>}
                    {c.serialOverrideReason && <span className="red small"> · 已改配（{c.serialOverrideReason}）</span>}
                  </span>
                  <span className="bold">{fmtMoney(c.price * c.qty)}</span>
                </div>
                {c.spec && <div className="muted small">{c.spec}</div>}
                <div className="row2">
                  {c.serialManaged ? (
                    <span className="muted small">串号商品 × 1</span>
                  ) : (
                    <span className="qty-ctl">
                      <button type="button" onClick={() => updateQty(c.key, -1)} aria-label="减少数量">
                        −
                      </button>
                      <span>{c.qty}</span>
                      <button type="button" onClick={() => updateQty(c.key, 1)} aria-label="增加数量">
                        +
                      </button>
                    </span>
                  )}
                  <input
                    className="price-input"
                    type="number"
                    min={0}
                    step="0.01"
                    value={c.price}
                    onChange={(e) => updatePrice(c.key, Number(e.target.value) || 0)}
                    aria-label="单价"
                  />
                  <span className="muted small">元</span>
                  <button className="btn btn-sm btn-ghost red" type="button" onClick={() => removeLine(c.key)}>
                    移除
                  </button>
                </div>
              </div>
            ))
          )}

          <div style={{ marginTop: 14 }}>
            <div className="field">
              <label htmlFor="pos-member-phone">会员手机号</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="pos-member-phone"
                  className="input"
                  value={memberPhone}
                  onChange={(e) => {
                    setMemberPhone(e.target.value);
                    setMember(null);
                    setMemberMsg('');
                    setShowRegister(false);
                  }}
                  placeholder="输入会员手机号"
                  inputMode="tel"
                />
                <button className="btn" type="button" onClick={() => void lookupMember()}>
                  查会员
                </button>
              </div>
              {memberMsg && <span className="small red">{memberMsg}</span>}
              {member && (
                <span className="small">
                  已挂会员：{member.name}（{member.tier || '普通会员'}）· 积分 {member.points || 0} · 余额{' '}
                  {fmtMoney(member.balance)} · 赚分倍率 ×{memberMult} · {pointsRate} 积分抵 1 元
                </span>
              )}
            </div>

            {showRegister && (
              <form onSubmit={registerMember} className="card" style={{ padding: 12, marginBottom: 12 }}>
                <div className="bold" style={{ marginBottom: 8 }}>未找到该会员，当场登记</div>
                <div className="field">
                  <label htmlFor="pos-reg-name">姓名</label>
                  <input id="pos-reg-name" className="input" value={regName} onChange={(e) => setRegName(e.target.value)} placeholder="会员姓名" />
                </div>
                <div className="field">
                  <label htmlFor="pos-reg-tier">等级</label>
                  <select id="pos-reg-tier" className="select" value={regTier} onChange={(e) => setRegTier(e.target.value)}>
                    {MEMBER_TIERS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <button className="btn btn-red btn-sm" type="submit">登记并挂单</button>
              </form>
            )}

            <div className="form-grid">
              <div className="field">
                <label htmlFor="pos-discount">整单优惠（元）</label>
                <input
                  id="pos-discount"
                  className="input"
                  type="number"
                  min={0}
                  step="0.01"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="field">
                <label htmlFor="pos-points">积分抵现（{pointsRate} 积分 = ¥1）</label>
                <input
                  id="pos-points"
                  className="input"
                  type="number"
                  min={0}
                  step={pointsRate}
                  value={pointsUsed}
                  onChange={(e) => setPointsUsed(e.target.value)}
                  placeholder="0"
                  disabled={!member}
                />
              </div>
            </div>
            {pointsNum > 0 && !pointsCapped && !pointsBelowMin && <p className="small muted">本次抵现 {fmtMoney(pointsOff)}（使用 {pointsNum} 积分）{maxPointsUsable != null ? ` · 本单上限 ${fmtMoney(pointsCapOff)}` : ''}</p>}
            {pointsNum > 0 && pointsBelowMin && (
              <p className="small red">订单满 {fmtMoney(pointsCaps.minOrder!)} 元才能使用积分抵扣（当前抵扣基数 {fmtMoney(pointsBasePreview)}）{memberCouponId ? '（用券后基数还会再减券抵扣，最终以服务端核算为准）' : ''}</p>
            )}
            {pointsNum > 0 && pointsCapped && (
              <p className="small red">积分抵扣已达上限：本单最多可抵 {fmtMoney(pointsCapOff)}（抵扣基数 {fmtMoney(pointsBasePreview)}{pointsCaps.pct != null ? ` × ${pointsCaps.pct}%` : ''}{pointsCaps.yuan != null ? ` · 单笔封顶 ${fmtMoney(pointsCaps.yuan)}` : ''}），请把使用积分改为 {maxPointsUsable} 分以内{memberCouponId ? '（用券后基数还会再减券抵扣，最终以服务端核算为准）' : ''}</p>
            )}

            <div className="field">
              <label htmlFor="pos-staff">当班店员</label>
              <select
                id="pos-staff"
                className="select"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
              >
                <option value="">不指定</option>
                {storeStaff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.employeeNo ? `（${s.employeeNo}）` : ''}
                  </option>
                ))}
              </select>
              <span className="small muted">结算后订单会记录该店员（姓名 / 工号快照）。</span>
            </div>

            {member && memberCoupons.length > 0 && (
              <div className="field">
                <label htmlFor="pos-coupon">使用会员优惠券</label>
                <select
                  id="pos-coupon"
                  className="select"
                  value={memberCouponId}
                  onChange={(e) => setMemberCouponId(e.target.value)}
                >
                  <option value="">不使用</option>
                  {memberCoupons.map((c) => {
                    // 按当前购物车评估使用产品限制/门槛（与服务端 couponBase 同口径），不可用的标注原因并禁选
                    const scope = rs(c, 'scope');
                    const idArr = Array.isArray(c.productIds)
                      ? (c.productIds as unknown[]).map((x) => String(x))
                      : rs(c, 'productId', 'product_id')
                        ? [rs(c, 'productId', 'product_id')]
                        : [];
                    let base = 0;
                    for (const line of cart) {
                      const amt = line.price * line.qty;
                      if (scope === 'product') { if (idArr.includes(line.productId)) base += amt; }
                      else if (scope === 'category') { if ((line.category || '') === rs(c, 'category')) base += amt; }
                      else if (scope === 'brand') { if ((line.brand || '') === rs(c, 'brand')) base += amt; }
                      else base += amt;
                    }
                    const threshold = rn(c, 'thresholdYuan', 'threshold_cents', 'thresholdAmount');
                    let reason = '';
                    if (base <= 0) {
                      reason = scope === 'product' ? '仅限指定商品' : scope === 'category' ? '仅限指定品类' : scope === 'brand' ? '仅限指定品牌' : '购物车无适用商品';
                    } else if (threshold > 0 && base < threshold) {
                      reason = `适用金额未达门槛 ${fmtMoney(threshold)}`;
                    }
                    return (
                      <option key={rs(c, 'id')} value={rs(c, 'id')} disabled={!!reason}>
                        {rs(c, 'couponName', 'coupon_name', 'name')}
                        {rn(c, 'valueYuan', 'value_cents', 'faceYuan', 'face_cents') > 0
                          ? ` · 面额 ${fmtMoney(rn(c, 'valueYuan', 'value_cents', 'faceYuan', 'face_cents'))}`
                          : ''}
                        {reason ? `（${reason}，不可用）` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
            {member && bookings.length > 0 && (
              <div className="field">
                <label htmlFor="pos-booking">订金预订提货抵扣</label>
                <select
                  id="pos-booking"
                  className="select"
                  value={bookingId}
                  onChange={(e) => setBookingId(e.target.value)}
                >
                  <option value="">不抵扣</option>
                  {bookings.map((b) => (
                    <option key={rs(b, 'id')} value={rs(b, 'id')}>
                      {rs(b, 'bookingNo', 'booking_no')} · {rs(b, 'productName', 'product_name')}
                      {rn(b, 'depositYuan', 'deposit_cents', 'depositAmount') > 0
                        ? ` · 订金 ${fmtMoney(rn(b, 'depositYuan', 'deposit_cents', 'depositAmount'))}`
                        : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="field">
              <label>支付方式</label>
              <div className="pay-methods">
                {PAY_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={payMethod === m ? 'active' : ''}
                    onClick={() => setPayMethod(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', margin: '6px 0 12px' }}>
              <span className="muted">小计 {fmtMoney(subtotal)}</span>
              <span className="bold" style={{ fontSize: 16 }}>
                应收 {fmtMoney(total)}
              </span>
            </div>
            <button
              className="checkout-btn"
              type="button"
              onClick={() => void checkout()}
              disabled={checkingOut || cart.length === 0 || !activeStoreId}
            >
              {checkingOut ? '结算中…' : `收款 ${fmtMoney(total)}`}
            </button>
          </div>
        </div>
      </div>

      {serialPicker && (
        <Modal title={`系统配串 — ${serialPicker.product.name}`} onClose={() => setSerialPicker(null)}>
          <div>
            <p className="muted" style={{ lineHeight: 1.7 }}>
              系统已按<strong>库龄最长优先</strong>自动分配串码，请按此串码取机销售（不可自由改选）：
            </p>
            <div className="success-box" style={{ margin: '10px 0' }}>
              <div className="big" style={{ wordBreak: 'break-all' }}>IMEI {serialPicker.allocated}</div>
            </div>
            <button
              className="btn btn-red btn-block"
              type="button"
              onClick={() => pickSerial(serialPicker.product, serialPicker.allocated)}
            >
              确认取机，加入购物车
            </button>
            {isAdmin && !showReassign && (
              <button className="btn btn-block" type="button" style={{ marginTop: 8 }} onClick={() => setShowReassign(true)}>
                改配其他串码（管理员）
              </button>
            )}
            {isAdmin && showReassign && (
              <div style={{ marginTop: 12 }}>
                <label className="small muted">改配串码（本店在库）</label>
                <select className="input" value={reassignSerial} onChange={(e) => setReassignSerial(e.target.value)}>
                  <option value="">请选择要改配的串码…</option>
                  {availableSerials(serialPicker.product.id)
                    .filter((x) => x !== serialPicker.allocated)
                    .map((x) => (
                      <option key={x} value={x}>{x}</option>
                    ))}
                </select>
                <label className="small muted" style={{ marginTop: 8, display: 'block' }}>改配原因（必填，写入操作日志）</label>
                <input
                  className="input"
                  placeholder="如：分配的机器外包装破损，先卖另一台"
                  value={reassignReason}
                  onChange={(e) => setReassignReason(e.target.value)}
                />
                <button
                  className="btn btn-block"
                  type="button"
                  style={{ marginTop: 8 }}
                  disabled={!reassignSerial || !reassignReason.trim()}
                  onClick={() => pickSerial(serialPicker.product, reassignSerial, reassignReason.trim())}
                >
                  确认改配并加入购物车
                </button>
              </div>
            )}
            {!isAdmin && <p className="muted small" style={{ marginTop: 8 }}>如分配的机器有问题，请联系商户管理员改配。</p>}
          </div>
        </Modal>
      )}

      {success && (
        <Modal title="收款成功" onClose={continueBilling} dismissable>
          <div className="success-box">
            <div className="big">✓ 结算完成</div>
            <div className="order-no">单号：{success.orderNo}</div>
            <p className="muted" style={{ lineHeight: 1.7 }}>
              本次积分 +{success.pointsEarned}
              {success.tierMultiplier && success.tierMultiplier !== 1
                ? `（${success.multiplierSource || '等级倍率'} ×${success.tierMultiplier}）`
                : '（消费 1 元积 1 分）'}
              <br />
              实收 {fmtMoney(success.total)}
              {typeof success.cashDue === 'number' && success.cashDue !== success.total && (
                <>
                  <br />
                  其中现金应收 {fmtMoney(success.cashDue)}
                  （已抵扣订金 {fmtMoney(success.total - success.cashDue)}）
                </>
              )}
              {success.giftCoupons && success.giftCoupons.length > 0 && (
                <>
                  <br />
                  <span className="red bold">本次赠券：{success.giftCoupons.join('、')}</span>
                </>
              )}
            </p>
            <button className="btn btn-red btn-block" type="button" onClick={continueBilling}>
              继续开单
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
