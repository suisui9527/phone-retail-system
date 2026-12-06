import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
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
          { key: 'users', label: '套餐用户' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'plans' && <PlansSection toast={props.toast} />}
      {tab === 'commission' && <CommissionSection toast={props.toast} />}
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
          { label: '佣金已结', render: (r) => (r.commission_paid ? <Tag text="已结算" tone="green" /> : '未结算') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'refunded' ? '已退款' : '正常'} tone={str(r, 'status') === 'refunded' ? 'red' : 'green'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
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
      {toastNode}
    </div>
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
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, r, t, w] = await Promise.all([
        apiRaw.get<R>('/api/carrier/list-carrier-schemes'),
        apiRaw.get<R>('/api/carrier/list-carrier-rules'),
        apiRaw.get<R>(`/api/carrier/list-carrier-targets${qs({ month })}`),
        apiRaw.get<R>('/api/carrier/list-carrier-rewards'),
      ]);
      setSchemes(arrOf(s, 'schemes'));
      setRules(arrOf(r, 'rules'));
      setTargets(arrOf(t, 'targets'));
      setRewards(arrOf(w, 'rewards'));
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
  const [reward, setReward] = useState(init ? String(num(init, 'reward_cents', 'rewardYuan') || '') : '');
  const [note, setNote] = useState(init ? str(init, 'note') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetCount && !targetAmount) {
      setError('单量目标与金额目标至少设一个');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/carrier/save-carrier-target', {
        ...(init ? { id: str(init, 'id') } : {}),
        month, workerNo: workerNo.trim() || undefined,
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
            <label>目标单量</label>
            <input className="input" type="number" min={0} value={targetCount} onChange={(e) => setTargetCount(e.target.value)} />
          </div>
          <div className="field">
            <label>目标金额（元）</label>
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
