import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { apiRaw, asArray, fmtInt, fmtMoney, MEMBER_TIERS, type Member } from '../api';
import { Empty, Modal, useToast } from '../components/ui';
import { dt, qs, str, SubTabs, Tag, Tbl, UploadPendingNote, type R } from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

export default function MembersPage() {
  const [tab, setTab] = useState('members');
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
        {tab === 'members' && (
          <>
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
          </>
        )}
      </div>
      <p className="page-sub">消费 1 元积 1 分 · 100 积分抵 1 元</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'members', label: '会员列表' },
          { key: 'certs', label: '认证申请' },
        ]}
      />
      {tab === 'certs' && <MemberCertsSection toast={toast} />}
      {tab === 'members' && (
        <>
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
        </>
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

/* ---------------- 会员认证申请 ---------------- */

function MemberCertsSection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [rejecting, setRejecting] = useState<R | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/members-ext/list-member-certs${qs({ kind: kind || undefined, status: status || undefined, limit: 500 })}`,
      );
      const rows: R[] = [];
      const raw = (res as R).certs ?? (res as R).list ?? (res as R).data;
      if (Array.isArray(raw)) rows.push(...(raw as R[]));
      setList(rows);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, status]);
  const review = async (c: R, approve: boolean, reason?: string) => {
    try {
      await apiRaw.post('/api/members-ext/review-member-cert', {
        certId: str(c, 'id'), approve, ...(reason ? { rejectReason: reason } : {}),
      });
      toast(approve ? '认证申请已通过' : '认证申请已驳回');
      setRejecting(null);
      setRejectReason('');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <UploadPendingNote where="会员认证照片暂不支持上传；" />
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 140 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">全部类型</option>
          <option value="student">学生认证</option>
          <option value="corporate">政企认证</option>
        </select>
        <select className="select" style={{ maxWidth: 140 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="pending">待审核</option>
          <option value="approved">已通过</option>
          <option value="rejected">已驳回</option>
        </select>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>提交认证申请</button>
      </div>
      <p className="muted small" style={{ lineHeight: 1.7 }}>
        通过后档案侧以有效期（expire_date）为准；审核留痕完整保留。认证照片本次不上传，照片字段留空。
      </p>
      <Tbl
        loading={loading}
        emptyText="暂无认证申请。"
        cols={[
          { label: '会员', render: (r) => <span className="bold">{str(r, 'member_name', 'memberName') || str(r, 'member_id', 'memberId') || '—'}</span> },
          { label: '类型', render: (r) => (str(r, 'kind') === 'student' ? '学生认证' : str(r, 'kind') === 'corporate' ? '政企认证' : str(r, 'kind') || '—') },
          { label: '学校 / 单位', render: (r) => str(r, 'school_name', 'schoolName') || str(r, 'company_name', 'companyName') || '—' },
          { label: '证件号', render: (r) => str(r, 'cert_no', 'certNo') || str(r, 'employee_no', 'employeeNo') || '—' },
          { label: '有效期至', render: (r) => str(r, 'expire_date', 'expireDate') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'approved' ? '已通过' : str(r, 'status') === 'rejected' ? '已驳回' : '待审核'} tone={str(r, 'status') === 'approved' ? 'green' : str(r, 'status') === 'rejected' ? 'red' : 'amber'} /> },
          { label: '驳回原因', render: (r) => str(r, 'reject_reason', 'rejectReason') || '—' },
          { label: '提交时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
          {
            label: '操作',
            render: (r) =>
              str(r, 'status') === 'pending' ? (
                <span className="inline-row">
                  <button className="btn btn-sm btn-red" type="button" onClick={() => void review(r, true)}>通过</button>
                  <button className="btn btn-sm" type="button" onClick={() => setRejecting(r)}>驳回</button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <CertForm
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('认证申请已提交，等待审核');
            await load();
          }}
        />
      )}
      {rejecting && (
        <Modal title="驳回认证申请" onClose={() => { setRejecting(null); setRejectReason(''); }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!rejectReason.trim()) {
                toast('驳回必须填写原因');
                return;
              }
              setRejectBusy(true);
              void review(rejecting, false, rejectReason.trim()).finally(() => setRejectBusy(false));
            }}
          >
            <div className="field">
              <label>驳回原因 *</label>
              <input className="input" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="如：证件不清" />
            </div>
            <div className="form-actions">
              <button className="btn" type="button" onClick={() => { setRejecting(null); setRejectReason(''); }}>取消</button>
              <button className="btn btn-red" type="submit" disabled={rejectBusy}>{rejectBusy ? '处理中…' : '确认驳回'}</button>
            </div>
          </form>
        </Modal>
      )}
      {toastNode}
    </div>
  );
}

function CertForm(props: { onClose: () => void; onSaved: () => void }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [memberId, setMemberId] = useState('');
  const [kind, setKind] = useState('student');
  const [schoolName, setSchoolName] = useState('');
  const [certNo, setCertNo] = useState('');
  const [enrollDate, setEnrollDate] = useState('');
  const [gradDate, setGradDate] = useState('');
  const [education, setEducation] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [employeeNo, setEmployeeNo] = useState('');
  const [certDate, setCertDate] = useState('');
  const [expireDate, setExpireDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.members('').then((m) => setMembers(asArray<Member>(m))).catch(() => setMembers([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!memberId) {
      setError('请选择会员');
      return;
    }
    if (kind === 'student' && !schoolName.trim()) {
      setError('学生认证请填写学校名称');
      return;
    }
    if (kind === 'corporate' && !companyName.trim()) {
      setError('政企认证请填写单位名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/members-ext/submit-member-cert', {
        memberId, kind,
        ...(kind === 'student'
          ? {
              schoolName: schoolName.trim(), certNo: certNo.trim() || undefined,
              enrollDate: enrollDate || undefined, gradDate: gradDate || undefined,
              education: education.trim() || undefined, expireDate: expireDate || undefined,
            }
          : {
              companyName: companyName.trim(), employeeNo: employeeNo.trim() || undefined,
              certNo: certNo.trim() || undefined, certDate: certDate || undefined,
              expireDate: expireDate || undefined,
            }),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="提交会员认证申请" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>附件上传暂未上线：认证照片本次不上传，照片字段留空。</p>
        <div className="field">
          <label>会员 *</label>
          <select className="select" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">请选择会员</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{m.name}（{m.phone}）</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>认证类型 *</label>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="student">学生认证</option>
            <option value="corporate">政企认证</option>
          </select>
        </div>
        {kind === 'student' ? (
          <>
            <div className="form-grid">
              <div className="field">
                <label>学校名称 *</label>
                <input className="input" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} />
              </div>
              <div className="field">
                <label>学号 / 证件号</label>
                <input className="input" value={certNo} onChange={(e) => setCertNo(e.target.value)} />
              </div>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>入学日期</label>
                <input className="input" type="date" value={enrollDate} onChange={(e) => setEnrollDate(e.target.value)} />
              </div>
              <div className="field">
                <label>毕业日期</label>
                <input className="input" type="date" value={gradDate} onChange={(e) => setGradDate(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label>学历</label>
              <input className="input" value={education} onChange={(e) => setEducation(e.target.value)} placeholder="如：本科" />
            </div>
          </>
        ) : (
          <>
            <div className="form-grid">
              <div className="field">
                <label>单位名称 *</label>
                <input className="input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
              </div>
              <div className="field">
                <label>工号</label>
                <input className="input" value={employeeNo} onChange={(e) => setEmployeeNo(e.target.value)} />
              </div>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>证件号</label>
                <input className="input" value={certNo} onChange={(e) => setCertNo(e.target.value)} />
              </div>
              <div className="field">
                <label>发证日期</label>
                <input className="input" type="date" value={certDate} onChange={(e) => setCertDate(e.target.value)} />
              </div>
            </div>
          </>
        )}
        <div className="field">
          <label>有效期至</label>
          <input className="input" type="date" value={expireDate} onChange={(e) => setExpireDate(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '提交中…' : '提交申请'}</button>
        </div>
      </form>
    </Modal>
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
