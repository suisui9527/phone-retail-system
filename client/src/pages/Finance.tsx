import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Empty, Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

const KIND_OPTIONS = ['现金', '微信', '支付宝', '银行卡', '会员余额', '其他'];
const DOC_TYPES = ['receipt', 'payment', 'transfer', 'adjust', 'expense', 'hedge'] as const;
const DOC_TYPE_LABEL: Record<string, string> = {
  receipt: '收款单', payment: '付款单', transfer: '内部转账', adjust: '往来调整', expense: '费用单', hedge: '往来结算',
};
const DOC_STATUS_LABEL: Record<string, string> = {
  draft: '草稿', pending: '待审核', approved: '已审核', posted: '已记账', red: '已红冲',
};

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

export default function FinancePage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('accounts');
  return (
    <div>
      <h1 className="page-title">财务</h1>
      <p className="page-sub">资金账户、手工单据审核流、往来应收应付、订金、费用、发票、到账结算与报表。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'accounts', label: '资金与流水' },
          { key: 'docs', label: '手工单据' },
          { key: 'partners', label: '往来与核销' },
          { key: 'deposits', label: '订金' },
          { key: 'expenses', label: '费用与预算' },
          { key: 'invoices', label: '发票' },
          { key: 'settle', label: '结算与异常' },
          { key: 'reports', label: '报表与凭证' },
        ]}
      />
      {tab === 'accounts' && <AccountsSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'docs' && <DocsSection toast={props.toast} />}
      {tab === 'partners' && <PartnersSection toast={props.toast} />}
      {tab === 'deposits' && <DepositsSection toast={props.toast} />}
      {tab === 'expenses' && <ExpensesSection toast={props.toast} />}
      {tab === 'invoices' && <InvoicesSection toast={props.toast} />}
      {tab === 'settle' && <SettleSection toast={props.toast} />}
      {tab === 'reports' && <ReportsSection storeId={props.storeId} toast={props.toast} />}
    </div>
  );
}

/* ---------------- 资金账户 / 流水 ---------------- */

