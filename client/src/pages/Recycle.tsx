import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

/** 全系统统一串码校验：去空白后恰好 15 位纯数字；合格返回空串，不合格返回中文提示（指明串码）。 */
function serialError(raw: string): string {
  const v = raw.replace(/\s+/g, '');
  if (!v) return '请填写串码 IMEI';
  return /^\d{15}$/.test(v) ? '' : `串码 ${v} 不合格：手机串码必须是 15 位纯数字`;
}

const ORDER_STATUS: Record<string, string> = {
  pending: '待检测', recycled: '已回收', cancelled: '已取消', resold: '已转售',
};

/** 回收库存台状态（服务端 recycle_stock.status 枚举） */
const STOCK_STATUS: Record<string, string> = {
  in_stock: '在库', converted: '已转销售机', removed: '已移除', resold: '已转售', returned: '已退回',
};

/** 增值单状态（服务端 status 枚举：pending/done/void） */
const VALUE_ADD_STATUS: Record<string, string> = {
  pending: '待处理', done: '已完成', void: '已作废',
};

export default function RecyclePage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('orders');
  return (
    <div>
      <h1 className="page-title">回收</h1>
      <p className="page-sub">回收单、回收库存、以旧换新、转售与取消回访。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'orders', label: '回收单' },
          { key: 'stock', label: '回收库存' },
          { key: 'tradein', label: '以旧换新' },
          { key: 'resale', label: '转售与采购' },
          { key: 'feedback', label: '取消回访' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'stock' && <StockSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'tradein' && <TradeInSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'resale' && <ResaleSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'feedback' && <FeedbackSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'stats' && <StatsSection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 回收单 ---------------- */

function OrdersSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [cancelOrder, setCancelOrder] = useState<R | null>(null);
  const [editOrder, setEditOrder] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/recycle/list-recycle-orders${qs({ status: status || undefined, storeId: props.storeId !== 'all' ? props.storeId : undefined, keyword: keyword.trim() || undefined, limit: 200 })}`,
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
  }, [status, props.storeId]);
  const confirm = async (o: R) => {
    try {
      await apiRaw.post('/api/recycle/confirm-recycle-order', { orderId: str(o, 'id') });
      toast('已确认回收，机器已入回收库存');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(ORDER_STATUS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <input className="input" style={{ maxWidth: 220 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="品牌 / 型号 / 串码 / 客户" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>搜索</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新增回收单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无回收单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '品牌型号', render: (r) => `${str(r, 'brand')} ${str(r, 'model')}`.trim() || '—' },
          { label: '串码', render: (r) => str(r, 'imei') || '—' },
          { label: '成色', render: (r) => str(r, 'grade') || '—' },
          { label: '回收价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '客户', render: (r) => `${str(r, 'customer_name', 'customerName') || ''} ${str(r, 'customer_phone', 'customerPhone') || ''}`.trim() || '—' },
          { label: '状态', render: (r) => <Tag text={ORDER_STATUS[str(r, 'status')] || str(r, 'status')} tone={str(r, 'status') === 'recycled' ? 'green' : str(r, 'status') === 'cancelled' ? 'red' : 'amber'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'pending' && (
                  <button className="btn btn-sm btn-red" type="button" onClick={() => void confirm(r)}>确认回收</button>
                )}
                {str(r, 'status') !== 'cancelled' && (
                  <button className="btn btn-sm" type="button" onClick={() => setEditOrder(r)}>编辑</button>
                )}
                {str(r, 'status') !== 'cancelled' && (
                  <button className="btn btn-sm" type="button" onClick={() => setCancelOrder(r)}>取消</button>
                )}
              </span>
            ),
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
            toast('回收单已新增');
            await load();
          }}
        />
      )}
      {cancelOrder && (
        <CancelForm
          order={cancelOrder}
          onClose={() => setCancelOrder(null)}
          onSaved={async () => {
            setCancelOrder(null);
            toast('回收单已取消');
            await load();
          }}
        />
      )}
      {editOrder && (
        <RecycleOrderEditForm
          order={editOrder}
          onClose={() => setEditOrder(null)}
          onSaved={async () => {
            setEditOrder(null);
            toast('回收单已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function RecycleOrderEditForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const o = props.order;
  const pending = str(o, 'status') === 'pending';
  const [customerName, setCustomerName] = useState(str(o, 'customer_name', 'customerName'));
  const [customerPhone, setCustomerPhone] = useState(str(o, 'customer_phone', 'customerPhone'));
  const [note, setNote] = useState(str(o, 'note'));
  const [price, setPrice] = useState(String(num(o, 'price_cents', 'priceYuan') || ''));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/update-recycle-order', {
        orderId: str(o, 'id'),
        customerName,
        customerPhone,
        note,
        ...(pending ? { priceYuan: Number(price) || 0 } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑回收单 — ${str(o, 'order_no', 'orderNo')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>客户姓名</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div className="field">
            <label>客户电话</label>
            <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>回收价（元）{pending ? '' : '（已确认入库，不可改价；改价请取消后重开）'}</label>
          <input className="input" type="number" min={0} step="0.01" value={price} disabled={!pending} onChange={(e) => setPrice(e.target.value)} />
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

function OrderForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [imei, setImei] = useState('');
  const [grade, setGrade] = useState('');
  const [price, setPrice] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店（顶部切换门店或在管理中新增）');
      return;
    }
    if (!brand.trim() || !model.trim()) {
      setError('请填写品牌与型号');
      return;
    }
    const se = serialError(imei);
    if (se) {
      setError(se);
      return;
    }
    const n = Number(price);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的回收价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/create-recycle-order', {
        storeId, brand: brand.trim(), model: model.trim(), imei: imei.replace(/\s+/g, ''),
        grade: grade.trim() || undefined, priceYuan: n,
        customerName: customerName.trim() || undefined, customerPhone: customerPhone.trim() || undefined,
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
    <Modal title="新增回收单（待检测）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>品牌 *</label>
            <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="如：苹果" />
          </div>
          <div className="field">
            <label>型号 *</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="如：iPhone 15" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>串码（IMEI）</label>
            <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} />
          </div>
          <div className="field">
            <label>成色</label>
            <input className="input" value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="如：95新" />
          </div>
        </div>
        <div className="field">
          <label>回收价（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>客户姓名</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div className="field">
            <label>客户电话</label>
            <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" />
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

function CancelForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('取消原因必填');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/cancel-recycle-order', { orderId: str(props.order, 'id'), reason: reason.trim() });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="取消回收单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>取消后如机器已在库将移出库存并冲回付款，同时生成一条待回访记录。</p>
        <div className="field">
          <label>取消原因 *</label>
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：客户反悔" />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>返回</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认取消'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 回收库存 ---------------- */

function StockSection(props: { storeId: string; toast: (m: string) => void }) {
  const [units, setUnits] = useState<R[]>([]);
  const [inStockCount, setInStockCount] = useState(0);
  const [inStockValue, setInStockValue] = useState(0);
  const [valueAdds, setValueAdds] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [transferUnit, setTransferUnit] = useState<R | null>(null);
  const [convertUnit, setConvertUnit] = useState<R | null>(null);
  const [valueAddUnit, setValueAddUnit] = useState<R | null>(null);
  const [showStocktake, setShowStocktake] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, v] = await Promise.all([
        apiRaw.get<R>(`/api/recycle/list-recycle-stock${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/recycle/list-recycle-value-adds${qs({ limit: 100 })}`),
      ]);
      setUnits(arrOf(s, 'units'));
      setInStockCount(num(s, 'in_stock_count', 'inStockCount'));
      setInStockValue(num(s, 'in_stock_value_cents', 'inStockValueYuan'));
      setValueAdds(arrOf(v, 'value_adds', 'items'));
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
  const completeValueAdd = async (v: R) => {
    try {
      await apiRaw.post('/api/recycle/complete-recycle-value-add', { id: str(v, 'id') });
      toast('增值单已完成，库存成本已更新');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const voidValueAdd = async (v: R) => {
    try {
      await apiRaw.post('/api/recycle/void-recycle-value-add', { id: str(v, 'id') });
      toast('增值单已作废');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats
        items={[
          { label: '在库台数', value: String(inStockCount) },
          { label: '在库估值', value: fmtMoney(inStockValue) },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>回收库存（逐台）</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowStocktake(true)}>回收盘点</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="回收库存暂无机器。"
        cols={[
          { label: '品牌型号', render: (r) => `${str(r, 'brand')} ${str(r, 'model')}`.trim() || '—' },
          { label: '串码', render: (r) => str(r, 'imei') || '—' },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'cost_cents', 'costYuan') },
          { label: '估值', num: true, render: (r) => yuanOf(r, 'value_cents', 'valueYuan') },
          { label: '状态', render: (r) => <Tag text={STOCK_STATUS[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'in_stock' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => setTransferUnit(r)}>调拨</button>
                <button className="btn btn-sm" type="button" onClick={() => setConvertUnit(r)}>转销售机</button>
                <button className="btn btn-sm" type="button" onClick={() => setValueAddUnit(r)}>增值</button>
              </span>
            ),
          },
        ]}
        rows={units}
      />
      <h2 className="section-title">增值单</h2>
      <Tbl
        loading={loading}
        emptyText="暂无增值单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'doc_no', 'docNo') || '—'}</span> },
          { label: '类型', render: (r) => str(r, 'kind') || '—' },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'cost_cents', 'costYuan') },
          { label: '新估值', num: true, render: (r) => yuanOf(r, 'new_value_cents', 'newValueYuan') },
          { label: '状态', render: (r) => <Tag text={VALUE_ADD_STATUS[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'done' ? 'green' : str(r, 'status') === 'void' ? 'red' : 'amber'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'pending' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => void completeValueAdd(r)}>完成</button>
                  <button className="btn btn-sm" type="button" onClick={() => void voidValueAdd(r)}>作废</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={valueAdds}
      />
      {transferUnit && (
        <TransferForm
          unit={transferUnit}
          onClose={() => setTransferUnit(null)}
          onSaved={async () => {
            setTransferUnit(null);
            toast('调拨单已生成');
            await load();
          }}
        />
      )}
      {convertUnit && (
        <ConvertForm
          unit={convertUnit}
          onClose={() => setConvertUnit(null)}
          onSaved={async () => {
            setConvertUnit(null);
            toast('已转销售机并进入正常库存');
            await load();
          }}
        />
      )}
      {valueAddUnit && (
        <ValueAddForm
          unit={valueAddUnit}
          onClose={() => setValueAddUnit(null)}
          onSaved={async () => {
            setValueAddUnit(null);
            toast('增值单已新增');
            await load();
          }}
        />
      )}
      {showStocktake && (
        <StocktakeForm
          storeId={props.storeId}
          onClose={() => setShowStocktake(false)}
          onSaved={async () => {
            setShowStocktake(false);
            toast('盘点已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function TransferForm(props: { unit: R; onClose: () => void; onSaved: () => void }) {
  const [stores, setStores] = useState<R[]>([]);
  const [toStoreId, setToStoreId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/stores').then((r) => setStores(arrOf(r, 'stores'))).catch(() => setStores([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!toStoreId) {
      setError('请选择调入的门店');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/transfer-recycle-stock', { stockId: str(props.unit, 'id'), toStoreId, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="回收机调拨" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>{str(props.unit, 'brand')} {str(props.unit, 'model')} · {str(props.unit, 'imei')}</p>
        <div className="field">
          <label>调入门店 *</label>
          <select className="select" value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
            <option value="">请选择</option>
            {stores.map((s) => (
              <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认调拨'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ConvertForm(props: { unit: R; onClose: () => void; onSaved: () => void }) {
  const [price, setPrice] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(price);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的销售价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/convert-recycle-to-product', { stockId: str(props.unit, 'id'), priceYuan: n, name: name.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="回收机转销售机" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>将生成一台二手机商品（串号管理）进入正常库存。</p>
        <div className="field">
          <label>销售价（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div className="field">
          <label>商品名称（可选）</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="默认按品牌型号生成" />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '处理中…' : '确认转换'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ValueAddForm(props: { unit: R; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState('维修');
  const [cost, setCost] = useState('');
  const [newValue, setNewValue] = useState('');
  const [partName, setPartName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(cost);
    if (!Number.isFinite(n) || n < 0) {
      setError('请输入维修/增值成本');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/add-recycle-value-add', {
        stockId: str(props.unit, 'id'), kind, costYuan: n,
        newValueYuan: Number(newValue) || undefined,
        partName: partName.trim() || undefined, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增增值单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>类型</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              {['维修', '换件', '翻新', '其他'].map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>成本（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>新估值（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={newValue} onChange={(e) => setNewValue(e.target.value)} />
          </div>
          <div className="field">
            <label>配件名称</label>
            <input className="input" value={partName} onChange={(e) => setPartName(e.target.value)} />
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

function StocktakeForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [counted, setCounted] = useState('');
  const [missing, setMissing] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (props.storeId === 'all') {
      setError('请先选择一家门店再盘点');
      return;
    }
    const n = Number(counted);
    if (!Number.isFinite(n) || n < 0) {
      setError('请输入实盘台数');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/create-recycle-stocktake', {
        storeId: props.storeId,
        countedCount: n,
        missingImeis: missing.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean),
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
    <Modal title="回收库存盘点" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>实盘台数 *</label>
          <input className="input" type="number" min={0} value={counted} onChange={(e) => setCounted(e.target.value)} />
        </div>
        <div className="field">
          <label>盘亏串码（多个用逗号分隔）</label>
          <textarea className="textarea" value={missing} onChange={(e) => setMissing(e.target.value)} placeholder="IMEI1, IMEI2" />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认盘点'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 以旧换新 ---------------- */

function TradeInSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(`/api/recycle/list-trade-ins${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`);
      setList(arrOf(res, 'trade_ins', 'tradeIns', 'orders'));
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
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>以旧换新订单</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>以旧换新开单</button>
      </div>
      <p className="muted small" style={{ lineHeight: 1.7 }}>
        旧机抵扣计入新机销售单优惠，实收减少；旧机进回收库存（不记回收付款流水），新机正常出库。
      </p>
      <Tbl
        loading={loading}
        emptyText="暂无以旧换新订单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '旧机', render: (r) => str(r, 'old_label', 'oldLabel') || '—' },
          { label: '旧机串码', render: (r) => str(r, 'old_imei', 'oldImei') || '—' },
          // 本列表接口（list-trade-ins）返回 trade_value_cents，值是“元”（模块约定），直接显示；
          // orders.trade_in_cents 的“分”口径只出现在销售订单数据里，不适用于本列表
          { label: '抵扣额', num: true, render: (r) => yuanOf(r, 'trade_value_cents', 'tradeInYuan') },
          { label: '实收', num: true, render: (r) => yuanOf(r, 'order_total_cents', 'totalYuan') },
          { label: '客户', render: (r) => str(r, 'customer_name', 'customerName') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={list}
      />
      {showForm && (
        <TradeInForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('以旧换新单已开出');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function TradeInForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [products, setProducts] = useState<R[]>([]);
  const [productId, setProductId] = useState('');
  const [newImei, setNewImei] = useState('');
  const [price, setPrice] = useState('');
  const [oldModel, setOldModel] = useState('');
  const [oldBrand, setOldBrand] = useState('');
  const [oldImei, setOldImei] = useState('');
  const [tradeIn, setTradeIn] = useState('');
  const [payMethod, setPayMethod] = useState('微信');
  const [customerName, setCustomerName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    const t = Number(tradeIn);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!productId) {
      setError('请选择新机商品');
      return;
    }
    if (!Number.isFinite(p) || p <= 0) {
      setError('请输入新机单价');
      return;
    }
    if (!oldModel.trim() || !oldImei.trim()) {
      setError('请填写旧机型号与串码');
      return;
    }
    const se = serialError(oldImei);
    if (se) {
      setError(se.replace('串号', '旧机串码'));
      return;
    }
    if (!Number.isFinite(t) || t < 0) {
      setError('请输入旧机抵扣额');
      return;
    }
    // 串号商品后端要求逐台带新机串码（items[].imei），否则建单被拒
    const selProduct = products.find((x) => str(x, 'id') === productId);
    const needNewImei = !!selProduct && (selProduct.serialManaged === true || selProduct.serial_managed === true);
    if (needNewImei) {
      const ne = serialError(newImei);
      if (ne) {
        setError(ne.replace('串号', '新机串码'));
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/create-trade-in-order', {
        storeId, payMethod, oldBrand: oldBrand.trim() || undefined, oldModel: oldModel.trim(),
        oldImei: oldImei.replace(/\s+/g, ''), tradeInYuan: t,
        customerName: customerName.trim() || undefined,
        items: [{ productId, qty: 1, price: p, ...(needNewImei ? { imei: newImei.replace(/\s+/g, '') } : {}) }],
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="以旧换新开单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>新机商品 *</label>
          <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">请选择商品</option>
            {products.map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')} {str(p, 'spec') ? `· ${str(p, 'spec')}` : ''}</option>
            ))}
          </select>
        </div>
        {(() => {
          const sel = products.find((x) => str(x, 'id') === productId);
          return sel && (sel.serialManaged === true || sel.serial_managed === true) ? (
            <div className="field">
              <label>新机串码 *（串号商品逐台出售）</label>
              <input className="input" value={newImei} onChange={(e) => setNewImei(e.target.value)} />
            </div>
          ) : null;
        })()}
        <div className="form-grid">
          <div className="field">
            <label>新机单价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="field">
            <label>旧机抵扣（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={tradeIn} onChange={(e) => setTradeIn(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>旧机品牌</label>
            <input className="input" value={oldBrand} onChange={(e) => setOldBrand(e.target.value)} />
          </div>
          <div className="field">
            <label>旧机型号 *</label>
            <input className="input" value={oldModel} onChange={(e) => setOldModel(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>旧机串码 *</label>
            <input className="input" value={oldImei} onChange={(e) => setOldImei(e.target.value)} />
          </div>
          <div className="field">
            <label>支付方式</label>
            <select className="select" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              {/* 本表单不挂会员，后端「会员余额」付款必须带 memberId，故不提供该选项 */}
              {['现金', '微信', '支付宝', '银行卡', '其他'].map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>客户姓名</label>
          <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '开单中…' : '确认开单'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 转售与采购 ---------------- */

function ResaleSection(props: { storeId: string; toast: (m: string) => void }) {
  const [resales, setResales] = useState<R[]>([]);
  const [purchases, setPurchases] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showPurchase, setShowPurchase] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [r, p] = await Promise.all([
        apiRaw.get<R>(`/api/recycle/list-recycle-resales${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/recycle/list-recycle-purchases${qs({ limit: 100 })}`),
      ]);
      setResales(arrOf(r, 'resales'));
      setPurchases(arrOf(p, 'purchases'));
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
  const voidResale = async (r: R) => {
    if (!window.confirm('确认撤销这笔转售吗？收款将冲回，回收机回到在库。')) return;
    try {
      await apiRaw.post('/api/recycle/void-recycle-resale', { resaleId: str(r, 'id') });
      toast('转售已撤销，回收机已回到在库');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const voidPurchase = async (r: R) => {
    if (!window.confirm('确认作废这张回收采购单吗？仅当所购机器都还在库时可作废，已付款将冲回。')) return;
    try {
      await apiRaw.post('/api/recycle/void-recycle-purchase', { purchaseId: str(r, 'id') });
      toast('回收采购单已作废');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>回收转售</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowPurchase(true)}>批量收购</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无转售记录。"
        cols={[
          { label: '品牌型号', render: (r) => `${str(r, 'brand')} ${str(r, 'model')}`.trim() || '—' },
          { label: '串码', render: (r) => str(r, 'imei') || '—' },
          { label: '成本', num: true, render: (r) => yuanOf(r, 'cost_cents', 'costYuan') },
          { label: '售价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '毛利', num: true, render: (r) => yuanOf(r, 'gross_cents', 'grossYuan') },
          { label: '买家', render: (r) => str(r, 'buyer_name', 'buyerName') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void voidResale(r)}>撤销转售</button>
            ),
          },
        ]}
        rows={resales}
      />
      <h2 className="section-title">回收采购入库</h2>
      <Tbl
        loading={loading}
        emptyText="暂无回收采购记录。"
        cols={[
          { label: '供应商', render: (r) => <span className="bold">{str(r, 'supplier')}</span> },
          { label: '台数', render: (r) => String(num(r, 'count', 'item_count')) },
          { label: '总成本', num: true, render: (r) => yuanOf(r, 'total_cost_cents', 'totalCostYuan') },
          { label: '已付', num: true, render: (r) => yuanOf(r, 'paid_cents', 'paidYuan') },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void voidPurchase(r)}>作废</button>
            ),
          },
        ]}
        rows={purchases}
      />
      <p className="muted small">转售出库请在「回收库存」页对在库机器操作（转售入口在库存行内完成）；回收采购退货按库存逐台处理。</p>
      {showPurchase && (
        <PurchaseForm
          storeId={props.storeId}
          onClose={() => setShowPurchase(false)}
          onSaved={async () => {
            setShowPurchase(false);
            toast('批量收购已入库');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function PurchaseForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [supplier, setSupplier] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [imei, setImei] = useState('');
  const [price, setPrice] = useState('');
  const [paid, setPaid] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!supplier.trim()) {
      setError('请填写供应商');
      return;
    }
    const n = Number(price);
    if (!brand.trim() || !model.trim() || !imei.trim() || !Number.isFinite(n) || n <= 0) {
      setError('请填写品牌、型号、串码与单台收购价');
      return;
    }
    const se = serialError(imei);
    if (se) {
      setError(se);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/create-recycle-purchase', {
        storeId, supplier: supplier.trim(),
        items: [{ brand: brand.trim(), model: model.trim(), imei: imei.replace(/\s+/g, ''), priceYuan: n }],
        ...(paid ? { paidYuan: Number(paid) } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="批量收购（单台录入，可重复提交）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>供应商 *</label>
          <input className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>品牌 *</label>
            <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
          </div>
          <div className="field">
            <label>型号 *</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>串码 *</label>
            <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} />
          </div>
          <div className="field">
            <label>收购价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>本次已付（元，默认全额）</label>
          <input className="input" type="number" min={0} step="0.01" value={paid} onChange={(e) => setPaid(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '入库中…' : '确认入库'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 取消回访 ---------------- */

function FeedbackSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(`/api/recycle/list-recycle-cancel-feedbacks${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`);
      setList(arrOf(res, 'feedbacks'));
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
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <p className="muted small" style={{ lineHeight: 1.7 }}>取消回收单时自动生成待回访记录；回访后登记是否挽回。</p>
      <Tbl
        loading={loading}
        emptyText="暂无取消回访记录。"
        cols={[
          { label: '客户', render: (r) => str(r, 'customer_name', 'customerName') || '—' },
          { label: '品牌型号', render: (r) => `${str(r, 'brand')} ${str(r, 'model')}`.trim() || '—' },
          { label: '取消原因', render: (r) => str(r, 'reason') || '—' },
          { label: '是否挽回', render: (r) => <Tag text={r.recovered === true ? '已挽回' : r.recovered === false ? '未挽回' : '待回访'} tone={r.recovered === true ? 'green' : r.recovered === false ? 'red' : 'amber'} /> },
          { label: '回访备注', render: (r) => str(r, 'note') || '—' },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => setEditing(r)}>登记回访</button>
            ),
          },
        ]}
        rows={list}
      />
      {editing && (
        <FeedbackForm
          fb={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            toast('回访已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function FeedbackForm(props: { fb: R; onClose: () => void; onSaved: () => void }) {
  const [recovered, setRecovered] = useState(props.fb.recovered === true);
  const [note, setNote] = useState(str(props.fb, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/recycle/register-recycle-cancel-feedback', { feedbackId: str(props.fb, 'id'), recovered, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记回访反馈" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label><input type="checkbox" checked={recovered} onChange={(e) => setRecovered(e.target.checked)} /> 已挽回客户</label>
        </div>
        <div className="field">
          <label>回访备注</label>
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    apiRaw
      .get<R>(`/api/recycle/get-recycle-stats${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`)
      .then((r) => setStats(r))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId]);
  if (loading) return <div className="empty">正在加载统计…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="empty">暂无统计数据。</div>;
  const byStore = arrOf(stats, 'by_store', 'byStore');
  return (
    <div>
      <Stats
        items={[
          { label: '回收单数', value: String(num(stats, 'recycled_count', 'recycleCount', 'total_count')) },
          { label: '回收金额', value: fmtMoney(num(stats, 'recycled_cents', 'recycleAmountYuan')) },
          { label: '转售单数', value: String(num(stats, 'resold_count', 'resaleCount')) },
          { label: '转售金额', value: fmtMoney(num(stats, 'resold_cents', 'resaleAmountYuan')) },
          { label: '以旧换新单数', value: String(num(stats, 'tradein_count', 'tradeInCount')) },
          { label: '在库台数', value: String(num(stats, 'stock_count', 'inStockCount')) },
          { label: '在库价值', value: fmtMoney(num(stats, 'stock_value_cents', 'stockValueYuan')) },
        ]}
      />
      {byStore.length > 0 && (
        <Tbl
          cols={[
            { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
            { label: '回收数', render: (r) => String(num(r, 'recycled_count', 'count')) },
            { label: '回收金额', num: true, render: (r) => yuanOf(r, 'recycled_cents', 'amountYuan') },
            { label: '转售数', render: (r) => String(num(r, 'resold_count')) },
            { label: '转售金额', num: true, render: (r) => yuanOf(r, 'resold_cents') },
          ]}
          rows={byStore}
        />
      )}
    </div>
  );
}
