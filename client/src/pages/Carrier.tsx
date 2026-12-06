import { useEffect, useState, type FormEvent } from 'react';
import * as XLSX from 'xlsx';
import api, { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

/* 使用范围：门店多选（第十二批）。不选 = 全部门店通用。 */
function StoreScopePicker(props: { stores: R[]; value: string[]; onChange: (v: string[]) => void }) {
  const toggle = (id: string) => {
    props.onChange(props.value.includes(id) ? props.value.filter((x) => x !== id) : [...props.value, id]);
  };
  return (
    <div style={{ border: '1px solid var(--border, #ddd)', borderRadius: 6, padding: '6px 10px', maxHeight: 130, overflowY: 'auto' }}>
      {props.stores.length === 0 && <span className="muted small">门店加载中…</span>}
      {props.stores.map((st) => (
        <label key={str(st, 'id')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={props.value.includes(str(st, 'id'))} onChange={() => toggle(str(st, 'id'))} />
          {str(st, 'name')}
        </label>
      ))}
      <div className="muted small" style={{ marginTop: 4 }}>
        {props.value.length === 0 ? '未选择 = 全部门店通用' : `已选 ${props.value.length} 家门店`}
      </div>
    </div>
  );
}

function useStores(): R[] {
  const [stores, setStores] = useState<R[]>([]);
  useEffect(() => {
    void apiRaw.get<R>('/api/stores').then((r) => setStores(arrOf(r, 'stores'))).catch(() => setStores([]));
  }, []);
  return stores;
}

/** 业务类型（carrier_configs kind=biztype 配置驱动，与设置界面同一数据源）。 */
function useBizTypes(): R[] {
  const [list, setList] = useState<R[]>([]);
  useEffect(() => {
    void apiRaw.get<R>('/api/carrier/list-carrier-biztypes').then((r) => setList(arrOf(r, 'biztypes'))).catch(() => setList([]));
  }, []);
  return list;
}

const OPERATOR_OPTIONS = ['移动', '联通', '电信', '广电'];

/** 规则/方案的使用范围文案：门店名列表或「全部门店」。 */
function scopeText(r: R): string {
  const names = (r.scope_store_names as unknown[] | undefined) ?? [];
  if (Array.isArray(names) && names.length) return names.map((x) => String(x)).join('、');
  const ids = (r.scope_store_ids as unknown[] | undefined) ?? [];
  if (Array.isArray(ids) && ids.length) return `${ids.length} 家门店`;
  return '全部门店';
}

export default function CarrierPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('orders');
  return (
    <div>
      <h1 className="page-title">运营商</h1>
      <p className="page-sub">办业务、佣金结算、达量奖励与套餐用户。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'orders', label: '业务单' },
          { key: 'plans', label: '套餐与渠道' },
          { key: 'commission', label: '佣金与达量' },
          { key: 'board', label: '任务跟进' },
          { key: 'payroll', label: '工资明细' },
          { key: 'recon', label: '逐单对账' },
          { key: 'prepaid', label: '预存款台账' },
          { key: 'settlements', label: '月度结算' },
          { key: 'users', label: '套餐用户' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'plans' && <PlansSection toast={props.toast} />}
      {tab === 'commission' && <CommissionSection toast={props.toast} />}
      {tab === 'board' && <TaskBoardSection toast={props.toast} />}
      {tab === 'payroll' && <PayrollSection toast={props.toast} />}
      {tab === 'recon' && <ReconSection toast={props.toast} />}
      {tab === 'prepaid' && <PrepaidSection toast={props.toast} />}
      {tab === 'settlements' && <SettlementsSection toast={props.toast} />}
      {tab === 'users' && <UsersSection toast={props.toast} />}
      {tab === 'stats' && <StatsSection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 业务单 ---------------- */

function OrdersSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editRow, setEditRow] = useState<R | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/carrier/list-carrier-orders${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, status: status || undefined, keyword: keyword.trim() || undefined, limit: 200 })}`,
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
  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const refund = async () => {
    if (selected.size === 0) {
      toast('请先勾选要退款的业务单');
      return;
    }
    if (!window.confirm(`确认批量退款选中的 ${selected.size} 单吗？已结算佣金将同时冲回。`)) return;
    try {
      const res = await apiRaw.post<R>('/api/carrier/refund-carrier-orders', { ids: [...selected] });
      toast(`已退款 ${num(res, 'refunded')} 单，跳过 ${num(res, 'skipped')} 单`);
      setSelected(new Set());
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const payCommissions = async () => {
    if (selected.size === 0) {
      toast('请先勾选要结算佣金的业务单');
      return;
    }
    try {
      const res = await apiRaw.post<R>('/api/carrier/pay-carrier-commissions', { ids: [...selected] });
      toast(`已结算 ${num(res, 'paid_count', 'paidCount')} 单，佣金合计 ${fmtMoney(num(res, 'total_cents', 'totalYuan'))}`);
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
        <select className="select" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="active">正常</option>
          <option value="refunded">已退款</option>
        </select>
        <input className="input" style={{ maxWidth: 220 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="单号 / 姓名 / 电话 / 套餐 / 工号" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>搜索</button>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => void refund()}>批量退款</button>
        <button className="btn btn-sm" type="button" onClick={() => void payCommissions()}>结算选中佣金</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>办业务</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无运营商业务单。"
        cols={[
          { label: '', render: (r) => <input type="checkbox" checked={selected.has(str(r, 'id'))} onChange={() => toggle(str(r, 'id'))} aria-label="选择" /> },
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '业务类型', render: (r) => str(r, 'biz_type', 'bizType') || '—' },
          { label: '客户', render: (r) => `${str(r, 'customer_name', 'customerName') || ''} ${str(r, 'customer_phone', 'customerPhone') || ''}`.trim() || '—' },
          { label: '套餐', render: (r) => str(r, 'plan_name', 'planName') || '—' },
          { label: '工号', render: (r) => str(r, 'worker_no', 'workerNo') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '佣金', num: true, render: (r) => yuanOf(r, 'commission_cents', 'commissionYuan') },
          { label: '实际佣金', num: true, render: (r) => (r.actual_commission_cents == null ? '—' : yuanOf(r, 'actual_commission_cents', 'actualCommissionYuan')) },
          { label: '佣金已结', render: (r) => (r.commission_paid ? <Tag text="已结算" tone="green" /> : '未结算') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'refunded' ? '已退款' : '正常'} tone={str(r, 'status') === 'refunded' ? 'red' : 'green'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => setEditRow(r)}>编辑</button>
                {str(r, 'status') === 'active' && !r.commission_paid && r.actual_commission_cents == null && (
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={async () => {
                      if (!window.confirm('确认删除这张办错的业务单吗？仅限未结算佣金、无对账数据且当月未生成结算单的单据。')) return;
                      try {
                        await apiRaw.post('/api/carrier/delete-carrier-order', { id: str(r, 'id') });
                        toast('业务单已删除');
                        await load();
                      } catch (e) {
                        toast(errMsg(e));
                      }
                    }}
                  >
                    删除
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
            toast('业务单已办理');
            await load();
          }}
        />
      )}
      {editRow && (
        <CarrierOrderEditForm
          order={editRow}
          onClose={() => setEditRow(null)}
          onSaved={async () => {
            setEditRow(null);
            toast('业务单已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function CarrierOrderEditForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const o = props.order;
  const [customerName, setCustomerName] = useState(str(o, 'customer_name', 'customerName'));
  const [customerPhone, setCustomerPhone] = useState(str(o, 'customer_phone', 'customerPhone'));
  const [note, setNote] = useState(str(o, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/update-carrier-order', { id: str(o, 'id'), customerName, customerPhone, note });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑业务单 — ${str(o, 'order_no', 'orderNo')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>只可改客户姓名/电话/备注等不影响账目的字段；金额、佣金不对请走批量退款后重办。</p>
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
  const stores = useStores();
  const bizTypes = useBizTypes();
  const bizOptions = bizTypes.filter((c) => c.active !== false).map((c) => str(c, 'name')).filter(Boolean);
  const [storeId, setStoreId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [operatorName, setOperatorName] = useState('移动');
  const [bizType, setBizType] = useState('');
  const effBizType = bizType || bizOptions[0] || '';
  const [planName, setPlanName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [idCard, setIdCard] = useState('');
  const [workerId, setWorkerId] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const [workers, setWorkers] = useState<R[]>([]);
  const [schemes, setSchemes] = useState<R[]>([]);
  const [amount, setAmount] = useState('');
  const [commission, setCommission] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/carrier/list-carrier-worker-nos')
      .then((r) => setWorkers(arrOf(r, 'workers', 'worker_nos', 'workerNos').filter((w) => w.active !== false)))
      .catch(() => setWorkers([]));
    void apiRaw.get<R>('/api/carrier/list-carrier-schemes')
      .then((r) => setSchemes(arrOf(r, 'schemes').filter((sc) => sc.active !== false)))
      .catch(() => setSchemes([]));
  }, []);
  const workerOptions = workers.filter((w) => !str(w, 'operator_name', 'operatorName') || str(w, 'operator_name', 'operatorName') === operatorName);
  const selectedWorker = workers.find((w) => str(w, 'id') === workerId);
  const pickWorker = (id: string) => {
    setWorkerId(id);
    const w = workers.find((x) => str(x, 'id') === id);
    const ws = w ? str(w, 'store_id', 'storeId') : '';
    if (ws) setStoreId(ws); // 选工号自动带出归属门店
    setSchemeId('');
  };
  const schemeOptions = schemes.filter((sc) => {
    if (!storeId) return true;
    const ids = (sc.scope_store_ids as unknown[] | undefined) ?? [];
    if (Array.isArray(ids) && ids.length) return ids.map((x) => String(x)).includes(storeId);
    const scope = str(sc, 'scope') || 'all';
    if (scope === 'store') return str(sc, 'store_id', 'storeId') === storeId;
    if (scope === 'worker') return !!selectedWorker && str(sc, 'worker_no', 'workerNo') === str(selectedWorker, 'worker_no', 'workerNo');
    return true;
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!workerId || !selectedWorker) {
      setError('请选择办理工号（工号需先在「套餐与渠道 → 工号登记」中登记）');
      return;
    }
    if (!str(selectedWorker, 'store_id', 'storeId')) {
      setError('该工号尚未登记归属门店，请先在「工号登记」中补齐归属后再办单');
      return;
    }
    if (!storeId) {
      setError('请选择门店');
      return;
    }
    if (!effBizType) {
      setError('暂无可用业务类型，请先在「套餐与渠道 → 业务类型」中添加');
      return;
    }
    if (!customerName.trim() || !customerPhone.trim()) {
      setError('请填写客户姓名与电话');
      return;
    }
    if (!idCard.trim()) {
      setError('请填写身份证号');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的业务金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/create-carrier-order', {
        storeId, operatorName, bizType: effBizType, planName: planName.trim() || undefined,
        customerName: customerName.trim(), customerPhone: customerPhone.trim(), idCard: idCard.trim(),
        workerId, ...(schemeId ? { schemeId } : {}),
        amountYuan: n,
        ...(commission ? { commissionYuan: Number(commission) } : {}),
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
    <Modal title="办业务" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>运营商 *</label>
            <select className="select" value={operatorName} onChange={(e) => { setOperatorName(e.target.value); setWorkerId(''); setSchemeId(''); }}>
              {['移动', '联通', '电信', '广电'].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>业务类型 *</label>
            <select className="select" value={effBizType} onChange={(e) => setBizType(e.target.value)}>
              {bizOptions.length === 0 && <option value="">暂无可用业务类型</option>}
              {bizOptions.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>办理工号 *（选工号自动带出归属门店）</label>
            <select className="select" value={workerId} onChange={(e) => pickWorker(e.target.value)}>
              <option value="">请选择工号</option>
              {workerOptions.map((w) => {
                const ws = str(w, 'store_id', 'storeId');
                return (
                  <option key={str(w, 'id')} value={str(w, 'id')} disabled={!ws}>
                    {str(w, 'worker_no', 'workerNo')} · {str(w, 'staff_name', 'staffName') || '未填姓名'} · {str(w, 'store_name', 'storeName') || (ws ? '' : '待补归属，不能办单')}
                  </option>
                );
              })}
            </select>
          </div>
          <div className="field">
            <label>门店 *（默认工号归属店，可改选）</label>
            <select className="select" value={storeId} onChange={(e) => { setStoreId(e.target.value); setSchemeId(''); }}>
              <option value="">请选择门店</option>
              {stores.map((st) => (
                <option key={str(st, 'id')} value={str(st, 'id')}>{str(st, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>客户姓名 *</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div className="field">
            <label>客户电话 *</label>
            <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} inputMode="tel" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>身份证号 *</label>
            <input className="input" value={idCard} onChange={(e) => setIdCard(e.target.value)} />
          </div>
          <div className="field">
            <label>佣金方案（只列本店可用）</label>
            <select className="select" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
              <option value="">不选方案（按通用规则）</option>
              {schemeOptions.map((sc) => (
                <option key={str(sc, 'id')} value={str(sc, 'id')}>{str(sc, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>套餐名称</label>
            <input className="input" value={planName} onChange={(e) => setPlanName(e.target.value)} />
          </div>
          <div className="field">
            <label>业务金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>佣金（元，不填按本店规则自动算）</label>
          <input className="input" type="number" min={0} step="0.01" value={commission} onChange={(e) => setCommission(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '办理中…' : '确认办理'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 套餐 / 渠道 / 工号 ---------------- */

function PlansSection(_props: { toast: (m: string) => void }) {
  const [plans, setPlans] = useState<R[]>([]);
  const [channels, setChannels] = useState<R[]>([]);
  const [workerNos, setWorkerNos] = useState<R[]>([]);
  const [configs, setConfigs] = useState<R[]>([]);
  const [bizTypes, setBizTypes] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showPlan, setShowPlan] = useState(false);
  const [showChannel, setShowChannel] = useState(false);
  const [showWorker, setShowWorker] = useState(false);
  const [editWorker, setEditWorker] = useState<R | null>(null);
  const [showBizType, setShowBizType] = useState(false);
  const [editBizType, setEditBizType] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, c, w, g, bt] = await Promise.all([
        apiRaw.get<R>('/api/carrier/list-carrier-plans'),
        apiRaw.get<R>('/api/carrier/list-carrier-channels'),
        apiRaw.get<R>('/api/carrier/list-carrier-worker-nos'),
        apiRaw.get<R>('/api/carrier/list-carrier-configs'),
        apiRaw.get<R>('/api/carrier/list-carrier-biztypes'),
      ]);
      setPlans(arrOf(p, 'plans'));
      setChannels(arrOf(c, 'channels'));
      setWorkerNos(arrOf(w, 'workers', 'worker_nos', 'workerNos'));
      setConfigs(arrOf(g, 'configs'));
      setBizTypes(arrOf(bt, 'biztypes'));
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
  const toggleBizType = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-config', {
        id: str(r, 'id'), kind: 'biztype', name: str(r, 'name'), active: next,
      });
      toast(next ? '业务类型已启用' : '业务类型已停用，办单将不再可选');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>套餐目录</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowPlan(true)}>新增套餐</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无套餐。"
        cols={[
          { label: '套餐', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '业务类型', render: (r) => str(r, 'biz_type', 'bizType') || '—' },
          { label: '价格', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
        ]}
        rows={plans}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>渠道</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowChannel(true)}>新增渠道</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无渠道。"
        cols={[
          { label: '渠道', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '联系人', render: (r) => str(r, 'contact') || '—' },
          { label: '电话', render: (r) => str(r, 'phone') || '—' },
          { label: '结算方式', render: (r) => str(r, 'settle_method', 'settleMethod') || '—' },
        ]}
        rows={channels}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>工号登记</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowWorker(true)}>登记工号</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无工号登记。"
        cols={[
          { label: '工号', render: (r) => <span className="bold">{str(r, 'worker_no', 'workerNo')}</span> },
          { label: '员工', render: (r) => str(r, 'staff_name', 'staffName') || '—' },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          {
            label: '归属门店',
            render: (r) =>
              str(r, 'store_id', 'storeId') ? (
                str(r, 'store_name', 'storeName') || '—'
              ) : (
                <Tag text="待补归属" tone="red" />
              ),
          },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => setEditWorker(r)}>编辑 / 改挂门店</button>
            ),
          },
        ]}
        rows={workerNos}
      />
      <p className="muted small">工号必须归属门店：办业务时选工号会自动带出归属门店；员工调店在这里改挂门店即可，历史业务单不受影响。标「待补归属」的工号暂时不能办单。</p>
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>业务类型（自定义）</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowBizType(true)}>新增业务类型</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无业务类型。"
        cols={[
          { label: '业务类型', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button className="btn btn-sm" type="button" onClick={() => setEditBizType(r)}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggleBizType(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={bizTypes}
      />
      <p className="muted small">业务类型自己添加、自己维护：办单、套餐、佣金规则、提成标准都从这份列表选；停用后办单不再可选，历史业务单不受影响。运营商配置：{configs.filter((c) => str(c, 'kind') === 'operator').map((c) => str(c, 'name')).join('、') || '暂无'}</p>
      {showPlan && (
        <PlanForm
          onClose={() => setShowPlan(false)}
          onSaved={async () => {
            setShowPlan(false);
            toast('套餐已保存');
            await load();
          }}
        />
      )}
      {showChannel && (
        <ChannelForm
          onClose={() => setShowChannel(false)}
          onSaved={async () => {
            setShowChannel(false);
            toast('渠道已保存');
            await load();
          }}
        />
      )}
      {showWorker && (
        <WorkerNoForm
          onClose={() => setShowWorker(false)}
          onSaved={async () => {
            setShowWorker(false);
            toast('工号已登记');
            await load();
          }}
        />
      )}
      {editWorker && (
        <WorkerNoForm
          initial={editWorker}
          onClose={() => setEditWorker(null)}
          onSaved={async () => {
            setEditWorker(null);
            toast('工号已保存');
            await load();
          }}
        />
      )}
      {showBizType && (
        <BizTypeForm
          onClose={() => setShowBizType(false)}
          onSaved={async () => {
            setShowBizType(false);
            toast('业务类型已保存');
            await load();
          }}
        />
      )}
      {editBizType && (
        <BizTypeForm
          initial={editBizType}
          onClose={() => setEditBizType(null)}
          onSaved={async () => {
            setEditBizType(null);
            toast('业务类型已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function PlanForm(props: { onClose: () => void; onSaved: () => void }) {
  const bizTypes = useBizTypes();
  const bizOptions = bizTypes.filter((c) => c.active !== false).map((c) => str(c, 'name')).filter(Boolean);
  const [operatorName, setOperatorName] = useState('移动');
  const [bizType, setBizType] = useState('');
  const effBizType = bizType || bizOptions[0] || '';
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写套餐名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-plan', {
        operatorName, bizType: effBizType, name: name.trim(),
        priceYuan: Number(price) || 0, note: note.trim() || undefined, active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增套餐" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>运营商</label>
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              {['移动', '联通', '电信', '广电'].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>业务类型</label>
            <select className="select" value={effBizType} onChange={(e) => setBizType(e.target.value)}>
              {bizOptions.length === 0 && <option value="">暂无可用业务类型</option>}
              {bizOptions.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>套餐名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>价格（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="field">
            <label>备注</label>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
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

function ChannelForm(props: { onClose: () => void; onSaved: () => void }) {
  const [operatorName, setOperatorName] = useState('移动');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [settleMethod, setSettleMethod] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写渠道名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-channel', {
        operatorName, name: name.trim(), contact: contact.trim() || undefined,
        phone: phone.trim() || undefined, settleMethod: settleMethod.trim() || undefined,
        note: note.trim() || undefined, active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增渠道" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>运营商</label>
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              {['移动', '联通', '电信', '广电'].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>渠道名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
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
        <div className="field">
          <label>结算方式</label>
          <input className="input" value={settleMethod} onChange={(e) => setSettleMethod(e.target.value)} placeholder="如：月结" />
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

function WorkerNoForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const stores = useStores();
  const [workerNo, setWorkerNo] = useState(init ? str(init, 'worker_no', 'workerNo') : '');
  const [staffName, setStaffName] = useState(init ? str(init, 'staff_name', 'staffName') : '');
  const [operatorName, setOperatorName] = useState(init ? str(init, 'operator_name', 'operatorName') || '移动' : '移动');
  const [storeId, setStoreId] = useState(init ? str(init, 'store_id', 'storeId') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!workerNo.trim() || !staffName.trim()) {
      setError('请填写工号与员工姓名');
      return;
    }
    if (!storeId) {
      setError('请选择归属门店：工号必须挂在一家门店下');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-worker-no', {
        ...(init ? { id: str(init, 'id') } : {}),
        workerNo: workerNo.trim(), staffName: staffName.trim(), operatorName, storeId,
        active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑工号（改挂门店 = 员工调店）' : '登记工号'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>工号 *</label>
            <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} />
          </div>
          <div className="field">
            <label>员工姓名 *</label>
            <input className="input" value={staffName} onChange={(e) => setStaffName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>运营商</label>
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              {['移动', '联通', '电信', '广电'].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>归属门店 *</label>
            <select className="select" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">请选择门店</option>
              {stores.map((st) => (
                <option key={str(st, 'id')} value={str(st, 'id')}>{str(st, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <p className="muted small">同一运营商下工号不能重复登记。员工调店时把归属门店改到新店即可，历史业务单仍按原门店核算。</p>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function BizTypeForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const [name, setName] = useState(init ? str(init, 'name') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写业务类型名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-config', {
        ...(init ? { id: str(init, 'id') } : {}),
        kind: 'biztype', name: name.trim(), active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑业务类型' : '新增业务类型'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>业务类型名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：新办卡 / 合约机 / 携号转网" />
        </div>
        <p className="muted small">改名时系统会同步更新佣金规则、提成标准与套餐里的业务类型引用，不会静默失效；历史业务单保留原名称。不再使用的类型建议停用。</p>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 佣金 / 达量 ---------------- */

function CommissionSection(_props: { toast: (m: string) => void }) {
  const [schemes, setSchemes] = useState<R[]>([]);
  const [rules, setRules] = useState<R[]>([]);
  const [targets, setTargets] = useState<R[]>([]);
  const [rewards, setRewards] = useState<R[]>([]);
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showScheme, setShowScheme] = useState(false);
  const [showRule, setShowRule] = useState(false);
  const [showTarget, setShowTarget] = useState(false);
  const [editScheme, setEditScheme] = useState<R | null>(null);
  const [editRule, setEditRule] = useState<R | null>(null);
  const [editTarget, setEditTarget] = useState<R | null>(null);
  const [rentRules, setRentRules] = useState<R[]>([]);
  const [showRentRule, setShowRentRule] = useState(false);
  const [editRentRule, setEditRentRule] = useState<R | null>(null);
  const [standards, setStandards] = useState<R[]>([]);
  const [showStandard, setShowStandard] = useState(false);
  const [editStandard, setEditStandard] = useState<R | null>(null);
  const [commDetails, setCommDetails] = useState<R[]>([]);
  const [commTotal, setCommTotal] = useState(0);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, r, t, w, rr, sd, cd] = await Promise.all([
        apiRaw.get<R>('/api/carrier/list-carrier-schemes'),
        apiRaw.get<R>('/api/carrier/list-carrier-rules'),
        apiRaw.get<R>(`/api/carrier/list-carrier-targets${qs({ month })}`),
        apiRaw.get<R>('/api/carrier/list-carrier-rewards'),
        apiRaw.get<R>('/api/carrier/list-carrier-rent-rules'),
        apiRaw.get<R>('/api/carrier/list-carrier-commission-standards'),
        apiRaw.get<R>(`/api/carrier/list-carrier-commissions${qs({ month })}`),
      ]);
      setSchemes(arrOf(s, 'schemes'));
      setRules(arrOf(r, 'rules'));
      setTargets(arrOf(t, 'targets'));
      setRewards(arrOf(w, 'rewards'));
      setRentRules(arrOf(rr, 'rules'));
      setStandards(arrOf(sd, 'standards'));
      setCommDetails(arrOf(cd, 'details'));
      setCommTotal(num(cd, 'total_payable_cents'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);
  const generateRewards = async () => {
    try {
      const res = await apiRaw.post<R>('/api/carrier/generate-carrier-rewards', { month });
      toast(`已生成 ${num(res, 'created')} 条达量奖励`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const payReward = async (rw: R) => {
    try {
      await apiRaw.post('/api/carrier/pay-carrier-reward', { id: str(rw, 'id') });
      toast('奖励已发放');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  /* 达量实际奖励导入（第三十批）：运营商回盘按工号导入实际奖励，回写后显示预估/实际差异与匹配状态 */
  const onRewardReconFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
      const rows = json
        .map((r) => ({
          workerNo: String(r['工号'] ?? r['workerNo'] ?? r['worker_no'] ?? '').trim(),
          operatorName: String(r['运营商'] ?? r['operatorName'] ?? '').trim() || undefined,
          storeName: String(r['门店'] ?? r['storeName'] ?? '').trim() || undefined,
          actualReward: Number(r['实际奖励'] ?? r['actualReward'] ?? r['actual_reward']),
        }))
        .filter((r) => r.workerNo);
      if (!rows.length) {
        toast('文件中没有读到有效行（需要列：工号、实际奖励）');
        return;
      }
      const res = await apiRaw.post<R>('/api/carrier/import-carrier-reward-recon', { month, rows });
      toast(`达量对账导入完成：共 ${num(res, 'total')} 行，匹配 ${num(res, 'matched')}，未匹配 ${num(res, 'unmatched')}`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  /* 启停走 save 接口：带上该行现有全部字段，只翻转 active（save 支持带 id 更新） */
  const toggleScheme = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-scheme', {
        id: str(r, 'id'),
        name: str(r, 'name'),
        scope: str(r, 'scope') || 'all',
        ...(str(r, 'store_id', 'storeId') ? { storeId: str(r, 'store_id', 'storeId') } : {}),
        scopeStoreIds: Array.isArray(r.scope_store_ids) ? (r.scope_store_ids as unknown[]).map((x) => String(x)) : [],
        workerNo: str(r, 'worker_no', 'workerNo') || undefined,
        note: str(r, 'note') || undefined,
        active: next,
      });
      toast(next ? '方案已启用' : '方案已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleRule = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-rule', {
        id: str(r, 'id'),
        ...(str(r, 'category_id', 'categoryId') ? { categoryId: str(r, 'category_id', 'categoryId') } : {}),
        ...(str(r, 'scheme_id', 'schemeId') ? { schemeId: str(r, 'scheme_id', 'schemeId') } : {}),
        operatorName: str(r, 'operator_name', 'operatorName') || undefined,
        bizType: str(r, 'biz_type', 'bizType') || undefined,
        planName: str(r, 'plan_name', 'planName') || undefined,
        mode: str(r, 'mode') || 'percent',
        ratePct: num(r, 'rate_pct', 'ratePct'),
        fixedYuan: num(r, 'fixed_cents', 'fixedYuan'),
        scopeStoreIds: Array.isArray(r.scope_store_ids) ? (r.scope_store_ids as unknown[]).map((x) => String(x)) : [],
        active: next,
      });
      toast(next ? '规则已启用' : '规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleStandard = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-commission-standard', {
        id: str(r, 'id'),
        name: str(r, 'name'),
        storeIds: Array.isArray(r.store_ids) ? (r.store_ids as unknown[]).map((x) => String(x)) : [],
        operatorName: str(r, 'operator_name', 'operatorName') || undefined,
        bizType: str(r, 'biz_type', 'bizType') || undefined,
        mode: str(r, 'mode') || 'percent',
        ratePct: num(r, 'rate_pct', 'ratePct'),
        fixedYuan: num(r, 'fixed_cents', 'fixedYuan'),
        tiers: Array.isArray(r.tiers) ? r.tiers : [],
        effectiveFrom: str(r, 'effective_from', 'effectiveFrom') || undefined,
        effectiveTo: str(r, 'effective_to', 'effectiveTo') || undefined,
        note: str(r, 'note') || undefined,
        active: next,
      });
      toast(next ? '提成标准已启用' : '提成标准已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const generateCommissions = async () => {
    try {
      const res = await apiRaw.post<R>('/api/carrier/generate-carrier-commissions', { month });
      toast(`已生成 ${num(res, 'created')} 条提成明细（覆盖 ${num(res, 'orders')} 单），提成合计 ${fmtMoney(num(res, 'total_payable_cents'))}`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const toggleRentRule = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-rent-rule', {
        id: str(r, 'id'),
        operatorName: str(r, 'operator_name', 'operatorName'),
        ...(str(r, 'store_id', 'storeId') ? { storeId: str(r, 'store_id', 'storeId') } : {}),
        monthlyAmountYuan: num(r, 'monthly_amount_cents'),
        thresholdMetric: str(r, 'threshold_metric', 'thresholdMetric') || 'count',
        thresholdValue: (() => {
          const m = str(r, 'threshold_metric', 'thresholdMetric') || 'count';
          if (m === 'count') return r.threshold_count === null || r.threshold_count === undefined ? undefined : Number(r.threshold_count);
          return r.threshold_amount_cents === null || r.threshold_amount_cents === undefined ? undefined : Number(r.threshold_amount_cents);
        })(),
        effectiveFrom: str(r, 'effective_from', 'effectiveFrom'),
        effectiveTo: str(r, 'effective_to', 'effectiveTo') || undefined,
        note: str(r, 'note') || undefined,
        active: next,
      });
      toast(next ? '房补规则已启用' : '房补规则已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>佣金方案</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowScheme(true)}>新增方案</button>
        <button className="btn btn-sm" type="button" onClick={() => setShowRule(true)}>新增佣金规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无佣金方案。"
        cols={[
          { label: '方案', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '使用门店', render: (r) => scopeText(r) },
          { label: '限定工号', render: (r) => str(r, 'worker_no', 'workerNo') || '不限' },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button className="btn btn-sm" type="button" onClick={() => setEditScheme(r)}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggleScheme(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={schemes}
      />
      <RuleCategoriesSection toast={toast} />
      <h2 className="section-title">佣金规则</h2>
      <Tbl
        loading={loading}
        emptyText="暂无佣金规则。办业务时不填佣金将按规则自动计算。"
        cols={[
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '全部' },
          { label: '业务类型', render: (r) => str(r, 'biz_type', 'bizType') || '全部' },
          { label: '套餐', render: (r) => str(r, 'plan_name', 'planName') || '全部' },
          { label: '方式', render: (r) => (str(r, 'mode') === 'fixed' ? '固定金额' : '比例') },
          { label: '比例', render: (r) => (str(r, 'mode') === 'fixed' ? '—' : `${num(r, 'rate_pct', 'ratePct')}%`) },
          { label: '固定金额', num: true, render: (r) => (str(r, 'mode') === 'fixed' ? yuanOf(r, 'fixed_cents', 'fixedYuan') : '—') },
          { label: '使用门店', render: (r) => scopeText(r) },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button className="btn btn-sm" type="button" onClick={() => setEditRule(r)}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggleRule(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={rules}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>达量任务</h2>
        <div className="spacer" />
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <button className="btn btn-sm" type="button" onClick={() => void generateRewards()}>生成本月奖励</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowTarget(true)}>新增达量任务</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="本月暂无达量任务。"
        cols={[
          { label: '月份', render: (r) => str(r, 'month') || '—' },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '全部门店' },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '全部' },
          { label: '工号', render: (r) => str(r, 'worker_no', 'workerNo') || '全部' },
          { label: '目标单量', render: (r) => String(num(r, 'target_count', 'targetCount')) },
          { label: '目标金额', num: true, render: (r) => yuanOf(r, 'target_amount_cents', 'targetAmountYuan') },
          { label: '已办单量', render: (r) => String(num(r, 'achieved_count', 'achievedCount')) },
          { label: '已办金额', num: true, render: (r) => yuanOf(r, 'achieved_amount_cents', 'achievedAmountYuan') },
          { label: '奖励', num: true, render: (r) => yuanOf(r, 'reward_cents', 'rewardYuan') },
          { label: '达标', render: (r) => (r.reached ? <Tag text="已达标" tone="green" /> : <Tag text="未达标" tone="amber" />) },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => setEditTarget(r)}>编辑</button>
            ),
          },
        ]}
        rows={targets}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>达量奖励</h2>
        <div className="spacer" />
        <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
          导入实际奖励（Excel/CSV）
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={(e) => {
              void onRewardReconFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <span className="muted small">按所选月份 + 工号匹配（可带运营商/门店列缩小范围）；列需含「工号」「实际奖励」。</span>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无达量奖励。"
        cols={[
          { label: '月份', render: (r) => str(r, 'month') || '—' },
          { label: '工号', render: (r) => str(r, 'worker_no', 'workerNo') || '—' },
          { label: '奖励金额', num: true, render: (r) => yuanOf(r, 'reward_cents', 'rewardYuan') },
          { label: '实际奖励', num: true, render: (r) => (r.actual_reward_cents == null ? '—' : yuanOf(r, 'actual_reward_cents')) },
          { label: '差异', num: true, render: (r) => (r.reward_diff_cents == null ? '—' : yuanOf(r, 'reward_diff_cents')) },
          { label: '匹配状态', render: (r) => <Tag text={str(r, 'reward_match_status') || '未匹配'} tone={str(r, 'reward_match_status') === '已匹配' ? 'green' : 'amber'} /> },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'paid' ? '已发放' : '待发放'} tone={str(r, 'status') === 'paid' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') !== 'paid' ? (
                <button className="btn btn-sm" type="button" onClick={() => void payReward(r)}>发放</button>
              ) : (
                '—'
              ),
          },
        ]}
        rows={rewards}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>房补规则</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowRentRule(true)}>新增房补规则</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无房补规则。月度结算生成时按规则自动带出房补。"
        cols={[
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '全部' },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '全部门店' },
          { label: '月额', num: true, render: (r) => yuanOf(r, 'monthly_amount_cents') },
          {
            label: '达量门槛',
            render: (r) => {
              const m = str(r, 'threshold_metric', 'thresholdMetric') || 'count';
              if (m === 'commission') {
                return r.threshold_amount_cents === null || r.threshold_amount_cents === undefined ? '无门槛' : `月佣金 ≥ ¥${num(r, 'threshold_amount_cents')}`;
              }
              if (m === 'prepaid_deduct') {
                return r.threshold_amount_cents === null || r.threshold_amount_cents === undefined ? '无门槛' : `月预存款扣减额 ≥ ¥${num(r, 'threshold_amount_cents')}`;
              }
              return r.threshold_count === null || r.threshold_count === undefined ? '无门槛' : `月业务单量 ≥ ${num(r, 'threshold_count')} 单`;
            },
          },
          { label: '生效期', render: (r) => `${str(r, 'effective_from', 'effectiveFrom') || '—'} 起${str(r, 'effective_to', 'effectiveTo') ? ` 至 ${str(r, 'effective_to', 'effectiveTo')}` : '（长期）'}` },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button className="btn btn-sm" type="button" onClick={() => setEditRentRule(r)}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggleRentRule(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={rentRules}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>提成标准（员工提成）</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => void generateCommissions()}>生成 {month} 提成</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowStandard(true)}>新增提成标准</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无提成标准。提成标准决定员工每单拿多少提成，与给运营商的佣金规则是两回事。"
        cols={[
          { label: '标准', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '使用门店', render: (r) => scopeText({ scope_store_ids: r.store_ids, scope_store_names: r.store_names } as R) },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '全部' },
          { label: '业务类型', render: (r) => str(r, 'biz_type', 'bizType') || '全部' },
          {
            label: '方式',
            render: (r) => {
              const m = str(r, 'mode');
              if (m === 'fixed_per_order') return `按单固定 ${fmtMoney(num(r, 'fixed_cents'))}/单`;
              if (m === 'tiered') {
                const tiers = Array.isArray(r.tiers) ? (r.tiers as { minCount: number; perOrder: number }[]) : [];
                return tiers.length ? `阶梯：${tiers.map((t) => `≥${t.minCount}单 ${fmtMoney(Number(t.perOrder))}/单`).join('；')}` : '阶梯（未设档位）';
              }
              return `按佣金 ${num(r, 'rate_pct', 'ratePct')}%`;
            },
          },
          { label: '生效期', render: (r) => `${str(r, 'effective_from', 'effectiveFrom') || '—'} 起${str(r, 'effective_to', 'effectiveTo') ? ` 至 ${str(r, 'effective_to', 'effectiveTo')}` : '（长期）'}` },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <span style={{ display: 'inline-flex', gap: 6 }}>
                <button className="btn btn-sm" type="button" onClick={() => setEditStandard(r)}>编辑</button>
                <button className="btn btn-sm" type="button" onClick={() => void toggleStandard(r)}>{r.active === false ? '启用' : '停用'}</button>
              </span>
            ),
          },
        ]}
        rows={standards}
      />
      <h2 className="section-title">{month} 提成明细（合计 {fmtMoney(commTotal)}）</h2>
      <Tbl
        loading={loading}
        emptyText="本月暂无提成明细，点上方「生成提成」按当月业务单生成。已有结算单且实际核发已录入的门店按「下账口径」折算，否则为「预估」。"
        cols={[
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '员工', render: (r) => str(r, 'staff_name', 'staffName') || '—' },
          { label: '工号', render: (r) => str(r, 'worker_no', 'workerNo') || '—' },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '命中标准', render: (r) => str(r, 'standard_name', 'standardName') || '—' },
          { label: '单量', render: (r) => String(num(r, 'order_count', 'orderCount')) },
          { label: '佣金合计', num: true, render: (r) => yuanOf(r, 'commission_total_cents') },
          { label: '口径', render: (r) => (str(r, 'basis') === 'actual' ? <Tag text={`下账 ×${num(r, 'ratio')}`} tone="green" /> : <Tag text="预估" tone="amber" />) },
          { label: '提成额', num: true, render: (r) => <span className="bold">{yuanOf(r, 'payable_cents')}</span> },
        ]}
        rows={commDetails}
      />
      {showScheme && (
        <SchemeForm
          onClose={() => setShowScheme(false)}
          onSaved={async () => {
            setShowScheme(false);
            toast('方案已保存');
            await load();
          }}
        />
      )}
      {showRule && (
        <RuleForm
          schemes={schemes}
          onClose={() => setShowRule(false)}
          onSaved={async () => {
            setShowRule(false);
            toast('规则已保存');
            await load();
          }}
        />
      )}
      {showTarget && (
        <TargetForm
          month={month}
          onClose={() => setShowTarget(false)}
          onSaved={async () => {
            setShowTarget(false);
            toast('达量任务已保存');
            await load();
          }}
        />
      )}
      {editScheme && (
        <SchemeForm
          initial={editScheme}
          onClose={() => setEditScheme(null)}
          onSaved={async () => {
            setEditScheme(null);
            toast('方案已保存');
            await load();
          }}
        />
      )}
      {editRule && (
        <RuleForm
          schemes={schemes}
          initial={editRule}
          onClose={() => setEditRule(null)}
          onSaved={async () => {
            setEditRule(null);
            toast('规则已保存');
            await load();
          }}
        />
      )}
      {editTarget && (
        <TargetForm
          month={month}
          initial={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={async () => {
            setEditTarget(null);
            toast('达量任务已保存');
            await load();
          }}
        />
      )}
      {showRentRule && (
        <RentRuleForm
          onClose={() => setShowRentRule(false)}
          onSaved={async () => {
            setShowRentRule(false);
            toast('房补规则已保存');
            await load();
          }}
        />
      )}
      {editRentRule && (
        <RentRuleForm
          initial={editRentRule}
          onClose={() => setEditRentRule(null)}
          onSaved={async () => {
            setEditRentRule(null);
            toast('房补规则已保存');
            await load();
          }}
        />
      )}
      {showStandard && (
        <StandardForm
          onClose={() => setShowStandard(false)}
          onSaved={async () => {
            setShowStandard(false);
            toast('提成标准已保存');
            await load();
          }}
        />
      )}
      {editStandard && (
        <StandardForm
          initial={editStandard}
          onClose={() => setEditStandard(null)}
          onSaved={async () => {
            setEditStandard(null);
            toast('提成标准已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function SchemeForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const stores = useStores();
  const [name, setName] = useState(init ? str(init, 'name') : '');
  const [scopeIds, setScopeIds] = useState<string[]>(() => {
    if (!init) return [];
    const arr = (init.scope_store_ids as unknown[] | undefined) ?? [];
    if (Array.isArray(arr) && arr.length) return arr.map((x) => String(x));
    const legacy = str(init, 'store_id', 'storeId');
    return legacy ? [legacy] : [];
  });
  const [workerNo, setWorkerNo] = useState(init ? str(init, 'worker_no', 'workerNo') : '');
  const [note, setNote] = useState(init ? str(init, 'note') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写方案名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-scheme', {
        ...(init ? { id: str(init, 'id') } : {}),
        name: name.trim(),
        scope: scopeIds.length ? 'store' : workerNo.trim() ? 'worker' : 'all',
        ...(scopeIds.length ? { storeId: scopeIds[0] } : {}),
        scopeStoreIds: scopeIds,
        workerNo: workerNo.trim() || undefined,
        note: note.trim() || undefined, active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑佣金方案' : '新增佣金方案'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>方案名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>使用门店（下拉多选，不选 = 全部门店通用）</label>
          <StoreScopePicker stores={stores} value={scopeIds} onChange={setScopeIds} />
        </div>
        <div className="field">
          <label>限定工号（可空）</label>
          <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} placeholder="空 = 不限工号" />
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

/* ---------------- 规则类别管理（第二十六批）：与规则表单的类别选择同源 ---------------- */
function RuleCategoriesSection(props: { toast: (m: string) => void }) {
  const [cats, setCats] = useState<R[]>([]);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [editId, setEditId] = useState('');
  const [editName, setEditName] = useState('');
  const [editNote, setEditNote] = useState('');

  const load = async () => {
    try {
      const r = await apiRaw.get<{ categories?: R[] }>('/api/carrier/list-carrier-rule-categories');
      setCats(r?.categories ?? []);
    } catch {
      setCats([]);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const save = async (body: R, okMsg: string) => {
    try {
      await apiRaw.post('/api/carrier/save-carrier-rule-category', body);
      props.toast(okMsg);
      setEditId('');
      void load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  return (
    <div style={{ marginBottom: 20 }}>
      <h2 className="section-title">规则类别</h2>
      <p className="muted small" style={{ marginBottom: 8 }}>佣金规则的分类（在规则表单的「规则类别」下拉里选）。改名会同步更新引用它的规则；停用后新规则不再可选，历史规则不受影响。</p>
      <div className="table-wrap" style={{ marginBottom: 10 }}>
        <table className="tbl">
          <thead><tr><th>类别名称</th><th>备注</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {cats.map((c) => (
              <tr key={str(c, 'id')}>
                <td className="bold">
                  {editId === str(c, 'id') ? (
                    <input className="input" style={{ width: 160 }} value={editName} onChange={(e) => setEditName(e.target.value)} />
                  ) : (
                    str(c, 'name')
                  )}
                </td>
                <td>
                  {editId === str(c, 'id') ? (
                    <input className="input" style={{ width: 200 }} value={editNote} onChange={(e) => setEditNote(e.target.value)} />
                  ) : (
                    str(c, 'note')
                  )}
                </td>
                <td>{c.active === false ? '已停用' : '启用'}</td>
                <td>
                  {editId === str(c, 'id') ? (
                    <>
                      <button className="btn btn-sm btn-red" type="button" onClick={() => void save({ id: str(c, 'id'), name: editName.trim(), note: editNote }, '类别已保存')}>保存</button>{' '}
                      <button className="btn btn-sm" type="button" onClick={() => setEditId('')}>取消</button>
                    </>
                  ) : (
                    <>
                      <button className="btn btn-sm" type="button" onClick={() => { setEditId(str(c, 'id')); setEditName(str(c, 'name')); setEditNote(str(c, 'note')); }}>编辑</button>{' '}
                      <button className="btn btn-sm" type="button" onClick={() => void save({ id: str(c, 'id'), name: str(c, 'name'), note: str(c, 'note'), active: c.active === false }, c.active === false ? '类别已启用' : '类别已停用')}>
                        {c.active === false ? '启用' : '停用'}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!cats.length && <tr><td colSpan={4}>暂无规则类别</td></tr>}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input className="input" style={{ width: 180 }} placeholder="新类别名称" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input" style={{ width: 220 }} placeholder="备注（可选）" value={note} onChange={(e) => setNote(e.target.value)} />
        <button
          className="btn btn-red btn-sm"
          type="button"
          onClick={() => {
            if (!name.trim()) return props.toast('请填写类别名称');
            void save({ name: name.trim(), note }, '类别已新增').then(() => {
              setName('');
              setNote('');
            });
          }}
        >
          新增类别
        </button>
      </div>
    </div>
  );
}

function RuleForm(props: { schemes: R[]; initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const initCategoryId = init ? str(init, 'category_id', 'categoryId') : '';
  const [categoryId, setCategoryId] = useState(initCategoryId);
  const [categories, setCategories] = useState<R[]>([]);
  useEffect(() => {
    apiRaw
      .get<{ categories?: R[] }>('/api/carrier/list-carrier-rule-categories')
      .then((r) => setCategories(r?.categories ?? []))
      .catch(() => setCategories([]));
  }, []);
  const stores = useStores();
  const bizTypes = useBizTypes();
  const bizOptions = bizTypes.filter((c) => c.active !== false).map((c) => str(c, 'name')).filter(Boolean);
  const [scopeIds, setScopeIds] = useState<string[]>(() => {
    if (!init) return [];
    const arr = (init.scope_store_ids as unknown[] | undefined) ?? [];
    return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
  });
  const [schemeId, setSchemeId] = useState(init ? str(init, 'scheme_id', 'schemeId') : '');
  const [operatorName, setOperatorName] = useState(init ? str(init, 'operator_name', 'operatorName') : '');
  const [bizType, setBizType] = useState(init ? str(init, 'biz_type', 'bizType') : '');
  const [planName, setPlanName] = useState(init ? str(init, 'plan_name', 'planName') : '');
  const [mode, setMode] = useState(init ? str(init, 'mode') || 'percent' : 'percent');
  const [ratePct, setRatePct] = useState(init ? String(num(init, 'rate_pct', 'ratePct')) : '10');
  const [fixedYuan, setFixedYuan] = useState(init ? String(num(init, 'fixed_cents', 'fixedYuan') || '') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-rule', {
        ...(init ? { id: str(init, 'id') } : {}),
        categoryId: categoryId || undefined,
        ...(schemeId ? { schemeId } : {}),
        operatorName: operatorName.trim() || undefined,
        bizType: bizType.trim() || undefined,
        planName: planName.trim() || undefined,
        mode,
        ratePct: Number(ratePct) || 0,
        fixedYuan: Number(fixedYuan) || 0,
        scopeStoreIds: scopeIds,
        active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑佣金规则' : '新增佣金规则'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>所属方案</label>
          <select className="select" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
            <option value="">通用规则</option>
            {props.schemes.map((s) => (
              <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>规则类别</label>
          <select className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">不分类</option>
            {categoryId && !categories.some((c) => str(c, 'id') === categoryId) && <option value={categoryId}>当前类别（不在列表中）</option>}
            {categories
              .filter((c) => c.active !== false || str(c, 'id') === categoryId)
              .map((c) => (
                <option key={str(c, 'id')} value={str(c, 'id')}>
                  {str(c, 'name')}{c.active === false ? '（已停用）' : ''}
                </option>
              ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>运营商（空=全部）</label>
            <input className="input" value={operatorName} onChange={(e) => setOperatorName(e.target.value)} placeholder="移动 / 联通 / 电信" />
          </div>
          <div className="field">
            <label>业务类型（空=全部）</label>
            <select className="select" value={bizType} onChange={(e) => setBizType(e.target.value)}>
              <option value="">全部业务类型</option>
              {bizType && !bizOptions.includes(bizType) && <option value={bizType}>{bizType}（已停用/历史）</option>}
              {bizOptions.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>套餐名称（空=全部）</label>
          <input className="input" value={planName} onChange={(e) => setPlanName(e.target.value)} />
        </div>
        <div className="field">
          <label>使用门店（下拉多选，不选 = 全部门店通用；选了门店的规则优先于通用规则）</label>
          <StoreScopePicker stores={stores} value={scopeIds} onChange={setScopeIds} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>计算方式</label>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="percent">按比例</option>
              <option value="fixed">固定金额</option>
            </select>
          </div>
          {mode === 'percent' ? (
            <div className="field">
              <label>比例（%）</label>
              <input className="input" type="number" min={0} max={100} step="0.01" value={ratePct} onChange={(e) => setRatePct(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>固定佣金（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={fixedYuan} onChange={(e) => setFixedYuan(e.target.value)} />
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

function StandardForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const stores = useStores();
  const bizTypes = useBizTypes();
  const bizOptions = bizTypes.filter((c) => c.active !== false).map((c) => str(c, 'name')).filter(Boolean);
  const [name, setName] = useState(init ? str(init, 'name') : '');
  const [scopeIds, setScopeIds] = useState<string[]>(() => {
    if (!init) return [];
    const arr = (init.store_ids as unknown[] | undefined) ?? [];
    return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
  });
  const [operatorName, setOperatorName] = useState(init ? str(init, 'operator_name', 'operatorName') : '');
  const [bizType, setBizType] = useState(init ? str(init, 'biz_type', 'bizType') : '');
  const [mode, setMode] = useState(init ? str(init, 'mode') || 'percent' : 'percent');
  const [ratePct, setRatePct] = useState(init ? String(num(init, 'rate_pct', 'ratePct')) : '20');
  const [fixedYuan, setFixedYuan] = useState(init ? String(num(init, 'fixed_cents', 'fixedYuan') || '') : '');
  const [tiers, setTiers] = useState<{ minCount: string; perOrder: string }[]>(() => {
    if (!init || !Array.isArray(init.tiers)) return [{ minCount: '10', perOrder: '' }, { minCount: '30', perOrder: '' }];
    const t = (init.tiers as { minCount: number; perOrder: number }[]).map((x) => ({ minCount: String(x.minCount), perOrder: String(x.perOrder) }));
    return t.length ? t : [{ minCount: '', perOrder: '' }];
  });
  const [from, setFrom] = useState(init ? str(init, 'effective_from', 'effectiveFrom') : '');
  const [to, setTo] = useState(init ? str(init, 'effective_to', 'effectiveTo') : '');
  const [note, setNote] = useState(init ? str(init, 'note') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写提成标准名称');
      return;
    }
    if (from && to && to < from) {
      setError('生效止月不能早于起月');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-commission-standard', {
        ...(init ? { id: str(init, 'id') } : {}),
        name: name.trim(),
        storeIds: scopeIds,
        operatorName: operatorName || undefined,
        bizType: bizType || undefined,
        mode,
        ratePct: Number(ratePct) || 0,
        fixedYuan: Number(fixedYuan) || 0,
        tiers: tiers.map((t) => ({ minCount: Number(t.minCount) || 0, perOrder: Number(t.perOrder) || 0 })).filter((t) => t.minCount > 0),
        effectiveFrom: from || undefined,
        effectiveTo: to || undefined,
        note: note.trim() || undefined,
        active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑提成标准' : '新增提成标准'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>标准名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：A 店新办卡提成" />
        </div>
        <div className="field">
          <label>使用门店（下拉多选，不选 = 全部门店）</label>
          <StoreScopePicker stores={stores} value={scopeIds} onChange={setScopeIds} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>运营商（空=全部）</label>
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              <option value="">全部运营商</option>
              {OPERATOR_OPTIONS.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>业务类型（空=全部）</label>
            <select className="select" value={bizType} onChange={(e) => setBizType(e.target.value)}>
              <option value="">全部业务类型</option>
              {bizType && !bizOptions.includes(bizType) && <option value={bizType}>{bizType}（已停用/历史）</option>}
              {bizOptions.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>提成方式</label>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="percent">按佣金比例</option>
              <option value="fixed_per_order">按单固定额</option>
              <option value="tiered">按单量阶梯</option>
            </select>
          </div>
          {mode === 'percent' && (
            <div className="field">
              <label>提成比例（%，基数 = 订单佣金）</label>
              <input className="input" type="number" min={0} max={100} step="0.01" value={ratePct} onChange={(e) => setRatePct(e.target.value)} />
            </div>
          )}
          {mode === 'fixed_per_order' && (
            <div className="field">
              <label>每单提成（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={fixedYuan} onChange={(e) => setFixedYuan(e.target.value)} />
            </div>
          )}
        </div>
        {mode === 'tiered' && (
          <div className="field">
            <label>阶梯档位（当月该标准下单量达到门槛，按对应每单提成计算，取最高档）</label>
            {tiers.map((t, i) => (
              <div key={i} className="form-grid" style={{ marginBottom: 6 }}>
                <input className="input" type="number" min={1} step={1} placeholder="达标单量" value={t.minCount} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? { ...x, minCount: e.target.value } : x)))} />
                <input className="input" type="number" min={0} step="0.01" placeholder="每单提成（元）" value={t.perOrder} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? { ...x, perOrder: e.target.value } : x)))} />
              </div>
            ))}
            <button className="btn btn-sm" type="button" onClick={() => setTiers([...tiers, { minCount: '', perOrder: '' }])}>加一档</button>
          </div>
        )}
        <div className="form-grid">
          <div className="field">
            <label>生效起月（可空）</label>
            <input className="input" type="month" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label>生效止月（可空）</label>
            <input className="input" type="month" value={to} onChange={(e) => setTo(e.target.value)} />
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

function TargetForm(props: { month: string; initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const stores = useStores();
  const [storeId, setStoreId] = useState(init ? str(init, 'store_id', 'storeId') : '');
  const [operatorName, setOperatorName] = useState(init ? str(init, 'operator_name', 'operatorName') : '');
  const [month, setMonth] = useState(init ? str(init, 'month') || props.month : props.month);
  const [workerNo, setWorkerNo] = useState(init ? str(init, 'worker_no', 'workerNo') : '');
  const [targetCount, setTargetCount] = useState(init ? String(num(init, 'target_count', 'targetCount') || '') : '');
  const [targetAmount, setTargetAmount] = useState(init ? String(num(init, 'target_amount_cents', 'targetAmountYuan') || '') : '');
  const [metric, setMetric] = useState(init ? str(init, 'metric') || 'count' : 'count');
  const [reward, setReward] = useState(init ? String(num(init, 'reward_cents', 'rewardYuan') || '') : '');
  const [note, setNote] = useState(init ? str(init, 'note') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (metric === 'prepaid_deduct') {
      if (!targetAmount) {
        setError('预存款扣减额指标必须设置目标扣减额');
        return;
      }
    } else if (!targetCount && !targetAmount) {
      setError('单量目标与金额目标至少设一个');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-target', {
        ...(init ? { id: str(init, 'id') } : {}),
        month, workerNo: workerNo.trim() || undefined, metric,
        ...(storeId ? { storeId } : {}),
        ...(operatorName ? { operatorName } : {}),
        targetCount: Number(targetCount) || 0, targetAmountYuan: Number(targetAmount) || 0,
        rewardYuan: Number(reward) || 0, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑达量任务' : '新增达量任务'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>月份 *</label>
            <input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </div>
          <div className="field">
            <label>门店（空=全店通用）</label>
            <select className="select" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">全部门店</option>
              {stores.map((st) => (
                <option key={str(st, 'id')} value={str(st, 'id')}>{str(st, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>指标类型</label>
            <select className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
              <option value="count">业务单量 / 金额</option>
              <option value="prepaid_deduct">预存款扣减额</option>
            </select>
          </div>
          <div className="field">
            <label>运营商（空=全部，可叠加）</label>
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              <option value="">全部运营商</option>
              {OPERATOR_OPTIONS.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>{metric === 'prepaid_deduct' ? '目标单量（不适用）' : '目标单量'}</label>
            <input className="input" type="number" min={0} value={targetCount} disabled={metric === 'prepaid_deduct'} onChange={(e) => setTargetCount(e.target.value)} />
          </div>
          <div className="field">
            <label>{metric === 'prepaid_deduct' ? '目标扣减额（元）*' : '目标金额（元）'}</label>
            <input className="input" type="number" min={0} step="0.01" value={targetAmount} onChange={(e) => setTargetAmount(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>达标奖励（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={reward} onChange={(e) => setReward(e.target.value)} />
          </div>
          <div className="field">
            <label>工号（空=全部，可叠加）</label>
            <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} />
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

/* ---------------- 套餐用户 ---------------- */

function UsersSection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showImport, setShowImport] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(`/api/carrier/list-carrier-plan-users${qs({ keyword: keyword.trim() || undefined, limit: 200 })}`);
      setList(arrOf(res, 'users'));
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
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 240 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="姓名 / 手机号 / 套餐 / 运营商" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>搜索</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowImport(true)}>导入套餐用户</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无套餐用户。"
        cols={[
          { label: '姓名', render: (r) => <span className="bold">{str(r, 'customer_name', 'customerName')}</span> },
          { label: '电话', render: (r) => str(r, 'phone') || '—' },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '套餐', render: (r) => str(r, 'plan_name', 'planName') || '—' },
          { label: '身份证', render: (r) => str(r, 'id_card', 'idCard') || '—' },
        ]}
        rows={list}
      />
      {showImport && (
        <ImportUsersForm
          onClose={() => setShowImport(false)}
          onSaved={async () => {
            setShowImport(false);
            toast('套餐用户已导入');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ImportUsersForm(props: { onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<R | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const rows = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [operatorName, planName, customerName, phone, idCard, note] = line.split(/[,，\t]/).map((s) => s.trim());
        return { operatorName, planName, customerName, phone, idCard, note };
      });
    if (rows.length === 0) {
      setError('请按每行一条粘贴：运营商,套餐,姓名,电话,身份证,备注');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiRaw.post<R>('/api/carrier/import-carrier-plan-users', { rows });
      setResult(res);
      if (num(res, 'ok_count', 'okCount') > 0) props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="导入套餐用户" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0, lineHeight: 1.7 }}>
          每行一条，逗号分隔：运营商，套餐，姓名，电话，身份证，备注。同商户同手机号同套餐的重复行会自动跳过。
        </p>
        <div className="field">
          <label>用户行 *</label>
          <textarea
            className="textarea"
            style={{ minHeight: 140 }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'移动,畅享套餐,张三,13800000000,110101199001011234\n联通,大王卡,李四,13900000000,,'}
          />
        </div>
        {result && (
          <p className="small">
            成功 {num(result, 'ok_count', 'okCount')} 条，失败 {num(result, 'fail_count', 'failCount')} 条
          </p>
        )}
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>关闭</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '导入中…' : '开始导入'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 统计 ---------------- */

/* 门店统计细分（第十三批）：逐店笔数/预估/实际/折损 + 环比同比 + 排行 */
function DeltaCell(props: { d: unknown; money?: boolean }) {
  const d = props.d as { delta: number; pct: number | null } | null;
  if (!d) return <>—</>;
  const sign = d.delta > 0 ? '+' : '';
  const val = props.money ? fmtMoney(d.delta) : `${sign}${d.delta}`;
  const tone = d.delta > 0 ? 'green' : d.delta < 0 ? 'red' : undefined;
  return (
    <span>
      <Tag text={val} tone={tone as 'green' | 'red' | undefined} />
      {d.pct != null && <span className="muted small"> {d.pct > 0 ? '+' : ''}{d.pct}%</span>}
    </span>
  );
}

function StoreStatsBlock() {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [sort, setSort] = useState('commission');
  const [rows, setRows] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiRaw.get<R>(`/api/carrier/get-carrier-store-stats${qs({ month, sort })}`);
      setRows(arrOf(r, 'stores'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, sort]);
  return (
    <div>
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>门店统计细分（逐店对比）</h2>
        <div className="spacer" />
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="select" style={{ maxWidth: 140 }} value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="commission">按预估佣金排行</option>
          <option value="count">按业务笔数排行</option>
        </select>
      </div>
      {error && <div className="error-box">{error}</div>}
      <Tbl
        loading={loading}
        emptyText="暂无门店统计。"
        cols={[
          { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
          { label: '笔数', render: (r) => String(num(r, 'count')) },
          { label: '笔数环比', render: (r) => <DeltaCell d={(r.mom as R | null)?.count ?? null} /> },
          { label: '笔数同比', render: (r) => <DeltaCell d={(r.yoy as R | null)?.count ?? null} /> },
          { label: '预估佣金', num: true, render: (r) => yuanOf(r, 'est_cents') },
          { label: '预估环比', render: (r) => <DeltaCell d={(r.mom as R | null)?.est ?? null} money /> },
          { label: '预估同比', render: (r) => <DeltaCell d={(r.yoy as R | null)?.est ?? null} money /> },
          { label: '实际佣金', num: true, render: (r) => (r.actual_cents == null ? '—' : yuanOf(r, 'actual_cents')) },
          { label: '实际环比', render: (r) => <DeltaCell d={(r.mom as R | null)?.actual ?? null} money /> },
          { label: '折损', num: true, render: (r) => (r.deduction_cents == null ? '—' : yuanOf(r, 'deduction_cents')) },
          { label: '折损率', render: (r) => (r.deduction_rate == null ? '—' : `${num(r, 'deduction_rate')}%`) },
        ]}
        rows={rows}
      />
      <p className="muted small">实际佣金为下账数据：优先月度结算单的实际核发，其次逐单对账写回的实际佣金；没有下账数据时显示「—」。环比 = 对比上月，同比 = 对比去年同月，对比期无数据显示「—」。</p>
    </div>
  );
}

function StatsSection(props: { storeId: string }) {
  const [stats, setStats] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    apiRaw
      .get<R>(`/api/carrier/get-carrier-stats${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`)
      .then((r) => setStats(r))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId]);
  if (loading) return <div className="empty">正在加载统计…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="empty">暂无统计数据。</div>;
  const byOperator = arrOf(stats, 'by_operator', 'byOperator');
  const byBiz = arrOf(stats, 'by_biztype', 'byBiztype');
  const byStore = arrOf(stats, 'by_store', 'byStore');
  return (
    <div>
      <StoreStatsBlock />
      <h2 className="section-title">本月总览</h2>
      <p className="muted small">默认统计本月；已退款单不计入。</p>
      <Stats
        items={[
          { label: '业务单数', value: String(num(stats, 'total_count', 'totalCount')) },
          { label: '业务金额', value: fmtMoney(num(stats, 'total_amount_cents', 'totalAmountYuan')) },
          { label: '佣金合计', value: fmtMoney(num(stats, 'total_commission_cents', 'totalCommissionYuan')) },
          { label: '已退款单数', value: String(num(stats, 'refunded_count', 'refundedCount')) },
        ]}
      />
      {byOperator.length > 0 && (
        <>
          <h2 className="section-title">按运营商</h2>
          <Tbl
            cols={[
              { label: '运营商', render: (r) => <span className="bold">{str(r, 'operator_name', 'operatorName', 'key')}</span> },
              { label: '单数', render: (r) => String(num(r, 'count')) },
              { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
              { label: '佣金', num: true, render: (r) => yuanOf(r, 'commission_cents', 'commissionYuan') },
            ]}
            rows={byOperator}
          />
        </>
      )}
      {byBiz.length > 0 && (
        <>
          <h2 className="section-title">按业务类型</h2>
          <Tbl
            cols={[
              { label: '业务类型', render: (r) => <span className="bold">{str(r, 'biz_type', 'bizType', 'key')}</span> },
              { label: '单数', render: (r) => String(num(r, 'count')) },
              { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
              { label: '佣金', num: true, render: (r) => yuanOf(r, 'commission_cents', 'commissionYuan') },
            ]}
            rows={byBiz}
          />
        </>
      )}
      {byStore.length > 0 && (
        <>
          <h2 className="section-title">按门店</h2>
          <Tbl
            cols={[
              { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName', 'key')}</span> },
              { label: '单数', render: (r) => String(num(r, 'count')) },
              { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
              { label: '佣金', num: true, render: (r) => yuanOf(r, 'commission_cents', 'commissionYuan') },
            ]}
            rows={byStore}
          />
        </>
      )}
    </div>
  );
}

/* ---------------- 房补规则表单（第三批） ---------------- */

function RentRuleForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const [stores, setStores] = useState<R[]>([]);
  const [operatorName, setOperatorName] = useState(init ? str(init, 'operator_name', 'operatorName') : '');
  const [storeId, setStoreId] = useState(init ? str(init, 'store_id', 'storeId') : '');
  const [amount, setAmount] = useState(init ? String(num(init, 'monthly_amount_cents')) : '');
  const [thresholdMetric, setThresholdMetric] = useState(init ? str(init, 'threshold_metric', 'thresholdMetric') || 'count' : 'count');
  const [threshold, setThreshold] = useState(() => {
    if (!init) return '';
    const m = str(init, 'threshold_metric', 'thresholdMetric') || 'count';
    if (m === 'count') return init.threshold_count === null || init.threshold_count === undefined ? '' : String(num(init, 'threshold_count'));
    return init.threshold_amount_cents === null || init.threshold_amount_cents === undefined ? '' : String(num(init, 'threshold_amount_cents'));
  });
  const [from, setFrom] = useState(init ? str(init, 'effective_from', 'effectiveFrom') : todayStr().slice(0, 7));
  const [to, setTo] = useState(init ? str(init, 'effective_to', 'effectiveTo') : '');
  const [note, setNote] = useState(init ? str(init, 'note') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/stores').then((r) => setStores(arrOf(r, 'stores'))).catch(() => setStores([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (amount === '' || !(Number(amount) >= 0)) {
      setError('请填写房补月额');
      return;
    }
    if (!from) {
      setError('请选择生效起月');
      return;
    }
    if (to && to < from) {
      setError('生效止月不能早于起月');
      return;
    }
    if (threshold !== '') {
      if (thresholdMetric === 'count' && (!Number.isInteger(Number(threshold)) || Number(threshold) < 0)) {
        setError('达量门槛（单量）应为不小于 0 的整数');
        return;
      }
      if (thresholdMetric !== 'count' && (!(Number(threshold) >= 0) || !Number.isFinite(Number(threshold)))) {
        setError('达量门槛（金额）不正确');
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-rent-rule', {
        ...(init ? { id: str(init, 'id') } : {}),
        operatorName,
        storeId: storeId || undefined,
        monthlyAmountYuan: Number(amount),
        thresholdMetric,
        thresholdValue: threshold === '' ? undefined : Number(threshold),
        effectiveFrom: from,
        effectiveTo: to || undefined,
        note: note.trim() || undefined,
        active: init ? init.active !== false : true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={init ? '编辑房补规则' : '新增房补规则'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <label>运营商
            <select className="input" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              <option value="">全部运营商</option>
              <option value="移动">移动</option>
              <option value="联通">联通</option>
              <option value="电信">电信</option>
              <option value="广电">广电</option>
            </select>
          </label>
          <label>门店
            <select className="input" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">全部门店</option>
              {stores.map((s) => (
                <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
              ))}
            </select>
          </label>
          <label>房补月额（元）
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label>达量指标
            <select className="input" value={thresholdMetric} onChange={(e) => setThresholdMetric(e.target.value)}>
              <option value="count">月业务单量</option>
              <option value="commission">月佣金金额</option>
              <option value="prepaid_deduct">月预存款扣减额</option>
            </select>
          </label>
          <label>{thresholdMetric === 'count' ? '门槛值（单/月，可空）' : '门槛值（元/月，可空）'}
            <input className="input" type="number" min={0} step={thresholdMetric === 'count' ? 1 : '0.01'} value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="空 = 无门槛" />
          </label>
          <label>生效起月
            <input className="input" type="month" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>生效止月（可空）
            <input className="input" type="month" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label>备注
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        <div className="modal-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 月度结算（第三批） ---------------- */

function SettlementsSection(_props: { toast: (m: string) => void }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [operatorName, setOperatorName] = useState('');
  const [rows, setRows] = useState<R[]>([]);
  const [configs, setConfigs] = useState<R[]>([]);
  const [rateInput, setRateInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editRow, setEditRow] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, g] = await Promise.all([
        apiRaw.get<R>(`/api/carrier/list-carrier-settlements${qs({ month, operatorName: operatorName || undefined })}`),
        apiRaw.get<R>('/api/carrier/list-carrier-configs'),
      ]);
      setRows(arrOf(s, 'settlements'));
      setConfigs(arrOf(g, 'configs'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, operatorName]);
  const cfg = configs.find((c) => str(c, 'kind') === 'operator' && str(c, 'name') === operatorName);
  useEffect(() => {
    setRateInput(cfg && cfg.est_deduction_rate !== null && cfg.est_deduction_rate !== undefined ? String(num(cfg, 'est_deduction_rate')) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operatorName, configs]);
  const generate = async () => {
    if (!operatorName) {
      toast('生成结算单前请先选择运营商');
      return;
    }
    try {
      const r = await apiRaw.post<R>('/api/carrier/generate-carrier-settlements', { month, operatorName });
      const created = num(r, 'created');
      const skipped = num(r, 'skipped');
      toast(created || skipped ? `已生成 ${created} 张结算单${skipped ? `，${skipped} 张已存在已跳过` : ''}` : '该月该运营商暂无业务单，未生成结算单');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const saveRate = async () => {
    if (!operatorName) {
      toast('先选择运营商');
      return;
    }
    const v = rateInput.trim();
    if (v !== '' && (!(Number(v) >= 0) || Number(v) > 100)) {
      toast('预估折损率应在 0–100% 之间');
      return;
    }
    try {
      await apiRaw.post('/api/carrier/save-carrier-config', {
        ...(cfg ? { id: str(cfg, 'id') } : {}),
        kind: 'operator',
        name: operatorName,
        active: cfg ? cfg.active !== false : true,
        estDeductionRatePct: v === '' ? null : Number(v),
      });
      toast('预估折损率已保存');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const totals = rows.reduce<{ calc: number; actual: number; rent: number; incentive: number; expected: number; received: number }>(
    (a, r) => ({
      calc: a.calc + num(r, 'calc_commission_cents'),
      actual: a.actual + num(r, 'actual_commission_cents'),
      rent: a.rent + num(r, 'rent_subsidy_cents'),
      incentive: a.incentive + num(r, 'incentive_total_cents'),
      expected: a.expected + num(r, 'expected_amount_cents'),
      received: a.received + num(r, 'received_amount_cents'),
    }),
    { calc: 0, actual: 0, rent: 0, incentive: 0, expected: 0, received: 0 },
  );
  const statusTag = (r: R) => {
    const st = str(r, 'status');
    if (st === 'received') return <Tag text="已到账" tone="green" />;
    if (st === 'confirmed') return <Tag text="已确认" tone="amber" />;
    return <Tag text="待录入" />;
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>月度结算</h2>
        <div className="spacer" />
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="input" style={{ maxWidth: 140 }} value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
          <option value="">全部运营商</option>
          <option value="移动">移动</option>
          <option value="联通">联通</option>
          <option value="电信">电信</option>
          <option value="广电">广电</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => void generate()}>按店生成结算单</button>
      </div>
      <div className="toolbar">
        <span className="muted small">预估核质量折损率（{operatorName || '先选运营商'}）：</span>
        <input className="input" style={{ maxWidth: 110 }} type="number" min={0} max={100} step="0.01" value={rateInput} onChange={(e) => setRateInput(e.target.value)} placeholder="未设置" disabled={!operatorName} />
        <span className="muted small">%</span>
        <button className="btn btn-sm" type="button" onClick={() => void saveRate()} disabled={!operatorName}>保存折损率</button>
        <span className="muted small">仅用于结算前预估：预估核发 = 计算酬金 ×（1 − 折损率）</span>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无结算单。选好月份和运营商后点「按店生成结算单」。"
        cols={[
          { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName') || '—'}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name', 'operatorName') || '—' },
          { label: '单量', render: (r) => String(num(r, 'order_count')) },
          { label: '计算酬金', num: true, render: (r) => yuanOf(r, 'calc_commission_cents') },
          { label: '预估核发', num: true, render: (r) => (r.est_amount_cents === null || r.est_amount_cents === undefined ? '—' : yuanOf(r, 'est_amount_cents')) },
          { label: '实际核发', num: true, render: (r) => (r.actual_commission_cents === null || r.actual_commission_cents === undefined ? '未录入' : yuanOf(r, 'actual_commission_cents')) },
          { label: '核质量折损', num: true, render: (r) => (r.deduction_cents === null || r.deduction_cents === undefined ? '—' : yuanOf(r, 'deduction_cents')) },
          { label: '房补', num: true, render: (r) => yuanOf(r, 'rent_subsidy_cents') },
          { label: '激励', num: true, render: (r) => yuanOf(r, 'incentive_total_cents') },
          { label: '应到账', num: true, render: (r) => yuanOf(r, 'expected_amount_cents') },
          { label: '实到账', num: true, render: (r) => (r.received_amount_cents === null || r.received_amount_cents === undefined ? '—' : yuanOf(r, 'received_amount_cents')) },
          { label: '状态', render: (r) => statusTag(r) },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => setEditRow(r)}>录入/编辑</button>
            ),
          },
        ]}
        rows={rows}
      />
      {rows.length > 0 && (
        <p className="muted" style={{ marginTop: 8 }}>
          全店合计：计算酬金 <b>{fmtMoney(totals.calc)}</b> · 实际核发 <b>{fmtMoney(totals.actual)}</b> · 房补 <b>{fmtMoney(totals.rent)}</b> · 激励 <b>{fmtMoney(totals.incentive)}</b> · 应到账 <b>{fmtMoney(totals.expected)}</b> · 实到账 <b>{fmtMoney(totals.received)}</b>
        </p>
      )}
      {editRow && (
        <SettlementForm
          row={editRow}
          onClose={() => setEditRow(null)}
          onSaved={async () => {
            setEditRow(null);
            toast('结算单已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function SettlementForm(props: { row: R; onClose: () => void; onSaved: () => void }) {
  const r = props.row;
  const [actual, setActual] = useState(r.actual_commission_cents === null || r.actual_commission_cents === undefined ? '' : String(num(r, 'actual_commission_cents')));
  const [rent, setRent] = useState(String(num(r, 'rent_subsidy_cents')));
  const [lines, setLines] = useState<{ name: string; amount: string }[]>(
    (Array.isArray(r.lines) ? r.lines : []).map((ln) => {
      const line = ln as R;
      return { name: str(line, 'name'), amount: String(num(line, 'amount_cents')) };
    }),
  );
  const [status, setStatus] = useState(str(r, 'status') || 'pending');
  const [received, setReceived] = useState(r.received_amount_cents === null || r.received_amount_cents === undefined ? '' : String(num(r, 'received_amount_cents')));
  const [receivedDate, setReceivedDate] = useState(str(r, 'received_date', 'receivedDate'));
  const [note, setNote] = useState(str(r, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const calc = num(r, 'calc_commission_cents');
  const incentiveTotal = lines.reduce((a, ln) => a + (Number(ln.amount) || 0), 0);
  const expected = (actual === '' ? 0 : Number(actual) || 0) + (Number(rent) || 0) + incentiveTotal;
  const deduction = actual === '' ? null : calc - (Number(actual) || 0);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanLines = lines.filter((ln) => ln.name.trim() || ln.amount !== '');
    for (const ln of cleanLines) {
      if (!ln.name.trim()) {
        setError('激励明细名称不能为空');
        return;
      }
      if (!Number.isFinite(Number(ln.amount))) {
        setError('激励金额不正确');
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-settlement', {
        id: str(r, 'id'),
        actualCommissionYuan: actual === '' ? null : Number(actual),
        rentSubsidyYuan: Number(rent) || 0,
        lines: cleanLines.map((ln) => ({ name: ln.name.trim(), amountYuan: Number(ln.amount) || 0 })),
        status,
        receivedAmountYuan: received === '' ? null : Number(received),
        receivedDate: receivedDate || null,
        note: note.trim(),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`结算单 · ${str(r, 'store_name', 'storeName')} · ${str(r, 'operator_name', 'operatorName')} · ${str(r, 'month')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small">
          计算酬金 {fmtMoney(calc)}（系统按业务单佣金汇总，共 {num(r, 'order_count')} 单）
          {r.est_amount_cents !== null && r.est_amount_cents !== undefined ? ` · 预估核发 ${fmtMoney(num(r, 'est_amount_cents'))}（折损率 ${num(r, 'est_rate_pct')}%）` : ''}
          {deduction !== null ? ` · 核质量折损 ${fmtMoney(deduction)}` : ''}
          {` · 应到账 ${fmtMoney(expected)}`}
        </p>
        <div className="form-grid">
          <label>实际核发酬金（元，按账单）
            <input className="input" type="number" min={0} step="0.01" value={actual} onChange={(e) => setActual(e.target.value)} placeholder="未录入" />
          </label>
          <label>房补（元）
            <input className="input" type="number" min={0} step="0.01" value={rent} onChange={(e) => setRent(e.target.value)} />
          </label>
          <label>状态
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">待录入</option>
              <option value="confirmed">已确认</option>
              <option value="received">已到账</option>
            </select>
          </label>
          <label>实到账金额（元）
            <input className="input" type="number" min={0} step="0.01" value={received} onChange={(e) => setReceived(e.target.value)} placeholder="未到账" />
          </label>
          <label>到账日期
            <input className="input" type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} />
          </label>
          <label>备注
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        <h3 className="section-title" style={{ marginTop: 12 }}>激励明细</h3>
        {lines.map((ln, i) => (
          <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            <input className="input" style={{ flex: 2 }} placeholder="激励名称" value={ln.name} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input className="input" style={{ flex: 1 }} type="number" step="0.01" placeholder="金额（元）" value={ln.amount} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
            <button className="btn btn-sm" type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>删除</button>
          </div>
        ))}
        <button className="btn btn-sm" type="button" onClick={() => setLines([...lines, { name: '', amount: '' }])}>+ 添加激励</button>
        <div className="modal-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 逐单对账（第十批） ---------------- */

function ReconSection(props: { toast: (m: string) => void }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [operatorName, setOperatorName] = useState('');
  const [operators, setOperators] = useState<string[]>([]);
  const [orders, setOrders] = useState<R[]>([]);
  const [unmatched, setUnmatched] = useState<R[]>([]);
  const [imports, setImports] = useState<R[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [linkSel, setLinkSel] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiRaw.get<R>(`/api/carrier/list-carrier-recon${qs({ month, operatorName: operatorName || undefined })}`);
      setOrders(arrOf(r, 'orders'));
      setUnmatched(arrOf(r, 'unmatched_lines'));
      setImports(arrOf(r, 'imports'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, operatorName]);
  useEffect(() => {
    apiRaw
      .get<R>('/api/carrier/list-carrier-configs')
      .then((r) => setOperators(arrOf(r, 'configs').filter((c) => str(c, 'kind') === 'operator').map((c) => str(c, 'name')).filter(Boolean)))
      .catch(() => setOperators([]));
  }, []);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
      const rows = json
        .map((r) => {
          const orderNo = String(r['业务单号'] ?? r['订单号'] ?? r['订单标识'] ?? r['orderNo'] ?? r['order_no'] ?? '').trim();
          const actual = Number(r['实际佣金'] ?? r['actualCommission'] ?? r['actual_commission']);
          return { orderNo, actualCommission: actual };
        })
        .filter((r) => r.orderNo);
      if (!rows.length) {
        props.toast('文件中没有读到有效行（需要列：业务单号/订单号、实际佣金）');
        return;
      }
      const res = await apiRaw.post<R>('/api/carrier/import-carrier-recon', {
        month,
        operatorName: operatorName || undefined,
        fileName: f.name,
        rows,
      });
      props.toast(`导入完成：共 ${num(res, 'total')} 行，匹配 ${num(res, 'matched')}，无此单 ${num(res, 'unmatched')}`);
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  const link = async (line: R) => {
    const orderId = linkSel[str(line, 'id')];
    if (!orderId) {
      props.toast('请先选择要关联的业务单');
      return;
    }
    try {
      await apiRaw.post('/api/carrier/link-carrier-recon-line', { lineId: str(line, 'id'), orderId });
      props.toast('已人工关联，实际佣金已写入该业务单');
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  const unmatchedOrders = orders.filter((o) => o.actual_commission == null && str(o, 'status') !== 'refunded');

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="select" style={{ maxWidth: 180 }} value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
          <option value="">全部运营商</option>
          {operators.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
        <label className="btn btn-red btn-sm" style={{ cursor: 'pointer' }}>
          导入逐单实际佣金（Excel/CSV）
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <span className="muted small">列需含「业务单号/订单号」与「实际佣金」；按单号匹配，匹配后写入业务单实际佣金。生成月度结算单时会自动汇总带入实际核发。</span>
      </div>
      {imports.length > 0 && (
        <p className="muted small">
          导入记录：{imports.map((i) => `${str(i, 'file_name') || '文件'}（共 ${num(i, 'total_rows')} 行，匹配 ${num(i, 'matched_rows')}，无此单 ${num(i, 'unmatched_rows')}）`).join('；')}
        </p>
      )}
      <Tbl
        loading={loading}
        emptyText="该账期暂无业务单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no') || '—'}</span> },
          { label: '运营商', render: (r) => str(r, 'operator_name') || '—' },
          { label: '门店', render: (r) => str(r, 'store_name') || '—' },
          { label: '客户', render: (r) => str(r, 'customer_name') || '—' },
          { label: '预估佣金', num: true, render: (r) => fmtMoney(num(r, 'est_commission')) },
          { label: '实际佣金', num: true, render: (r) => (r.actual_commission == null ? '—' : fmtMoney(num(r, 'actual_commission'))) },
          { label: '差异', num: true, render: (r) => (r.diff == null ? '—' : fmtMoney(num(r, 'diff'))) },
          { label: '差异率', render: (r) => (r.diff_rate_pct == null ? '—' : `${num(r, 'diff_rate_pct')}%`) },
          { label: '匹配状态', render: (r) => <Tag text={str(r, 'match_status')} tone={str(r, 'match_status') === '已匹配' ? 'green' : 'amber'} /> },
        ]}
        rows={orders}
      />
      {unmatched.length > 0 && (
        <>
          <h2 className="section-title">账单有、系统无此单（人工处理）</h2>
          <Tbl
            emptyText=""
            cols={[
              { label: '账单单号', render: (r) => <span className="bold">{str(r, 'raw_order_no')}</span> },
              { label: '实际佣金', num: true, render: (r) => fmtMoney(num(r, 'actual_commission')) },
              {
                label: '关联到业务单',
                render: (r) => (
                  <select
                    className="select"
                    style={{ maxWidth: 260 }}
                    value={linkSel[str(r, 'id')] || ''}
                    onChange={(e) => setLinkSel({ ...linkSel, [str(r, 'id')]: e.target.value })}
                  >
                    <option value="">选择未匹配的业务单…</option>
                    {unmatchedOrders.map((o) => (
                      <option key={str(o, 'id')} value={str(o, 'id')}>
                        {str(o, 'order_no')} · {str(o, 'customer_name') || '—'} · 预估 {fmtMoney(num(o, 'est_commission'))}
                      </option>
                    ))}
                  </select>
                ),
              },
              {
                label: '操作',
                render: (r) => (
                  <button className="btn btn-sm" type="button" onClick={() => void link(r)}>关联写入</button>
                ),
              },
            ]}
            rows={unmatched}
          />
        </>
      )}
    </div>
  );
}

/* ---------------- 预存款台账（第十批） ---------------- */

function PrepaidSection(props: { toast: (m: string) => void }) {
  const [balances, setBalances] = useState<R[]>([]);
  const [flows, setFlows] = useState<R[]>([]);
  const [operators, setOperators] = useState<string[]>([]);
  const [stores, setStores] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [operatorName, setOperatorName] = useState('');
  const [storeId, setStoreId] = useState('');
  const [kind, setKind] = useState('recharge');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiRaw.get<R>('/api/carrier/list-carrier-prepaid');
      setBalances(arrOf(r, 'balances'));
      setFlows(arrOf(r, 'flows'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    apiRaw
      .get<R>('/api/carrier/list-carrier-configs')
      .then((r) => setOperators(arrOf(r, 'configs').filter((c) => str(c, 'kind') === 'operator').map((c) => str(c, 'name')).filter(Boolean)))
      .catch(() => setOperators([]));
    api.stores().then((l) => setStores(l as unknown as R[])).catch(() => setStores([]));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!operatorName) return setError('请选择运营商');
    if (!storeId) return setError('请选择门店');
    if (!Number.isFinite(n) || n <= 0) return setError('金额必须大于 0');
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/add-carrier-prepaid-flow', {
        operatorName, storeId, kind, amountYuan: n, note: note.trim() || undefined,
      });
      props.toast(kind === 'recharge' ? '预存款充值已记录' : '预存款扣减已记录');
      setAmount('');
      setNote('');
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <h2 className="section-title">当前余额（运营商 × 门店）</h2>
      <Tbl
        loading={loading}
        emptyText="暂无预存款记录，请先录入一笔充值。"
        cols={[
          { label: '运营商', render: (r) => <span className="bold">{str(r, 'operator_name')}</span> },
          { label: '门店', render: (r) => str(r, 'store_name') || '—' },
          { label: '累计充值', num: true, render: (r) => fmtMoney(num(r, 'total_recharge')) },
          { label: '累计扣减', num: true, render: (r) => fmtMoney(num(r, 'total_deduct')) },
          { label: '当前余额', num: true, render: (r) => <span className="bold">{fmtMoney(num(r, 'balance'))}</span> },
        ]}
        rows={balances}
      />
      <form className="toolbar" style={{ flexWrap: 'wrap', gap: 8, marginTop: 14 }} onSubmit={submit}>
        <select className="select" style={{ maxWidth: 160 }} value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
          <option value="">选择运营商</option>
          {operators.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
        <select className="select" style={{ maxWidth: 180 }} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">选择门店</option>
          {stores.map((s) => (
            <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
          ))}
        </select>
        <select className="select" style={{ maxWidth: 110 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="recharge">充值</option>
          <option value="deduct">扣减</option>
        </select>
        <input className="input" style={{ maxWidth: 130 }} type="number" min={0} step="0.01" placeholder="金额（元）" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input className="input" style={{ maxWidth: 200 }} placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn btn-red btn-sm" type="submit" disabled={busy}>{busy ? '保存中…' : '录入流水'}</button>
        <span className="muted small">扣减不能超过当前余额；达量任务可选「预存款扣减额」指标按月累计扣减判档。</span>
      </form>
      <h2 className="section-title">流水明细</h2>
      <Tbl
        loading={loading}
        emptyText="暂无流水。"
        cols={[
          { label: '时间', render: (r) => dt(str(r, 'created_at')) },
          { label: '运营商', render: (r) => str(r, 'operator_name') },
          { label: '门店', render: (r) => str(r, 'store_name') || '—' },
          { label: '类型', render: (r) => <Tag text={str(r, 'kind') === 'recharge' ? '充值' : '扣减'} tone={str(r, 'kind') === 'recharge' ? 'green' : 'amber'} /> },
          { label: '金额', num: true, render: (r) => fmtMoney(num(r, 'amount')) },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
        ]}
        rows={flows}
      />
    </div>
  );
}

/* ---------------- 月度任务跟进看板（第十三批） ---------------- */

function TaskBoardSection(_props: { toast: (m: string) => void }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [groups, setGroups] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiRaw.get<R>(`/api/carrier/get-carrier-task-board${qs({ month })}`);
      setGroups(arrOf(r, 'groups'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);
  const metricLabel = (t: R): string => {
    if (str(t, 'metric') === 'prepaid_deduct') return '预存款扣减额';
    return '业务单量/金额';
  };
  const progressText = (t: R): string => {
    if (str(t, 'metric') === 'prepaid_deduct') return `${yuanOf(t, 'achieved_amount_cents')} / ${yuanOf(t, 'target_amount_cents')}`;
    const parts: string[] = [];
    if (num(t, 'target_count', 'targetCount') > 0) parts.push(`${num(t, 'achieved_count', 'achievedCount')} / ${num(t, 'target_count', 'targetCount')} 单`);
    if (num(t, 'target_amount_cents') > 0) parts.push(`${yuanOf(t, 'achieved_amount_cents')} / ${yuanOf(t, 'target_amount_cents')}`);
    return parts.join(' · ') || '—';
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>任务跟进（按门店）</h2>
        <div className="spacer" />
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>刷新进度</button>
      </div>
      <p className="muted small">任务在「佣金与达量」里设置（门店维度，可叠加运营商/工号）；这里按当月业务单与预存款流水自动累计，完成率 = 实际 ÷ 目标，与达量奖励同一套口径。</p>
      {!loading && groups.length === 0 && <div className="empty">本月暂无任务，去「佣金与达量 → 达量任务」添加。</div>}
      {groups.map((g) => (
        <div key={str(g, 'store_id') || 'all'}>
          <h2 className="section-title">{str(g, 'store_name', 'storeName') || '全店通用'}</h2>
          <Tbl
            loading={loading}
            emptyText="该门店本月暂无任务。"
            cols={[
              { label: '运营商', render: (t) => str(t, 'operator_name', 'operatorName') || '全部' },
              { label: '工号', render: (t) => str(t, 'worker_no', 'workerNo') || '全部' },
              { label: '指标', render: (t) => metricLabel(t) },
              { label: '实际 / 目标', render: (t) => progressText(t) },
              {
                label: '完成率',
                render: (t) => {
                  const rate = t.rate_pct == null ? null : num(t, 'rate_pct');
                  if (rate == null) return '—';
                  return (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 170 }}>
                      <span style={{ display: 'inline-block', width: 100, height: 8, borderRadius: 4, background: 'var(--border, #e5e5e5)', overflow: 'hidden' }}>
                        <span style={{ display: 'block', height: '100%', width: `${Math.min(100, rate)}%`, background: rate >= 100 ? '#16a34a' : '#d97706', borderRadius: 4 }} />
                      </span>
                      <span className="bold">{rate}%</span>
                    </span>
                  );
                },
              },
              { label: '达标', render: (t) => (t.reached ? <Tag text="已达标" tone="green" /> : <Tag text="未达标" tone="amber" />) },
              { label: '达标奖励', num: true, render: (t) => yuanOf(t, 'reward_cents') },
              { label: '备注', render: (t) => str(t, 'note') || '—' },
            ]}
            rows={arrOf(g, 'tasks')}
          />
        </div>
      ))}
    </div>
  );
}

/* ---------------- 工资明细（第十二批） ---------------- */

function PayrollSection(_props: { toast: (m: string) => void }) {
  const stores = useStores();
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [storeId, setStoreId] = useState('');
  const [payrolls, setPayrolls] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiRaw.get<R>(`/api/carrier/list-carrier-payrolls${qs({ month })}`);
      setPayrolls(arrOf(r, 'payrolls'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);
  const generate = async () => {
    if (!storeId) {
      toast('请先选择门店');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRaw.post<R>('/api/carrier/generate-carrier-payroll', { month, storeId });
      toast(`工资单已生成，共 ${num(res, 'lines')} 人（提成/奖励已刷新，手工项保留）`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (p: R) => {
    if (!window.confirm('确认这张工资单吗？确认后不能再修改金额。')) return;
    try {
      await apiRaw.post('/api/carrier/confirm-carrier-payroll', { id: str(p, 'id') });
      toast('工资单已确认');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const exportCsv = (p: R) => {
    const lines = arrOf(p, 'lines');
    const head = '员工,工号,运营商提成,达量奖励,基本工资,补贴,扣款,实发合计';
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const body = lines.map((l) => [
      str(l, 'staff_name', 'staffName'),
      str(l, 'worker_no', 'workerNo'),
      String(num(l, 'commission_cents')),
      String(num(l, 'reward_cents')),
      String(num(l, 'base_salary_cents')),
      String(num(l, 'allowance_cents')),
      String(num(l, 'deduction_cents')),
      String(num(l, 'total_cents')),
    ].map(esc).join(','));
    const blob = new Blob([`﻿${head}\n${body.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `工资明细-${str(p, 'store_name', 'storeName')}-${str(p, 'month')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 150 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="select" style={{ maxWidth: 180 }} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">选择门店生成工资单</option>
          {stores.map((st) => (
            <option key={str(st, 'id')} value={str(st, 'id')}>{str(st, 'name')}</option>
          ))}
        </select>
        <button className="btn btn-red btn-sm" type="button" disabled={busy} onClick={() => void generate()}>{busy ? '生成中…' : '生成 / 刷新工资单'}</button>
        <span className="muted small">先在「佣金与达量」生成当月提成，再来这里出工资单：提成 + 达量奖励自动汇总，基本工资/补贴/扣款手工填，实发自动算。</span>
      </div>
      {!loading && payrolls.length === 0 && <div className="empty">本月暂无工资单。</div>}
      {payrolls.map((p) => (
        <div key={str(p, 'id')}>
          <div className="toolbar" style={{ marginTop: 10 }}>
            <h2 className="section-title" style={{ margin: 0 }}>
              {str(p, 'store_name', 'storeName')} · {str(p, 'month')} 工资单
            </h2>
            <Tag text={str(p, 'status') === 'confirmed' ? '已确认' : '草稿'} tone={str(p, 'status') === 'confirmed' ? 'green' : 'amber'} />
            <span className="muted">实发合计 {fmtMoney(num(p, 'total_cents'))}</span>
            <div className="spacer" />
            <button className="btn btn-sm" type="button" onClick={() => exportCsv(p)}>导出 CSV</button>
            {str(p, 'status') !== 'confirmed' && (
              <button className="btn btn-sm" type="button" onClick={() => void confirm(p)}>确认工资单</button>
            )}
          </div>
          <Tbl
            loading={loading}
            emptyText="暂无工资行。"
            cols={[
              { label: '员工', render: (l) => <span className="bold">{str(l, 'staff_name', 'staffName') || '—'}</span> },
              { label: '工号', render: (l) => str(l, 'worker_no', 'workerNo') || '—' },
              { label: '运营商提成', num: true, render: (l) => yuanOf(l, 'commission_cents') },
              { label: '达量奖励', num: true, render: (l) => yuanOf(l, 'reward_cents') },
              { label: '基本工资', num: true, render: (l) => yuanOf(l, 'base_salary_cents') },
              { label: '补贴', num: true, render: (l) => yuanOf(l, 'allowance_cents') },
              { label: '扣款', num: true, render: (l) => yuanOf(l, 'deduction_cents') },
              { label: '实发', num: true, render: (l) => <span className="bold">{yuanOf(l, 'total_cents')}</span> },
              ...(str(p, 'status') !== 'confirmed'
                ? [{
                    label: '手工项',
                    render: (l: R) => <PayrollLineEditor line={l} onSaved={load} toast={toast} />,
                  }]
                : []),
            ]}
            rows={arrOf(p, 'lines')}
          />
        </div>
      ))}
      {toastNode}
    </div>
  );
}

function PayrollLineEditor(props: { line: R; onSaved: () => Promise<void>; toast: (m: string) => void }) {
  const l = props.line;
  const [base, setBase] = useState(String(num(l, 'base_salary_cents') || ''));
  const [allow, setAllow] = useState(String(num(l, 'allowance_cents') || ''));
  const [ded, setDed] = useState(String(num(l, 'deduction_cents') || ''));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await apiRaw.post('/api/carrier/save-carrier-payroll-line', {
        id: str(l, 'id'),
        baseSalaryYuan: Number(base) || 0,
        allowanceYuan: Number(allow) || 0,
        deductionYuan: Number(ded) || 0,
      });
      props.toast('已保存');
      await props.onSaved();
    } catch (e) {
      props.toast(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const inp = (v: string, set: (x: string) => void, ph: string) => (
    <input className="input" style={{ width: 76 }} type="number" min={0} step="0.01" placeholder={ph} value={v} onChange={(e) => set(e.target.value)} />
  );
  return (
    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
      {inp(base, setBase, '基本工资')}
      {inp(allow, setAllow, '补贴')}
      {inp(ded, setDed, '扣款')}
      <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void save()}>保存</button>
    </span>
  );
}
