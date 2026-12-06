import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

const COUPON_KIND: Record<string, string> = { full: '满减券', cash: '代金券', discount: '折扣券' };

/** 会员持券状态（服务端 effectiveStatus 枚举） */
const MEMBER_COUPON_STATUS: Record<string, string> = { used: '已使用', disabled: '已停用', pending: '未生效', expired: '已过期', unused: '未使用' };

/** 活动阶段（抢购/抽奖 stage 枚举） */
const ACT_STAGE: Record<string, string> = { active: '进行中', disabled: '已停用', sold_out: '已售罄', not_started: '未开始', ended: '已结束' };

/** 营销日历状态 */
const CAL_STATUS: Record<string, string> = { active: '进行中', upcoming: '未开始', ended: '已结束' };

export default function MarketingPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('coupons');
  return (
    <div>
      <h1 className="page-title">营销</h1>
      <p className="page-sub">优惠券、限时抢购、买即赠券、订金预订、抽奖与推荐计划。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'coupons', label: '优惠券' },
          { key: 'flash', label: '抢购 / 买赠' },
          { key: 'bookings', label: '订金预订' },
          { key: 'lottery', label: '抽奖' },
          { key: 'growth', label: '新人 / 推荐' },
          { key: 'stats', label: '汇总与日历' },
        ]}
      />
      {tab === 'coupons' && <CouponsSection toast={props.toast} />}
      {tab === 'flash' && <FlashSection toast={props.toast} />}
      {tab === 'bookings' && <BookingsSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'lottery' && <LotterySection toast={props.toast} />}
      {tab === 'growth' && <GrowthSection toast={props.toast} />}
      {tab === 'stats' && <StatsSection />}
    </div>
  );
}

/* ---------------- 优惠券 ---------------- */