function AccountsSection(props: { storeId: string; toast: (m: string) => void }) {
  const [accounts, setAccounts] = useState<R[]>([]);
  const [totalBalance, setTotalBalance] = useState(0);
  const [flows, setFlows] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<R | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const { toast, node: toastNode } = useToast();

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [a, f] = await Promise.all([
        apiRaw.get<R>('/api/finance/list-fin-accounts'),
        apiRaw.get<R>(`/api/finance/list-fin-flows${qs({ limit: 100 })}`),
      ]);
      setAccounts(arrOf(a, 'accounts'));
      setTotalBalance(num(a, 'total_balance_cents', 'totalBalance'));
      setFlows(arrOf(f, 'flows'));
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

  const markAnomaly = async (flow: R) => {
    try {
      await apiRaw.post('/api/finance/set-flow-anomaly', {
        flowId: str(flow, 'id', 'flow_id'),
        anomaly: !flow.anomaly,
      });
      toast('已更新异常标记');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats
        items={[{ label: '全部账户余额', value: fmtMoney(totalBalance) }, { label: '资金账户数', value: String(accounts.length) }]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>资金账户</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增账户</button>
        <button className="btn btn-sm" type="button" onClick={() => setShowReceipt(true)}>登记收款</button>
        <button className="btn btn-sm" type="button" onClick={() => setShowPayment(true)}>登记付款</button>
        <button className="btn btn-sm" type="button" onClick={() => setShowTransfer(true)}>内部转账</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无资金账户，请先新增一个资金账户。"
        cols={[
          { label: '账户', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '类型', render: (r) => str(r, 'kind') || '—' },
          { label: '期初', num: true, render: (r) => yuanOf(r, 'opening_cents', 'openingYuan') },
          { label: '余额', num: true, render: (r) => <span className="bold">{yuanOf(r, 'balance_cents', 'balance')}</span> },
          { label: '状态', render: (r) => (r.active === false ? <Tag text="停用" /> : <Tag text="启用" tone="green" />) },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => { setEditing(r); setShowForm(true); }}>
                编辑
              </button>
            ),
          },
        ]}
        rows={accounts}
      />

      <h2 className="section-title">资金流水</h2>
      <Tbl
        loading={loading}
        emptyText="暂无资金流水。"
        cols={[
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          { label: '类别', render: (r) => str(r, 'category') || '—' },
          { label: '方向', render: (r) => (str(r, 'direction') === 'in' ? '收入' : '支出') },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '账户', render: (r) => str(r, 'account_name', 'accountName') || '—' },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void markAnomaly(r)}>
                {r.anomaly ? '解除异常' : '标记异常'}
              </button>
            ),
          },
        ]}
        rows={flows}
      />
      {showForm && (
        <AccountForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '账户已更新' : '账户已新增');
            await load();
          }}
        />
      )}
      {showReceipt && (
        <MoneyForm
          title="登记收款"
          accounts={accounts}
          storeId={props.storeId}
          onClose={() => setShowReceipt(false)}
          onSaved={async () => {
            setShowReceipt(false);
            toast('收款已登记');
            await load();
          }}
          submit={(body) => apiRaw.post('/api/finance/create-receipt', body)}
        />
      )}
      {showPayment && (
        <MoneyForm
          title="登记付款"
          accounts={accounts}
          storeId={props.storeId}
          onClose={() => setShowPayment(false)}
          onSaved={async () => {
            setShowPayment(false);
            toast('付款已登记');
            await load();
          }}
          submit={(body) => apiRaw.post('/api/finance/create-payment', body)}
        />
      )}
      {showTransfer && (
        <TransferForm
          accounts={accounts}
          onClose={() => setShowTransfer(false)}
          onSaved={async () => {
            setShowTransfer(false);
            toast('转账已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function AccountForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(str(props.initial, 'name'));
  const [kind, setKind] = useState(str(props.initial, 'kind') || '现金');
  const [opening, setOpening] = useState(String(num(props.initial, 'opening_cents', 'openingYuan') || ''));
  const [active, setActive] = useState(props.initial?.active !== false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写账户名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/save-fin-account', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        name: name.trim(),
        kind,
        openingYuan: Number(opening) || 0,
        active,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑资金账户' : '新增资金账户'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>账户名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：现金账户" />
        </div>
        <div className="field">
          <label>类型</label>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
            {KIND_OPTIONS.map((k) => (
              <option key={k} value={k}>{k}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>期初金额（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={opening} onChange={(e) => setOpening(e.target.value)} />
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

function MoneyForm(props: {
  title: string;
  accounts: R[];
  storeId: string;
  onClose: () => void;
  onSaved: () => void;
  submit: (body: Record<string, unknown>) => Promise<unknown>;
}) {
  const [accountId, setAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await props.submit({
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        ...(accountId ? { accountId } : {}),
        amountYuan: n,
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
    <Modal title={props.title} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>资金账户（不选则用默认账户）</label>
          <select className="select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">默认账户</option>
            {props.accounts.map((a) => (
              <option key={str(a, 'id')} value={str(a, 'id')}>{str(a, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="如：1000" />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

function TransferForm(props: { accounts: R[]; onClose: () => void; onSaved: () => void }) {
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!fromId || !toId) {
      setError('请选择转出与转入账户');
      return;
    }
    if (fromId === toId) {
      setError('转出与转入账户不能相同');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-transfer', { fromAccountId: fromId, toAccountId: toId, amountYuan: n, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="内部转账" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>转出账户 *</label>
            <select className="select" value={fromId} onChange={(e) => setFromId(e.target.value)}>
              <option value="">请选择</option>
              {props.accounts.map((a) => (
                <option key={str(a, 'id')} value={str(a, 'id')}>{str(a, 'name')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>转入账户 *</label>
            <select className="select" value={toId} onChange={(e) => setToId(e.target.value)}>
              <option value="">请选择</option>
              {props.accounts.map((a) => (
                <option key={str(a, 'id')} value={str(a, 'id')}>{str(a, 'name')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认转账'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 手工单据（审核流） ---------------- */

function DocsSection(_props: { toast: (m: string) => void }) {
  const [docs, setDocs] = useState<R[]>([]);
  const [status, setStatus] = useState('');
  const [ticketFilter, setTicketFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editDoc, setEditDoc] = useState<R | null>(null);
  const [busyId, setBusyId] = useState('');
  const { toast, node: toastNode } = useToast();

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(`/api/finance/list-fin-docs${qs({ status: status || undefined, ticketStatus: ticketFilter || undefined, limit: 200 })}`);
      setDocs(arrOf(res, 'docs'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, ticketFilter]);

  const setTicket = async (doc: R, ticketStatus: string) => {
    try {
      await apiRaw.post('/api/finance/set-fin-doc-ticket-status', { docId: str(doc, 'id'), ticketStatus });
      toast('收票状态已更新');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };

  const act = async (doc: R, action: 'submit' | 'post' | 'red', extra?: Record<string, unknown>) => {
    const id = str(doc, 'id');
    setBusyId(id + action);
    try {
      const path =
        action === 'submit' ? '/api/finance/submit-fin-doc' : action === 'post' ? '/api/finance/post-fin-doc' : '/api/finance/red-fin-doc';
      await apiRaw.post(path, { docId: id, ...(extra || {}) });
      toast(action === 'submit' ? '已提交审核' : action === 'post' ? '已记账' : '已红冲');
      await load();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusyId('');
    }
  };

  const redDoc = async (doc: R) => {
    const reason = window.prompt('红冲原因（必填）：') || '';
    if (!reason.trim()) {
      toast('红冲必须填写原因');
      return;
    }
    if (!window.confirm('确认红冲这张单据？红冲后将生成反向流水冲回记账影响。')) return;
    await act(doc, 'red', { reason: reason.trim() });
  };

  const audit = async (doc: R, approve: boolean) => {
    let reason = '';
    if (!approve) {
      reason = window.prompt('驳回原因（必填）：') || '';
      if (!reason.trim()) {
        toast('驳回必须填写原因');
        return;
      }
    }
    const id = str(doc, 'id');
    setBusyId(id + 'audit');
    try {
      await apiRaw.post('/api/finance/audit-fin-doc', { docId: id, approve, ...(reason ? { reason } : {}) });
      toast(approve ? '审核通过' : '已驳回');
      await load();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusyId('');
    }
  };

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <p className="muted small" style={{ lineHeight: 1.7 }}>
        流程：草稿 → 提交审核 → 审核通过 → 记账（记账后才生成流水与凭证）；已记账单据可红冲（须填原因，已核销的单据不可红冲）。驳回退回草稿。
      </p>
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 180 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(DOC_STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <select className="select" style={{ maxWidth: 140 }} value={ticketFilter} onChange={(e) => setTicketFilter(e.target.value)}>
          <option value="">全部收票状态</option>
          <option value="未收票">未收票</option>
          <option value="已收票">已收票</option>
          <option value="不适用">不适用</option>
        </select>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新建手工单据</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无手工单据。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'doc_no', 'docNo') || '—'}</span> },
          { label: '类型', render: (r) => DOC_TYPE_LABEL[str(r, 'doc_type', 'docType')] || str(r, 'doc_type', 'docType') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '状态', render: (r) => <Tag text={DOC_STATUS_LABEL[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'posted' ? 'green' : str(r, 'status') === 'red' ? 'red' : 'amber'} /> },
          {
            label: '收票状态',
            render: (r) => (
              <select
                className="select"
                style={{ maxWidth: 110 }}
                value={str(r, 'ticket_status', 'ticketStatus') || '未收票'}
                onChange={(e) => void setTicket(r, e.target.value)}
              >
                <option value="未收票">未收票</option>
                <option value="已收票">已收票</option>
                <option value="不适用">不适用</option>
              </select>
            ),
          },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          {
            label: '操作',
            render: (r) => {
              const st = str(r, 'status');
              const busy = busyId !== '';
              return (
                <span className="inline-row">
                  {st === 'draft' && (
                    <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void act(r, 'submit')}>提交审核</button>
                  )}
                  {st === 'draft' && (
                    <button className="btn btn-sm" type="button" disabled={busy} onClick={() => setEditDoc(r)}>编辑</button>
                  )}
                  {st === 'draft' && (
                    <button
                      className="btn btn-sm"
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (!window.confirm('确认删除这张草稿单据吗？')) return;
                        try {
                          await apiRaw.post('/api/finance/delete-fin-doc', { docId: str(r, 'id') });
                          toast('草稿单据已删除');
                          await load();
                        } catch (e) {
                          toast(errMsg(e));
                        }
                      }}
                    >
                      删除
                    </button>
                  )}
                  {st !== 'draft' && st !== 'red' && (
                    <span className="small muted">改数请先驳回退回草稿或红冲</span>
                  )}
                  {st === 'pending' && (
                    <>
                      <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void audit(r, true)}>通过</button>
                      <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void audit(r, false)}>驳回</button>
                    </>
                  )}
                  {st === 'approved' && (
                    <button className="btn btn-sm btn-red" type="button" disabled={busy} onClick={() => void act(r, 'post')}>记账</button>
                  )}
                  {st === 'posted' && (
                    <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void redDoc(r)}>红冲</button>
                  )}
                </span>
              );
            },
          },
        ]}
        rows={docs}
      />
      {showForm && (
        <DocForm
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('单据已新建（草稿）');
            await load();
          }}
        />
      )}
      {editDoc && (
        <DocEditForm
          doc={editDoc}
          onClose={() => setEditDoc(null)}
          onSaved={async () => {
            setEditDoc(null);
            toast('单据已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function DocForm(props: { onClose: () => void; onSaved: () => void }) {
  const [docType, setDocType] = useState<string>('receipt');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [ticketStatus, setTicketStatus] = useState('未收票');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // 后端按类型必填：transfer 要转出/转入账户+付款金额；adjust 要往来单位+调整类型；hedge 要结算类别+双方单位+两边金额
  const [accounts, setAccounts] = useState<R[]>([]);
  const [partners, setPartners] = useState<R[]>([]);
  const [fromAccountId, setFromAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [partnerId, setPartnerId] = useState('');
  const [adjustType, setAdjustType] = useState('调增应收');
  const [hedgeType, setHedgeType] = useState('应收冲应付');
  const [partnerAId, setPartnerAId] = useState('');
  const [partnerBId, setPartnerBId] = useState('');
  const [amountB, setAmountB] = useState('');
  useEffect(() => {
    void (async () => {
      try {
        const [a, p] = await Promise.all([
          apiRaw.get<R>('/api/finance/list-fin-accounts'),
          apiRaw.get<R>(`/api/finance/list-fin-partners${qs({ includeInactive: true })}`),
        ]);
        setAccounts(arrOf(a, 'accounts'));
        setPartners(arrOf(p, 'partners'));
      } catch {
        /* 账户/单位加载失败时下拉为空，后端必填校验会给出中文原因 */
      }
    })();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    const extra: Record<string, unknown> = {};
    if (docType === 'transfer') {
      if (!fromAccountId || !toAccountId) {
        setError('内部转账单要选转出和转入账户');
        return;
      }
      if (fromAccountId === toAccountId) {
        setError('转出和转入账户不能是同一个');
        return;
      }
      extra.fromAccountId = fromAccountId;
      extra.toAccountId = toAccountId;
      extra.payAmountYuan = n;
    } else if (docType === 'adjust') {
      if (!partnerId) {
        setError('往来调整单要选往来单位');
        return;
      }
      extra.partnerId = partnerId;
      extra.adjustType = adjustType;
    } else if (docType === 'hedge') {
      const nb = Number(amountB);
      if (!partnerAId || !partnerBId) {
        setError('往来结算单要选两边的往来单位');
        return;
      }
      if (!Number.isFinite(nb) || nb <= 0) {
        setError('请填写 B 方调减金额');
        return;
      }
      extra.hedgeType = hedgeType;
      extra.partnerAId = partnerAId;
      extra.partnerBId = partnerBId;
      extra.amountAYuan = n;
      extra.amountBYuan = nb;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-fin-doc', { docType, amountYuan: n, note: note.trim() || undefined, ticketStatus, ...extra });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新建手工单据（草稿）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>单据类型 *</label>
          <select className="select" value={docType} onChange={(e) => setDocType(e.target.value)}>
            {DOC_TYPES.map((t) => (
              <option key={t} value={t}>{DOC_TYPE_LABEL[t]}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{docType === 'hedge' ? 'A 方调减金额（元）*' : docType === 'transfer' ? '转账金额（元）*' : '金额（元）*'}</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        {docType === 'transfer' && (
          <div className="form-grid">
            <div className="field">
              <label>转出账户 *</label>
              <select className="select" value={fromAccountId} onChange={(e) => setFromAccountId(e.target.value)}>
                <option value="">请选择</option>
                {accounts.map((a) => (
                  <option key={str(a, 'id')} value={str(a, 'id')}>{str(a, 'name')}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>转入账户 *</label>
              <select className="select" value={toAccountId} onChange={(e) => setToAccountId(e.target.value)}>
                <option value="">请选择</option>
                {accounts.map((a) => (
                  <option key={str(a, 'id')} value={str(a, 'id')}>{str(a, 'name')}</option>
                ))}
              </select>
            </div>
          </div>
        )}
        {docType === 'adjust' && (
          <div className="form-grid">
            <div className="field">
              <label>往来单位 *</label>
              <select className="select" value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                <option value="">请选择</option>
                {partners.map((p) => (
                  <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>调整类型 *</label>
              <select className="select" value={adjustType} onChange={(e) => setAdjustType(e.target.value)}>
                {['调增应收', '调减应收', '调增应付', '调减应付'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>
        )}
        {docType === 'hedge' && (
          <>
            <div className="field">
              <label>结算类别 *</label>
              <select className="select" value={hedgeType} onChange={(e) => setHedgeType(e.target.value)}>
                {['应收冲应付', '应收冲应收', '应付冲应付'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>A 方往来单位 *</label>
                <select className="select" value={partnerAId} onChange={(e) => setPartnerAId(e.target.value)}>
                  <option value="">请选择</option>
                  {partners.map((p) => (
                    <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>B 方往来单位 *</label>
                <select className="select" value={partnerBId} onChange={(e) => setPartnerBId(e.target.value)}>
                  <option value="">请选择</option>
                  {partners.map((p) => (
                    <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label>B 方调减金额（元）*</label>
              <input className="input" type="number" min={0} step="0.01" value={amountB} onChange={(e) => setAmountB(e.target.value)} />
            </div>
          </>
        )}
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
          <label>收票状态</label>
          <select className="select" value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>
            <option value="未收票">未收票</option>
            <option value="已收票">已收票</option>
            <option value="不适用">不适用</option>
          </select>
        </div>
        <p className="muted small">草稿不产生流水与凭证；提交并审核通过后记账才生成。</p>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存草稿'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 往来单位 / 应收应付 / 核销 ---------------- */

function PartnersSection(_props: { toast: (m: string) => void }) {
  const [partners, setPartners] = useState<R[]>([]);
  const [bills, setBills] = useState<R[]>([]);
  const [billStatus, setBillStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showPartnerForm, setShowPartnerForm] = useState(false);
  const [editingPartner, setEditingPartner] = useState<R | null>(null);
  const [showBillForm, setShowBillForm] = useState(false);
  const [writeoffBill, setWriteoffBill] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, b] = await Promise.all([
        apiRaw.get<R>(`/api/finance/list-fin-partners${qs({ includeInactive: true })}`),
        apiRaw.get<R>(`/api/finance/list-fin-bills${qs({ status: billStatus || undefined, limit: 200 })}`),
      ]);
      setPartners(arrOf(p, 'partners'));
      setBills(arrOf(b, 'bills'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billStatus]);

  const voidBill = async (bill: R) => {
    if (!window.confirm(`确认作废这笔${str(bill, 'kind') === 'receivable' ? '应收' : '应付'}单吗？`)) return;
    try {
      await apiRaw.post('/api/finance/void-fin-bill', { billId: str(bill, 'id') });
      toast('已作废');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>往来单位</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditingPartner(null); setShowPartnerForm(true); }}>新增往来单位</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无往来单位。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '类型', render: (r) => (str(r, 'kind') === 'supplier' ? '供应商' : str(r, 'kind') === 'customer' ? '客户' : str(r, 'kind') || '—') },
          { label: '联系人', render: (r) => str(r, 'contact') || '—' },
          { label: '电话', render: (r) => str(r, 'phone') || '—' },
          { label: '未结应收', num: true, render: (r) => yuanOf(r, 'receivable_cents', 'receivableYuan', 'open_receivable_cents') },
          { label: '未结应付', num: true, render: (r) => yuanOf(r, 'payable_cents', 'payableYuan', 'open_payable_cents') },
          { label: '账期', render: (r) => (num(r, 'creditDays', 'credit_days') ? `${num(r, 'creditDays', 'credit_days')} 天` : '—') },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => { setEditingPartner(r); setShowPartnerForm(true); }}>编辑</button>
            ),
          },
        ]}
        rows={partners}
      />

      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>应收 / 应付单</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 160 }} value={billStatus} onChange={(e) => setBillStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="open">未结清</option>
          <option value="settled">已结清</option>
          <option value="voided">已作废</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowBillForm(true)}>手工登记应收/应付</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无应收/应付单。"
        cols={[
          { label: '单位', render: (r) => str(r, 'partner_name', 'partnerName') || '—' },
          { label: '类型', render: (r) => (str(r, 'kind') === 'receivable' ? '应收' : str(r, 'kind') === 'payable' ? '应付' : str(r, 'kind') || '—') },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '已核销', num: true, render: (r) => yuanOf(r, 'settled_cents', 'settledAmount') },
          { label: '未结', num: true, render: (r) => yuanOf(r, 'open_cents', 'openAmount') },
          { label: '到期日', render: (r) => str(r, 'due_date', 'dueDate') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'settled' ? '已结清' : str(r, 'status') === 'voided' ? '已作废' : '未结清'} tone={str(r, 'status') === 'settled' ? 'green' : str(r, 'status') === 'voided' ? 'red' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'open' && (
                  <>
                    <button className="btn btn-sm" type="button" onClick={() => setWriteoffBill(r)}>核销</button>
                    <button className="btn btn-sm" type="button" onClick={() => void voidBill(r)}>作废</button>
                  </>
                )}
              </span>
            ),
          },
        ]}
        rows={bills}
      />
      {showPartnerForm && (
        <PartnerForm
          initial={editingPartner}
          onClose={() => setShowPartnerForm(false)}
          onSaved={async () => {
            setShowPartnerForm(false);
            toast(editingPartner ? '往来单位已更新' : '往来单位已新增');
            await load();
          }}
        />
      )}
      {showBillForm && (
        <BillForm
          partners={partners}
          onClose={() => setShowBillForm(false)}
          onSaved={async () => {
            setShowBillForm(false);
            toast('应收/应付单已登记');
            await load();
          }}
        />
      )}
      {writeoffBill && (
        <WriteoffForm
          bill={writeoffBill}
          onClose={() => setWriteoffBill(null)}
          onSaved={async () => {
            setWriteoffBill(null);
            toast('核销已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function PartnerForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(str(props.initial, 'name'));
  const [kind, setKind] = useState(str(props.initial, 'kind') || 'customer');
  const [contact, setContact] = useState(str(props.initial, 'contact'));
  const [phone, setPhone] = useState(str(props.initial, 'phone'));
  const [creditLimit, setCreditLimit] = useState(String(num(props.initial, 'creditLimitYuan', 'credit_limit_cents') || ''));
  const [creditDays, setCreditDays] = useState(String(num(props.initial, 'creditDays', 'credit_days') || ''));
  const [note, setNote] = useState(str(props.initial, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写单位名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/save-fin-partner', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        name: name.trim(),
        kind,
        contact: contact.trim() || undefined,
        phone: phone.trim() || undefined,
        note: note.trim() || undefined,
        creditLimitYuan: Number(creditLimit) || 0,
        creditDays: Number(creditDays) || 0,
        active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑往来单位' : '新增往来单位'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>单位名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>类型</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="customer">客户</option>
              <option value="supplier">供应商</option>
            </select>
          </div>
          <div className="field">
            <label>联系人</label>
            <input className="input" value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>电话</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
          <div className="field">
            <label>账期（天）</label>
            <input className="input" type="number" min={0} value={creditDays} onChange={(e) => setCreditDays(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>透支额度（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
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

function BillForm(props: { partners: R[]; onClose: () => void; onSaved: () => void }) {
  const [partnerId, setPartnerId] = useState('');
  const [partnerName, setPartnerName] = useState('');
  const [kind, setKind] = useState('receivable');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-fin-bill', {
        ...(partnerId ? { partnerId } : {}),
        ...(partnerName.trim() ? { partnerName: partnerName.trim() } : {}),
        kind,
        amountYuan: n,
        ...(dueDate ? { dueDate } : {}),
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
    <Modal title="手工登记应收 / 应付" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>往来单位</label>
          <select className="select" value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">手工填写名称</option>
            {props.partners.map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
            ))}
          </select>
        </div>
        {!partnerId && (
          <div className="field">
            <label>单位名称</label>
            <input className="input" value={partnerName} onChange={(e) => setPartnerName(e.target.value)} />
          </div>
        )}
        <div className="form-grid">
          <div className="field">
            <label>类型</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="receivable">应收</option>
              <option value="payable">应付</option>
            </select>
          </div>
          <div className="field">
            <label>金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>到期日</label>
          <input className="input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

function WriteoffForm(props: { bill: R; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const open = num(props.bill, 'open_cents', 'openAmount');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的核销金额');
      return;
    }
    if (open > 0 && n > open) {
      setError(`核销金额不能超过未结余额 ${fmtMoney(open)}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-writeoff', {
        billId: str(props.bill, 'id'),
        amountYuan: n,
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
    <Modal title="往来核销" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>
          {str(props.bill, 'partner_name', 'partnerName')} · 未结余额 {fmtMoney(open)}
        </p>
        <div className="field">
          <label>核销金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '核销中…' : '确认核销'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 订金 ---------------- */

function DepositsSection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [stats, setStats] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>('/api/finance/list-fin-deposits');
      setList(arrOf(res, 'deposits'));
      setStats(res);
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
  const setStatus = async (d: R, status: 'applied' | 'refunded') => {
    try {
      await apiRaw.post('/api/finance/set-deposit-status', { depositId: str(d, 'id'), status });
      toast(status === 'applied' ? '订金已抵扣' : '订金已退回');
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
          { label: '收取中', value: yuanOf(stats || {}, 'held_cents', 'heldYuan') },
          { label: '已抵扣', value: yuanOf(stats || {}, 'applied_cents', 'appliedYuan') },
          { label: '已退回', value: yuanOf(stats || {}, 'refunded_cents', 'refundedYuan') },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>订金台账</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>收取订金</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无订金记录。"
        cols={[
          { label: '客户', render: (r) => <span className="bold">{str(r, 'customer_name', 'customerName')}</span> },
          { label: '电话', render: (r) => str(r, 'phone') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'held' ? '收取中' : str(r, 'status') === 'applied' ? '已抵扣' : str(r, 'status') === 'refunded' ? '已退回' : str(r, 'status')} tone={str(r, 'status') === 'held' ? 'amber' : 'green'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'held' ? (
                <span className="inline-row">
                  <button className="btn btn-sm" type="button" onClick={() => void setStatus(r, 'applied')}>抵扣</button>
                  <button className="btn btn-sm" type="button" onClick={() => void setStatus(r, 'refunded')}>退回</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <DepositForm
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('订金已收取');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function DepositForm(props: { onClose: () => void; onSaved: () => void }) {
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!customerName.trim()) {
      setError('请填写客户姓名');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-deposit', { customerName: customerName.trim(), phone: phone.trim() || undefined, amountYuan: n, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="收取客户订金" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>客户姓名 *</label>
          <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
        </div>
        <div className="field">
          <label>电话</label>
          <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
        </div>
        <div className="field">
          <label>金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认收取'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 费用 / 预算 / 摊销 ---------------- */

function ExpensesSection(_props: { toast: (m: string) => void }) {
  const [cats, setCats] = useState<R[]>([]);
  const [expenses, setExpenses] = useState<R[]>([]);
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [ticketFilter, setTicketFilter] = useState('');
  const [budgets, setBudgets] = useState<R[]>([]);
  const [amort, setAmort] = useState<R[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCatForm, setShowCatForm] = useState(false);
  const [showExpForm, setShowExpForm] = useState(false);
  const [showBudgetForm, setShowBudgetForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [c, e, b, a] = await Promise.all([
        apiRaw.get<R>('/api/finance/list-expense-categories'),
        apiRaw.get<R>(`/api/finance/list-expenses${qs({ month, ticketStatus: ticketFilter || undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/finance/list-budgets${qs({ month })}`),
        apiRaw.get<R>('/api/finance/get-amortization'),
      ]);
      setCats(arrOf(c, 'categories'));
      setExpenses(arrOf(e, 'expenses'));
      setTotal(num(e, 'total_cents', 'totalYuan'));
      setBudgets(arrOf(b, 'budgets'));
      setAmort(arrOf(a, 'items', 'rows'));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, ticketFilter]);
  const voidExpense = async (ex: R) => {
    if (!window.confirm('确认作废这笔费用单吗？已付款的将自动冲回。')) return;
    try {
      await apiRaw.post('/api/finance/void-expense', { expenseId: str(ex, 'id') });
      toast('费用单已作废');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const setExpenseTicket = async (ex: R, ticketStatus: string) => {
    try {
      await apiRaw.post('/api/finance/set-expense-ticket-status', { expenseId: str(ex, 'id'), ticketStatus });
      toast('收票状态已更新');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats items={[{ label: `${month} 费用合计`, value: fmtMoney(total) }, { label: '费用类别', value: String(cats.length) }]} />
      <div className="toolbar">
        <label className="muted small">月份</label>
        <input className="input" style={{ maxWidth: 160 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="select" style={{ maxWidth: 140 }} value={ticketFilter} onChange={(e) => setTicketFilter(e.target.value)}>
          <option value="">全部收票状态</option>
          <option value="未收票">未收票</option>
          <option value="已收票">已收票</option>
          <option value="不适用">不适用</option>
        </select>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowCatForm(true)}>新增费用类别</button>
        <button className="btn btn-sm" type="button" onClick={() => setShowBudgetForm(true)}>设置预算</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowExpForm(true)}>登记费用</button>
      </div>
      <h2 className="section-title">费用单</h2>
      <Tbl
        loading={loading}
        emptyText="本月暂无费用单。"
        cols={[
          { label: '日期', render: (r) => str(r, 'expense_date', 'expenseDate') || dt(str(r, 'created_at', 'createdAt')) },
          { label: '类别', render: (r) => str(r, 'category_name', 'categoryName') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '摊销月数', render: (r) => String(num(r, 'amortize_months', 'amortizeMonths') || 1) },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          {
            label: '收票状态',
            render: (r) => (
              <select
                className="select"
                style={{ maxWidth: 110 }}
                value={str(r, 'ticket_status', 'ticketStatus') || '未收票'}
                onChange={(e) => void setExpenseTicket(r, e.target.value)}
              >
                <option value="未收票">未收票</option>
                <option value="已收票">已收票</option>
                <option value="不适用">不适用</option>
              </select>
            ),
          },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'voided' ? '已作废' : '正常'} tone={str(r, 'status') === 'voided' ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') !== 'voided' ? (
                <button className="btn btn-sm" type="button" onClick={() => void voidExpense(r)}>作废</button>
              ) : (
                '—'
              ),
          },
        ]}
        rows={expenses}
      />
      <h2 className="section-title">预算对照（{month}）</h2>
      <Tbl
        loading={loading}
        emptyText="本月暂无预算设置。"
        cols={[
          { label: '类别', render: (r) => <span className="bold">{str(r, 'category_name', 'categoryName')}</span> },
          { label: '预算', num: true, render: (r) => yuanOf(r, 'budget_cents', 'budgetYuan') },
          { label: '实际', num: true, render: (r) => yuanOf(r, 'actual_cents', 'actualYuan') },
          { label: '是否超支', render: (r) => (r.over_budget || r.overBudget ? <Tag text="已超支" tone="red" /> : <Tag text="未超支" tone="green" />) },
        ]}
        rows={budgets}
      />
      <h2 className="section-title">费用摊销</h2>
      <Tbl
        loading={loading}
        emptyText="暂无需要摊销的费用。"
        cols={[
          { label: '费用', render: (r) => str(r, 'category_name', 'categoryName') || str(r, 'note') || '—' },
          { label: '总金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '已摊', num: true, render: (r) => yuanOf(r, 'amortized_cents', 'amortizedYuan') },
          { label: '未摊', num: true, render: (r) => yuanOf(r, 'remaining_cents', 'remainingYuan') },
        ]}
        rows={amort}
      />
      <p className="muted small">费用类别：{cats.map((c) => str(c, 'name')).join('、') || '暂无'}</p>
      {showCatForm && (
        <SimpleNameForm
          title="新增费用类别"
          onClose={() => setShowCatForm(false)}
          onSaved={async (name) => {
            await apiRaw.post('/api/finance/save-expense-category', { name });
            setShowCatForm(false);
            toast('费用类别已新增');
            await load();
          }}
        />
      )}
      {showBudgetForm && (
        <BudgetForm
          cats={cats}
          month={month}
          onClose={() => setShowBudgetForm(false)}
          onSaved={async () => {
            setShowBudgetForm(false);
            toast('预算已设置');
            await load();
          }}
        />
      )}
      {showExpForm && (
        <ExpenseForm
          cats={cats}
          onClose={() => setShowExpForm(false)}
          onSaved={async () => {
            setShowExpForm(false);
            toast('费用已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function SimpleNameForm(props: { title: string; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await props.onSaved(name.trim());
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function BudgetForm(props: { cats: R[]; month: string; onClose: () => void; onSaved: () => void }) {
  const [categoryName, setCategoryName] = useState('');
  const [budget, setBudget] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(budget);
    if (!categoryName.trim()) {
      setError('请填写类别');
      return;
    }
    if (!Number.isFinite(n) || n < 0) {
      setError('请输入预算金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/save-budget', { categoryName: categoryName.trim(), month: props.month, budgetYuan: n });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`设置预算（${props.month}）`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>类别 *</label>
          <input className="input" list="budget-cats" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} placeholder="输入或选择类别" />
          <datalist id="budget-cats">
            {props.cats.map((c) => (
              <option key={str(c, 'id')} value={str(c, 'name')} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label>预算金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ExpenseForm(props: { cats: R[]; onClose: () => void; onSaved: () => void }) {
  const [categoryId, setCategoryId] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [amount, setAmount] = useState('');
  const [months, setMonths] = useState('1');
  const [expenseDate, setExpenseDate] = useState(todayStr());
  const [note, setNote] = useState('');
  const [ticketStatus, setTicketStatus] = useState('未收票');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-expense', {
        ...(categoryId ? { categoryId } : {}),
        ...(categoryName.trim() ? { categoryName: categoryName.trim() } : {}),
        amountYuan: n,
        expenseDate,
        amortizeMonths: Math.max(1, Math.min(60, Number(months) || 1)),
        note: note.trim() || undefined,
        ticketStatus,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记费用" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>费用类别</label>
          <select
            className="select"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              const c = props.cats.find((x) => str(x, 'id') === e.target.value);
              setCategoryName(c ? str(c, 'name') : '');
            }}
          >
            <option value="">手工填写类别</option>
            {props.cats.map((c) => (
              <option key={str(c, 'id')} value={str(c, 'id')}>{str(c, 'name')}</option>
            ))}
          </select>
        </div>
        {!categoryId && (
          <div className="field">
            <label>类别名称</label>
            <input className="input" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} />
          </div>
        )}
        <div className="form-grid">
          <div className="field">
            <label>金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label>摊销月数（1–60）</label>
            <input className="input" type="number" min={1} max={60} value={months} onChange={(e) => setMonths(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>费用日期</label>
          <input className="input" type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
          <label>收票状态</label>
          <select className="select" value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>
            <option value="未收票">未收票</option>
            <option value="已收票">已收票</option>
            <option value="不适用">不适用</option>
          </select>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 发票 ---------------- */

function InvoicesSection(_props: { toast: (m: string) => void }) {
  const [profiles, setProfiles] = useState<R[]>([]);
  const [invoices, setInvoices] = useState<R[]>([]);
  const [direction, setDirection] = useState('out');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showProfileForm, setShowProfileForm] = useState(false);
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [p, i] = await Promise.all([
        apiRaw.get<R>('/api/finance/list-invoice-profiles'),
        apiRaw.get<R>(`/api/finance/list-invoices${qs({ direction, limit: 200 })}`),
      ]);
      setProfiles(arrOf(p, 'profiles'));
      setInvoices(arrOf(i, 'invoices'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction]);
  const setStatus = async (inv: R, status: string) => {
    try {
      await apiRaw.post('/api/finance/set-invoice-status', { invoiceId: str(inv, 'id'), status });
      toast('发票状态已更新');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const redInvoice = async (inv: R) => {
    if (!window.confirm(`确认红冲发票 ${str(inv, 'invoice_no', 'invoiceNo') || ''}？将生成一张负数红冲票，原票置为已红冲。`)) return;
    try {
      await apiRaw.post('/api/finance/red-invoice', { invoiceId: str(inv, 'id') });
      toast('发票已红冲');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>开票户头</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowProfileForm(true)}>新增开票户头</button>
      </div>
      {profiles.length === 0 ? (
        <Empty text="暂无开票户头。" />
      ) : (
        <div className="inline-row" style={{ marginBottom: 12 }}>
          {profiles.map((p) => (
            <span key={str(p, 'id')} className="tag">
              {str(p, 'name')}
              {p.is_default || p.isDefault ? '（默认）' : ''}
            </span>
          ))}
        </div>
      )}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>发票</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 180 }} value={direction} onChange={(e) => setDirection(e.target.value)}>
          <option value="out">给客户开的票</option>
          <option value="in">供应商采购发票</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowInvoiceForm(true)}>登记发票</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无发票。"
        cols={[
          { label: '发票号', render: (r) => str(r, 'invoice_no', 'invoiceNo') || '—' },
          { label: '抬头', render: (r) => <span className="bold">{str(r, 'title')}</span> },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '税额', num: true, render: (r) => yuanOf(r, 'tax_cents', 'taxYuan') },
          { label: '开票日期', render: (r) => str(r, 'issue_date', 'issueDate') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') || '—'} tone={str(r, 'status') === '已作废' ? 'red' : str(r, 'status') === '已红冲' ? 'amber' : 'green'} /> },
          { label: '备注', render: (r) => (str(r, 'red_of_id') ? '红冲票' : str(r, 'note') || '—') },
          {
            label: '操作',
            render: (r) => {
              const st = str(r, 'status');
              const canAct = st !== '已作废' && st !== '已红冲' && !str(r, 'red_of_id');
              if (!canAct) return '—';
              return (
                <>
                  {direction === 'out' && (
                    <button className="btn btn-sm" type="button" onClick={() => void setStatus(r, '已作废')}>作废</button>
                  )}{' '}
                  <button className="btn btn-sm" type="button" onClick={() => void redInvoice(r)}>红冲</button>
                </>
              );
            },
          },
        ]}
        rows={invoices}
      />
      {showProfileForm && (
        <ProfileForm
          onClose={() => setShowProfileForm(false)}
          onSaved={async () => {
            setShowProfileForm(false);
            toast('开票户头已新增');
            await load();
          }}
        />
      )}
      {showInvoiceForm && (
        <InvoiceForm
          direction={direction}
          onClose={() => setShowInvoiceForm(false)}
          onSaved={async () => {
            setShowInvoiceForm(false);
            toast('发票已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ProfileForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [taxNo, setTaxNo] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写户头名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/save-invoice-profile', {
        name: name.trim(),
        taxNo: taxNo.trim() || undefined,
        bankName: bankName.trim() || undefined,
        bankAccount: bankAccount.trim() || undefined,
        isDefault,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增开票户头" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>户头名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>税号</label>
          <input className="input" value={taxNo} onChange={(e) => setTaxNo(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>开户行</label>
            <input className="input" value={bankName} onChange={(e) => setBankName(e.target.value)} />
          </div>
          <div className="field">
            <label>银行账号</label>
            <input className="input" value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label><input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> 设为默认户头</label>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function InvoiceForm(props: { direction: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('');
  const [partnerName, setPartnerName] = useState('');
  const [issueDate, setIssueDate] = useState(todayStr());
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!title.trim()) {
      setError('请填写发票抬头');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-invoice', {
        direction: props.direction,
        invoiceNo: invoiceNo.trim() || undefined,
        title: title.trim(),
        amountYuan: n,
        taxYuan: Number(tax) || 0,
        partnerName: partnerName.trim() || undefined,
        issueDate,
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
    <Modal title="登记发票" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>发票抬头 *</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>发票号</label>
            <input className="input" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          </div>
          <div className="field">
            <label>开票日期</label>
            <input className="input" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label>税额（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={tax} onChange={(e) => setTax(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>{props.direction === 'out' ? '客户名称' : '供应商名称'}</label>
          <input className="input" value={partnerName} onChange={(e) => setPartnerName(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 到账结算 / 支付异常 / 账期 ---------------- */

function SettleSection(_props: { toast: (m: string) => void }) {
  const [rows, setRows] = useState<R[]>([]);
  const [anomalies, setAnomalies] = useState<R[]>([]);
  const [periods, setPeriods] = useState<R[]>([]);
  const [overdueTotal, setOverdueTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [settleRow, setSettleRow] = useState<R | null>(null);
  const [showAnomalyForm, setShowAnomalyForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, a, p] = await Promise.all([
        apiRaw.get<R>(`/api/finance/list-settlements${qs({ limit: 200 })}`),
        apiRaw.get<R>(`/api/finance/list-pay-anomalies${qs({ limit: 200 })}`),
        apiRaw.get<R>(`/api/finance/list-bill-periods${qs({ today: todayStr() })}`),
      ]);
      setRows(arrOf(s, 'rows'));
      setAnomalies(arrOf(a, 'anomalies', 'items'));
      setPeriods(arrOf(p, 'rows'));
      setOverdueTotal(num(p, 'overdue_total_cents', 'overdueTotalYuan'));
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
  const setState = async (flow: R, mode: 'none' | 'revert') => {
    try {
      await apiRaw.post('/api/finance/set-flow-settle-state', { flowId: str(flow, 'flow_id', 'flowId', 'id'), mode });
      toast(mode === 'none' ? '已标记无需结算' : '已转回未结清');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const handleAnomaly = async (a: R) => {
    try {
      await apiRaw.post('/api/finance/handle-pay-anomaly', {
        items: [{ ...(str(a, 'id') ? { anomalyId: str(a, 'id') } : {}), ...(str(a, 'flow_id', 'flowId') ? { flowId: str(a, 'flow_id', 'flowId') } : {}) }],
      });
      toast('异常已处理');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats items={[{ label: '账期超期总额', value: fmtMoney(overdueTotal) }, { label: '待处理支付异常', value: String(anomalies.filter((a) => str(a, 'status') === 'pending').length) }]} />
      <h2 className="section-title">到账结算</h2>
      <Tbl
        loading={loading}
        emptyText="暂无待结算流水。"
        cols={[
          { label: '类别', render: (r) => str(r, 'category') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '已结', num: true, render: (r) => yuanOf(r, 'settled_cents', 'settledAmount') },
          { label: '未结', num: true, render: (r) => yuanOf(r, 'unsettled_cents', 'unsettledAmount') },
          { label: '手续费', num: true, render: (r) => yuanOf(r, 'fee_total_cents', 'feeTotalYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'settle_status', 'settleStatus') === 'settled' ? '已结清' : str(r, 'settle_status', 'settleStatus') === 'partial' ? '部分结算' : str(r, 'settle_status', 'settleStatus') === 'none' ? '无需结算' : '未结清'} tone={str(r, 'settle_status', 'settleStatus') === 'settled' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'settle_status', 'settleStatus') !== 'settled' && str(r, 'settle_status', 'settleStatus') !== 'none' && (
                  <button className="btn btn-sm" type="button" onClick={() => setSettleRow(r)}>结算</button>
                )}
                {str(r, 'settle_status', 'settleStatus') !== 'none' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setState(r, 'none')}>无需结算</button>
                )}
                {(str(r, 'settle_status', 'settleStatus') === 'settled' || str(r, 'settle_status', 'settleStatus') === 'none') && (
                  <button className="btn btn-sm" type="button" onClick={() => void setState(r, 'revert')}>转回未结</button>
                )}
              </span>
            ),
          },
        ]}
        rows={rows}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>支付异常</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowAnomalyForm(true)}>手动登记异常</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无支付异常。"
        cols={[
          { label: '单号', render: (r) => str(r, 'doc_no', 'docNo') || '—' },
          { label: '类别', render: (r) => str(r, 'refund_category', 'refundCategory') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '异常说明', render: (r) => str(r, 'anomaly_note', 'anomalyNote') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'done' ? '已处理' : '待处理'} tone={str(r, 'status') === 'done' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') !== 'done' ? (
                <button className="btn btn-sm" type="button" onClick={() => void handleAnomaly(r)}>标记已处理</button>
              ) : (
                '—'
              ),
          },
        ]}
        rows={anomalies}
      />
      <h2 className="section-title">账期一览（{todayStr()}）</h2>
      <Tbl
        loading={loading}
        emptyText="暂无账期数据。"
        cols={[
          { label: '往来单位', render: (r) => <span className="bold">{str(r, 'partner_name', 'partnerName')}</span> },
          { label: '已用额度', num: true, render: (r) => yuanOf(r, 'used_cents', 'usedYuan') },
          { label: '可用额度', num: true, render: (r) => yuanOf(r, 'available_cents', 'availableYuan') },
          { label: '已超期', num: true, render: (r) => yuanOf(r, 'overdue_cents', 'overdueYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') || '—'} tone={str(r, 'status') === '已超期' ? 'red' : 'green'} /> },
        ]}
        rows={periods}
      />
      {settleRow && (
        <SettleForm
          row={settleRow}
          onClose={() => setSettleRow(null)}
          onSaved={async () => {
            setSettleRow(null);
            toast('结算已登记');
            await load();
          }}
        />
      )}
      {showAnomalyForm && (
        <AnomalyForm
          onClose={() => setShowAnomalyForm(false)}
          onSaved={async () => {
            setShowAnomalyForm(false);
            toast('支付异常已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function SettleForm(props: { row: R; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const unsettled = num(props.row, 'unsettled_cents', 'unsettledAmount');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的结算金额');
      return;
    }
    if (unsettled > 0 && n > unsettled) {
      setError(`结算金额不能超过未结金额 ${fmtMoney(unsettled)}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/settle-flow-amount', {
        flowId: str(props.row, 'flow_id', 'flowId', 'id'),
        amountYuan: n,
        feeYuan: Number(fee) || 0,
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
    <Modal title="到账结算" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>未结金额：{fmtMoney(unsettled)}</p>
        <div className="form-grid">
          <div className="field">
            <label>本次结算金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label>手续费（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认结算'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AnomalyForm(props: { onClose: () => void; onSaved: () => void }) {
  const [docNo, setDocNo] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!note.trim()) {
      setError('请填写异常说明');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/create-pay-anomaly', { docNo: docNo.trim() || undefined, amountYuan: n, anomalyNote: note.trim() });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="手动登记支付异常" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>关联单号</label>
          <input className="input" value={docNo} onChange={(e) => setDocNo(e.target.value)} />
        </div>
        <div className="field">
          <label>金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>异常说明 *</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：退款未到账" />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 报表 / 科目 / 凭证 ---------------- */

function ReportsSection(props: { storeId: string; toast: (m: string) => void }) {
  const [report, setReport] = useState<R | null>(null);
  const [subjects, setSubjects] = useState<R[]>([]);
  const [vouchers, setVouchers] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { toast } = useToast();
  void toast;
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [r, s, v] = await Promise.all([
        apiRaw.get<R>(`/api/finance/get-fin-report${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`),
        apiRaw.get<R>('/api/finance/list-fin-subjects'),
        apiRaw.get<R>(`/api/finance/list-vouchers${qs({ limit: 100 })}`),
      ]);
      setReport(r);
      setSubjects(arrOf(s, 'subjects'));
      setVouchers(arrOf(v, 'vouchers'));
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
  const bs = (report?.balance_sheet ?? report?.balanceSheet ?? {}) as R;
  const cf = (report?.cashflow ?? report?.cash_flow ?? report?.cashFlow ?? {}) as R;
  const pl = (report?.profit ?? report?.profit_loss ?? report?.profitLoss ?? {}) as R;
  // 现金流量表后端只给分类明细（by_category: in_cents/out_cents），流入/流出总额前端汇总
  const cfCats = arrOf(cf, 'by_category', 'byCategory');
  const cfIn = cfCats.reduce((a, c) => a + num(c, 'in_cents', 'inYuan'), 0);
  const cfOut = cfCats.reduce((a, c) => a + num(c, 'out_cents', 'outYuan'), 0);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      {loading ? (
        <div className="empty">正在加载报表…</div>
      ) : !report ? (
        <Empty text="暂无报表数据。" />
      ) : (
        <>
          <Stats
            items={[
              { label: '总资产', value: yuanOf(bs, 'total_assets_cents', 'totalAssetsYuan') },
              { label: '总负债', value: yuanOf(bs, 'total_liabilities_cents', 'totalLiabilitiesYuan') },
              { label: '现金流入', value: fmtMoney(cfIn) },
              { label: '现金流出', value: fmtMoney(cfOut) },
              { label: '营业收入', value: yuanOf(pl, 'revenue_cents', 'totalIncomeYuan') },
              { label: '净利润', value: yuanOf(pl, 'net_cents', 'netProfitYuan') },
            ]}
          />
          <p className="muted small" style={{ lineHeight: 1.7 }}>
            资产负债表为时点口径；现金流量表与业务利润表为期间口径。科目与凭证见下。
          </p>
        </>
      )}
      <h2 className="section-title">会计科目</h2>
      <Tbl
        loading={loading}
        emptyText="暂无会计科目。"
        cols={[
          { label: '编码', render: (r) => str(r, 'code') || '—' },
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '类别', render: (r) => str(r, 'kind') || '—' },
          { label: '上级编码', render: (r) => str(r, 'parent_code', 'parentCode') || '—' },
        ]}
        rows={subjects}
      />
      <h2 className="section-title">凭证</h2>
      <Tbl
        loading={loading}
        emptyText="暂无凭证。"
        cols={[
          { label: '凭证号', render: (r) => <span className="bold">{str(r, 'voucher_no', 'voucherNo')}</span> },
          { label: '摘要', render: (r) => str(r, 'summary') || '—' },
          { label: '借方科目', render: (r) => `${str(r, 'subject_code', 'subjectCode') || ''} ${str(r, 'subject_name', 'subjectName') || ''}`.trim() || '—' },
          { label: '贷方科目', render: (r) => `${str(r, 'counter_code', 'counterCode') || ''} ${str(r, 'counter_name', 'counterName') || ''}`.trim() || '—' },
          { label: '借方', num: true, render: (r) => yuanOf(r, 'debit_cents', 'debitYuan') },
          { label: '贷方', num: true, render: (r) => yuanOf(r, 'credit_cents', 'creditYuan') },
        ]}
        rows={vouchers}
      />
    </div>
  );
}

function DocEditForm(props: { doc: R; onClose: () => void; onSaved: () => void }) {
  const d = props.doc;
  const [amount, setAmount] = useState(String(num(d, 'amount_cents', 'amountYuan') || ''));
  const [note, setNote] = useState(str(d, 'note'));
  const [ticketStatus, setTicketStatus] = useState(str(d, 'ticket_status', 'ticketStatus') || '未收票');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('金额必须大于 0');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/finance/update-fin-doc', { docId: str(d, 'id'), amountYuan: n, note, ticketStatus });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑草稿单据 — ${str(d, 'doc_no', 'docNo')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>金额（元）*</label>
          <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
          <label>收票状态</label>
          <select className="select" value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>
            <option value="未收票">未收票</option>
            <option value="已收票">已收票</option>
            <option value="不适用">不适用</option>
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
