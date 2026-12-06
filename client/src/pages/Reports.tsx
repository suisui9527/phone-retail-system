import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

function monthRange(): { fromMs: number; toMs: number } {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const to = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() - 1;
  return { fromMs: from, toMs: to };
}

export default function ReportsPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('sales');
  return (
    <div>
      <h1 className="page-title">报表</h1>
      <p className="page-sub">销售分析、销售明细、进销存、自定义报表与增值业务。金额均为元；考核毛利按服务端口径展示。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'sales', label: '销售分析' },
          { key: 'detail', label: '销售明细' },
          { key: 'inventory', label: '进销存' },
          { key: 'custom', label: '自定义报表' },
          { key: 'value', label: '增值与其他' },
        ]}
      />
      {tab === 'sales' && <SalesReport storeId={props.storeId} />}
      {tab === 'detail' && <SalesDetail storeId={props.storeId} />}
      {tab === 'inventory' && <InventoryReport storeId={props.storeId} />}
      {tab === 'custom' && <CustomReports toast={props.toast} storeId={props.storeId} />}
      {tab === 'value' && <ValueAdded storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 销售分析 ---------------- */

function SalesReport(props: { storeId: string }) {
  const [report, setReport] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  useEffect(() => {
    setLoading(true);
    setError('');
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    const toMs = new Date(`${to}T23:59:59`).getTime();
    apiRaw
      .get<R>(`/api/reports/get-sales-report${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, fromMs, toMs })}`)
      .then((r) => setReport(r))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId, from, to]);
  if (loading) return <div className="empty">正在加载销售分析…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!report) return <div className="empty">暂无销售数据。</div>;
  const summary = (report.summary ?? {}) as R;
  const byStore = arrOf(report, 'by_store', 'byStore');
  const byStaff = arrOf(report, 'by_staff', 'byStaff');
  const byBrand = arrOf(report, 'by_brand', 'byBrand');
  const byCategory = arrOf(report, 'by_category', 'byCategory');
  const hot = arrOf(report, 'hot_products', 'hotProducts');
  const bands = arrOf(report, 'price_bands', 'priceBands');
  const comparison = (report.comparison ?? {}) as R;
  return (
    <div>
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <Stats
        items={[
          { label: '销售额', value: fmtMoney(num(summary, 'sales_cents', 'salesYuan')) },
          { label: '订单数', value: String(num(summary, 'order_count', 'orderCount')) },
          { label: '考核毛利', value: fmtMoney(num(summary, 'assess_gross_cents', 'assessGrossYuan')) },
          { label: '考核毛利（考核成本口径）', value: fmtMoney(num(summary, 'eval_gross_cents', 'evalGrossYuan')) },
          { label: '实际毛利', value: fmtMoney(num(summary, 'gross_cents', 'grossYuan')) },
          { label: '考核成本', value: fmtMoney(num(summary, 'assess_cost_cents', 'assessCostYuan')) },
          { label: '赠品成本', value: fmtMoney(num(summary, 'gift_cost_cents', 'giftCostYuan')) },
          { label: '优惠承担', value: fmtMoney(num(summary, 'burden_cents', 'burdenYuan')) },
        ]}
      />
      {num(comparison, 'sales_cents', 'salesYuan') > 0 && (
        <p className="muted small">对比期销售额：{fmtMoney(num(comparison, 'sales_cents', 'salesYuan'))}</p>
      )}
      {byStore.length > 0 && (
        <>
          <h2 className="section-title">按门店</h2>
          <Tbl
            cols={[
              { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName', 'key', 'label')}</span> },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
              { label: '订单数', render: (r) => String(num(r, 'order_count', 'orderCount')) },
              { label: '考核毛利', num: true, render: (r) => yuanOf(r, 'assess_gross_cents', 'assessGrossYuan') },
              { label: '考核毛利（考核成本口径）', num: true, render: (r) => yuanOf(r, 'eval_gross_cents', 'evalGrossYuan') },
            ]}
            rows={byStore}
          />
        </>
      )}
      {byStaff.length > 0 && (
        <>
          <h2 className="section-title">按店员</h2>
          <Tbl
            cols={[
              { label: '店员', render: (r) => <span className="bold">{str(r, 'staff_name', 'staffName', 'key', 'label')}</span> },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
              { label: '订单数', render: (r) => String(num(r, 'order_count', 'orderCount')) },
              { label: '考核毛利', num: true, render: (r) => yuanOf(r, 'assess_gross_cents', 'assessGrossYuan') },
            ]}
            rows={byStaff}
          />
        </>
      )}
      {byBrand.length > 0 && (
        <>
          <h2 className="section-title">按品牌</h2>
          <Tbl
            cols={[
              { label: '品牌', render: (r) => <span className="bold">{str(r, 'brand', 'key', 'label')}</span> },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
              { label: '销量', render: (r) => String(num(r, 'qty', 'count')) },
            ]}
            rows={byBrand}
          />
        </>
      )}
      {byCategory.length > 0 && (
        <>
          <h2 className="section-title">按品类</h2>
          <Tbl
            cols={[
              { label: '品类', render: (r) => <span className="bold">{str(r, 'category', 'key', 'label')}</span> },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
              { label: '销量', render: (r) => String(num(r, 'qty', 'count')) },
            ]}
            rows={byCategory}
          />
        </>
      )}
      {hot.length > 0 && (
        <>
          <h2 className="section-title">热销商品（前 50）</h2>
          <Tbl
            cols={[
              { label: '商品', render: (r) => <span className="bold">{str(r, 'product_name', 'productName', 'name')}</span> },
              { label: '销量', render: (r) => String(num(r, 'qty', 'count')) },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
            ]}
            rows={hot}
          />
        </>
      )}
      {bands.length > 0 && (
        <>
          <h2 className="section-title">价位段</h2>
          <Tbl
            cols={[
              { label: '价位段', render: (r) => <span className="bold">{str(r, 'band', 'label', 'key')}</span> },
              { label: '单数', render: (r) => String(num(r, 'count', 'order_count')) },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
            ]}
            rows={bands}
          />
        </>
      )}
      {byStore.length === 0 && byStaff.length === 0 && hot.length === 0 && (
        <p className="muted small">所选时间段暂无销售汇总数据。</p>
      )}
      {str(report, 'note') && <p className="muted small">{str(report, 'note')}</p>}
    </div>
  );
}

/* ---------------- 销售明细 ---------------- */

function SalesDetail(props: { storeId: string }) {
  const [orders, setOrders] = useState<R[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    setLoading(true);
    setError('');
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    const toMs = new Date(`${to}T23:59:59`).getTime();
    apiRaw
      .get<R>(`/api/reports/get-sales-detail${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, fromMs, toMs, limit: 200 })}`)
      .then((r) => {
        setOrders(arrOf(r, 'orders'));
        setTotalCount(num(r, 'total_count', 'totalCount'));
        setNote(str(r, 'note'));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId, from, to]);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <span className="muted small">共 {totalCount} 单 · 点击单号展开商品行</span>
      </div>
      {note && <p className="muted small">{note}</p>}
      {loading ? (
        <div className="empty">正在加载明细…</div>
      ) : orders.length === 0 ? (
        <div className="empty">所选时间段暂无销售明细。</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th>
                <th>时间</th>
                <th>门店</th>
                <th>店员</th>
                <th className="num">金额</th>
                <th className="num">考核毛利</th>
                <th>业务类型</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o, i) => {
                const open = expanded === str(o, 'id', 'order_no');
                const items = arrOf(o, 'items');
                return (
                  <tr key={str(o, 'id') || i}>
                    <td colSpan={7} style={{ padding: 0 }}>
                      <button
                        type="button"
                        onClick={() => setExpanded(open ? null : str(o, 'id', 'order_no'))}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', width: '100%', textAlign: 'left', padding: 0 }}
                      >
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                          <tbody>
                            <tr>
                              <td style={{ color: '#c8102e', fontWeight: 600 }}>{str(o, 'order_no', 'orderNo') || '—'}</td>
                              <td>{dt(str(o, 'created_at', 'createdAt'))}</td>
                              <td>{str(o, 'store_name', 'storeName') || '—'}</td>
                              <td>{str(o, 'staff_name', 'staffName') || '—'}</td>
                              <td className="num bold">{fmtMoney(num(o, 'total_cents', 'totalYuan'))}</td>
                              <td className="num">{fmtMoney(num(o, 'assess_gross_cents', 'assessGrossYuan'))}</td>
                              <td>{str(o, 'biz_type', 'bizType') || '—'}</td>
                            </tr>
                            {open && (
                              <tr>
                                <td colSpan={7} style={{ background: '#fafafa' }}>
                                  {items.length === 0 ? (
                                    <p className="muted small">无商品行。</p>
                                  ) : (
                                    <ul style={{ margin: '4px 0', paddingLeft: 18, lineHeight: 1.8 }}>
                                      {items.map((it, j) => (
                                        <li key={j}>
                                          {str(it, 'name')} × {num(it, 'qty')} · 单价 {fmtMoney(num(it, 'price_cents', 'priceYuan'))}
                                          {str(it, 'imei') ? <span className="muted small">（IMEI：{str(it, 'imei')}）</span> : null}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 进销存 ---------------- */

function InventoryReport(props: { storeId: string }) {
  const [report, setReport] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  useEffect(() => {
    setLoading(true);
    setError('');
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    const toMs = new Date(`${to}T23:59:59`).getTime();
    apiRaw
      .get<R>(`/api/reports/get-inventory-report${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, fromMs, toMs, dayFromMs: fromMs, dayToMs: toMs })}`)
      .then((r) => setReport(r))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId, from, to]);
  if (loading) return <div className="empty">正在加载进销存报表…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!report) return <div className="empty">暂无进销存数据。</div>;
  const stockDaily = arrOf(report, 'stock_daily', 'stockDaily');
  const recycleDaily = arrOf(report, 'recycle_daily', 'recycleDaily');
  const storeSales = arrOf(report, 'store_stock_sales', 'storeStockSales');
  const purchase = (report.purchase_stats ?? report.purchaseStats ?? {}) as R;
  const purchaseDetail = arrOf(purchase, 'detail');
  return (
    <div>
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <Stats
        items={[
          { label: '采购单数', value: String(num(purchase, 'count')) },
          { label: '采购数量', value: String(num(purchase, 'qty')) },
          { label: '采购总成本', value: fmtMoney(num(purchase, 'total_cost_cents', 'totalCostYuan')) },
        ]}
      />
      <h2 className="section-title">库存日报</h2>
      <Tbl
        cols={[
          { label: '日期', render: () => `${from} ~ ${to}` },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '期初', render: (r) => String(num(r, 'open_qty', 'opening_qty')) },
          { label: '入库', render: (r) => String(num(r, 'in_qty', 'inQty')) },
          { label: '出库', render: (r) => String(num(r, 'out_qty', 'outQty')) },
          { label: '期末', render: (r) => String(num(r, 'close_qty', 'closing_qty')) },
        ]}
        rows={stockDaily}
        emptyText="所选日期暂无库存日报。"
      />
      <h2 className="section-title">回收库存日报</h2>
      <Tbl
        cols={[
          { label: '日期', render: () => `${from} ~ ${to}` },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '期初', render: (r) => String(num(r, 'open_qty', 'opening_qty')) },
          { label: '入库', render: (r) => String(num(r, 'in_qty', 'inQty')) },
          { label: '出库', render: (r) => String(num(r, 'out_qty', 'outQty')) },
          { label: '期末', render: (r) => String(num(r, 'close_qty', 'closing_qty')) },
        ]}
        rows={recycleDaily}
        emptyText="所选日期暂无回收库存日报。"
      />
      {str(report, 'recycle_note') && <p className="muted small">{str(report, 'recycle_note')}</p>}
      <h2 className="section-title">门店库存销量对照</h2>
      <Tbl
        cols={[
          { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
          { label: '库存量', render: (r) => String(num(r, 'stock_qty', 'stockQty')) },
          { label: '销量', render: (r) => String(num(r, 'sales_qty', 'salesQty')) },
          { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
        ]}
        rows={storeSales}
        emptyText="暂无门店库存销量对照数据。"
      />
      <h2 className="section-title">采购明细</h2>
      <Tbl
        cols={[
          { label: '供应商', render: (r) => str(r, 'supplier') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'total_cost_cents', 'totalCostYuan') },
        ]}
        rows={purchaseDetail}
        emptyText="所选时间段暂无采购明细。"
      />
    </div>
  );
}

/* ---------------- 自定义报表 ---------------- */

const METRICS = ['sales', 'qty', 'gross', 'avg'] as const;
const METRIC_LABEL: Record<string, string> = { sales: '销售额', qty: '销量', gross: '毛利', avg: '均价' };
const DIMENSIONS = ['store', 'day', 'week', 'month', 'brand', 'category', 'staff'] as const;
const DIM_LABEL: Record<string, string> = {
  store: '门店', day: '按日', week: '按周', month: '按月', brand: '品牌', category: '品类', staff: '店员',
};

function CustomReports(props: { storeId: string; toast: (m: string) => void }) {
  const [configs, setConfigs] = useState<R[]>([]);
  const [statItems, setStatItems] = useState<R[]>([]);
  const [groups, setGroups] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [showStatItem, setShowStatItem] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [runDim, setRunDim] = useState('store');
  const [runResult, setRunResult] = useState<R | null>(null);
  const [runNote, setRunNote] = useState('');
  const [taskGroupId, setTaskGroupId] = useState('');
  const [taskDim, setTaskDim] = useState('store');
  const [taskResult, setTaskResult] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [c, s, g] = await Promise.all([
        apiRaw.get<R>('/api/reports/list-report-configs'),
        apiRaw.get<R>('/api/reports/list-report-stat-items'),
        apiRaw.get<R>('/api/reports/list-report-groups'),
      ]);
      setConfigs(arrOf(c, 'configs'));
      setStatItems(arrOf(s, 'items', 'stat_items'));
      setGroups(arrOf(g, 'groups'));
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
  const runCustom = async () => {
    try {
      const { fromMs, toMs } = monthRange();
      const res = await apiRaw.post<R>('/api/reports/run-custom-report', {
        dimension: runDim,
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        fromMs, toMs,
      });
      setRunResult(res);
      setRunNote(str(res, 'note'));
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const runTask = async () => {
    if (!taskGroupId) {
      toast('请先选择报表配置');
      return;
    }
    try {
      const { fromMs, toMs } = monthRange();
      const res = await apiRaw.post<R>('/api/reports/run-task-report', {
        groupId: taskGroupId, dimension: taskDim,
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        fromMs, toMs,
      });
      setTaskResult(res);
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const deleteConfig = async (c: R) => {
    if (!window.confirm('确认删除这条自定义报表配置吗？')) return;
    try {
      await apiRaw.post('/api/reports/delete-report-config', { id: str(c, 'id') });
      toast('已删除');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const deleteStatItem = async (it: R) => {
    if (!window.confirm('确认删除这条统计项吗？关联的报表配置将同步移除它。')) return;
    try {
      await apiRaw.post('/api/reports/delete-report-stat-item', { id: str(it, 'id') });
      toast('已删除');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const deleteGroup = async (g: R) => {
    if (!window.confirm('确认删除这条任务式报表配置吗？统计项本身不受影响。')) return;
    try {
      await apiRaw.post('/api/reports/delete-report-group', { id: str(g, 'id') });
      toast('已删除');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const runRows = runResult ? arrOf(runResult, 'rows') : [];
  const taskCols = taskResult ? arrOf(taskResult, 'columns') : [];
  const taskRows = taskResult ? arrOf(taskResult, 'rows') : [];
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>自定义报表（维度配置）</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowConfig(true)}>新增配置</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无自定义报表配置。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '维度', render: (r) => DIM_LABEL[str(r, 'dimension')] || str(r, 'dimension') || '—' },
          { label: '指标', render: (r) => (arrOf(r, 'metrics') as unknown[]).map((m) => METRIC_LABEL[String(m)] || String(m)).join('、') || '—' },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void deleteConfig(r)}>删除</button>
            ),
          },
        ]}
        rows={configs}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>按维度生成（本月）</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 150 }} value={runDim} onChange={(e) => setRunDim(e.target.value)}>
          {DIMENSIONS.map((d) => (
            <option key={d} value={d}>{DIM_LABEL[d]}</option>
          ))}
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => void runCustom()}>生成报表</button>
      </div>
      {runResult && (
        <>
          {runNote && <p className="muted small">{runNote}</p>}
          <Tbl
            cols={[
              { label: '维度', render: (r) => <span className="bold">{str(r, 'label', 'key', 'name')}</span> },
              { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
              { label: '销量', render: (r) => String(num(r, 'qty', 'count')) },
              { label: '毛利', num: true, render: (r) => yuanOf(r, 'gross_cents', 'grossYuan') },
              { label: '单均价', num: true, render: (r) => yuanOf(r, 'avg_order_cents', 'avgYuan') },
            ]}
            rows={runRows}
            emptyText="本月该维度暂无数据。"
          />
        </>
      )}
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>任务式统计项</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowStatItem(true)}>新增统计项</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无任务式统计项。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '指标', render: (r) => str(r, 'metric_label', 'metricLabel') || str(r, 'metric') || '—' },
          { label: '关联报表', render: (r) => (arrOf(r, 'linked_report_names') as unknown[]).join('、') || '—' },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void deleteStatItem(r)}>删除</button>
            ),
          },
        ]}
        rows={statItems}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>任务式报表配置</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowGroup(true)}>新增报表配置</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无任务式报表配置。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '关联统计项', render: (r) => (arrOf(r, 'stat_item_names') as unknown[]).join('、') || `${(arrOf(r, 'stat_item_ids') as unknown[]).length} 项` },
          { label: '启用', render: (r) => (r.active === false ? '停用' : '启用') },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void deleteGroup(r)}>删除</button>
            ),
          },
        ]}
        rows={groups}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>生成任务式报表（本月）</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 220 }} value={taskGroupId} onChange={(e) => setTaskGroupId(e.target.value)}>
          <option value="">选择报表配置</option>
          {groups.map((g) => (
            <option key={str(g, 'id')} value={str(g, 'id')}>{str(g, 'name')}</option>
          ))}
        </select>
        <select className="select" style={{ maxWidth: 140 }} value={taskDim} onChange={(e) => setTaskDim(e.target.value)}>
          {['region', 'sub_region', 'store', 'staff'].map((d) => (
            <option key={d} value={d}>{d === 'region' ? '大区' : d === 'sub_region' ? '小区' : d === 'store' ? '门店' : '员工'}</option>
          ))}
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => void runTask()}>生成</button>
      </div>
      {taskResult && (
        <>
          <p className="muted small">{str(taskResult, 'group_name', 'groupName')} · {str(taskResult, 'note') || ''}</p>
          <Tbl
            cols={[
              { label: '维度', render: (r) => <span className="bold">{str(r, 'label', 'key')}</span> },
              ...taskCols.map((c, idx) => ({
                label: str(c, 'name') || `统计项 ${idx + 1}`,
                num: true,
                render: (r: R) => String(((r.values as unknown[]) || [])[idx] ?? '—'),
              })),
            ]}
            rows={taskRows}
            emptyText="本月该维度暂无数据。"
          />
        </>
      )}
      {showConfig && (
        <ReportConfigForm
          onClose={() => setShowConfig(false)}
          onSaved={async () => {
            setShowConfig(false);
            toast('配置已保存');
            await load();
          }}
        />
      )}
      {showStatItem && (
        <StatItemForm
          onClose={() => setShowStatItem(false)}
          onSaved={async () => {
            setShowStatItem(false);
            toast('统计项已保存');
            await load();
          }}
        />
      )}
      {showGroup && (
        <ReportGroupForm
          items={statItems}
          onClose={() => setShowGroup(false)}
          onSaved={async () => {
            setShowGroup(false);
            toast('报表配置已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ReportConfigForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [dimension, setDimension] = useState('store');
  const [metrics, setMetrics] = useState<string[]>(['sales']);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toggleMetric = (m: string) => {
    setMetrics((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写配置名称');
      return;
    }
    if (metrics.length === 0) {
      setError('至少选择一个指标');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/reports/save-report-config', { name: name.trim(), dimension, metrics });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增自定义报表配置" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：门店月报" />
        </div>
        <div className="field">
          <label>维度</label>
          <select className="select" value={dimension} onChange={(e) => setDimension(e.target.value)}>
            {DIMENSIONS.map((d) => (
              <option key={d} value={d}>{DIM_LABEL[d]}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>指标（可多选）</label>
          <div className="inline-row">
            {METRICS.map((m) => (
              <label key={m} className="small">
                <input type="checkbox" checked={metrics.includes(m)} onChange={() => toggleMetric(m)} /> {METRIC_LABEL[m]}
              </label>
            ))}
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

function StatItemForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [metric, setMetric] = useState('sales_amount');
  const [syncToTask, setSyncToTask] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写统计项名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/reports/save-report-stat-item', {
        name: name.trim(), metric, syncToTask,
        orderSource: '', activityType: '', productType: '',
        excludeStaff: '', excludePointsOnly: false, excludeCoupon: false, excludeRefund: false,
        statTag: '', category: '', brand: '', productIds: '', skuIds: '', excludeProductIds: '', excludeSkuIds: '',
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增任务式统计项" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：本月手机销售额" />
        </div>
        <div className="field">
          <label>指标</label>
          <select className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
            {['sales_amount', 'sales_count', 'gross_amount', 'avg_price', 'qty', 'member_count', 'new_member_count', 'points_used', 'coupon_discount', 'tradein_count', 'booking_count', 'refund_amount', 'gift_cost'].map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label><input type="checkbox" checked={syncToTask} onChange={(e) => setSyncToTask(e.target.checked)} /> 同步至任务项</label>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ReportGroupForm(props: { items: R[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写报表配置名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/reports/save-report-group', { name: name.trim(), active, statItemIds: selected });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增任务式报表配置" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>关联统计项（最多 30 个）</label>
          {props.items.length === 0 ? (
            <p className="muted small">暂无统计项，请先新增统计项。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
              {props.items.map((it) => (
                <label key={str(it, 'id')} className="small">
                  <input type="checkbox" checked={selected.includes(str(it, 'id'))} onChange={() => toggle(str(it, 'id'))} /> {str(it, 'name')}
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="field">
          <label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> 启用</label>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 增值与其他 ---------------- */

/** 维修单状态中文映射（与售后页 AS_STATUS 同口径） */
const REPAIR_STATUS: Record<string, string> = {
  pending_check: '待检测', pending_quote: '待报价', pending_repair: '待维修', repairing: '维修中',
  pending_pickup: '待取机', done: '已完成', cancelled: '已取消',
};

function ValueAdded(props: { storeId: string }) {
  const [value, setValue] = useState<R | null>(null);
  const [extras, setExtras] = useState<R | null>(null);
  const [repair, setRepair] = useState<R | null>(null);
  const [inspection, setInspection] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  useEffect(() => {
    setLoading(true);
    setError('');
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    const toMs = new Date(`${to}T23:59:59`).getTime();
    const q = qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, fromMs, toMs });
    Promise.all([
      apiRaw.get<R>(`/api/reports/get-value-added-report${q}`),
      apiRaw.get<R>(`/api/reports/get-sales-extras${q}`),
      apiRaw.get<R>(`/api/reports/get-repair-detail-report${q}`),
      apiRaw.get<R>(`/api/reports/get-inspection-report${q}`),
    ])
      .then(([v, e, rp, ins]) => {
        setValue(v);
        setExtras(e);
        setRepair(rp);
        setInspection(ins);
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId, from, to]);
  if (loading) return <div className="empty">正在加载…</div>;
  if (error) return <div className="error-box">{error}</div>;
  const rows = value ? arrOf(value, 'rows') : [];
  const gifts = extras ? (extras.gifts as R | undefined) : undefined;
  const giftRows = gifts ? arrOf(gifts, 'rows') : [];
  const services = extras ? (extras.services as R | undefined) : undefined;
  const serviceRows = services ? arrOf(services, 'rows') : [];
  const repairRows = repair ? arrOf(repair, 'rows') : [];
  const inspectionRows = inspection ? arrOf(inspection, 'rows') : [];
  const inspectionTableRows: R[] = inspectionRows.length > 0 && inspection
    ? [...inspectionRows, { store_name: '合计', should: num(inspection, 'total_should'), done: num(inspection, 'total_done'), pending: num(inspection, 'total_pending') } as R]
    : [];
  return (
    <div>
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <h2 className="section-title">增值业务分析（搭售服务 / 配件）</h2>
      <Tbl
        cols={[
          { label: '主商品', render: (r) => <span className="bold">{str(r, 'product_name', 'productName', 'name')}</span> },
          { label: '主商品销售额', num: true, render: (r) => yuanOf(r, 'main_sales_cents', 'mainSalesYuan') },
          { label: '搭售金额', num: true, render: (r) => yuanOf(r, 'attach_cents', 'attachYuan') },
          { label: '搭售占比', render: (r) => `${num(r, 'attach_ratio_pct', 'attachRatioPct')}%` },
          { label: '裸单数', render: (r) => String(num(r, 'naked_orders', 'bareCount')) },
          { label: '连带回收', render: (r) => String(num(r, 'tradein_count', 'tradeInCount')) },
        ]}
        rows={rows}
        emptyText="所选时间段暂无增值业务数据。"
      />
      <h2 className="section-title">赠品明细</h2>
      <p className="muted small">共 {num(gifts, 'row_count', 'rowCount')} 条，{num(gifts, 'qty')} 件。</p>
      <Tbl
        cols={[
          { label: '赠品', render: (r) => <span className="bold">{str(r, 'product_name', 'productName', 'name')}</span> },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'cost_cents', 'costYuan') },
          { label: '单号', render: (r) => str(r, 'order_no', 'orderNo') || '—' },
        ]}
        rows={giftRows}
        emptyText="所选时间段暂无赠品。"
      />
      <h2 className="section-title">服务统计</h2>
      <p className="muted small">
        服务 {num(services, 'count')} 笔，金额 {fmtMoney(num(services, 'amount_cents', 'amountYuan'))}，佣金 {fmtMoney(num(services, 'commission_cents', 'commissionYuan'))}。
      </p>
      <Tbl
        cols={[
          { label: '服务', render: (r) => <span className="bold">{str(r, 'biz_type', 'bizType', 'name')}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '佣金', num: true, render: (r) => yuanOf(r, 'commission_cents', 'commissionYuan') },
        ]}
        rows={serviceRows}
        emptyText="所选时间段暂无服务明细。"
      />
      <h2 className="section-title">维修明细</h2>
      <p className="muted small">
        共 {num(repair, 'total_count')} 单（汇总只计已完成维修单）：维修费用 {fmtMoney(num(repair, 'total_fee_cents'))}，配件成本 {fmtMoney(num(repair, 'total_parts_cost_cents'))}，毛利 {fmtMoney(num(repair, 'total_gross_cents'))}。
      </p>
      <Tbl
        cols={[
          { label: '单号', render: (r) => str(r, 'order_no', 'orderNo') || '—' },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          {
            label: '商品',
            render: (r) => (
              <span>
                <span className="bold">{str(r, 'product_name', 'productName')}</span>
                {str(r, 'imei') ? <span className="muted small">（IMEI：{str(r, 'imei')}）</span> : null}
                {str(r, 'customer_name', 'customerName') ? <span className="muted small"> · {str(r, 'customer_name', 'customerName')}</span> : null}
              </span>
            ),
          },
          { label: '故障', render: (r) => str(r, 'fault_type', 'faultType') || '—' },
          { label: '费用', num: true, render: (r) => yuanOf(r, 'fee_cents', 'feeYuan') },
          { label: '配件成本', num: true, render: (r) => yuanOf(r, 'parts_cost_cents', 'partsCostYuan') },
          { label: '毛利', num: true, render: (r) => yuanOf(r, 'gross_cents', 'grossYuan') },
          {
            label: '状态',
            render: (r) => (
              <span className={`tag${str(r, 'status') === 'done' ? ' tag-green' : str(r, 'status') === 'cancelled' ? ' tag-red' : ' tag-amber'}`}>
                {REPAIR_STATUS[str(r, 'status')] || str(r, 'status') || '—'}
              </span>
            ),
          },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={repairRows}
        emptyText="所选时间段暂无维修单。"
      />
      <h2 className="section-title">电子验机</h2>
      <Tbl
        cols={[
          { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName') || '—'}</span> },
          { label: '应验', render: (r) => String(num(r, 'should')) },
          { label: '已验', render: (r) => String(num(r, 'done')) },
          { label: '未验', render: (r) => String(num(r, 'pending')) },
        ]}
        rows={inspectionTableRows}
        emptyText="所选时间段暂无验机记录。"
      />
    </div>
  );
}
