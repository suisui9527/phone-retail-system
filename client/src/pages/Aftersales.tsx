import { useEffect, useState, type FormEvent } from 'react';
import api, { apiRaw, fmtMoney, type ReturnedSerial } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, UploadPendingNote, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

const AS_STATUS: Record<string, string> = {
  pending_check: '待检测', pending_quote: '待报价', pending_repair: '待维修', repairing: '维修中',
  pending_pickup: '待取机', done: '已完成', cancelled: '已取消',
};
const AS_STATUS_ORDER = ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup', 'done', 'cancelled'];

/** 转地区记录状态（服务端 as_transfers.status 枚举） */
const TRANSFER_STATUS: Record<string, string> = {
  pending: '待接收', received: '已接收', cancelled: '已取消',
};

export default function AftersalesPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('orders');
  return (
    <div>
      <h1 className="page-title">售后</h1>
      <p className="page-sub">售后单、厂家单、维修报价、旧件、折退与价格保护。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'orders', label: '售后单' },
          { key: 'returned', label: '退货机转库存' },
          { key: 'factory', label: '厂家单' },
          { key: 'quotes', label: '维修报价' },
          { key: 'parts', label: '旧件' },
          { key: 'rules', label: '折退 / 价保' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'returned' && <ReturnedSerialsSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'factory' && <FactorySection storeId={props.storeId} toast={props.toast} />}
      {tab === 'quotes' && <QuotesSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'parts' && <PartsSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'rules' && <RulesSection toast={props.toast} />}
      {tab === 'stats' && <StatsSection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 退货机转库存（第二十七批，与库存页共用同一组接口） ---------------- */

function ReturnedSerialsSection(props: { storeId: string; toast: (m: string) => void }) {
  const [rows, setRows] = useState<ReturnedSerial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api.returnedSerials(props.storeId);
      setRows(r.serials || []);
      setPicked(new Set());
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.storeId]);

  const toggle = (serial: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(serial)) next.delete(serial);
      else next.add(serial);
      return next;
    });
  };

  const release = async () => {
    if (!picked.size) return props.toast('请先勾选要转库存的退货机');
    setBusy(true);
    try {
      const r = await api.releaseReturnedSerials([...picked]);
      props.toast(`已确认 ${r.released} 台退货机转库存，恢复可售`);
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="empty">正在加载退货机…</div>;
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <p className="page-sub">销售退货回库的机器先隔离（数量在库、不可配串销售），检查无误后在此确认转库存恢复可售。共 {rows.length} 台待处理。</p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <button className="btn btn-red btn-sm" type="button" disabled={busy || !picked.size} onClick={() => void release()}>
          确认转库存（已选 {picked.size} 台）
        </button>
        <button className="btn btn-sm" type="button" onClick={() => setPicked(new Set(rows.map((r) => r.serial)))}>全选</button>
        <button className="btn btn-sm" type="button" onClick={() => void load()}>刷新</button>
      </div>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr><th></th><th>串码</th><th>商品</th><th>门店</th><th>退货单号</th><th>退货时间</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" checked={picked.has(r.serial)} onChange={() => toggle(r.serial)} /></td>
                <td className="bold">{r.serial}</td>
                <td>{r.product_name}</td>
                <td>{r.store_name}</td>
                <td>{r.return_no || '—'}</td>
                <td>{r.returned_at ? new Date(r.returned_at).toLocaleString('zh-CN') : '—'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6}>暂无待转库存的退货机</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- 售后单 ---------------- */

function OrdersSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [kind, setKind] = useState('all');
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editOrder, setEditOrder] = useState<R | null>(null);
  const [transferOrder, setTransferOrder] = useState<R | null>(null);
  const [convertOrder, setConvertOrder] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/aftersales/list-after-sales-orders${qs({ kind, status: status || undefined, storeId: props.storeId !== 'all' ? props.storeId : undefined, keyword: keyword.trim() || undefined, limit: 200 })}`,
      );
      setList(arrOf(res, 'orders'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, status, props.storeId]);
  const advanceStatus = async (o: R, next: string) => {
    try {
      await apiRaw.post('/api/aftersales/set-after-sales-status', { id: str(o, 'id'), status: next });
      toast(`状态已推进为${AS_STATUS[next] || next}`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const nextStatus = (cur: string): string | null => {
    const flow = ['pending_check', 'pending_quote', 'pending_repair', 'repairing', 'pending_pickup'];
    const i = flow.indexOf(cur);
    return i >= 0 && i < flow.length - 1 ? flow[i + 1] : null;
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 130 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="all">全部类型</option>
          <option value="repair">维修</option>
          <option value="return">退货</option>
          <option value="exchange">换货</option>
        </select>
        <select className="select" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {AS_STATUS_ORDER.map((s) => (
            <option key={s} value={s}>{AS_STATUS[s]}</option>
          ))}
        </select>
        <input className="input" style={{ maxWidth: 200 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="单号 / 客户 / 串码" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>搜索</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>添加售后单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无售后单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '类型', render: (r) => (str(r, 'kind') === 'repair' ? '维修' : str(r, 'kind') === 'return' ? '退货' : str(r, 'kind') === 'exchange' ? '换货' : str(r, 'kind') || '—') },
          { label: '客户', render: (r) => `${str(r, 'customer_name', 'customerName') || ''} ${str(r, 'customer_phone', 'customerPhone') || ''}`.trim() || '—' },
          { label: '商品', render: (r) => `${str(r, 'product_name', 'productName') || ''} ${str(r, 'imei') || ''}`.trim() || '—' },
          { label: '故障', render: (r) => `${str(r, 'fault_type', 'faultType') || ''} ${str(r, 'fault_desc', 'faultDesc') || ''}`.trim() || '—' },
          { label: '报价', num: true, render: (r) => yuanOf(r, 'quote_cents', 'quoteYuan') },
          { label: '建议退款', num: true, render: (r) => (num(r, 'suggested_refund_cents', 'suggestedRefundYuan') ? yuanOf(r, 'suggested_refund_cents', 'suggestedRefundYuan') : '—') },
          { label: '状态', render: (r) => <Tag text={AS_STATUS[str(r, 'status')] || str(r, 'status')} tone={str(r, 'status') === 'done' ? 'green' : str(r, 'status') === 'cancelled' ? 'red' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => {
              const nx = nextStatus(str(r, 'status'));
              return (
                <span className="inline-row">
                  {nx && (
                    <button className="btn btn-sm" type="button" onClick={() => void advanceStatus(r, nx)}>推进：{AS_STATUS[nx]}</button>
                  )}
                  {str(r, 'status') === 'pending_pickup' && (
                    <button className="btn btn-sm btn-red" type="button" onClick={() => void advanceStatus(r, 'done')}>完成</button>
                  )}
                  {str(r, 'status') !== 'done' && str(r, 'status') !== 'cancelled' && (
                    <>
                      <button className="btn btn-sm" type="button" onClick={() => setEditOrder(r)}>更新</button>
                      <button className="btn btn-sm" type="button" onClick={() => setTransferOrder(r)}>转地区</button>
                      <button className="btn btn-sm" type="button" onClick={() => void advanceStatus(r, 'cancelled')}>取消</button>
                    </>
                  )}
                  {str(r, 'status') === 'done' && (
                    <button className="btn btn-sm" type="button" onClick={() => setConvertOrder(r)}>转库存</button>
                  )}
                </span>
              );
            },
          },
        ]}
        rows={list}
      />
      {showForm && (
        <OrderForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('售后单已添加');
            await load();
          }}
        />
      )}
      {editOrder && (
        <UpdateForm
          order={editOrder}
          onClose={() => setEditOrder(null)}
          onSaved={async () => {
            setEditOrder(null);
            toast('售后单已更新');
            await load();
          }}
        />
      )}
      {transferOrder && (
        <TransferForm
          order={transferOrder}
          onClose={() => setTransferOrder(null)}
          onSaved={async () => {
            setTransferOrder(null);
            toast('售后单已转出，待接收确认');
            await load();
          }}
        />
      )}
      {convertOrder && (
        <ConvertForm
          order={convertOrder}
          onClose={() => setConvertOrder(null)}
          onSaved={async () => {
            setConvertOrder(null);
            toast('已转库存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function OrderForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [kind, setKind] = useState('repair');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [productName, setProductName] = useState('');
  const [imei, setImei] = useState('');
  const [faultType, setFaultType] = useState('');
  const [faultDesc, setFaultDesc] = useState('');
  const [warranty, setWarranty] = useState('');
  const [quote, setQuote] = useState('');
  const [note, setNote] = useState('');
  const [suggested, setSuggested] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!customerName.trim()) {
      setError('请填写客户姓名');
      return;
    }
    setBusy(true);
    setError('');
    setSuggested('');
    try {
      const res = await apiRaw.post<R>('/api/aftersales/create-after-sales-order', {
        storeId, kind, customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || undefined,
        productName: productName.trim() || undefined, imei: imei.trim() || undefined,
        faultType: faultType.trim() || undefined, faultDesc: faultDesc.trim() || undefined,
        warranty: warranty.trim() || undefined,
        ...(quote ? { quoteYuan: Number(quote) } : {}),
        note: note.trim() || undefined,
      });
      if (num(res, 'suggested_refund_cents', 'suggestedRefundYuan') > 0) {
        setSuggested(`折退规则建议退款 ${fmtMoney(num(res, 'suggested_refund_cents', 'suggestedRefundYuan'))}`);
      }
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="添加售后单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        {suggested && <p className="small">{suggested}</p>}
        <div className="form-grid">
          <div className="field">
            <label>类型 *</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="repair">维修</option>
              <option value="return">退货</option>
              <option value="exchange">换货</option>
            </select>
          </div>
          <div className="field">
            <label>客户姓名 *</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>客户电话</label>
            <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" />
          </div>
          <div className="field">
            <label>商品名称</label>
            <input className="input" value={productName} onChange={(e) => setProductName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>串码</label>
            <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} />
          </div>
          <div className="field">
            <label>故障类型</label>
            <input className="input" value={faultType} onChange={(e) => setFaultType(e.target.value)} placeholder="如：屏幕碎裂" />
          </div>
        </div>
        <div className="field">
          <label>故障描述</label>
          <textarea className="textarea" value={faultDesc} onChange={(e) => setFaultDesc(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>保修情况</label>
            <input className="input" value={warranty} onChange={(e) => setWarranty(e.target.value)} placeholder="如：保内 / 保外" />
          </div>
          <div className="field">
            <label>报价（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={quote} onChange={(e) => setQuote(e.target.value)} />
          </div>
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

function UpdateForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [inspectionResult, setInspectionResult] = useState(str(props.order, 'inspection_result', 'inspectionResult'));
  const [quote, setQuote] = useState(String(num(props.order, 'quote_cents', 'quoteYuan') || ''));
  const [fee, setFee] = useState(String(num(props.order, 'fee_cents', 'feeYuan') || ''));
  const [partsCost, setPartsCost] = useState(String(num(props.order, 'parts_cost_cents', 'partsCostYuan') || ''));
  const [refund, setRefund] = useState(String(num(props.order, 'refund_cents', 'refundYuan') || ''));
  const [note, setNote] = useState(str(props.order, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/update-after-sales-order', {
        id: str(props.order, 'id'),
        ...(inspectionResult.trim() ? { inspectionResult: inspectionResult.trim() } : {}),
        ...(quote ? { quoteYuan: Number(quote) } : {}),
        ...(fee ? { feeYuan: Number(fee) } : {}),
        ...(partsCost ? { partsCostYuan: Number(partsCost) } : {}),
        ...(refund ? { refundYuan: Number(refund) } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`更新售后单 — ${str(props.order, 'order_no', 'orderNo')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>已记账的维修费 / 配件成本不可再改。</p>
        <div className="field">
          <label>检测结果</label>
          <input className="input" value={inspectionResult} onChange={(e) => setInspectionResult(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>报价（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={quote} onChange={(e) => setQuote(e.target.value)} />
          </div>
          <div className="field">
            <label>维修费（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>配件成本（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={partsCost} onChange={(e) => setPartsCost(e.target.value)} />
          </div>
          <div className="field">
            <label>退款（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={refund} onChange={(e) => setRefund(e.target.value)} />
          </div>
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

function TransferForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [stores, setStores] = useState<R[]>([]);
  const [toStoreId, setToStoreId] = useState('');
  const [toLabel, setToLabel] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/stores').then((r) => setStores(arrOf(r, 'stores'))).catch(() => setStores([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!toStoreId && !toLabel.trim()) {
      setError('转入门店与外部维修中心至少填其一');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/transfer-after-sales', {
        id: str(props.order, 'id'),
        ...(toStoreId ? { toStoreId } : {}),
        ...(toLabel.trim() ? { toLabel: toLabel.trim() } : {}),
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
    <Modal title="维修单转地区" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>转入本商户门店</label>
          <select className="select" value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
            <option value="">不转本商户门店</option>
            {stores.map((s) => (
              <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>或外部维修中心名称</label>
          <input className="input" value={toLabel} onChange={(e) => setToLabel(e.target.value)} placeholder="如：XX 维修中心" />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认转出'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ConvertForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [target, setTarget] = useState('sales');
  const [price, setPrice] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/convert-after-sales-to-stock', {
        id: str(props.order, 'id'), target,
        ...(price ? { priceYuan: Number(price) } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="已完成售后单机器转库存" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>转入</label>
          <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="sales">销售库存（生成二手机商品）</option>
            <option value="recycle">回收库存</option>
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>定价（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="field">
            <label>商品名称（可选）</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认转换'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 厂家单 ---------------- */

function FactorySection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [buyouts, setBuyouts] = useState<R[]>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [f, b] = await Promise.all([
        apiRaw.get<R>(`/api/aftersales/list-factory-orders${qs({ status: status || undefined, storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/aftersales/list-factory-buyouts${qs({ limit: 200 })}`),
      ]);
      setList(arrOf(f, 'orders'));
      setBuyouts(arrOf(b, 'buyouts', 'orders'));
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
  const setFactoryStatus = async (o: R, next: 'sent' | 'repairing' | 'returned') => {
    try {
      await apiRaw.post('/api/aftersales/set-factory-order-status', { id: str(o, 'id'), status: next });
      toast('厂家单状态已更新');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const buyoutSelected = async () => {
    if (selected.size === 0) {
      toast('请先勾选要买断的厂家单');
      return;
    }
    const items = [...selected].map((id) => {
      const row = list.find((x) => str(x, 'id') === id);
      const v = window.prompt(`买断金额（元）— ${str(row || {}, 'factory_name', 'factoryName') || id}：`, '');
      return { id, buyoutYuan: Number(v) || 0 };
    });
    if (items.some((it) => !(it.buyoutYuan > 0))) {
      toast('每单都要填写大于 0 的买断金额');
      return;
    }
    try {
      const res = await apiRaw.post<R>('/api/aftersales/buyout-factory-orders', { items });
      toast(`已买断 ${num(res, 'bought')} 单，合计 ${fmtMoney(num(res, 'total_cents', 'totalYuan'))}`);
      setSelected(new Set());
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>厂家单</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="sent">已寄出</option>
          <option value="repairing">维修中</option>
          <option value="returned">已返回</option>
        </select>
        <button className="btn btn-sm" type="button" onClick={() => void buyoutSelected()}>批量买断选中</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>厂家单录入</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无厂家单。"
        cols={[
          { label: '', render: (r) => <input type="checkbox" checked={selected.has(str(r, 'id'))} onChange={() => toggle(str(r, 'id'))} aria-label="选择" /> },
          { label: '厂家', render: (r) => <span className="bold">{str(r, 'factory_name', 'factoryName')}</span> },
          { label: '厂家单号', render: (r) => str(r, 'factory_no', 'factoryNo') || '—' },
          { label: '快递单号', render: (r) => str(r, 'express_no', 'expressNo') || '—' },
          { label: '售后单号', render: (r) => str(r, 'as_order_no', 'asOrderNo') || '—' },
          { label: '配件成本', num: true, render: (r) => yuanOf(r, 'part_cost_cents', 'partCostYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'returned' ? '已返回' : str(r, 'status') === 'repairing' ? '维修中' : '已寄出'} tone={str(r, 'status') === 'returned' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'sent' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setFactoryStatus(r, 'repairing')}>开始维修</button>
                )}
                {str(r, 'status') === 'repairing' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setFactoryStatus(r, 'returned')}>已返回</button>
                )}
              </span>
            ),
          },
        ]}
        rows={list}
      />
      <h2 className="section-title">厂家买断跟踪</h2>
      <Tbl
        loading={loading}
        emptyText="暂无买断跟踪记录。"
        cols={[
          { label: '厂家', render: (r) => <span className="bold">{str(r, 'factory_name', 'factoryName')}</span> },
          { label: '厂家单号', render: (r) => str(r, 'factory_no', 'factoryNo') || '—' },
          { label: '买断状态', render: (r) => <Tag text={str(r, 'buyout_status', 'buyoutStatus') === 'bought' ? '已买断' : '待买断'} tone={str(r, 'buyout_status', 'buyoutStatus') === 'bought' ? 'green' : 'amber'} /> },
          { label: '买断金额', num: true, render: (r) => yuanOf(r, 'buyout_cents', 'buyoutYuan') },
        ]}
        rows={buyouts}
      />
      {showForm && (
        <FactoryForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('厂家单已录入');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function FactoryForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [factoryName, setFactoryName] = useState('');
  const [factoryNo, setFactoryNo] = useState('');
  const [expressNo, setExpressNo] = useState('');
  const [reason, setReason] = useState('');
  const [partName, setPartName] = useState('');
  const [partCost, setPartCost] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [repairerName, setRepairerName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!factoryName.trim()) {
      setError('请填写厂家名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/create-factory-order', {
        storeId, factoryName: factoryName.trim(),
        factoryNo: factoryNo.trim() || undefined, expressNo: expressNo.trim() || undefined,
        reason: reason.trim() || undefined, partName: partName.trim() || undefined,
        ...(partCost ? { partCostYuan: Number(partCost) } : {}),
        receiverName: receiverName.trim() || undefined, repairerName: repairerName.trim() || undefined,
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
    <Modal title="厂家单录入（返厂维修）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>厂家名称 *</label>
            <input className="input" value={factoryName} onChange={(e) => setFactoryName(e.target.value)} />
          </div>
          <div className="field">
            <label>厂家单号</label>
            <input className="input" value={factoryNo} onChange={(e) => setFactoryNo(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>快递单号</label>
            <input className="input" value={expressNo} onChange={(e) => setExpressNo(e.target.value)} />
          </div>
          <div className="field">
            <label>返厂原因</label>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>配件名称</label>
            <input className="input" value={partName} onChange={(e) => setPartName(e.target.value)} />
          </div>
          <div className="field">
            <label>配件成本（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={partCost} onChange={(e) => setPartCost(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>接件人</label>
            <input className="input" value={receiverName} onChange={(e) => setReceiverName(e.target.value)} />
          </div>
          <div className="field">
            <label>维修人</label>
            <input className="input" value={repairerName} onChange={(e) => setRepairerName(e.target.value)} />
          </div>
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

/* ---------------- 维修报价 ---------------- */

function QuotesSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [model, setModel] = useState('');
  const [faultType, setFaultType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/aftersales/list-as-quotes${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, model: model.trim() || undefined, faultType: faultType.trim() || undefined, limit: 200 })}`,
      );
      setList(arrOf(res, 'quotes'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.storeId]);
  const toggle = async (q: R) => {
    try {
      await apiRaw.post('/api/aftersales/set-as-quote-active', { id: str(q, 'id'), active: q.active === false });
      toast(q.active === false ? '报价已启用' : '报价已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <UploadPendingNote where="维修报价凭机型与故障类型维护，报价图片无需上传；" />
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 180 }} value={model} onChange={(e) => setModel(e.target.value)} placeholder="机型" />
        <input className="input" style={{ maxWidth: 180 }} value={faultType} onChange={(e) => setFaultType(e.target.value)} placeholder="故障类型" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>查询报价</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增维修报价</button>
      </div>
      <p className="muted small" style={{ lineHeight: 1.7 }}>接件开维修单时，可按机型 + 故障类型查本页报价带入。关联配件商品的实时库存随报价一并返回。</p>
      <Tbl
        loading={loading}
        emptyText="暂无维修报价。"
        cols={[
          { label: '机型', render: (r) => <span className="bold">{str(r, 'model')}</span> },
          { label: '故障类型', render: (r) => str(r, 'fault_type', 'faultType') || '—' },
          { label: '配件', render: (r) => str(r, 'part_name', 'partName') || '—' },
          { label: '分类', render: (r) => str(r, 'category') || '—' },
          { label: '报价', num: true, render: (r) => yuanOf(r, 'quote_cents', 'quoteYuan') },
          { label: '配件费', num: true, render: (r) => yuanOf(r, 'parts_cents', 'partsYuan') },
          { label: '人工费', num: true, render: (r) => yuanOf(r, 'labor_cents', 'laborYuan') },
          { label: '配件库存', render: (r) => (num(r, 'stock_qty', 'stockQty') || str(r, 'stock_qty', 'stockQty') !== '' ? String(num(r, 'stock_qty', 'stockQty')) : '—') },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => { setEditing(r); setShowForm(true); }}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggle(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <QuoteForm
          initial={editing}
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '报价已更新' : '报价已新增');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function QuoteForm(props: { initial: R | null; storeId: string; onClose: () => void; onSaved: () => void }) {
  const [model, setModel] = useState(str(props.initial, 'model'));
  const [faultType, setFaultType] = useState(str(props.initial, 'fault_type', 'faultType'));
  const [partName, setPartName] = useState(str(props.initial, 'part_name', 'partName'));
  const [category, setCategory] = useState(str(props.initial, 'category'));
  const [quote, setQuote] = useState(String(num(props.initial, 'quote_cents', 'quoteYuan') || ''));
  const [parts, setParts] = useState(String(num(props.initial, 'parts_cents', 'partsYuan') || ''));
  const [labor, setLabor] = useState(String(num(props.initial, 'labor_cents', 'laborYuan') || ''));
  const [note, setNote] = useState(str(props.initial, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = Number(quote);
    if (!model.trim() || !faultType.trim()) {
      setError('请填写机型与故障类型');
      return;
    }
    if (!Number.isFinite(q) || q <= 0) {
      setError('请输入大于 0 的报价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/save-as-quote', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        model: model.trim(), faultType: faultType.trim(),
        partName: partName.trim() || undefined, category: category.trim() || undefined,
        quoteYuan: q,
        ...(parts ? { partsYuan: Number(parts) } : {}),
        ...(labor ? { laborYuan: Number(labor) } : {}),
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
    <Modal title={props.initial ? '编辑维修报价' : '新增维修报价'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>机型 *</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
          <div className="field">
            <label>故障类型 *</label>
            <input className="input" value={faultType} onChange={(e) => setFaultType(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>配件名称</label>
            <input className="input" value={partName} onChange={(e) => setPartName(e.target.value)} />
          </div>
          <div className="field">
            <label>分类</label>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>报价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={quote} onChange={(e) => setQuote(e.target.value)} />
          </div>
          <div className="field">
            <label>配件费（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={parts} onChange={(e) => setParts(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>人工费（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={labor} onChange={(e) => setLabor(e.target.value)} />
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

/* ---------------- 旧件 ---------------- */

function PartsSection(props: { storeId: string; toast: (m: string) => void }) {
  const [parts, setParts] = useState<R[]>([]);
  const [sales, setSales] = useState<R[]>([]);
  const [totalQty, setTotalQty] = useState(0);
  const [totalCost, setTotalCost] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [sellPart, setSellPart] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, s] = await Promise.all([
        apiRaw.get<R>(`/api/aftersales/list-old-parts${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/aftersales/list-old-part-sales${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
      ]);
      setParts(arrOf(p, 'parts'));
      setSales(arrOf(s, 'sales'));
      setTotalQty(num(s, 'total_stock_qty', 'totalStockQty'));
      setTotalCost(num(s, 'total_stock_cost_cents', 'totalStockCostYuan'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.storeId]);
  const setStatus = async (p: R, next: 'scrapped' | 'used') => {
    try {
      await apiRaw.post('/api/aftersales/set-old-part-status', { id: str(p, 'id'), status: next });
      toast(next === 'scrapped' ? '旧件已报废' : '旧件已标记再利用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats items={[{ label: '在库旧件数量', value: String(totalQty) }, { label: '在库旧件总成本', value: fmtMoney(totalCost) }]} />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>旧件库存</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>旧件入库</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无旧件库存。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '规格', render: (r) => str(r, 'spec') || '—' },
          { label: '串码', render: (r) => str(r, 'serial') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'cost_cents', 'costYuan') },
          { label: '保修', render: (r) => str(r, 'warranty') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'in_stock' ? '在库' : str(r, 'status') === 'scrapped' ? '已报废' : str(r, 'status') === 'used' ? '已转售/再利用' : str(r, 'status') === 'sold' ? '已转售' : str(r, 'status')} tone={str(r, 'status') === 'in_stock' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'in_stock' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => setSellPart(r)}>转售</button>
                  <button className="btn btn-sm" type="button" onClick={() => void setStatus(r, 'used')}>再利用</button>
                  <button className="btn btn-sm" type="button" onClick={() => void setStatus(r, 'scrapped')}>报废</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={parts}
      />
      <h2 className="section-title">旧件转售记录</h2>
      <Tbl
        loading={loading}
        emptyText="暂无旧件转售记录。"
        cols={[
          { label: '旧件', render: (r) => str(r, 'part_name', 'partName') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '售价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '买家', render: (r) => str(r, 'buyer') || '—' },
          { label: '渠道', render: (r) => str(r, 'channel') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={sales}
      />
      {showForm && (
        <OldPartForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('旧件已入库');
            await load();
          }}
        />
      )}
      {sellPart && (
        <SellPartForm
          part={sellPart}
          onClose={() => setSellPart(null)}
          onSaved={async () => {
            setSellPart(null);
            toast('旧件已转售');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function OldPartForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [name, setName] = useState('');
  const [spec, setSpec] = useState('');
  const [serial, setSerial] = useState('');
  const [cost, setCost] = useState('');
  const [warranty, setWarranty] = useState('');
  const [collector, setCollector] = useState('');
  const [qty, setQty] = useState('1');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!name.trim()) {
      setError('请填写旧件名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/create-old-part', {
        storeId, name: name.trim(), spec: spec.trim() || undefined,
        serial: serial.trim() || undefined,
        ...(cost ? { costYuan: Number(cost) } : {}),
        warranty: warranty.trim() || undefined, collector: collector.trim() || undefined,
        qty: Number(qty) || 1, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="旧件入库" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>旧件名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>规格</label>
            <input className="input" value={spec} onChange={(e) => setSpec(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>串码</label>
            <input className="input" value={serial} onChange={(e) => setSerial(e.target.value)} />
          </div>
          <div className="field">
            <label>成本（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>保修</label>
            <input className="input" value={warranty} onChange={(e) => setWarranty(e.target.value)} />
          </div>
          <div className="field">
            <label>数量</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>回收人</label>
          <input className="input" value={collector} onChange={(e) => setCollector(e.target.value)} />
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

function SellPartForm(props: { part: R; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [buyer, setBuyer] = useState('');
  const [channel, setChannel] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) {
      setError('请输入大于 0 的转售总金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/sell-old-part', {
        partId: str(props.part, 'id'), qty: Number(qty) || 1, priceYuan: p,
        buyer: buyer.trim() || undefined, channel: channel.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`旧件转售 — ${str(props.part, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} max={num(props.part, 'qty') || 1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
          <div className="field">
            <label>转售总金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>买家</label>
            <input className="input" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
          </div>
          <div className="field">
            <label>渠道</label>
            <input className="input" value={channel} onChange={(e) => setChannel(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认转售'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 折退 / 价保 ---------------- */

function RulesSection(_props: { toast: (m: string) => void }) {
  const [discountRules, setDiscountRules] = useState<R[]>([]);
  const [priceRules, setPriceRules] = useState<R[]>([]);
  const [payouts, setPayouts] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showDiscount, setShowDiscount] = useState(false);
  const [showPrice, setShowPrice] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [d, p, o] = await Promise.all([
        apiRaw.get<R>('/api/aftersales/list-discount-rules'),
        apiRaw.get<R>('/api/aftersales/list-price-rules'),
        apiRaw.get<R>(`/api/aftersales/list-price-payouts${qs({ limit: 200 })}`),
      ]);
      setDiscountRules(arrOf(d, 'rules'));
      setPriceRules(arrOf(p, 'rules'));
      setPayouts(arrOf(o, 'payouts'));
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
  const toggleDiscount = async (r: R) => {
    try {
      await apiRaw.post('/api/aftersales/set-discount-rule-active', { id: str(r, 'id'), active: r.active === false });
      toast(r.active === false ? '折退规则已启用' : '折退规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const togglePrice = async (r: R) => {
    try {
      await apiRaw.post('/api/aftersales/set-price-rule-active', { id: str(r, 'id'), active: r.active === false });
      toast(r.active === false ? '价保规则已启用' : '价保规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const generatePayouts = async (rule: R) => {
    try {
      const res = await apiRaw.post<R>('/api/aftersales/generate-price-payouts', { ruleId: str(rule, 'id') });
      toast(`已生成 ${num(res, 'created')} 条补差记录`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const payPayout = async (p: R) => {
    try {
      await apiRaw.post('/api/aftersales/pay-price-payout', { id: str(p, 'id') });
      toast('补差已发放');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const cancelPayout = async (p: R) => {
    try {
      await apiRaw.post('/api/aftersales/cancel-price-payout', { id: str(p, 'id') });
      toast('补差已取消');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>折退规则</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowDiscount(true)}>新增折退规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无折退规则。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '分类', render: (r) => str(r, 'category') || '全部' },
          { label: '天数上限', render: (r) => String(num(r, 'days_limit', 'daysLimit') || '—') },
          { label: '折退比例', render: (r) => `${num(r, 'rate_bp', 'rateBp') / 100}%` },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleDiscount(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={discountRules}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>价格保护规则</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowPrice(true)}>新增价保规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无价格保护规则。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '天数', render: (r) => String(num(r, 'days')) },
          { label: '分类', render: (r) => str(r, 'category') || '全部' },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => void generatePayouts(r)}>生成补差</button>
                <button className="btn btn-sm" type="button" onClick={() => void togglePrice(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={priceRules}
      />
      <h2 className="section-title">补差发放记录</h2>
      <Tbl
        loading={loading}
        emptyText="暂无补差发放记录。"
        cols={[
          { label: '销售单号', render: (r) => str(r, 'order_no', 'orderNo') || '—' },
          { label: '商品', render: (r) => str(r, 'product_name', 'productName') || '—' },
          { label: '补差金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'paid' ? '已发放' : str(r, 'status') === 'cancelled' ? '已取消' : '待发放'} tone={str(r, 'status') === 'paid' ? 'green' : str(r, 'status') === 'cancelled' ? 'red' : 'amber'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'pending' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => void payPayout(r)}>发放</button>
                  <button className="btn btn-sm" type="button" onClick={() => void cancelPayout(r)}>取消</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={payouts}
      />
      {showDiscount && (
        <DiscountRuleForm
          onClose={() => setShowDiscount(false)}
          onSaved={async () => {
            setShowDiscount(false);
            toast('折退规则已保存');
            await load();
          }}
        />
      )}
      {showPrice && (
        <PriceRuleForm
          onClose={() => setShowPrice(false)}
          onSaved={async () => {
            setShowPrice(false);
            toast('价保规则已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function DiscountRuleForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [daysLimit, setDaysLimit] = useState('');
  const [rate, setRate] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写规则名称');
      return;
    }
    const r = Number(rate);
    if (!Number.isFinite(r) || r < 0 || r > 100) {
      setError('折退比例为 0–100');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/save-discount-rule', {
        name: name.trim(), category: category.trim() || undefined,
        ...(daysLimit ? { daysLimit: Number(daysLimit) } : {}),
        ratePercent: r, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增折退规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>分类（空=全部）</label>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
          <div className="field">
            <label>天数上限</label>
            <input className="input" type="number" min={0} value={daysLimit} onChange={(e) => setDaysLimit(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>折退比例（%，0–100）*</label>
          <input className="input" type="number" min={0} max={100} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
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

function PriceRuleForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [days, setDays] = useState('');
  const [category, setCategory] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写规则名称');
      return;
    }
    const d = Number(days);
    if (!Number.isFinite(d) || d < 1 || d > 3650) {
      setError('天数为 1–3650');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/aftersales/save-price-rule', {
        name: name.trim(), days: d,
        category: category.trim() || undefined, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增价格保护规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>天数（1–3650）*</label>
            <input className="input" type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
          <div className="field">
            <label>分类（空=全部）</label>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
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

/* ---------------- 统计 ---------------- */

function StatsSection(props: { storeId: string }) {
  const [stats, setStats] = useState<R | null>(null);
  const [transfers, setTransfers] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRaw.get<R>(`/api/aftersales/get-after-sales-stats${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`),
      apiRaw.get<R>(`/api/aftersales/list-after-sales-transfers${qs({ limit: 100 })}`),
    ])
      .then(([s, t]) => {
        setStats(s);
        setTransfers(arrOf(t, 'transfers'));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId]);
  if (loading) return <div className="empty">正在加载统计…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="empty">暂无统计数据。</div>;
  const byStore = arrOf(stats, 'stores', 'by_store', 'byStore');
  return (
    <div>
      <Stats
        items={[
          { label: '售后单数', value: String(num(stats, 'total_count', 'totalCount')) },
          { label: '维修收入', value: fmtMoney(num(stats, 'repair_income_cents', 'repairIncomeYuan')) },
          { label: '配件成本', value: fmtMoney(num(stats, 'parts_cost_cents', 'partsCostYuan')) },
          { label: '退换单数', value: String(num(stats, 'return_exchange_count', 'returnExchangeCount')) },
          { label: '退款总额', value: fmtMoney(num(stats, 'refund_cents', 'refundYuan')) },
          { label: '待处理', value: String(num(stats, 'pending_count', 'total_pending')) },
          { label: '厂家买断', value: fmtMoney(num(stats, 'buyout_cents', 'buyoutYuan')) },
          { label: '旧件转售', value: fmtMoney(num(stats, 'old_part_sale_cents', 'oldPartSalesYuan')) },
          { label: '价保已发', value: fmtMoney(num(stats, 'price_payout_cents', 'pricePayoutYuan')) },
        ]}
      />
      {byStore.length > 0 && (
        <>
          <h2 className="section-title">按门店</h2>
          <Tbl
            cols={[
              { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
              { label: '单数', render: (r) => String(num(r, 'total_count', 'count')) },
              { label: '维修收入', num: true, render: (r) => yuanOf(r, 'repair_income_cents', 'repairIncomeYuan') },
              { label: '待处理', render: (r) => String(num(r, 'pending_count', 'pendingCount')) },
            ]}
            rows={byStore}
          />
        </>
      )}
      <h2 className="section-title">转地区记录</h2>
      <Tbl
        cols={[
          { label: '售后单号', render: (r) => str(r, 'as_order_no', 'asOrderNo') || '—' },
          { label: '转出门店', render: (r) => str(r, 'from_store_name', 'fromStoreName') || '—' },
          { label: '转入', render: (r) => str(r, 'to_store_name', 'toStoreName') || str(r, 'to_label', 'toLabel') || '—' },
          { label: '状态', render: (r) => <Tag text={TRANSFER_STATUS[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'received' ? 'green' : str(r, 'status') === 'cancelled' ? 'red' : 'amber'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={transfers}
        emptyText="暂无转地区记录。"
      />
    </div>
  );
}
