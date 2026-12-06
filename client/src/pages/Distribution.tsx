import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Tag, Tbl, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

export default function DistributionPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('distributors');
  return (
    <div>
      <h1 className="page-title">分销</h1>
      <p className="page-sub">分销商、分销单、退货换货、价保返利与汇总。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'distributors', label: '分销商' },
          { key: 'orders', label: '分销单' },
          { key: 'returns', label: '退货 / 换货' },
          { key: 'rebate', label: '价保 / 返利' },
          { key: 'summary', label: '汇总' },
        ]}
      />
      {tab === 'distributors' && <DistributorsSection toast={props.toast} />}
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'returns' && <ReturnsSection toast={props.toast} />}
      {tab === 'rebate' && <RebateSection toast={props.toast} />}
      {tab === 'summary' && <SummarySection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 分销商 ---------------- */

function DistributorsSection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>('/api/distribution/list-distributors');
      setList(arrOf(res, 'distributors'));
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
  const toggle = async (d: R) => {
    try {
      await apiRaw.post('/api/distribution/set-distributor-active', { id: str(d, 'id'), active: d.active === false });
      toast(d.active === false ? '分销商已启用' : '分销商已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>分销商档案</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增分销商</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无分销商。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '联系人', render: (r) => str(r, 'contact') || '—' },
          { label: '电话', render: (r) => str(r, 'phone') || '—' },
          { label: '区域', render: (r) => str(r, 'region') || '—' },
          { label: '等级', render: (r) => str(r, 'level') || '—' },
          { label: '结算', render: (r) => (str(r, 'settle_mode', 'settleMode') === 'credit' ? `账期 ${num(r, 'credit_days', 'creditDays')} 天` : '现结') },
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
        <DistributorForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '分销商已更新' : '分销商已新增');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function DistributorForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(str(props.initial, 'name'));
  const [contact, setContact] = useState(str(props.initial, 'contact'));
  const [phone, setPhone] = useState(str(props.initial, 'phone'));
  const [region, setRegion] = useState(str(props.initial, 'region'));
  const [level, setLevel] = useState(str(props.initial, 'level'));
  const [settleMode, setSettleMode] = useState(str(props.initial, 'settle_mode', 'settleMode') || 'cash');
  const [creditDays, setCreditDays] = useState(String(num(props.initial, 'credit_days', 'creditDays') || ''));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写分销商名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/save-distributor', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        name: name.trim(), contact: contact.trim() || undefined, phone: phone.trim() || undefined,
        region: region.trim() || undefined, level: level.trim() || undefined,
        settleMode, creditDays: settleMode === 'credit' ? Number(creditDays) || 0 : 0,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑分销商' : '新增分销商'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>分销商名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>联系人</label>
            <input className="input" value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <div className="field">
            <label>电话</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>区域</label>
            <input className="input" value={region} onChange={(e) => setRegion(e.target.value)} />
          </div>
          <div className="field">
            <label>等级</label>
            <input className="input" value={level} onChange={(e) => setLevel(e.target.value)} placeholder="如：A级" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>结算方式</label>
            <select className="select" value={settleMode} onChange={(e) => setSettleMode(e.target.value)}>
              <option value="cash">现结</option>
              <option value="credit">账期</option>
            </select>
          </div>
          {settleMode === 'credit' && (
            <div className="field">
              <label>账期（天）</label>
              <input className="input" type="number" min={0} max={365} value={creditDays} onChange={(e) => setCreditDays(e.target.value)} />
            </div>
          )}
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 分销单 ---------------- */

function OrdersSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [collectOrder, setCollectOrder] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/distribution/list-dist-orders${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`,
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
  }, [props.storeId]);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>分销单</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新增分销单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无分销单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '分销商', render: (r) => str(r, 'distributor_name', 'distributorName') || '—' },
          { label: '总额', num: true, render: (r) => yuanOf(r, 'total_cents', 'totalYuan') },
          { label: '已收', num: true, render: (r) => yuanOf(r, 'paid_cents', 'paidYuan') },
          { label: '欠款', num: true, render: (r) => yuanOf(r, 'due_cents', 'dueYuan') },
          {
            label: '收款状态',
            render: (r) => (
              <Tag
                text={str(r, 'pay_state', 'payState') === 'settled' ? '已结清' : str(r, 'pay_state', 'payState') === 'partial' ? '部分收款' : '未收款'}
                tone={str(r, 'pay_state', 'payState') === 'settled' ? 'green' : 'amber'}
              />
            ),
          },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          { label: '状态', render: (r) => (str(r, 'status') === 'voided' ? <Tag text="已作废" tone="red" /> : <Tag text="正常" tone="green" />) },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {num(r, 'due_cents', 'dueYuan') > 0 && str(r, 'status') !== 'voided' && (
                  <button className="btn btn-sm" type="button" onClick={() => setCollectOrder(r)}>收款核销</button>
                )}
                {str(r, 'status') !== 'voided' && (
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={async () => {
                      if (!window.confirm('确认作废这张分销单吗？库存、串码、应收将回滚，已收款将退回。已有退货记录的单不能作废。')) return;
                      try {
                        await apiRaw.post('/api/distribution/void-dist-order', { orderId: str(r, 'id') });
                        toast('分销单已作废并回滚');
                        await load();
                      } catch (e) {
                        toast(errMsg(e));
                      }
                    }}
                  >
                    作废
                  </button>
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
            toast('分销单已新增');
            await load();
          }}
        />
      )}
      {collectOrder && (
        <CollectForm
          order={collectOrder}
          onClose={() => setCollectOrder(null)}
          onSaved={async () => {
            setCollectOrder(null);
            toast('收款已核销');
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
  const [distributors, setDistributors] = useState<R[]>([]);
  const [distributorId, setDistributorId] = useState('');
  const [products, setProducts] = useState<R[]>([]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [imei, setImei] = useState('');
  const [paid, setPaid] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/distribution/list-distributors').then((r) => setDistributors(arrOf(r, 'distributors'))).catch(() => setDistributors([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    const q = Number(qty);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!distributorId) {
      setError('请选择分销商');
      return;
    }
    if (!productId || !Number.isFinite(q) || q <= 0 || !Number.isFinite(p) || p <= 0) {
      setError('请选择商品并填写数量与分销单价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/create-dist-order', {
        storeId, distributorId, paidYuan: Number(paid) || 0,
        note: note.trim() || undefined,
        items: [{ productId, qty: q, priceYuan: p, ...(imei.trim() ? { imeis: [imei.trim()] } : {}) }],
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增分销单（单商品行，可重复开单）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>分销商 *</label>
          <select className="select" value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
            <option value="">请选择分销商</option>
            {distributors.filter((d) => d.active !== false).map((d) => (
              <option key={str(d, 'id')} value={str(d, 'id')}>{str(d, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>商品 *</label>
          <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">请选择商品</option>
            {products.map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')} {str(p, 'spec') ? `· ${str(p, 'spec')}` : ''}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
          <div className="field">
            <label>分销单价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>串号（串号商品必填，多个用逗号分隔）</label>
          <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} placeholder="IMEI" />
        </div>
        <div className="field">
          <label>本次已付（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={paid} onChange={(e) => setPaid(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '开单中…' : '确认开单'}</button>
        </div>
      </form>
    </Modal>
  );
}

function CollectForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const due = num(props.order, 'due_cents', 'dueYuan');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的收款金额');
      return;
    }
    if (due > 0 && n > due) {
      setError(`收款金额不能超过欠款 ${fmtMoney(due)}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiRaw.post<R>('/api/distribution/collect-dist-payment', { orderId: str(props.order, 'id'), amountYuan: n });
      void res;
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="分销单收款核销" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>单号 {str(props.order, 'order_no', 'orderNo')} · 欠款 {fmtMoney(due)}</p>
        <div className="field">
          <label>收款金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '核销中…' : '确认收款'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 退货 / 换货 ---------------- */

function ReturnsSection(_props: { toast: (m: string) => void }) {
  const [returns, setReturns] = useState<R[]>([]);
  const [exchanges, setExchanges] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showReturn, setShowReturn] = useState(false);
  const [showExchange, setShowExchange] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [r, e] = await Promise.all([
        apiRaw.get<R>(`/api/distribution/list-dist-returns${qs({ limit: 200 })}`),
        apiRaw.get<R>(`/api/distribution/list-dist-exchanges${qs({ limit: 200 })}`),
      ]);
      setReturns(arrOf(r, 'returns'));
      setExchanges(arrOf(e, 'exchanges'));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>分销退货</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowExchange(true)}>分销换货</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowReturn(true)}>新增退货</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无分销退货。"
        cols={[
          { label: '分销单号', render: (r) => str(r, 'order_no', 'orderNo') || '—' },
          { label: '商品', render: (r) => str(r, 'product_name', 'productName') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '退货金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={returns}
      />
      <h2 className="section-title">分销换货</h2>
      <Tbl
        loading={loading}
        emptyText="暂无分销换货。"
        cols={[
          { label: '分销单号', render: (r) => str(r, 'order_no', 'orderNo') || '—' },
          { label: '退回串号', render: (r) => str(r, 'in_imei', 'inImei') || '—' },
          { label: '换出串号', render: (r) => str(r, 'out_imei', 'outImei') || '—' },
          { label: '新机分销价', num: true, render: (r) => yuanOf(r, 'out_price_cents', 'outPriceYuan') },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={exchanges}
      />
      {showReturn && (
        <ReturnForm
          onClose={() => setShowReturn(false)}
          onSaved={async () => {
            setShowReturn(false);
            toast('退货已登记');
            await load();
          }}
        />
      )}
      {showExchange && (
        <ExchangeForm
          onClose={() => setShowExchange(false)}
          onSaved={async () => {
            setShowExchange(false);
            toast('换货已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ReturnForm(props: { onClose: () => void; onSaved: () => void }) {
  const [orders, setOrders] = useState<R[]>([]);
  const [orderId, setOrderId] = useState('');
  const [products, setProducts] = useState<R[]>([]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [imei, setImei] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/distribution/list-dist-orders').then((r) => setOrders(arrOf(r, 'orders'))).catch(() => setOrders([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!orderId || !productId) {
      setError('请选择分销单与退货商品');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/create-dist-return', {
        orderId, productId, qty: Number(qty) || 1,
        ...(imei.trim() ? { imeis: imei.split(/[,，]/).map((s) => s.trim()).filter(Boolean) } : {}),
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
    <Modal title="分销退货" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>分销单 *</label>
          <select className="select" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            <option value="">请选择</option>
            {orders.map((o) => (
              <option key={str(o, 'id')} value={str(o, 'id')}>{str(o, 'order_no', 'orderNo')} · {str(o, 'distributor_name', 'distributorName')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>退货商品 *</label>
            <select className="select" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">请选择</option>
              {products.map((p) => (
                <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>串号（串号商品逐台，逗号分隔）</label>
          <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认退货'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ExchangeForm(props: { onClose: () => void; onSaved: () => void }) {
  const [orders, setOrders] = useState<R[]>([]);
  const [orderId, setOrderId] = useState('');
  const [products, setProducts] = useState<R[]>([]);
  const [outProductId, setOutProductId] = useState('');
  const [inImei, setInImei] = useState('');
  const [outImei, setOutImei] = useState('');
  const [outPrice, setOutPrice] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/distribution/list-dist-orders').then((r) => setOrders(arrOf(r, 'orders'))).catch(() => setOrders([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!orderId || !outProductId || !inImei.trim() || !outImei.trim()) {
      setError('请填写分销单、换出商品与新旧串号');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/create-dist-exchange', {
        orderId, inImei: inImei.trim(), outProductId, outImei: outImei.trim(),
        outPriceYuan: Number(outPrice) || 0, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="分销换货（一退一换）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>分销单 *</label>
          <select className="select" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            <option value="">请选择</option>
            {orders.map((o) => (
              <option key={str(o, 'id')} value={str(o, 'id')}>{str(o, 'order_no', 'orderNo')} · {str(o, 'distributor_name', 'distributorName')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>退回旧机串号 *</label>
            <input className="input" value={inImei} onChange={(e) => setInImei(e.target.value)} />
          </div>
          <div className="field">
            <label>换出新机串号 *</label>
            <input className="input" value={outImei} onChange={(e) => setOutImei(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>换出商品 *</label>
            <select className="select" value={outProductId} onChange={(e) => setOutProductId(e.target.value)}>
              <option value="">请选择</option>
              {products.map((p) => (
                <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>新机分销价（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={outPrice} onChange={(e) => setOutPrice(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认换货'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 价保 / 返利 ---------------- */

function RebateSection(_props: { toast: (m: string) => void }) {
  const [protections, setProtections] = useState<R[]>([]);
  const [rules, setRules] = useState<R[]>([]);
  const [rebates, setRebates] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showProtection, setShowProtection] = useState(false);
  const [showRule, setShowRule] = useState(false);
  const [showGenerate, setShowGenerate] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, r, b] = await Promise.all([
        apiRaw.get<R>('/api/distribution/list-price-protections'),
        apiRaw.get<R>('/api/distribution/list-rebate-rules'),
        apiRaw.get<R>('/api/distribution/list-rebates'),
      ]);
      setProtections(arrOf(p, 'protections'));
      setRules(arrOf(r, 'rules'));
      setRebates(arrOf(b, 'rebates'));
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
  const settleProtection = async (p: R, mode: 'offset' | 'pay') => {
    try {
      await apiRaw.post('/api/distribution/settle-price-protection', { id: str(p, 'id'), mode });
      toast(mode === 'offset' ? '价保已抵货款' : '价保已打款');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const settleRebate = async (b: R, mode: 'offset' | 'pay') => {
    try {
      await apiRaw.post('/api/distribution/settle-rebate', { id: str(b, 'id'), mode });
      toast(mode === 'offset' ? '返利已抵货款' : '返利已打款');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleRule = async (r: R) => {
    try {
      await apiRaw.post('/api/distribution/set-rebate-rule-active', { id: str(r, 'id'), active: r.active === false });
      toast(r.active === false ? '返利规则已启用' : '返利规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>价保单</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowProtection(true)}>新增价保单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无价保单。"
        cols={[
          { label: '分销商', render: (r) => str(r, 'distributor_name', 'distributorName') || '—' },
          { label: '商品', render: (r) => str(r, 'product_name', 'productName') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '原价', num: true, render: (r) => yuanOf(r, 'old_price_cents', 'oldPriceYuan') },
          { label: '现价', num: true, render: (r) => yuanOf(r, 'new_price_cents', 'newPriceYuan') },
          { label: '补偿额', num: true, render: (r) => yuanOf(r, 'diff_cents', 'diffYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'paid' ? '已打款' : str(r, 'status') === 'applied' ? '已处理' : '待处理'} tone={str(r, 'status') === 'pending' ? 'amber' : 'green'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'pending' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => void settleProtection(r, 'offset')}>抵货款</button>
                  <button className="btn btn-sm" type="button" onClick={() => void settleProtection(r, 'pay')}>打款</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={protections}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>返利规则</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowRule(true)}>新增返利规则</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowGenerate(true)}>按规则生成返利</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无返利规则。"
        cols={[
          { label: '规则', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '口径', render: (r) => (str(r, 'basis') === 'qty' ? '按销量' : '按销售额') },
          { label: '方式', render: (r) => (str(r, 'mode') === 'percent' ? `比例 ${num(r, 'rate_percent', 'ratePercent')}%` : `固定 ${fmtMoney(num(r, 'fixed_cents', 'fixedYuan'))}`) },
          { label: '门槛', render: (r) => (str(r, 'basis') === 'qty' ? `${num(r, 'threshold_qty', 'thresholdQty')} 台` : fmtMoney(num(r, 'threshold_cents', 'thresholdYuan'))) },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggleRule(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={rules}
      />
      <h2 className="section-title">返利单</h2>
      <Tbl
        loading={loading}
        emptyText="暂无返利单。"
        cols={[
          { label: '规则', render: (r) => str(r, 'rule_name', 'ruleName') || '—' },
          { label: '分销商', render: (r) => str(r, 'distributor_name', 'distributorName') || '—' },
          { label: '返利金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'paid' ? '已打款' : str(r, 'status') === 'applied' ? '已处理' : '待处理'} tone={str(r, 'status') === 'pending' ? 'amber' : 'green'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'pending' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => void settleRebate(r, 'offset')}>抵货款</button>
                  <button className="btn btn-sm" type="button" onClick={() => void settleRebate(r, 'pay')}>打款</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={rebates}
      />
      {showProtection && (
        <ProtectionForm
          onClose={() => setShowProtection(false)}
          onSaved={async () => {
            setShowProtection(false);
            toast('价保单已新增');
            await load();
          }}
        />
      )}
      {showRule && (
        <RebateRuleForm
          onClose={() => setShowRule(false)}
          onSaved={async () => {
            setShowRule(false);
            toast('返利规则已保存');
            await load();
          }}
        />
      )}
      {showGenerate && (
        <GenerateRebateForm
          rules={rules}
          onClose={() => setShowGenerate(false)}
          onSaved={async () => {
            setShowGenerate(false);
            toast('返利单已生成');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ProtectionForm(props: { onClose: () => void; onSaved: () => void }) {
  const [distributors, setDistributors] = useState<R[]>([]);
  const [distributorId, setDistributorId] = useState('');
  const [productName, setProductName] = useState('');
  const [qty, setQty] = useState('1');
  const [oldPrice, setOldPrice] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/distribution/list-distributors').then((r) => setDistributors(arrOf(r, 'distributors'))).catch(() => setDistributors([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const o = Number(oldPrice);
    const n = Number(newPrice);
    if (!distributorId) {
      setError('请选择分销商');
      return;
    }
    if (!productName.trim()) {
      setError('请填写商品名称');
      return;
    }
    if (!Number.isFinite(o) || !Number.isFinite(n) || n >= o) {
      setError('现价必须低于原价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/create-price-protection', {
        distributorId, productName: productName.trim(), qty: Number(qty) || 1,
        oldPriceYuan: o, newPriceYuan: n, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增价保单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>补偿额 =（原价 − 现价）× 数量；现价不低于原价时服务端会报错。</p>
        <div className="field">
          <label>分销商 *</label>
          <select className="select" value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
            <option value="">请选择</option>
            {distributors.map((d) => (
              <option key={str(d, 'id')} value={str(d, 'id')}>{str(d, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>商品名称 *</label>
            <input className="input" value={productName} onChange={(e) => setProductName(e.target.value)} />
          </div>
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>原价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={oldPrice} onChange={(e) => setOldPrice(e.target.value)} />
          </div>
          <div className="field">
            <label>现价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} />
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

function RebateRuleForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [basis, setBasis] = useState('amount');
  const [mode, setMode] = useState('percent');
  const [rate, setRate] = useState('');
  const [fixed, setFixed] = useState('');
  const [thresholdYuan, setThresholdYuan] = useState('');
  const [thresholdQty, setThresholdQty] = useState('');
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
      await apiRaw.post('/api/distribution/save-rebate-rule', {
        name: name.trim(), basis, mode,
        ratePercent: mode === 'percent' ? Number(rate) || 0 : undefined,
        fixedYuan: mode === 'fixed' ? Number(fixed) || 0 : undefined,
        thresholdYuan: basis === 'amount' ? Number(thresholdYuan) || 0 : undefined,
        thresholdQty: basis === 'qty' ? Number(thresholdQty) || 0 : undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增返利规则" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>规则名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>返利口径</label>
            <select className="select" value={basis} onChange={(e) => setBasis(e.target.value)}>
              <option value="amount">按销售额</option>
              <option value="qty">按销量</option>
            </select>
          </div>
          <div className="field">
            <label>计算方式</label>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="percent">比例</option>
              <option value="fixed">固定金额</option>
            </select>
          </div>
        </div>
        <div className="form-grid">
          {mode === 'percent' ? (
            <div className="field">
              <label>比例（%）</label>
              <input className="input" type="number" min={0} max={100} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>固定返利（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={fixed} onChange={(e) => setFixed(e.target.value)} />
            </div>
          )}
          {basis === 'amount' ? (
            <div className="field">
              <label>销售额门槛（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={thresholdYuan} onChange={(e) => setThresholdYuan(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>销量门槛（台）</label>
              <input className="input" type="number" min={0} value={thresholdQty} onChange={(e) => setThresholdQty(e.target.value)} />
            </div>
          )}
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function GenerateRebateForm(props: { rules: R[]; onClose: () => void; onSaved: () => void }) {
  const [ruleId, setRuleId] = useState('');
  const [distributors, setDistributors] = useState<R[]>([]);
  const [distributorId, setDistributorId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/distribution/list-distributors').then((r) => setDistributors(arrOf(r, 'distributors'))).catch(() => setDistributors([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ruleId || !distributorId || !from || !to) {
      setError('请选择规则、分销商与起止日期');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/distribution/generate-rebate', {
        ruleId, distributorId, periodFrom: from, periodTo: to, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="按规则生成返利" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>未达到规则门槛时服务端会直接报错。</p>
        <div className="field">
          <label>返利规则 *</label>
          <select className="select" value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
            <option value="">请选择</option>
            {props.rules.filter((r) => r.active !== false).map((r) => (
              <option key={str(r, 'id')} value={str(r, 'id')}>{str(r, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>分销商 *</label>
          <select className="select" value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
            <option value="">请选择</option>
            {distributors.map((d) => (
              <option key={str(d, 'id')} value={str(d, 'id')}>{str(d, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>周期开始 *</label>
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label>周期结束 *</label>
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '生成中…' : '生成返利单'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 汇总 ---------------- */

function SummarySection(props: { storeId: string }) {
  const [rows, setRows] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    apiRaw
      .get<R>(`/api/distribution/get-distributor-summary${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`)
      .then((r) => setRows(arrOf(r, 'rows')))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId]);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Tbl
        loading={loading}
        emptyText="暂无分销汇总数据。"
        cols={[
          { label: '分销商', render: (r) => <span className="bold">{str(r, 'distributor_name', 'distributorName', 'name')}</span> },
          { label: '单数', render: (r) => String(num(r, 'order_count', 'orderCount')) },
          { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
          { label: '已收', num: true, render: (r) => yuanOf(r, 'received_cents', 'receivedYuan') },
          { label: '未结欠款', num: true, render: (r) => yuanOf(r, 'due_cents', 'dueYuan') },
          { label: '退货金额', num: true, render: (r) => yuanOf(r, 'return_cents', 'returnYuan') },
          { label: '已给返利', num: true, render: (r) => yuanOf(r, 'rebate_cents', 'rebateYuan') },
          { label: '已给价保', num: true, render: (r) => yuanOf(r, 'protection_cents', 'protectionYuan') },
        ]}
        rows={rows}
      />
    </div>
  );
}
