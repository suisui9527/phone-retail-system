import { useCallback, useEffect, useState } from 'react';
import api, { fmtInt, fmtMoney, type DashboardData } from '../api';
import { Empty } from '../components/ui';

export default function DashboardPage(props: { storeId: string; toast: (m: string) => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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
