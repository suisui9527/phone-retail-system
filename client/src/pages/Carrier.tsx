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
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [operatorName, setOperatorName] = useState('移动');
  const [bizType, setBizType] = useState('新办卡');
  const [planName, setPlanName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [idCard, setIdCard] = useState('');
  const [workerNo, setWorkerNo] = useState('');
  const [amount, setAmount] = useState('');
  const [commission, setCommission] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!customerName.trim() || !customerPhone.trim()) {
      setError('请填写客户姓名与电话');
      return;
    }
    if (!idCard.trim() || !workerNo.trim()) {
      setError('请填写身份证号与办理工号');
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
        storeId, operatorName, bizType, planName: planName.trim() || undefined,
        customerName: customerName.trim(), customerPhone: customerPhone.trim(), idCard: idCard.trim(),
        workerNo: workerNo.trim(), amountYuan: n,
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
            <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
              {['移动', '联通', '电信', '广电'].map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>业务类型 *</label>
            <select className="select" value={bizType} onChange={(e) => setBizType(e.target.value)}>
              {['新办卡', '合约机', '套餐变更', '话费充值', '宽带'].map((b) => (
                <option key={b} value={b}>{b}</option>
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
            <label>办理工号 *</label>
            <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} />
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
          <label>佣金（元，不填按规则自动算）</label>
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showPlan, setShowPlan] = useState(false);
  const [showChannel, setShowChannel] = useState(false);
  const [showWorker, setShowWorker] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, c, w, g] = await Promise.all([
        apiRaw.get<R>('/api/carrier/list-carrier-plans'),
        apiRaw.get<R>('/api/carrier/list-carrier-channels'),
        apiRaw.get<R>('/api/carrier/list-carrier-worker-nos'),
        apiRaw.get<R>('/api/carrier/list-carrier-configs'),
      ]);
      setPlans(arrOf(p, 'plans'));
      setChannels(arrOf(c, 'channels'));
      setWorkerNos(arrOf(w, 'worker_nos', 'workerNos'));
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
  }, []);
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
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
        ]}
        rows={workerNos}
      />
      <p className="muted small">业务配置（运营商 / 业务类型）：{configs.map((c) => str(c, 'name')).join('、') || '暂无'}</p>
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
      {toastNode}
    </div>
  );
}

