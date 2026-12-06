import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { apiRaw, asArray, fmtInt, fmtMoney, type AuthUser, type PlatformStats, type Tenant } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

type Tab = 'tenants' | 'create' | 'stats' | 'account';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败，请重试';
}

export default function PlatformShell(props: {
  user: AuthUser;
  onLogout: () => void;
  onAuthChange: () => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>('tenants');
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [stats, setStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [resetTenant, setResetTenant] = useState<Tenant | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [cpError, setCpError] = useState('');
  const [cpBusy, setCpBusy] = useState(false);
  const { toast, node: toastNode } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [t, s] = await Promise.all([api.tenants(), api.platformStats()]);
      setTenants(asArray<Tenant>(t));
      setStats(s);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const enterTenant = async (tenant: Tenant) => {
    try {
      await api.viewTenant(tenant.id);
      await props.onAuthChange();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const doChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!oldPassword || !newPassword) {
      setCpError('请填写原密码和新密码');
      return;
    }
    if (newPassword !== confirmPassword) {
      setCpError('两次输入的新密码不一致');
      return;
    }
    if (newPassword.length < 6) {
      setCpError('新密码至少 6 位');
      return;
    }
    setCpBusy(true);
    setCpError('');
    try {
      await api.changePassword(oldPassword, newPassword);
      toast('超级管理员密码已修改');
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setCpError(errMsg(err));
    } finally {
      setCpBusy(false);
    }
  };

  const doResetAdmin = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTenant) return;
    if (!resetPassword) {
      setError('请输入新密码');
      return;
    }
    setResetBusy(true);
    try {
      await api.resetTenantAdmin(resetTenant.id, resetPassword);
      toast(`已重置「${resetTenant.name}」的管理员密码`);
      setResetTenant(null);
      setResetPassword('');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="admin-shell">
      <div className="topbar">
        <div className="brand">
          平台管理 <span className="accent">· 超级管理员</span>
        </div>
        <div className="spacer" />
        <span className="muted">{props.user.username}</span>
        <button className="btn btn-sm" type="button" onClick={props.onLogout}>
          退出登录
        </button>
      </div>

      <nav className="nav">
        <button type="button" className={tab === 'tenants' ? 'active' : ''} onClick={() => setTab('tenants')}>
          商户管理
        </button>
        <button type="button" className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>
          开通新商户
        </button>
        <button type="button" className={tab === 'stats' ? 'active' : ''} onClick={() => setTab('stats')}>
          全平台数据
        </button>
        <button type="button" className={tab === 'account' ? 'active' : ''} onClick={() => setTab('account')}>
          账号设置
        </button>
      </nav>

      <div className="content">
        {error && <div className="error-box">{error}</div>}
        {loading && <div className="empty">正在加载…</div>}

        {!loading && tab === 'tenants' && (
          <>
            <div className="toolbar">
              <h2 style={{ fontSize: 18 }}>商户列表</h2>
              <div className="spacer" />
              <button className="btn btn-red" type="button" onClick={() => setTab('create')}>
                开通新商户
              </button>
            </div>
            {tenants.length === 0 ? (
              <Empty text="暂无商户，请先开通新商户。" />
            ) : (
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>商户名称</th>
                      <th>联系人</th>
                      <th>电话</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenants.map((t) => (
                      <tr key={t.id}>
                        <td className="bold">{t.name}</td>
                        <td>{t.contact || '—'}</td>
                        <td>{t.phone || '—'}</td>
                        <td>
                          <button className="btn btn-sm btn-red" type="button" onClick={() => void enterTenant(t)}>
                            进入商户
                          </button>{' '}
                          <button className="btn btn-sm" type="button" onClick={() => setResetTenant(t)}>
                            重置管理员密码
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {!loading && tab === 'create' && <CreateTenantForm onCreated={() => { void load(); setTab('tenants'); }} />}

        {!loading && tab === 'stats' && (
          <>
            <h2 style={{ fontSize: 18, marginBottom: 14 }}>全平台数据</h2>
            {!stats ? (
              <Empty text="暂无统计数据。" />
            ) : (
              <div className="stat-grid">
                <StatCard label="商户总数" value={fmtInt(stats.tenantCount)} />
                <StatCard label="门店总数" value={fmtInt(stats.storeCount)} />
                <StatCard label="会员总数" value={fmtInt(stats.memberCount)} />
                <StatCard label="今日销售额" value={fmtMoney(stats.todaySales)} />
                <StatCard label="本月销售额" value={fmtMoney(stats.monthSales)} />
                <StatCard label="累计销售额" value={fmtMoney(stats.totalSales)} />
                <StatCard label="累计订单数" value={fmtInt(stats.totalOrders)} />
              </div>
            )}
            <p className="muted small" style={{ marginTop: 14 }}>
              统计口径以后端 /api/platform/stats 返回为准。
            </p>
            <ModuleStatsSection />
          </>
        )}

        {!loading && tab === 'account' && (
          <div className="card" style={{ maxWidth: 520 }}>
            <h3 style={{ marginBottom: 10 }}>账号设置</h3>
            <p className="muted" style={{ lineHeight: 1.7, margin: '0 0 12px' }}>
              当前登录账号：{props.user.username}（超级管理员）
            </p>
            <form onSubmit={doChangePassword}>
              {cpError && <div className="error-box">{cpError}</div>}
              <div className="field">
                <label htmlFor="cp-old">原密码</label>
                <input
                  id="cp-old"
                  className="input"
                  type="password"
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="请输入当前密码"
                />
              </div>
              <div className="field">
                <label htmlFor="cp-new">新密码</label>
                <input
                  id="cp-new"
                  className="input"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="新密码（至少 6 位）"
                />
              </div>
              <div className="field">
                <label htmlFor="cp-confirm">确认新密码</label>
                <input
                  id="cp-confirm"
                  className="input"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="再次输入新密码"
                />
              </div>
              <div className="form-actions">
                <button className="btn btn-red" type="submit" disabled={cpBusy}>
                  {cpBusy ? '修改中…' : '修改密码'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {resetTenant && (
        <Modal title={`重置管理员密码 — ${resetTenant.name}`} onClose={() => setResetTenant(null)}>
          <form onSubmit={doResetAdmin}>
            <div className="field">
              <label htmlFor="reset-pwd">新密码</label>
              <input
                id="reset-pwd"
                className="input"
                type="password"
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="请输入商户管理员的新密码"
              />
            </div>
            <div className="form-actions">
              <button className="btn" type="button" onClick={() => setResetTenant(null)}>
                取消
              </button>
              <button className="btn btn-red" type="submit" disabled={resetBusy}>
                {resetBusy ? '重置中…' : '确认重置'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {toastNode}
    </div>
  );
}

function StatCard(props: { label: string; value: string }) {
  return (
    <div className="stat-card">
      <div className="label">{props.label}</div>
      <div className="value">{props.value}</div>
    </div>
  );
}

/* ---------------- 各模块平台汇总 ---------------- */

const MODULE_STATS: { key: string; label: string; url: string }[] = [
  { key: 'finance', label: '财务', url: '/api/finance/get-platform-fin-stats' },
  { key: 'reports', label: '报表', url: '/api/reports/get-platform-report-stats' },
  { key: 'recycle', label: '回收', url: '/api/recycle/platform-recycle-stats' },
  { key: 'carrier', label: '运营商', url: '/api/carrier/get-platform-carrier-stats' },
  { key: 'distribution', label: '分销', url: '/api/distribution/get-platform-dist-stats' },
  { key: 'marketing', label: '营销', url: '/api/marketing/get-platform-marketing-stats' },
  { key: 'subsidy', label: '国补', url: '/api/subsidy/get-platform-subsidy-stats' },
  { key: 'assets', label: '资产', url: '/api/assets/get-platform-asset-stats' },
  { key: 'ops', label: '运营', url: '/api/ops/get-platform-ops-stats' },
  { key: 'aftersales', label: '售后', url: '/api/aftersales/platform-after-sales-stats' },
];

type R = Record<string, unknown>;

/** 平台汇总指标键 → 中文标签（键名来自各模块 platform-stats 接口） */
const STAT_LABELS: Record<string, string> = {
  cash_cents: '资金余额（元）', receivable_cents: '应收未结（元）', payable_cents: '应付未结（元）',
  month_in_cents: '本月流入（元）', month_out_cents: '本月流出（元）',
  sales_cents: '销售额（元）', order_count: '订单数', gross_cents: '毛利（元）',
  recycled_count: '回收单数', carrier_count: '运营商单数',
  total_sales_cents: '总销售额（元）', total_orders: '总订单数', total_gross_cents: '总毛利（元）',
  recycled_cents: '回收金额（元）', resold_cents: '转售金额（元）', resold_count: '转售台数',
  stock_count: '在库台数', stock_value_cents: '在库估值（元）',
  total_recycled_cents: '总回收金额（元）', total_recycled_count: '总回收台数',
  total_resold_cents: '总转售金额（元）', total_resold_count: '总转售台数',
  total_stock_count: '总在库台数', total_stock_value_cents: '总在库估值（元）',
  amount_cents: '业务金额（元）', commission_cents: '佣金（元）', count: '业务单数',
  unpaid_commission_cents: '未付佣金（元）',
  total_amount_cents: '总业务金额（元）', total_commission_cents: '总佣金（元）', total_count: '总单数',
  distributorCount: '分销商数', orderCount: '订单数', salesYuan: '销售额（元）', dueYuan: '待结金额（元）',
  totalDistributors: '分销商总数', totalOrders: '总订单数', totalSalesYuan: '总销售额（元）', totalDueYuan: '总待结金额（元）',
  issuedCount: '发券数', usedCount: '用券数', discountYuan: '优惠金额（元）', heldYuan: '订金占用（元）',
  totalIssued: '总发券数', totalUsed: '总用券数', totalDiscountYuan: '总优惠金额（元）', totalHeldYuan: '总订金占用（元）',
  pendingYuan: '待到账（元）', receivedYuan: '已到账（元）', subsidyYuan: '补贴金额（元）',
  totalPendingYuan: '总待到账（元）', totalReceivedYuan: '总已到账（元）', totalSubsidyYuan: '总补贴金额（元）',
  original_cents: '资产原值（元）', net_cents: '资产净值（元）', office_value_cents: '办公用品总值（元）',
  total_net_cents: '总净值（元）', total_office_cents: '办公用品总值（元）', total_original_cents: '资产原值总计（元）',
  complaint_count: '投诉数', pending_complaints: '待处理投诉', review_count: '评价数', review_avg: '评价均分',
  inspection_count: '巡检次数', incentive_cents: '激励金额（元）', donation_balance_cents: '公益金余额（元）', open_tasks: '待办任务数',
  return_exchange_count: '退换货数', income_cents: '售后收入（元）', total_income_cents: '售后总收入（元）',
  pending: '待处理数', total_pending: '待处理总数',
};

function statLabel(key: string): string {
  if (STAT_LABELS[key]) return STAT_LABELS[key];
  return key
    .replace(/_cents$/, '（元）')
    .replace(/_yuan$/i, '（元）')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2');
}

function isMoneyKey(key: string): boolean {
  return /cents|yuan|amount|money|balance|sales|income|cost|refund|payout|price|value|fee|revenue|deposit/i.test(key);
}

function topNumericEntries(data: R): [string, number][] {
  return Object.entries(data).filter(
    ([k, v]) =>
      typeof v === 'number' &&
      !['tenants', 'byStore', 'by_store'].includes(k) &&
      !/id$/i.test(k),
  ) as [string, number][];
}

function ModuleStatsSection() {
  const [data, setData] = useState<Record<string, R | null>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      const results = await Promise.all(
        MODULE_STATS.map(async (m) => {
          try {
            const res = await apiRaw.get<R>(m.url);
            return [m.key, res] as const;
          } catch {
            return [m.key, null] as const;
          }
        }),
      );
      if (!alive) return;
      setData(Object.fromEntries(results));
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (loading) return <div className="empty">正在加载各模块平台数据…</div>;

  return (
    <>
      <h2 style={{ fontSize: 18, margin: '24px 0 14px' }}>各模块平台汇总</h2>
      {MODULE_STATS.map((m) => {
        const d = data[m.key];
        if (!d) return null;
        const top = topNumericEntries(d);
        const tenantsRaw = d.tenants ?? d.byStore ?? d.by_store;
        const tenants: R[] = Array.isArray(tenantsRaw) ? (tenantsRaw as R[]) : [];
        const tenantNumKeys = Array.from(
          new Set(
            tenants.flatMap((t) =>
              Object.entries(t)
                .filter(([k, v]) => typeof v === 'number' && !/id$/i.test(k))
                .map(([k]) => k),
            ),
          ),
        );
        return (
          <div key={m.key} style={{ marginBottom: 22 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>{m.label}（全平台）</h3>
            {top.length === 0 && tenants.length === 0 ? (
              <Empty text="暂无统计数据。" />
            ) : (
              <>
                {top.length > 0 && (
                  <div className="stat-grid">
                    {top.map(([k, v]) => (
                      <StatCard key={k} label={statLabel(k)} value={isMoneyKey(k) ? fmtMoney(v) : fmtInt(v)} />
                    ))}
                  </div>
                )}
                {tenants.length > 0 && (
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>商户</th>
                          {tenantNumKeys.map((k) => (
                            <th key={k} className="num">{statLabel(k)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {tenants.map((t, i) => (
                          <tr key={String(t.id ?? t.tenantId ?? i)}>
                            <td className="bold">
                              {String(t.tenantName ?? t.tenant_name ?? t.name ?? t.storeName ?? '—')}
                            </td>
                            {tenantNumKeys.map((k) => (
                              <td key={k} className="num">
                                {typeof t[k] === 'number'
                                  ? isMoneyKey(k)
                                    ? fmtMoney(t[k] as number)
                                    : fmtInt(t[k] as number)
                                  : '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
      <p className="muted small">各模块接口单独请求，某个模块接口失败时跳过该模块，不影响其他模块展示。</p>
    </>
  );
}

function CreateTenantForm(props: { onCreated: () => void }) {
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [firstStoreName, setFirstStoreName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !firstStoreName.trim() || !adminUsername.trim() || !adminPassword) {
      setError('请填写商户名称、首家门店名称、管理员账号和密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.createTenant({
        name: name.trim(),
        contact: contact.trim(),
        phone: phone.trim(),
        firstStoreName: firstStoreName.trim(),
        adminUsername: adminUsername.trim(),
        adminPassword,
      });
      props.onCreated();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h3 style={{ marginBottom: 14 }}>开通新商户</h3>
      {error && <div className="error-box">{error}</div>}
      <form onSubmit={submit}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ct-name">商户名称 *</label>
            <input id="ct-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：XX手机城" />
          </div>
          <div className="field">
            <label htmlFor="ct-contact">联系人</label>
            <input id="ct-contact" className="input" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="联系人姓名" />
          </div>
          <div className="field">
            <label htmlFor="ct-phone">联系电话</label>
            <input id="ct-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="手机号" />
          </div>
          <div className="field">
            <label htmlFor="ct-store">首家门店名称 *</label>
            <input id="ct-store" className="input" value={firstStoreName} onChange={(e) => setFirstStoreName(e.target.value)} placeholder="如：总店" />
          </div>
          <div className="field">
            <label htmlFor="ct-admin">商户管理员账号 *</label>
            <input id="ct-admin" className="input" value={adminUsername} onChange={(e) => setAdminUsername(e.target.value)} autoComplete="username" placeholder="商户管理员登录账号" />
          </div>
          <div className="field">
            <label htmlFor="ct-pwd">商户管理员密码 *</label>
            <input id="ct-pwd" className="input" type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} autoComplete="new-password" placeholder="初始密码" />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn btn-red" type="submit" disabled={busy}>
            {busy ? '开通中…' : '开通商户'}
          </button>
        </div>
      </form>
    </div>
  );
}
