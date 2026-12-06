import { useCallback, useEffect, useState } from 'react';
import api, { fmtInt, fmtMoney, type DashboardData } from '../api';
import { Empty } from '../components/ui';

export default function DashboardPage(props: { storeId: string; toast: (m: string) => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // 库存预警小卡（第十五批）：滞销 + 安全库存预警汇总
  const [alerts, setAlerts] = useState<{ stale_units: number; safety_items: number; total_alerts: number } | null>(null);

  useEffect(() => {
    api
      .inventoryAlerts(props.storeId)
      .then((r) => setAlerts(r.totals))
      .catch(() => setAlerts(null));
  }, [props.storeId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await api.dashboard(props.storeId);
      setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <div className="empty">正在加载…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <Empty text="暂无概览数据。" />;

  return (
    <div>
      <h1 className="page-title">概览</h1>
      <p className="page-sub">{props.storeId === 'all' ? '全部' : '当前门店'} · 今日与本月经营数据</p>

      <div className="kpi-grid">
        <Kpi label="今日销售额" value={fmtMoney(data.todaySales)} />
        <Kpi label="今日单数" value={fmtInt(data.todayOrders)} />
        <Kpi label="本月销售额" value={fmtMoney(data.monthSales)} />
        <Kpi label="库存成本总值" value={fmtMoney(data.stockValue)} />
        <Kpi label="在库件数" value={fmtInt(data.inStockUnits)} />
        <Kpi label="在售商品" value={fmtInt(data.onSaleProducts)} />
        <Kpi label="会员总数" value={fmtInt(data.memberCount)} />
      </div>

      {alerts && alerts.total_alerts > 0 && (
        <div className="card">
          <h3 style={{ marginBottom: 12 }}>库存预警</h3>
          <p style={{ margin: 0 }}>
            当前共有 <span className="red bold">{alerts.total_alerts}</span> 项预警：滞销库存 {alerts.stale_units} 台/件、安全库存不足 {alerts.safety_items} 项。
            <span className="muted">详情见「库存 → 库存预警」。</span>
          </p>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginBottom: 12 }}>低库存提醒（≤ 2 件）</h3>
        {!data.lowStock || data.lowStock.length === 0 ? (
          <Empty text="暂无低库存商品。" />
        ) : (
          <div className="low-stock-list">
            {data.lowStock.map((row, i) => (
              <div className="low-stock-row" key={`${row.productName}-${row.storeName}-${i}`}>
                <span>
                  {row.productName}
                  <span className="muted"> · {row.storeName}</span>
                </span>
                <span className="red bold">仅剩 {row.qty} 件</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Kpi(props: { label: string; value: string }) {
  return (
    <div className="kpi">
      <div className="label">{props.label}</div>
      <div className="value">{props.value}</div>
    </div>
  );
}
