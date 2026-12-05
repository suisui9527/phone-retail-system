import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { asArray, fmtInt, fmtMoney, MEMBER_TIERS, type Member } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

export default function MembersPage() {
  const [search, setSearch] = useState('');
  const [list, setList] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [recharging, setRecharging] = useState<Member | null>(null);
  const { toast, node: toastNode } = useToast();

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setError('');
    try {
      setList(asArray<Member>(await api.members(q)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '会员加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  const onSearch = (v: string) => {
    setSearch(v);
    void load(v.trim());
  };

  return (
    <div>
      <div className="toolbar">
        <h1 className="page-title" style={{ margin: 0 }}>会员</h1>
        <div className="spacer" />
        <input
          className="input"
          style={{ maxWidth: 260 }}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="搜索姓名 / 手机号"
        />
        <button className="btn btn-red" type="button" onClick={() => setCreating(true)}>
          新增会员
        </button>
      </div>
      <p className="page-sub">消费 1 元积 1 分 · 100 积分抵 1 元</p>
      {error && <div className="error-box">{error}</div>}
      {loading ? (
        <div className="empty">正在加载会员…</div>
      ) : list.length === 0 ? (
        <Empty text="暂无会员，点击右上角「新增会员」添加。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>姓名</th>
                <th>手机号</th>
                <th>等级</th>
                <th className="num">积分</th>
                <th className="num">余额</th>
                <th className="num">累计消费</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td className="bold">{m.name}</td>
                  <td>{m.phone}</td>
                  <td>{m.tier || '普通会员'}</td>
                  <td className="num">{fmtInt(m.points)}</td>
                  <td className="num">{fmtMoney(m.balance)}</td>
                  <td className="num">{fmtMoney(m.totalSpent)}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setRecharging(m)}>
                      充值
                    </button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => setEditing(m)}>
                      编辑
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <MemberForm
          title="新增会员"
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            toast('会员已新增');
            void load(search.trim());
          }}
        />
      )}
      {editing && (
        <MemberForm
          title={`编辑会员 — ${editing.name}`}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast('会员已更新');
            void load(search.trim());
          }}
        />
      )}
      {recharging && (
        <RechargeForm
          member={recharging}
          onClose={() => setRecharging(null)}
          onSaved={() => {
            setRecharging(null);
            toast('充值成功');
            void load(search.trim());
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function MemberForm(props: {
  title: string;
  initial?: Member;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(props.initial?.name || '');
  const [phone, setPhone] = useState(props.initial?.phone || '');
  const [tier, setTier] = useState(props.initial?.tier || MEMBER_TIERS[0]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) {
      setError('请填写姓名和手机号');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (props.initial) await api.updateMember(props.initial.id, { name: name.trim(), phone: phone.trim(), tier });
      else await api.createMember({ name: name.trim(), phone: phone.trim(), tier });
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label htmlFor="mf-name">姓名 *</label>
          <input id="mf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="会员姓名" />
        </div>
        <div className="field">
          <label htmlFor="mf-phone">手机号 *</label>
          <input id="mf-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="手机号" inputMode="tel" />
        </div>
        <div className="field">
          <label htmlFor="mf-tier">等级</label>
          <select id="mf-tier" className="select" value={tier} onChange={(e) => setTier(e.target.value)}>
            {MEMBER_TIERS.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RechargeForm(props: { member: Member; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的充值金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.rechargeMember(props.member.id, n);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '充值失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`会员充值 — ${props.member.name}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>
          当前余额：{fmtMoney(props.member.balance)} · 积分：{fmtInt(props.member.points)}
        </p>
        <div className="field">
          <label htmlFor="rc-amount">充值金额（元）</label>
          <input
            id="rc-amount"
            className="input"
            type="number"
            min={0}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="如：100"
          />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>
            {busy ? '充值中…' : '确认充值'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
