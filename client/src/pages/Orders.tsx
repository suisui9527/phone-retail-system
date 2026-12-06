import { useCallback, useEffect, useMemo, useState } from 'react';
import api, { asArray, fmtMoney, type Member, type Order, type Store } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

export default function OrdersPage(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<Order | null>(null);
  const [returning, setReturning] = useState<Order | null>(null);
  const [ops, setOps] = useState<{ void: boolean; refund: boolean }>({ void: true, refund: true });
  const [busy, setBusy] = useState(false);

  // 角色操作开关（第七批）：绑角色的账号按矩阵隐藏作废/退货入口（后端同步强制）
  useEffect(() => {
    api
      .authState()
      .then((s) => {
        const p = s.user?.permissions;
        if (p) setOps({ void: p.ops.void !== false, refund: p.ops.refund !== false });
      })
      .catch(() => undefined);
  }, []);
  const [staffFilter, setStaffFilter] = useState('all');
  const { toast, node: toastNode } = useToast();

  // 订单接口只返回 storeId / memberId（无门店名、会员名），前端拉一次映射表展示
  const [storeNames, setStoreNames] = useState<Map<string, string>>(new Map());
  const [memberNames, setMemberNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    api
      .stores()
      .then((ss) => setStoreNames(new Map(asArray<Store>(ss).map((s) => [s.id, s.name]))))
      .catch(() => undefined);
    api
      .members('')
      .then((ms) => setMemberNames(new Map(asArray<Member>(ms).map((m) => [m.id, `${m.name}（${m.phone}）`]))))
      .catch(() => undefined);
  }, []);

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
                      <td>{o.storeName || (o.storeId ? storeNames.get(o.storeId) : undefined) || '—'}</td>
                      <td>{o.memberName || o.memberPhone || (o.memberId ? memberNames.get(o.memberId) : undefined) || '—'}</td>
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
                          <>
                            {ops.refund && (
                              <>
                                <button className="btn btn-sm" type="button" onClick={() => setReturning(o)}>
                                  退货
                                </button>{' '}
                              </>
                            )}
                            {ops.void && (
                              <button className="btn btn-sm" type="button" onClick={() => setVoiding(o)}>
                                作废此单（退货）
                              </button>
                            )}
                          </>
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
                                  {!!it.returned_qty && (
                                    <span className="tag tag-amber" style={{ marginLeft: 6 }}>已退 {it.returned_qty}</span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          {(o.returns || []).length > 0 && (
                            <div style={{ marginTop: 6 }}>
                              <p className="small bold" style={{ margin: '4px 0' }}>退货记录</p>
                              <ul style={{ margin: '2px 0', paddingLeft: 18, lineHeight: 1.8 }}>
                                {(o.returns || []).map((r) => (
                                  <li key={r.id}>
                                    {r.return_no} · 退款 {fmtMoney(r.cash_refund)}
                                    {r.reason ? ` · ${r.reason}` : ''} ·{' '}
                                    {r.items.map((ri) => `退 ${ri.qty} 件`).join('，')}
                                  </li>
                                ))}
                              </ul>
                            </div>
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

      {returning && (
        <ReturnModal
          order={returning}
          onClose={() => setReturning(null)}
          onDone={async (msg) => {
            toast(msg);
            setReturning(null);
            await load();
          }}
        />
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

/* 部分退货：按行选数量（串号商品逐台勾选），退款由服务端按整单比例分摊优惠/积分抵扣。 */
function ReturnModal(props: { order: Order; onClose: () => void; onDone: (msg: string) => void }) {
  const o = props.order;
  const returnedSerials = useMemo(() => {
    const set = new Set<string>();
    for (const r of o.returns || []) for (const ri of r.items) for (const s of ri.serials || []) set.add(s);
    return set;
  }, [o]);
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({});
  const [serialSel, setSerialSel] = useState<Record<string, string[]>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    const items: { orderItemId: string; qty: number; serials?: string[] }[] = [];
    for (const it of o.items || []) {
      if (!it.id) continue;
      const serialsAll = it.serial ? it.serial.split(',').map((x) => x.trim()).filter(Boolean) : [];
      if (serialsAll.length) {
        const sel = serialSel[it.id] || [];
        if (sel.length) items.push({ orderItemId: it.id, qty: sel.length, serials: sel });
      } else {
        const q = Math.floor(Number(qtyMap[it.id] || 0));
        if (q > 0) items.push({ orderItemId: it.id, qty: q });
      }
    }
    if (!items.length) {
      setError('请至少选择一行退货');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api.createOrderReturn(o.id, { items, reason: reason.trim() || undefined });
      props.onDone(`退货完成（${r.returnNo}），退款 ${fmtMoney(r.cashRefund)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '退货失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`退货 · ${o.orderNo || o.id}`} onClose={props.onClose}>
      {error && <div className="error-box">{error}</div>}
      <div style={{ lineHeight: 1.9 }}>
        {(o.items || []).map((it, j) => {
          const remain = it.qty - (it.returned_qty || 0);
          const serialsAll = it.serial ? it.serial.split(',').map((x) => x.trim()).filter(Boolean) : [];
          const availSerials = serialsAll.filter((s) => !returnedSerials.has(s));
          return (
            <div key={it.id || j} style={{ borderBottom: '1px solid #eee', padding: '6px 0' }}>
              <div>
                {it.productName || it.productId} · 单价 {fmtMoney(it.price)} · 共 {it.qty}
                {it.returned_qty ? ` · 已退 ${it.returned_qty}` : ''} · 可退 {Math.max(0, remain)}
              </div>
              {serialsAll.length ? (
                <div className="inline-row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  {availSerials.map((s) => {
                    const checked = (serialSel[it.id || ''] || []).includes(s);
                    return (
                      <label key={s} className="small">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const cur = serialSel[it.id || ''] || [];
                            setSerialSel({
                              ...serialSel,
                              [it.id || '']: e.target.checked ? [...cur, s] : cur.filter((x) => x !== s),
                            });
                          }}
                        />{' '}
                        {s}
                      </label>
                    );
                  })}
                  {availSerials.length === 0 && <span className="muted small">串码已全部退回</span>}
                </div>
              ) : (
                <label className="small">
                  退货数量{' '}
                  <input
                    className="input"
                    style={{ width: 90, display: 'inline-block' }}
                    type="number"
                    min={0}
                    max={Math.max(0, remain)}
                    value={qtyMap[it.id || ''] || ''}
                    onChange={(e) => setQtyMap({ ...qtyMap, [it.id || '']: e.target.value })}
                  />
                </label>
              )}
            </div>
          );
        })}
      </div>
      <div className="field" style={{ marginTop: 10 }}>
        <label>退货原因（可选）</label>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：客户不想要了" />
      </div>
      <p className="small muted">退款按行金额占整单比例分摊整单优惠与积分抵扣，提交后即时生效。</p>
      <div className="form-actions">
        <button className="btn" type="button" onClick={props.onClose}>
          取消
        </button>
        <button className="btn btn-red" type="button" onClick={() => void submit()} disabled={busy}>
          {busy ? '处理中…' : '确认退货'}
        </button>
      </div>
    </Modal>
  );
}
