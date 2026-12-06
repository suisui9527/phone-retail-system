import { useEffect, useState } from 'react';
import api, { asArray, type AuthUser, type Store } from '../api';
import { safeStorage } from '../lib/safeStorage';
import { useToast } from '../components/ui';
import DashboardPage from './Dashboard';
import PosPage from './Pos';
import InventoryPage from './Inventory';
import ProductsPage from './Products';
import MembersPage from './Members';
import OrdersPage from './Orders';
import ManagePage from './Manage';
import FinancePage from './Finance';
import RecyclePage from './Recycle';
import CarrierPage from './Carrier';
import ReportsPage from './Reports';
import SubsidyPage from './Subsidy';
import DistributionPage from './Distribution';
import MarketingPage from './Marketing';
import OpsPage from './Ops';
import AssetsPage from './Assets';
import AftersalesPage from './Aftersales';

export type MainTab =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'products'
  | 'members'
  | 'orders'
  | 'manage'
  | 'finance'
  | 'recycle'
  | 'carrier'
  | 'reports'
  | 'subsidy'
  | 'distribution'
  | 'marketing'
  | 'ops'
  | 'assets'
  | 'aftersales';

const TABS: { key: MainTab; label: string; icon: string }[] = [
  { key: 'dashboard', label: '概览', icon: '▦' },
  { key: 'pos', label: '收银', icon: '¥' },
  { key: 'inventory', label: '库存', icon: '▤' },
  { key: 'products', label: '商品', icon: '▣' },
  { key: 'members', label: '会员', icon: '◉' },
  { key: 'orders', label: '订单', icon: '☰' },
  { key: 'manage', label: '管理', icon: '⚙' },
  { key: 'finance', label: '财务', icon: '💰' },
  { key: 'recycle', label: '回收', icon: '↺' },
  { key: 'carrier', label: '运营商', icon: '📱' },
  { key: 'reports', label: '报表', icon: '▧' },
  { key: 'subsidy', label: '国补', icon: '◎' },
  { key: 'distribution', label: '分销', icon: '⇄' },
  { key: 'marketing', label: '营销', icon: '✦' },
  { key: 'ops', label: '运营', icon: '✎' },
  { key: 'assets', label: '资产', icon: '▣' },
  { key: 'aftersales', label: '售后', icon: '⚒' },
];

const STORE_KEY = 'pr-selected-store';

