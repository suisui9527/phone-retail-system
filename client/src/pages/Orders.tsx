import { useCallback, useEffect, useMemo, useState } from 'react';
import api, { asArray, fmtMoney, type Order } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

export default function OrdersPage(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [staffFilter, setStaffFilter] = useState('all');
  const { toast, node: toastNode } = useToast();

  const staffOptions = useMemo(
    () =>
      Array.from(
        new Map(
          list
            .filter((o) => o.staffName)
            .map((o) => [o.staffName as string, { staffName: o.staffName as string, staffCode: o.staffCode }]),
        ).values(),
      ).sort((a, b) => a.staffName.localeCompare(b.staffName, 'zh-CN')),
    [list],
  );
  const visibleList = staffFilter === 'all' ? list : list.filter((o) => o.staffName === staffFilter);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setList(asArray<Order>(await api.orders(props.storeId)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '订单加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const isPaid = (o: Order) => {
    const s = String(o.status || '');
    return s === 'paid' || s === '已付款' || s === 'completed' || s === '已完成' || s === '';
  };
  const isVoided = (o: Order) => {
    const s = String(o.status || '');
    return s === 'void' || s === 'voided' || s === '已作废' || s === 'cancelled';
  };
  const orderTotal = (o: Order) => o.total ?? o.amount ?? 0;

  const doVoid = async () => {
    if (!voiding) return;
    setBusy(true);
    try {
      await api.voidOrder(voiding.id);
      toast('订单已作废（退货）');
      setVoiding(null);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : '作废失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h1 className="page-title">订单</h1>
      <p className="page-sub">{props.storeId === 'all' ? '全部' : '当前门店'} · 点击单号展开明细</p>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <label className="muted small" htmlFor="orders-staff">按店员筛选</label>
        <select
          id="orders-staff"
          className="select"
          style={{ maxWidth: 180 }}
          value={staffFilter}
          onChange={(e) => setStaffFilter(e.target.value)}
        >
          <option value="all">全部店员</option>
          {staffOptions.map((s) => (
            <option key={s.staffName} value={s.staffName}>
              {s.staffName}
              {s.staffCode ? `（${s.staffCode}）` : ''}
            </option>
          ))}
        </select>
        {staffFilter !== 'all' && (
          <span className="small muted">共 {visibleList.length} 单</span>
        )}
      </div>
      {loading ? (
        <div className="empty">正在加载订单…</div>
      ) : visibleList.length === 0 ? (
        <Empty text="暂无订单。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th>
                <th>时间</th>
                <th>门店</th>
                <th>会员</th>
                <th>店员</th>
                <th>支付方式</th>
                <th className="num">金额</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleList.map((o, i) => {
                const open = expanded === o.id;
                const no = o.orderNo || o.id;
                return (
                  <>
                    <tr key={o.id || i}>
                      <td>
                        <button
                          type="button"
                          onClick={() => setExpanded(open ? null : o.id)}
                          style={{ background: 'none', border: 'none', color: '#c8102e', cursor: 'pointer', fontWeight: 600, padding: 0 }}
                        >
                          {no}
                        </button>
                      </td>
                      <td>{o.createdAt || '—'}</td>
                      <td>{o.storeName || '—'}</td>
                      <td>{o.memberName || o.memberPhone || '—'}</td>
                      <td>
                        {o.staffName || '—'}
                        {o.staffCode ? <span className="muted small">（{o.staffCode}）</span> : ''}
                      </td>
                      <td>{o.payMethod || '—'}</td>
                      <td className="num bold">{fmtMoney(orderTotal(o))}</td>
                      <td>
                        {isVoided(o) ? (
                          <span className="tag">已作废</span>
                        ) : isPaid(o) ? (
                          <span className="tag tag-green">已付款</span>
                        ) : (
                          <span className="tag tag-amber">{o.status || '未知'}</span>
                        )}
                      </td>
                      <td>
                        {isPaid(o) && !isVoided(o) && (
                          <button className="btn btn-sm" type="button" onClick={() => setVoiding(o)}>
                            作废此单（退货）
                          </button>
                        )}
                      </td>
                    </tr>
                    {open && (
                      <tr key={`${o.id}-detail`}>
                        <td colSpan={9} style={{ background: '#fafafa' }}>
                          {(o.items || []).length === 0 ? (
                            <p className="muted small">无明细。</p>
                          ) : (
                            <ul style={{ margin: '4px 0', paddingLeft: 18, lineHeight: 1.8 }}>
                              {(o.items || []).map((it, j) => (
                                <li key={j}>
                                  {it.productName || it.productId}
                                  {it.spec ? ` · ${it.spec}` : ''} × {it.qty} · 单价 {fmtMoney(it.price)} · 小计{' '}
                                  {fmtMoney(it.price * it.qty)}
                                  {it.serial && <span className="muted small">（IMEI：{it.serial}）</span>}
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {voiding && (
        <Modal title="作废此单（退货）" onClose={() => setVoiding(null)}>
          <p style={{ lineHeight: 1.7 }}>
            确认作废订单 <strong>{voiding.orderNo || voiding.id}</strong> 吗？
            <br />
            金额 {fmtMoney(orderTotal(voiding))}，作废后将按退货处理。
          </p>
          <div className="form-actions">
            <button className="btn" type="button" onClick={() => setVoiding(null)}>
              取消
            </button>
            <button className="btn btn-red" type="button" onClick={() => void doVoid()} disabled={busy}>
              {busy ? '处理中…' : '确认作废'}
            </button>
          </div>
        </Modal>
      )}
      {toastNode}
    </div>
  );
}