function PlanForm(props: { onClose: () => void; onSaved: () => void }) {
  const [operatorName, setOperatorName] = useState('移动');
  const [bizType, setBizType] = useState('新办卡');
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
        operatorName, bizType, name: name.trim(),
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
            <input className="input" value={bizType} onChange={(e) => setBizType(e.target.value)} />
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

function WorkerNoForm(props: { onClose: () => void; onSaved: () => void }) {
  const [workerNo, setWorkerNo] = useState('');
  const [staffName, setStaffName] = useState('');
  const [operatorName, setOperatorName] = useState('移动');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!workerNo.trim() || !staffName.trim()) {
      setError('请填写工号与员工姓名');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-worker-no', {
        workerNo: workerNo.trim(), staffName: staffName.trim(), operatorName, active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记工号" onClose={props.onClose}>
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
        <div className="field">
          <label>运营商</label>
          <select className="select" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}>
            {['移动', '联通', '电信', '广电'].map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        </div>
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
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, r, t, w, rr] = await Promise.all([
        apiRaw.get<R>('/api/carrier/list-carrier-schemes'),
        apiRaw.get<R>('/api/carrier/list-carrier-rules'),
        apiRaw.get<R>(`/api/carrier/list-carrier-targets${qs({ month })}`),
        apiRaw.get<R>('/api/carrier/list-carrier-rewards'),
        apiRaw.get<R>('/api/carrier/list-carrier-rent-rules'),
      ]);
      setSchemes(arrOf(s, 'schemes'));
      setRules(arrOf(r, 'rules'));
      setTargets(arrOf(t, 'targets'));
      setRewards(arrOf(w, 'rewards'));
      setRentRules(arrOf(rr, 'rules'));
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
  /* 启停走 save 接口：带上该行现有全部字段，只翻转 active（save 支持带 id 更新） */
  const toggleScheme = async (r: R) => {
    const next = r.active === false;
    try {
      await apiRaw.post('/api/carrier/save-carrier-scheme', {
        id: str(r, 'id'),
        name: str(r, 'name'),
        scope: str(r, 'scope') || 'all',
        ...(str(r, 'store_id', 'storeId') ? { storeId: str(r, 'store_id', 'storeId') } : {}),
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
        active: next,
      });
      toast(next ? '规则已启用' : '规则已停用');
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
        thresholdCount: r.threshold_count === null || r.threshold_count === undefined ? undefined : Number(r.threshold_count),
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
          { label: '适用范围', render: (r) => str(r, 'scope') || '—' },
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
      <h2 className="section-title">达量奖励</h2>
      <Tbl
        loading={loading}
        emptyText="暂无达量奖励。"
        cols={[
          { label: '月份', render: (r) => str(r, 'month') || '—' },
          { label: '工号', render: (r) => str(r, 'worker_no', 'workerNo') || '—' },
          { label: '奖励金额', num: true, render: (r) => yuanOf(r, 'reward_cents', 'rewardYuan') },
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
          { label: '达量门槛', render: (r) => (r.threshold_count === null || r.threshold_count === undefined ? '无门槛' : `月业务量 ≥ ${num(r, 'threshold_count')} 单`) },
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
      {toastNode}
    </div>
  );
}

function SchemeForm(props: { initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const initStoreId = init ? str(init, 'store_id', 'storeId') : '';
  const [name, setName] = useState(init ? str(init, 'name') : '');
  const [scope, setScope] = useState(init ? str(init, 'scope') || 'all' : 'all');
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
        name: name.trim(), scope, workerNo: workerNo.trim() || undefined,
        ...(initStoreId ? { storeId: initStoreId } : {}),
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
        <div className="form-grid">
          <div className="field">
            <label>适用范围</label>
            <select className="select" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">全部</option>
              <option value="store">指定门店</option>
              <option value="worker">指定工号</option>
            </select>
          </div>
          <div className="field">
            <label>工号（范围为工号时）</label>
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

function RuleForm(props: { schemes: R[]; initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const initCategoryId = init ? str(init, 'category_id', 'categoryId') : '';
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
        ...(initCategoryId ? { categoryId: initCategoryId } : {}),
        ...(schemeId ? { schemeId } : {}),
        operatorName: operatorName.trim() || undefined,
        bizType: bizType.trim() || undefined,
        planName: planName.trim() || undefined,
        mode,
        ratePct: Number(ratePct) || 0,
        fixedYuan: Number(fixedYuan) || 0,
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
        <div className="form-grid">
          <div className="field">
            <label>运营商（空=全部）</label>
            <input className="input" value={operatorName} onChange={(e) => setOperatorName(e.target.value)} placeholder="移动 / 联通 / 电信" />
          </div>
          <div className="field">
            <label>业务类型（空=全部）</label>
            <input className="input" value={bizType} onChange={(e) => setBizType(e.target.value)} placeholder="如：新办卡" />
          </div>
        </div>
        <div className="field">
          <label>套餐名称（空=全部）</label>
          <input className="input" value={planName} onChange={(e) => setPlanName(e.target.value)} />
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

function TargetForm(props: { month: string; initial?: R; onClose: () => void; onSaved: () => void }) {
  const init = props.initial;
  const initStoreId = init ? str(init, 'store_id', 'storeId') : '';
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
        ...(initStoreId ? { storeId: initStoreId } : {}),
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
            <label>工号（空=全部）</label>
            <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} />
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
            <label>工号（空=全部）</label>
            <input className="input" value={workerNo} onChange={(e) => setWorkerNo(e.target.value)} />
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
        <div className="field">
          <label>达标奖励（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={reward} onChange={(e) => setReward(e.target.value)} />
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
  const [threshold, setThreshold] = useState(init && init.threshold_count !== null && init.threshold_count !== undefined ? String(num(init, 'threshold_count')) : '');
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
    if (threshold !== '' && (!Number.isInteger(Number(threshold)) || Number(threshold) < 0)) {
      setError('达量门槛应为不小于 0 的整数');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-rent-rule', {
        ...(init ? { id: str(init, 'id') } : {}),
        operatorName,
        storeId: storeId || undefined,
        monthlyAmountYuan: Number(amount),
        thresholdCount: threshold === '' ? undefined : Number(threshold),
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
          <label>达量门槛（单/月，可空）
            <input className="input" type="number" min={0} step={1} value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="空 = 无门槛" />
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