export default function Workbench(props: {
  user: AuthUser;
  viewingTenant: string | null;
  onLogout: () => void;
  onExitView: () => Promise<void>;
}) {
  const isStoreAdmin = props.user.role === 'store_admin';
  const perms = props.user.permissions || null;
  const baseTabs = isStoreAdmin
    ? TABS.filter((t) => ['pos', 'inventory', 'orders', 'members'].includes(t.key))
    : TABS;
  // 角色矩阵（第七批）：绑了角色的账号只显示有权模块页签
  const visibleTabs = perms ? baseTabs.filter((t) => perms.modules[t.key] !== false) : baseTabs;
  const [tab, setTab] = useState<MainTab>('pos');
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState<string>(() => safeStorage.get(STORE_KEY) || 'all');
  const [storesError, setStoresError] = useState('');
  const { toast, node: toastNode } = useToast();

  useEffect(() => {
    let alive = true;
    api
      .stores()
      .then((s) => {
        if (!alive) return;
        const list = asArray<Store>(s);
        setStores(list);
        // 之前选中的门店不存在时，回落到全部
        setStoreId((cur) => {
          if (cur === 'all') return cur;
          if (list.some((x) => x.id === cur)) return cur;
          return 'all';
        });
      })
      .catch((e: unknown) => {
        if (alive) setStoresError(e instanceof Error ? e.message : '门店列表加载失败');
      });
    return () => {
      alive = false;
    };
  }, []);

  const changeStore = (id: string) => {
    setStoreId(id);
    safeStorage.set(STORE_KEY, id);
  };

  // 门店账号：门店锁定为绑定门店，不读本地存储、不允许切换
  useEffect(() => {
    if (isStoreAdmin && props.user.storeId) setStoreId(props.user.storeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStoreAdmin, props.user.storeId]);

  // 当前页签被角色矩阵隐藏时，回落到第一个可见页签
  useEffect(() => {
    if (visibleTabs.length && !visibleTabs.some((t) => t.key === tab)) setTab(visibleTabs[0].key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleTabs.map((t) => t.key).join(','), tab]);

  // 门店账号可达门店（本店 + 额外授权门店，第七批）
  const allowedStoreIds = isStoreAdmin
    ? [props.user.storeId || '', ...(props.user.extraStoreIds || [])].filter(Boolean)
    : null;
  const allowedStores = allowedStoreIds ? stores.filter((s) => allowedStoreIds.includes(s.id)) : stores;

  const tenantName = props.user.tenantName || '商户';
  const currentStoreName =
    storeId === 'all' ? '全部' : stores.find((s) => s.id === storeId)?.name || '全部';

  return (
    <div className="workbench">
      {props.viewingTenant && (
        <div className="view-banner">
          <span>超级管理员视角 · 正在查看 {tenantName} 商户</span>
          <div className="spacer" />
          <button
            className="btn btn-sm btn-dark"
            type="button"
            onClick={() => void props.onExitView()}
          >
            返回平台
          </button>
        </div>
      )}

      <header className="topbar">
        <div className="brand">
          手机零售<span className="dot"> · </span>销售系统
        </div>
        <select
          className="select top-select"
          value={tenantName}
          aria-label="商户"
          onChange={() => undefined}
          title="当前商户"
        >
          <option value={tenantName}>{tenantName}</option>
        </select>
        {isStoreAdmin ? (
          <select
            className="select top-select"
            value={storeId}
            aria-label="门店"
            onChange={(e) => changeStore(e.target.value)}
            disabled={allowedStores.length <= 1}
            title={allowedStores.length <= 1 ? '门店账号绑定门店' : '本店与授权门店可切换'}
          >
            {allowedStores.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
            {allowedStores.length === 0 && <option value={storeId}>{props.user.storeName || currentStoreName}</option>}
          </select>
        ) : (
          <select
            className="select top-select"
            value={storeId}
            aria-label="门店"
            onChange={(e) => changeStore(e.target.value)}
          >
            <option value="all">全部</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <div className="spacer" />
        <span className="muted small">{props.user.username}</span>
        <button className="btn btn-sm" type="button" onClick={props.onLogout}>
          退出
        </button>
      </header>

      {storesError && (
        <div style={{ padding: '10px 16px 0' }}>
          <div className="error-box">{storesError}</div>
        </div>
      )}

      <nav className="desktop-nav">
        {visibleTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={tab === t.key ? 'active' : ''}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className="page">
        {tab === 'dashboard' && <DashboardPage storeId={storeId} toast={toast} />}
        {tab === 'pos' && (
          <PosPage
            stores={isStoreAdmin ? allowedStores : stores}
            storeId={storeId}
            onStoreChange={changeStore}
            toast={toast}
          />
        )}
        {tab === 'inventory' && (
          <InventoryPage stores={stores} storeId={storeId} toast={toast} />
        )}
        {tab === 'products' && <ProductsPage />}
        {tab === 'members' && <MembersPage />}
        {tab === 'orders' && <OrdersPage storeId={storeId} toast={toast} />}
        {tab === 'manage' && (
          <ManagePage
            stores={stores}
            onStoresChange={(list) => setStores(list)}
            toast={toast}
            currentStoreName={currentStoreName}
          />
        )}
        {tab === 'finance' && <FinancePage storeId={storeId} toast={toast} />}
        {tab === 'recycle' && <RecyclePage storeId={storeId} toast={toast} />}
        {tab === 'carrier' && <CarrierPage storeId={storeId} toast={toast} />}
        {tab === 'reports' && <ReportsPage storeId={storeId} toast={toast} />}
        {tab === 'subsidy' && <SubsidyPage storeId={storeId} toast={toast} />}
        {tab === 'distribution' && <DistributionPage storeId={storeId} toast={toast} />}
        {tab === 'marketing' && <MarketingPage storeId={storeId} toast={toast} />}
        {tab === 'ops' && <OpsPage storeId={storeId} toast={toast} />}
        {tab === 'assets' && <AssetsPage storeId={storeId} toast={toast} />}
        {tab === 'aftersales' && <AftersalesPage storeId={storeId} toast={toast} />}
      </main>

      <nav className="bottom-nav" aria-label="主菜单">
        <div className="row">
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={tab === t.key ? 'active' : ''}
              onClick={() => setTab(t.key)}
            >
              <span className="ic">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>
      </nav>
      {toastNode}
    </div>
  );
}