function CouponsSection(_props: { toast: (m: string) => void }) {
  const [coupons, setCoupons] = useState<R[]>([]);
  const [memberCoupons, setMemberCoupons] = useState<R[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalValue, setTotalValue] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<R | null>(null);
  const [issueCoupon, setIssueCoupon] = useState<R | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [c, m] = await Promise.all([
        apiRaw.get<R>('/api/marketing/list-coupons'),
        apiRaw.get<R>(`/api/marketing/list-member-coupons${qs({ limit: 200 })}`),
      ]);
      setCoupons(arrOf(c, 'coupons'));
      setMemberCoupons(arrOf(m, 'coupons'));
      setTotalCount(num(m, 'totalCount', 'total_count'));
      setTotalValue(num(m, 'totalValueYuan', 'total_value_cents'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggle = async (c: R) => {
    try {
      await apiRaw.post('/api/marketing/set-coupon-active', { id: str(c, 'id'), active: c.active === false });
      toast(c.active === false ? '优惠券已启用' : '优惠券已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const disableSelected = async () => {
    if (selected.size === 0) {
      toast('请先勾选要停用的已发放券');
      return;
    }
    try {
      const res = await apiRaw.post<R>('/api/marketing/disable-member-coupons', { ids: [...selected] });
      toast(`已停用 ${num(res, 'disabled')} 张，跳过 ${num(res, 'skipped')} 张`);
      setSelected(new Set());
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleMc = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats
        items={[
          { label: '优惠券配置', value: String(coupons.length) },
          { label: '已发放', value: String(totalCount) },
          { label: '发放总面值', value: fmtMoney(totalValue) },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>优惠券配置</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增优惠券</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无优惠券配置。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '类型', render: (r) => COUPON_KIND[str(r, 'kind')] || str(r, 'kind') || '—' },
          { label: '面值', num: true, render: (r) => (str(r, 'kind') === 'discount' ? `${num(r, 'rate_bp', 'rateBp') / 100} 折` : yuanOf(r, 'value_cents', 'valueYuan')) },
          { label: '门槛', num: true, render: (r) => yuanOf(r, 'threshold_cents', 'thresholdYuan') },
          {
            label: '使用限制',
            render: (r) => {
              const sc = str(r, 'scope');
              if (sc === 'product') {
                const ids = Array.isArray(r.productIds) ? (r.productIds as unknown[]) : [];
                return `指定商品 ${ids.length} 个`;
              }
              if (sc === 'category') return `品类：${str(r, 'category') || '—'}`;
              if (sc === 'brand') return `品牌：${str(r, 'brand') || '—'}`;
              return '不限';
            },
          },
          { label: '总量', render: (r) => (num(r, 'total_qty', 'totalQty') === 0 ? '不限' : String(num(r, 'total_qty', 'totalQty'))) },
          { label: '已发放', render: (r) => String(num(r, 'issuedCount', 'issued_count')) },
          { label: '已核销', render: (r) => String(num(r, 'usedCount', 'used_count')) },
          { label: '有效期', render: (r) => `${str(r, 'valid_from', 'validFrom') || '—'} ~ ${str(r, 'valid_to', 'validTo') || '—'}` },
          { label: '自领', render: (r) => (r.claimable ? '开放' : '不开放') },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => { setEditing(r); setShowForm(true); }}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggle(r)}>{r.active === false ? '启用' : '停用'}</button>
                <button className="btn btn-sm" type="button" onClick={() => setIssueCoupon(r)}>发放</button>
              </span>
            ),
          },
        ]}
        rows={coupons}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>会员持券台账</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => void disableSelected()}>批量停用选中</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无发放记录。"
        cols={[
          { label: '', render: (r) => <input type="checkbox" checked={selected.has(str(r, 'id'))} onChange={() => toggleMc(str(r, 'id'))} aria-label="选择" /> },
          { label: '优惠券', render: (r) => <span className="bold">{str(r, 'coupon_name', 'couponName')}</span> },
          { label: '会员', render: (r) => str(r, 'member_name', 'memberName') || str(r, 'member_phone', 'memberPhone') || '—' },
          { label: '面值', num: true, render: (r) => yuanOf(r, 'value_cents', 'valueYuan') },
          { label: '来源', render: (r) => str(r, 'source') || '—' },
          { label: '状态', render: (r) => <Tag text={MEMBER_COUPON_STATUS[str(r, 'effective_status', 'effectiveStatus')] || MEMBER_COUPON_STATUS[str(r, 'status')] || str(r, 'effective_status', 'effectiveStatus') || str(r, 'status') || '—'} tone={str(r, 'effective_status', 'effectiveStatus') === 'used' || str(r, 'status') === 'used' ? 'green' : str(r, 'effective_status', 'effectiveStatus') === 'disabled' ? 'red' : 'amber'} /> },
          { label: '发放时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={memberCoupons}
      />
      {showForm && (
        <CouponForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '优惠券已更新' : '优惠券已新增');
            await load();
          }}
        />
      )}
      {issueCoupon && (
        <IssueForm
          coupon={issueCoupon}
          onClose={() => setIssueCoupon(null)}
          onSaved={async () => {
            setIssueCoupon(null);
            toast('优惠券已发放');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function CouponForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(str(props.initial, 'name'));
  const [kind, setKind] = useState(str(props.initial, 'kind') || 'full');
  const [value, setValue] = useState(String(num(props.initial, 'value_cents', 'valueYuan') || ''));
  const [rate, setRate] = useState(String((num(props.initial, 'rate_bp', 'rateBp') || 9000) / 100));
  const [threshold, setThreshold] = useState(String(num(props.initial, 'threshold_cents', 'thresholdYuan') || ''));
  const [totalQty, setTotalQty] = useState(String(num(props.initial, 'total_qty', 'totalQty') || ''));
  const [perLimit, setPerLimit] = useState(String(num(props.initial, 'per_member_limit', 'perMemberLimit') || ''));
  const [validFrom, setValidFrom] = useState(str(props.initial, 'valid_from', 'validFrom'));
  const [validTo, setValidTo] = useState(str(props.initial, 'valid_to', 'validTo'));
  const [claimable, setClaimable] = useState(props.initial?.claimable !== false);
  // 使用产品限制（第十六批）：不限 / 指定商品（多选）/ 指定品类 / 指定品牌
  const [scope, setScope] = useState(str(props.initial, 'scope') || 'all');
  const [productIds, setProductIds] = useState<string[]>(() => {
    const raw = (props.initial as R | null)?.productIds;
    if (Array.isArray(raw)) return raw.map((x) => String(x)).filter(Boolean);
    const single = str(props.initial, 'product_id', 'productId');
    return single ? [single] : [];
  });
  const [category, setCategory] = useState(str(props.initial, 'category'));
  const [brand, setBrand] = useState(str(props.initial, 'brand'));
  const [products, setProducts] = useState<R[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r))).catch(() => setProducts([]));
  }, []);
  const brandOptions = [...new Set(products.map((p) => str(p, 'brand')).filter(Boolean))];
  const toggleProduct = (id: string) =>
    setProductIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写优惠券名称');
      return;
    }
    if (scope === 'product' && productIds.length === 0) {
      setError('请选择至少一个指定商品');
      return;
    }
    if (scope === 'category' && !category) {
      setError('请选择指定品类');
      return;
    }
    if (scope === 'brand' && !brand.trim()) {
      setError('请填写指定品牌');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-coupon', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        name: name.trim(), kind,
        valueYuan: kind === 'discount' ? 0 : Number(value) || 0,
        rateBp: kind === 'discount' ? Math.round(Number(rate) * 100) : undefined,
        thresholdYuan: Number(threshold) || 0,
        scope,
        ...(scope === 'product' ? { productIds } : {}),
        ...(scope === 'category' ? { category } : {}),
        ...(scope === 'brand' ? { brand: brand.trim() } : {}),
        totalQty: Number(totalQty) || 0,
        perMemberLimit: Number(perLimit) || 0,
        validFrom: validFrom || undefined, validTo: validTo || undefined,
        claimable,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑优惠券' : '新增优惠券'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>类型</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="full">满减券</option>
              <option value="cash">代金券</option>
              <option value="discount">折扣券</option>
            </select>
          </div>
          {kind === 'discount' ? (
            <div className="field">
              <label>折扣（折，如 9 表示 9 折）</label>
              <input className="input" type="number" min={0} max={10} step="0.1" value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>面值（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={value} onChange={(e) => setValue(e.target.value)} />
            </div>
          )}
        </div>
        <div className="form-grid">
          <div className="field">
            <label>使用门槛（元，0=无门槛）</label>
            <input className="input" type="number" min={0} step="0.01" value={threshold} onChange={(e) => setThreshold(e.target.value)} />
          </div>
          <div className="field">
            <label>总量（0=不限）</label>
            <input className="input" type="number" min={0} value={totalQty} onChange={(e) => setTotalQty(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>每人限领（0=不限）</label>
            <input className="input" type="number" min={0} value={perLimit} onChange={(e) => setPerLimit(e.target.value)} />
          </div>
          <div className="field">
            <label><input type="checkbox" checked={claimable} onChange={(e) => setClaimable(e.target.checked)} /> 开放自领（领券中心）</label>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>使用产品限制</label>
            <select className="select" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">不限（全场可用）</option>
              <option value="product">指定商品</option>
              <option value="category">指定品类</option>
              <option value="brand">指定品牌</option>
            </select>
          </div>
          {scope === 'category' && (
            <div className="field">
              <label>指定品类 *</label>
              <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">请选择</option>
                {['手机', '平板', '配件', '穿戴设备', '服务', '其他'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          )}
          {scope === 'brand' && (
            <div className="field">
              <label>指定品牌 *</label>
              <input className="input" list="coupon-brand-list" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="如：华为" />
              <datalist id="coupon-brand-list">
                {brandOptions.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </div>
          )}
        </div>
        {scope === 'product' && (
          <div className="field">
            <label>指定商品 *（可多选，已选 {productIds.length} 个）</label>
            <div style={{ maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border, #ddd)', borderRadius: 6, padding: 8 }}>
              {products.length === 0 && <span className="small muted">暂无商品</span>}
              {products.map((p) => (
                <label key={str(p, 'id')} style={{ display: 'block', padding: '2px 0' }}>
                  <input
                    type="checkbox"
                    checked={productIds.includes(str(p, 'id'))}
                    onChange={() => toggleProduct(str(p, 'id'))}
                  />{' '}
                  {str(p, 'name')}
                  {str(p, 'brand') ? ` · ${str(p, 'brand')}` : ''}
                  {str(p, 'category') ? ` · ${str(p, 'category')}` : ''}
                </label>
              ))}
            </div>
          </div>
        )}
        <div className="form-grid">
          <div className="field">
            <label>有效期开始</label>
            <input className="input" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </div>
          <div className="field">
            <label>有效期结束</label>
            <input className="input" type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function IssueForm(props: { coupon: R; onClose: () => void; onSaved: () => void }) {
  const [members, setMembers] = useState<R[]>([]);
  const [memberId, setMemberId] = useState('');
  const [level, setLevel] = useState('');
  const [mode, setMode] = useState<'member' | 'level'>('member');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  useEffect(() => {
    void apiRaw.get<R>('/api/members').then((r) => setMembers(arrOf(r, 'members'))).catch(() => setMembers([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setResult('');
    try {
      if (mode === 'member') {
        if (!memberId) {
          setError('请选择会员');
          setBusy(false);
          return;
        }
        const res = await apiRaw.post<R>('/api/marketing/issue-coupons', { couponId: str(props.coupon, 'id'), memberIds: [memberId] });
        setResult(`已发放 ${num(res, 'issued')} 张，跳过 ${num(res, 'skipped')} 张`);
      } else {
        if (!level) {
          setError('请选择会员等级');
          setBusy(false);
          return;
        }
        const res = await apiRaw.post<R>('/api/marketing/issue-coupons-by-level', { couponId: str(props.coupon, 'id'), level });
        setResult(`已发放 ${num(res, 'issued')} 张，跳过 ${num(res, 'skipped')} 张（共 ${num(res, 'memberCount', 'member_count')} 名会员）`);
      }
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`发放优惠券 — ${str(props.coupon, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        {result && <p className="small">{result}</p>}
        <div className="field">
          <label>发放方式</label>
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value as 'member' | 'level')}>
            <option value="member">指定会员</option>
            <option value="level">按会员等级批量</option>
          </select>
        </div>
        {mode === 'member' ? (
          <div className="field">
            <label>会员 *</label>
            <select className="select" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">请选择会员</option>
              {members.map((m) => (
                <option key={str(m, 'id')} value={str(m, 'id')}>{str(m, 'name')} · {str(m, 'phone')}</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="field">
            <label>会员等级 *</label>
            <select className="select" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">请选择</option>
              {['普通会员', '银卡会员', '金卡会员', '钻石会员'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        )}
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>关闭</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '发放中…' : '确认发放'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 抢购 / 买赠 ---------------- */

function FlashSection(_props: { toast: (m: string) => void }) {
  const [flashes, setFlashes] = useState<R[]>([]);
  const [giftRules, setGiftRules] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showFlash, setShowFlash] = useState(false);
  const [showGift, setShowGift] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [f, g] = await Promise.all([
        apiRaw.get<R>('/api/marketing/list-flash-sales'),
        apiRaw.get<R>('/api/marketing/list-gift-rules'),
      ]);
      setFlashes(arrOf(f, 'flash_sales', 'flashes'));
      setGiftRules(arrOf(g, 'gift_rules', 'rules'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggleFlash = async (f: R) => {
    try {
      await apiRaw.post('/api/marketing/set-flash-sale-active', { id: str(f, 'id'), active: f.active === false });
      toast(f.active === false ? '抢购已启用' : '抢购已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleGift = async (g: R) => {
    try {
      await apiRaw.post('/api/marketing/set-gift-rule-active', { id: str(g, 'id'), active: g.active === false });
      toast(g.active === false ? '买赠规则已启用' : '买赠规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>限时抢购</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowFlash(true)}>新增抢购</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无抢购活动。"
        cols={[
          { label: '商品', render: (r) => <span className="bold">{str(r, 'product_name', 'productName') || '—'}</span> },
          { label: '原价', num: true, render: (r) => yuanOf(r, 'orig_price_cents', 'origPriceYuan') },
          { label: '抢购价', num: true, render: (r) => yuanOf(r, 'flash_price_cents', 'flashPriceYuan') },
          { label: '剩余', render: (r) => String(num(r, 'remaining_qty', 'remainingQty')) },
          { label: '积分抵扣', render: (r) => (r.allowPoints ? '允许' : '不允许') },
          { label: '时间', render: (r) => `${dt(str(r, 'start_at', 'startAt'))} ~ ${dt(str(r, 'end_at', 'endAt'))}` },
          { label: '阶段', render: (r) => <Tag text={ACT_STAGE[str(r, 'stage')] || str(r, 'stage') || '—'} tone={str(r, 'stage') === 'active' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleFlash(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={flashes}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>买即赠券规则</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowGift(true)}>新增买赠规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无买赠规则。收银结算时符合规则会自动发券。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '触发', render: (r) => (str(r, 'trigger_type', 'triggerType') === 'amount' ? `满 ${fmtMoney(num(r, 'threshold_cents', 'thresholdYuan'))}` : `买指定商品`) },
          { label: '赠券', render: (r) => str(r, 'coupon_name', 'couponName') || '—' },
          { label: '赠券数', render: (r) => String(num(r, 'gift_qty', 'giftQty')) },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleGift(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={giftRules}
      />
      {showFlash && (
        <FlashForm
          onClose={() => setShowFlash(false)}
          onSaved={async () => {
            setShowFlash(false);
            toast('抢购活动已保存');
            await load();
          }}
        />
      )}
      {showGift && (
        <GiftForm
          onClose={() => setShowGift(false)}
          onSaved={async () => {
            setShowGift(false);
            toast('买赠规则已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function FlashForm(props: { onClose: () => void; onSaved: () => void }) {
  const [products, setProducts] = useState<R[]>([]);
  const [productId, setProductId] = useState('');
  const [flashPrice, setFlashPrice] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [totalQty, setTotalQty] = useState('');
  const [allowPoints, setAllowPoints] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(flashPrice);
    const s = startAt ? new Date(startAt).getTime() : NaN;
    const en = endAt ? new Date(endAt).getTime() : NaN;
    if (!productId) {
      setError('请选择商品');
      return;
    }
    if (!Number.isFinite(p) || p <= 0) {
      setError('请输入大于 0 的抢购价');
      return;
    }
    if (!Number.isFinite(s) || !Number.isFinite(en) || en <= s) {
      setError('请填写正确的开始与结束时间（结束须晚于开始）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-flash-sale', {
        productId, flashPriceYuan: p, startAtMs: s, endAtMs: en,
        totalQty: Number(totalQty) || 0, perMemberLimit: 0, allowPoints,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增抢购活动" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>商品 *</label>
          <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">请选择</option>
            {products.map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>抢购价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={flashPrice} onChange={(e) => setFlashPrice(e.target.value)} />
          </div>
          <div className="field">
            <label>总量（0=不限量）</label>
            <input className="input" type="number" min={0} value={totalQty} onChange={(e) => setTotalQty(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>开始时间 *</label>
            <input className="input" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          </div>
          <div className="field">
            <label>结束时间 *</label>
            <input className="input" type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>
            <input type="checkbox" checked={allowPoints} onChange={(e) => setAllowPoints(e.target.checked)} />{' '}
            允许使用积分抵扣（默认不允许：抢购金额不计入积分抵扣）
          </label>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function GiftForm(props: { onClose: () => void; onSaved: () => void }) {
  const [coupons, setCoupons] = useState<R[]>([]);
  const [products, setProducts] = useState<R[]>([]);
  const [name, setName] = useState('');
  const [triggerType, setTriggerType] = useState('product');
  const [productId, setProductId] = useState('');
  const [threshold, setThreshold] = useState('');
  const [couponId, setCouponId] = useState('');
  const [giftQty, setGiftQty] = useState('1');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/marketing/list-coupons').then((r) => setCoupons(arrOf(r, 'coupons'))).catch(() => setCoupons([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写规则名称');
      return;
    }
    if (!couponId) {
      setError('请选择赠送的优惠券');
      return;
    }
    if (triggerType === 'product' && !productId) {
      setError('请选择触发商品');
      return;
    }
    if (triggerType === 'amount' && !(Number(threshold) > 0)) {
      setError('请填写满额金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-gift-rule', {
        name: name.trim(), triggerType,
        ...(triggerType === 'product' ? { productId } : { thresholdYuan: Number(threshold) }),
        couponId, giftQty: Number(giftQty) || 1,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增买赠规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>触发方式</label>
            <select className="select" value={triggerType} onChange={(e) => setTriggerType(e.target.value)}>
              <option value="product">买指定商品</option>
              <option value="amount">满指定金额</option>
            </select>
          </div>
          {triggerType === 'product' ? (
            <div className="field">
              <label>触发商品 *</label>
              <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
                <option value="">请选择</option>
                {products.map((p) => (
                  <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field">
              <label>满额金额（元）*</label>
              <input className="input" type="number" min={0} step="0.01" value={threshold} onChange={(e) => setThreshold(e.target.value)} />
            </div>
          )}
        </div>
        <div className="form-grid">
          <div className="field">
            <label>赠送优惠券 *</label>
            <select className="select" value={couponId} onChange={(e) => setCouponId(e.target.value)}>
              <option value="">请选择</option>
              {coupons.map((c) => (
                <option key={str(c, 'id')} value={str(c, 'id')}>{str(c, 'name')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>赠券数量</label>
            <input className="input" type="number" min={1} max={100} value={giftQty} onChange={(e) => setGiftQty(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 订金预订 ---------------- */

function BookingsSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [heldYuan, setHeldYuan] = useState(0);
  const [heldCount, setHeldCount] = useState(0);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/marketing/list-bookings${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, status: status || undefined, limit: 200 })}`,
      );
      setList(arrOf(res, 'bookings'));
      setHeldYuan(num(res, 'heldYuan', 'held_cents'));
      setHeldCount(num(res, 'heldCount', 'held_count'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, props.storeId]);
  const refund = async (b: R) => {
    if (!window.confirm('确认退回这笔订金吗？仅待提货的预订单可退。')) return;
    try {
      await apiRaw.post('/api/marketing/refund-booking', { bookingId: str(b, 'id') });
      toast('订金已退回');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats items={[{ label: '待提货订金', value: fmtMoney(heldYuan) }, { label: '待提货单数', value: String(heldCount) }]} />
      <p className="muted small" style={{ lineHeight: 1.7 }}>提货时在收银页选择该预订单抵扣订金；订金不超过商品总价。</p>
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 160 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="booked">待提货</option>
          <option value="picked">已提货</option>
          <option value="refunded">已退款</option>
        </select>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新建订金预订</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无订金预订单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'booking_no', 'bookingNo') || '—'}</span> },
          { label: '客户', render: (r) => `${str(r, 'customer_name', 'customerName') || ''} ${str(r, 'phone') || ''}`.trim() || '—' },
          { label: '商品', render: (r) => str(r, 'product_name', 'productName') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '单价', num: true, render: (r) => yuanOf(r, 'unit_price_cents', 'unitPriceYuan') },
          { label: '订金', num: true, render: (r) => yuanOf(r, 'deposit_cents', 'depositYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'picked' ? '已提货' : str(r, 'status') === 'refunded' ? '已退款' : '待提货'} tone={str(r, 'status') === 'booked' ? 'amber' : 'green'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'booked' ? (
                <button className="btn btn-sm" type="button" onClick={() => void refund(r)}>退订金</button>
              ) : (
                '—'
              ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <BookingForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('订金预订单已新建');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function BookingForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [members, setMembers] = useState<R[]>([]);
  const [memberId, setMemberId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [products, setProducts] = useState<R[]>([]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [deposit, setDeposit] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/members').then((r) => setMembers(arrOf(r, 'members'))).catch(() => setMembers([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const up = Number(unitPrice);
    const dp = Number(deposit);
    const q = Number(qty);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!customerName.trim() || !phone.trim()) {
      setError('请填写客户姓名与电话');
      return;
    }
    if (!productId || !Number.isFinite(up) || up <= 0) {
      setError('请选择商品并填写单价');
      return;
    }
    if (!Number.isFinite(dp) || dp < 0 || dp > up * q) {
      setError('订金不能超过商品总价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/create-booking', {
        storeId, ...(memberId ? { memberId } : {}),
        customerName: customerName.trim(), phone: phone.trim(),
        productId, qty: q, unitPriceYuan: up, depositYuan: dp,
        note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新建订金预订" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>会员（可选）</label>
            <select
              className="select"
              value={memberId}
              onChange={(e) => {
                setMemberId(e.target.value);
                const m = members.find((x) => str(x, 'id') === e.target.value);
                if (m) {
                  setCustomerName(str(m, 'name'));
                  setPhone(str(m, 'phone'));
                }
              }}
            >
              <option value="">散客</option>
              {members.map((m) => (
                <option key={str(m, 'id')} value={str(m, 'id')}>{str(m, 'name')} · {str(m, 'phone')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>客户姓名 *</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>电话 *</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
          <div className="field">
            <label>商品 *</label>
            <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">请选择</option>
              {products.map((p) => (
                <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>数量</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
          <div className="field">
            <label>单价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>订金（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 抽奖 ---------------- */

function LotterySection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [draws, setDraws] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [drawLottery, setDrawLottery] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [l, d] = await Promise.all([
        apiRaw.get<R>('/api/marketing/list-lotteries'),
        apiRaw.get<R>(`/api/marketing/list-lottery-draws${qs({ limit: 100 })}`),
      ]);
      setList(arrOf(l, 'lotteries'));
      setDraws(arrOf(d, 'draws'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggle = async (l: R) => {
    try {
      await apiRaw.post('/api/marketing/set-lottery-active', { id: str(l, 'id'), active: l.active === false });
      toast(l.active === false ? '抽奖已启用' : '抽奖已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>抽奖活动</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新增抽奖活动</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无抽奖活动。"
        cols={[
          { label: '活动', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '奖品', render: (r) => (arrOf(r, 'prizes') as R[]).map((p) => str(p, 'name')).join('、') || '—' },
          { label: '参与人次', render: (r) => String(num(r, 'draw_count', 'drawCount')) },
          { label: '阶段', render: (r) => <Tag text={ACT_STAGE[str(r, 'stage')] || str(r, 'stage') || '—'} tone={str(r, 'stage') === 'active' ? 'green' : 'amber'} /> },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => void toggle(r)}>{r.active === false ? '启用' : '停用'}</button>
                <button className="btn btn-sm" type="button" onClick={() => setDrawLottery(r)}>代客抽奖</button>
              </span>
            ),
          },
        ]}
        rows={list}
      />
      <h2 className="section-title">抽奖记录</h2>
      <Tbl
        loading={loading}
        emptyText="暂无抽奖记录。"
        cols={[
          { label: '会员', render: (r) => str(r, 'member_name', 'memberName') || '—' },
          { label: '是否中奖', render: (r) => (r.won ? <Tag text="中奖" tone="green" /> : '未中奖') },
          { label: '奖品', render: (r) => str(r, 'prize_name', 'prizeName') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={draws}
      />
      {showForm && (
        <LotteryForm
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('抽奖活动已保存');
            await load();
          }}
        />
      )}
      {drawLottery && (
        <DrawForm
          lottery={drawLottery}
          onClose={() => setDrawLottery(null)}
          onSaved={async () => {
            setDrawLottery(null);
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function LotteryForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [prizeName, setPrizeName] = useState('');
  const [prizeType, setPrizeType] = useState('none');
  const [points, setPoints] = useState('');
  const [probability, setProbability] = useState('100');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const s = startAt ? new Date(startAt).getTime() : NaN;
    const en = endAt ? new Date(endAt).getTime() : NaN;
    if (!name.trim()) {
      setError('请填写活动名称');
      return;
    }
    if (!prizeName.trim()) {
      setError('请填写至少一个奖品名称');
      return;
    }
    if (!Number.isFinite(s) || !Number.isFinite(en) || en <= s) {
      setError('请填写正确的开始与结束时间');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-lottery', {
        name: name.trim(), startAtMs: s, endAtMs: en, perMemberLimit: 0,
        prizes: [{ name: prizeName.trim(), prizeType, points: Number(points) || 0, probabilityBp: Math.round(Number(probability) * 100), stockQty: 0 }],
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增抽奖活动（单奖品，可再编辑补充）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>活动名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>开始时间 *</label>
            <input className="input" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          </div>
          <div className="field">
            <label>结束时间 *</label>
            <input className="input" type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>奖品名称 *</label>
            <input className="input" value={prizeName} onChange={(e) => setPrizeName(e.target.value)} />
          </div>
          <div className="field">
            <label>奖品类型</label>
            <select className="select" value={prizeType} onChange={(e) => setPrizeType(e.target.value)}>
              <option value="none">无实物（谢谢参与类）</option>
              <option value="coupon">优惠券</option>
              <option value="product">商品</option>
              <option value="points">积分</option>
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>积分奖品分值</label>
            <input className="input" type="number" min={0} value={points} onChange={(e) => setPoints(e.target.value)} />
          </div>
          <div className="field">
            <label>中奖概率（%）</label>
            <input className="input" type="number" min={0} max={100} step="0.01" value={probability} onChange={(e) => setProbability(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DrawForm(props: { lottery: R; onClose: () => void; onSaved: () => void }) {
  const [members, setMembers] = useState<R[]>([]);
  const [memberId, setMemberId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  useEffect(() => {
    void apiRaw.get<R>('/api/members').then((r) => setMembers(arrOf(r, 'members'))).catch(() => setMembers([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!memberId) {
      setError('请选择会员');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiRaw.post<R>('/api/marketing/draw-lottery', { lotteryId: str(props.lottery, 'id'), memberId });
      setResult(res.won ? `中奖：${str(res, 'prizeName', 'prize_name') || ''}` : '未中奖，谢谢参与');
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`代客抽奖 — ${str(props.lottery, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        {result && <p className="bold">{result}</p>}
        <div className="field">
          <label>会员 *</label>
          <select className="select" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">请选择会员</option>
            {members.map((m) => (
              <option key={str(m, 'id')} value={str(m, 'id')}>{str(m, 'name')} · {str(m, 'phone')}</option>
            ))}
          </select>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>关闭</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '抽奖中…' : '抽一次'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 新人礼 / 推荐 ---------------- */

function GrowthSection(_props: { toast: (m: string) => void }) {
  const [newRules, setNewRules] = useState<R[]>([]);
  const [refRules, setRefRules] = useState<R[]>([]);
  const [referrals, setReferrals] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showRef, setShowRef] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [n, r, f] = await Promise.all([
        apiRaw.get<R>('/api/marketing/list-new-member-rules'),
        apiRaw.get<R>('/api/marketing/list-referral-rules'),
        apiRaw.get<R>(`/api/marketing/list-referrals${qs({ limit: 100 })}`),
      ]);
      setNewRules(arrOf(n, 'rules'));
      setRefRules(arrOf(r, 'rules'));
      setReferrals(arrOf(f, 'referrals'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggleNew = async (r: R) => {
    try {
      await apiRaw.post('/api/marketing/set-new-member-rule-active', { id: str(r, 'id'), active: r.active === false });
      toast(r.active === false ? '新人礼已启用' : '新人礼已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleRef = async (r: R) => {
    try {
      await apiRaw.post('/api/marketing/set-referral-rule-active', { id: str(r, 'id'), active: r.active === false });
      toast(r.active === false ? '推荐规则已启用' : '推荐规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>新人礼规则</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowNew(true)}>新增新人礼</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无新人礼规则。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '奖励类型', render: (r) => (str(r, 'reward_type', 'rewardType') === 'coupon' ? '优惠券' : '积分') },
          { label: '积分', render: (r) => String(num(r, 'points')) },
          { label: '赠券数', render: (r) => String(num(r, 'coupon_qty', 'couponQty')) },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleNew(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={newRules}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>好朋友计划（推荐）</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowRef(true)}>新增推荐规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无推荐规则。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '推荐人奖励', render: (r) => `${str(r, 'referrer_reward_type', 'referrerRewardType') || '无'} ${num(r, 'referrer_points', 'referrerPoints') ? `${num(r, 'referrer_points', 'referrerPoints')} 积分` : ''}` },
          { label: '新客奖励', render: (r) => `${str(r, 'new_reward_type', 'newRewardType') || '无'} ${num(r, 'new_points', 'newPoints') ? `${num(r, 'new_points', 'newPoints')} 积分` : ''}` },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleRef(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={refRules}
      />
      <h2 className="section-title">推荐记录</h2>
      <Tbl
        loading={loading}
        emptyText="暂无推荐记录。"
        cols={[
          { label: '推荐人', render: (r) => str(r, 'referrer_name', 'referrerName') || '—' },
          { label: '新客', render: (r) => str(r, 'new_member_name', 'newMemberName') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={referrals}
      />
      {showNew && (
        <NewMemberForm
          onClose={() => setShowNew(false)}
          onSaved={async () => {
            setShowNew(false);
            toast('新人礼已保存');
            await load();
          }}
        />
      )}
      {showRef && (
        <ReferralForm
          onClose={() => setShowRef(false)}
          onSaved={async () => {
            setShowRef(false);
            toast('推荐规则已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function NewMemberForm(props: { onClose: () => void; onSaved: () => void }) {
  const [coupons, setCoupons] = useState<R[]>([]);
  const [name, setName] = useState('');
  const [rewardType, setRewardType] = useState('points');
  const [couponId, setCouponId] = useState('');
  const [couponQty, setCouponQty] = useState('1');
  const [points, setPoints] = useState('100');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/marketing/list-coupons').then((r) => setCoupons(arrOf(r, 'coupons'))).catch(() => setCoupons([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写规则名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-new-member-rule', {
        name: name.trim(), rewardType,
        ...(rewardType === 'coupon' ? { couponId, couponQty: Number(couponQty) || 1 } : { points: Number(points) || 0 }),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增新人礼规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>奖励类型</label>
            <select className="select" value={rewardType} onChange={(e) => setRewardType(e.target.value)}>
              <option value="points">积分</option>
              <option value="coupon">优惠券</option>
            </select>
          </div>
          {rewardType === 'coupon' ? (
            <div className="field">
              <label>赠送优惠券</label>
              <select className="select" value={couponId} onChange={(e) => setCouponId(e.target.value)}>
                <option value="">请选择</option>
                {coupons.map((c) => (
                  <option key={str(c, 'id')} value={str(c, 'id')}>{str(c, 'name')}</option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field">
              <label>赠送积分</label>
              <input className="input" type="number" min={0} value={points} onChange={(e) => setPoints(e.target.value)} />
            </div>
          )}
        </div>
        {rewardType === 'coupon' && (
          <div className="field">
            <label>赠券数量</label>
            <input className="input" type="number" min={1} max={100} value={couponQty} onChange={(e) => setCouponQty(e.target.value)} />
          </div>
        )}
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ReferralForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [referrerPoints, setReferrerPoints] = useState('');
  const [newPoints, setNewPoints] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写规则名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/marketing/save-referral-rule', {
        name: name.trim(),
        referrerRewardType: referrerPoints ? 'points' : 'none',
        newRewardType: newPoints ? 'points' : 'none',
        referrerPoints: Number(referrerPoints) || 0,
        newPoints: Number(newPoints) || 0,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增推荐规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>推荐人奖励积分</label>
            <input className="input" type="number" min={0} value={referrerPoints} onChange={(e) => setReferrerPoints(e.target.value)} />
          </div>
          <div className="field">
            <label>新客奖励积分</label>
            <input className="input" type="number" min={0} value={newPoints} onChange={(e) => setNewPoints(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 汇总 / 日历 ---------------- */

function StatsSection() {
  const [stats, setStats] = useState<R | null>(null);
  const [events, setEvents] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRaw.get<R>('/api/marketing/get-marketing-stats'),
      apiRaw.get<R>(`/api/marketing/get-marketing-calendar${qs({ today: todayStr() })}`),
    ])
      .then(([s, c]) => {
        setStats(s);
        setEvents(arrOf(c, 'events'));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, []);
  if (loading) return <div className="empty">正在加载汇总…</div>;
  if (error) return <div className="error-box">{error}</div>;
  return (
    <div>
      <Stats
        items={[
          { label: '优惠券配置', value: String(num(stats, 'couponCount', 'coupon_count')) },
          { label: '已发券', value: String(num(stats, 'issuedCount', 'issued_count')) },
          { label: '已核销', value: String(num(stats, 'usedCount', 'used_count')) },
          { label: '未使用', value: String(num(stats, 'unusedCount', 'unused_count')) },
          { label: '优惠券让利', value: fmtMoney(num(stats, 'couponDiscountYuan', 'coupon_discount_cents')) },
          { label: '进行中抢购', value: String(num(stats, 'flashActive', 'flash_active')) },
          { label: '待提货订金', value: fmtMoney(num(stats, 'bookingHeldYuan', 'booking_held_cents')) },
          { label: '抽奖人次', value: String(num(stats, 'lotteryDraws', 'lottery_draws')) },
          { label: '推荐人数', value: String(num(stats, 'referralCount', 'referral_count')) },
        ]}
      />
      <h2 className="section-title">营销日历</h2>
      <Tbl
        cols={[
          { label: '类型', render: (r) => (str(r, 'type') === 'coupon' ? '优惠券' : str(r, 'type') === 'flash' ? '抢购' : '抽奖') },
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '开始', render: (r) => dt(str(r, 'start')) },
          { label: '结束', render: (r) => dt(str(r, 'end')) },
          { label: '状态', render: (r) => <Tag text={CAL_STATUS[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'active' ? 'green' : 'amber'} /> },
        ]}
        rows={events}
        emptyText="近期暂无营销活动。"
      />
    </div>
  );
}
