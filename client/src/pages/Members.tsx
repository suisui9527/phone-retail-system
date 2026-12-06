import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { apiRaw, asArray, fmtInt, fmtMoney, MEMBER_TIERS, type Member, type MemberRechargeRule, type MemberTier } from '../api';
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
  const [pointsRate, setPointsRate] = useState(100);
  const { toast, node: toastNode } = useToast();

  useEffect(() => {
    api.memberSettings().then((s) => setPointsRate(s.points_per_yuan_off || 100)).catch(() => undefined);
  }, []);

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
      <p className="page-sub">赚分按会员等级倍率 · {pointsRate} 积分抵 1 元 · 等级按累计消费自动升（只升不降）</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'members', label: '会员列表' },
          { key: 'certs', label: '认证申请' },
          { key: 'config', label: '等级与积分配置' },
        ]}
      />
      {tab === 'certs' && <MemberCertsSection toast={toast} />}
      {tab === 'config' && <MemberConfigSection toast={toast} />}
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
          onSaved={(gift) => {
            setRecharging(null);
            toast(gift > 0 ? `充值成功，赠送 ${fmtMoney(gift)} 已到账` : '充值成功');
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
      <UploadPendingNote where="会员认证凭申请信息审核，认证照片无需上传；" />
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
        <p className="muted small" style={{ marginTop: 0 }}>认证照片无需上传，填写申请信息后可直接提交。</p>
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
  const [tierNames, setTierNames] = useState<string[]>([...MEMBER_TIERS]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .memberTiers()
      .then((rows) => {
        const names = rows.filter((t) => t.active).map((t) => t.name);
        if (names.length) setTierNames(names);
      })
      .catch(() => undefined);
  }, []);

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
            {tierNames.map((t) => (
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

function RechargeForm(props: { member: Member; onClose: () => void; onSaved: (gift: number) => void }) {
  const [amount, setAmount] = useState('');
  const [rules, setRules] = useState<MemberRechargeRule[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.memberRechargeRules().then((rows) => setRules(rows.filter((r) => r.active))).catch(() => undefined);
  }, []);

  const amt = Number(amount) || 0;
  let giftPreview = 0;
  for (const r of rules) if (r.thresholdAmount <= amt && r.giftAmount > giftPreview) giftPreview = r.giftAmount;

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
      const r = await api.rechargeMember(props.member.id, n);
      props.onSaved(r.gift_amount || 0);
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
        {rules.length > 0 && (
          <p className="muted small" style={{ marginTop: 0 }}>
            充赠活动：{rules.map((r) => `充 ${fmtMoney(r.thresholdAmount)} 送 ${fmtMoney(r.giftAmount)}`).join(' · ')}
            {giftPreview > 0 && <span className="bold">　本次赠送 {fmtMoney(giftPreview)}</span>}
          </p>
        )}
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

/* ---------------- 等级与积分配置（第六批） ---------------- */

function MemberConfigSection(props: { toast: (m: string) => void }) {
  const [tiers, setTiers] = useState<MemberTier[]>([]);
  const [rules, setRules] = useState<MemberRechargeRule[]>([]);
  const [rate, setRate] = useState('100');
  const [maxPct, setMaxPct] = useState('');
  const [maxYuan, setMaxYuan] = useState('');
  const [minOrder, setMinOrder] = useState('');
  const [memberDay, setMemberDay] = useState('');
  const [memberDayMult, setMemberDayMult] = useState('');
  const [multEvents, setMultEvents] = useState<Record<string, unknown>[]>([]);
  const [newEvent, setNewEvent] = useState({ name: '', multiplier: '', startDate: '', endDate: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [newTier, setNewTier] = useState({ name: '', threshold: '', multiplier: '1' });
  const [newRule, setNewRule] = useState({ thresholdAmount: '', giftAmount: '' });
  const [edits, setEdits] = useState<Record<string, { threshold: string; multiplier: string }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [t, r, s] = await Promise.all([api.memberTiers(), api.memberRechargeRules(), api.memberSettings()]);
      setTiers(t);
      setRules(r);
      try {
        const ev = await api.multiplierEvents();
        setMultEvents(ev.events || []);
      } catch { /* 倍率活动读取失败不阻塞配置页 */ }
      setTiers(t);
      setRules(r);
      setRate(String(s.points_per_yuan_off || 100));
      setMaxPct(s.points_max_pct != null ? String(s.points_max_pct) : '');
      setMaxYuan(s.points_max_yuan != null ? String(s.points_max_yuan) : '');
      setMinOrder(s.points_min_order_yuan != null ? String(s.points_min_order_yuan) : '');
      setMemberDay(s.member_day != null ? String(s.member_day) : '');
      setMemberDayMult(s.member_day_multiplier != null ? String(s.member_day_multiplier) : '');
      const e: Record<string, { threshold: string; multiplier: string }> = {};
      for (const x of t) e[x.id] = { threshold: String(x.threshold), multiplier: String(x.pointsMultiplier) };
      setEdits(e);
    } catch (e2) {
      setError(errMsg(e2));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveTier = async (t: MemberTier) => {
    const ed = edits[t.id];
    if (!ed) return;
    try {
      await api.updateMemberTier(t.id, { threshold: Number(ed.threshold), pointsMultiplier: Number(ed.multiplier) });
      props.toast('等级已保存');
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  const addTier = async () => {
    if (!newTier.name.trim()) {
      props.toast('请填写等级名称');
      return;
    }
    try {
      await api.createMemberTier({
        name: newTier.name.trim(),
        threshold: Number(newTier.threshold) || 0,
        pointsMultiplier: Number(newTier.multiplier) || 1,
      });
      setNewTier({ name: '', threshold: '', multiplier: '1' });
      props.toast('等级已新增');
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  const saveRate = async () => {
    try {
      const r = await api.saveMemberSettings(Number(rate), {
        pointsMaxPct: maxPct.trim() === '' ? '' : Number(maxPct),
        pointsMaxYuan: maxYuan.trim() === '' ? '' : Number(maxYuan),
        pointsMinOrderYuan: minOrder.trim() === '' ? '' : Number(minOrder),
        memberDay: memberDay.trim() === '' ? '' : Number(memberDay),
        memberDayMultiplier: memberDayMult.trim() === '' ? '' : Number(memberDayMult),
      });
      setRate(String(r.points_per_yuan_off));
      setMaxPct(r.points_max_pct != null ? String(r.points_max_pct) : '');
      setMaxYuan(r.points_max_yuan != null ? String(r.points_max_yuan) : '');
      setMinOrder(r.points_min_order_yuan != null ? String(r.points_min_order_yuan) : '');
      setMemberDay(r.member_day != null ? String(r.member_day) : '');
      setMemberDayMult(r.member_day_multiplier != null ? String(r.member_day_multiplier) : '');
      props.toast('积分设置已保存');
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  const addRule = async () => {
    try {
      await api.createMemberRechargeRule({ thresholdAmount: Number(newRule.thresholdAmount), giftAmount: Number(newRule.giftAmount) });
      setNewRule({ thresholdAmount: '', giftAmount: '' });
      props.toast('充赠阶梯已新增');
      await load();
    } catch (e) {
      props.toast(errMsg(e));
    }
  };

  if (loading) return <div className="empty">正在加载配置…</div>;
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <h2 className="section-title">会员等级（成长值 = 累计消费，自动升、只升不降）</h2>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>等级名称</th>
              <th className="num">成长值门槛（累计消费 ¥）</th>
              <th className="num">积分倍率（消费 1 元得多少分）</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {tiers.map((t) => (
              <tr key={t.id}>
                <td className="bold">{t.name}</td>
                <td className="num">
                  <input
                    className="input"
                    style={{ width: 120, display: 'inline-block' }}
                    type="number"
                    min={0}
                    value={edits[t.id]?.threshold ?? ''}
                    onChange={(e) => setEdits({ ...edits, [t.id]: { ...(edits[t.id] || { multiplier: '1' }), threshold: e.target.value } })}
                  />
                </td>
                <td className="num">
                  <input
                    className="input"
                    style={{ width: 90, display: 'inline-block' }}
                    type="number"
                    min={0}
                    step="0.1"
                    value={edits[t.id]?.multiplier ?? ''}
                    onChange={(e) => setEdits({ ...edits, [t.id]: { ...(edits[t.id] || { threshold: '0' }), multiplier: e.target.value } })}
                  />
                </td>
                <td>{t.active ? <Tag text="启用" tone="green" /> : <Tag text="停用" />}</td>
                <td>
                  <button className="btn btn-sm" type="button" onClick={() => void saveTier(t)}>保存</button>{' '}
                  {t.active ? (
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => void api.deleteMemberTier(t.id).then(() => load()).catch((e) => props.toast(errMsg(e)))}
                    >
                      停用
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => void api.updateMemberTier(t.id, { active: true }).then(() => load()).catch((e) => props.toast(errMsg(e)))}
                    >
                      启用
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="inline-row" style={{ gap: 8, margin: '10px 0 20px' }}>
        <input className="input" style={{ maxWidth: 160 }} placeholder="新等级名称" value={newTier.name} onChange={(e) => setNewTier({ ...newTier, name: e.target.value })} />
        <input className="input" style={{ maxWidth: 150 }} type="number" min={0} placeholder="成长值门槛" value={newTier.threshold} onChange={(e) => setNewTier({ ...newTier, threshold: e.target.value })} />
        <input className="input" style={{ maxWidth: 110 }} type="number" min={0} step="0.1" placeholder="积分倍率" value={newTier.multiplier} onChange={(e) => setNewTier({ ...newTier, multiplier: e.target.value })} />
        <button className="btn btn-red btn-sm" type="button" onClick={() => void addTier()}>新增等级</button>
      </div>

      <h2 className="section-title">积分抵扣（先券后积分：抵扣基数 = 应付 − 券抵扣后金额）</h2>
      <div className="inline-row" style={{ gap: 8, marginBottom: 8 }}>
        <input className="input" style={{ maxWidth: 120 }} type="number" min={1} value={rate} onChange={(e) => setRate(e.target.value)} />
        <span>积分抵 1 元</span>
        <button className="btn btn-sm" type="button" onClick={() => void saveRate()}>保存</button>
        <span className="muted small">新比例只影响之后的订单，已结账订单按当时比例入账。</span>
      </div>
      <div className="inline-row" style={{ gap: 8, marginBottom: 8 }}>
        <span className="small">抵扣上限：最高占抵扣基数</span>
        <input className="input" style={{ maxWidth: 90 }} type="number" min={0} max={100} placeholder="不限" value={maxPct} onChange={(e) => setMaxPct(e.target.value)} />
        <span className="small">%</span>
        <span className="small">，单笔封顶</span>
        <input className="input" style={{ maxWidth: 110 }} type="number" min={0} placeholder="不限" value={maxYuan} onChange={(e) => setMaxYuan(e.target.value)} />
        <span className="small">元（留空 = 不启用上限，点上方「保存」一并生效）</span>
      </div>
      <div className="inline-row" style={{ gap: 8, marginBottom: 20 }}>
        <span className="small">使用门槛：订单满</span>
        <input className="input" style={{ maxWidth: 110 }} type="number" min={0} placeholder="不限" value={minOrder} onChange={(e) => setMinOrder(e.target.value)} />
        <span className="small">元（按抵扣基数，即先券后积分口径）才能使用积分抵扣（留空 = 不限制）</span>
      </div>

      <h2 className="section-title">赚分倍率（等级 / 会员日 / 活动 三者取最高，只乘积分不乘成长值）</h2>
      <div className="inline-row" style={{ gap: 8, marginBottom: 10 }}>
        <span className="small">会员日：每月</span>
        <input className="input" style={{ maxWidth: 80 }} type="number" min={1} max={31} placeholder="未设" value={memberDay} onChange={(e) => setMemberDay(e.target.value)} />
        <span className="small">号，当日倍率 ×</span>
        <input className="input" style={{ maxWidth: 90 }} type="number" min={0} step="0.1" placeholder="未设" value={memberDayMult} onChange={(e) => setMemberDayMult(e.target.value)} />
        <span className="muted small">（与抵扣设置共用上方「保存」按钮）</span>
      </div>
      <div className="table-wrap" style={{ marginBottom: 10 }}>
        <table className="tbl">
          <thead><tr><th>活动名称</th><th className="num">倍率</th><th>起止日期</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {multEvents.map((ev) => (
              <tr key={String(ev.id)}>
                <td className="bold">{String(ev.name || '')}</td>
                <td className="num">×{String(ev.multiplier ?? '')}</td>
                <td>{String(ev.start_date || '')} ~ {String(ev.end_date || '')}</td>
                <td>{ev.active ? '启用' : '停用'}</td>
                <td>
                  <button className="btn btn-sm" type="button" onClick={() => void api.updateMultiplierEvent(String(ev.id), { active: !ev.active }).then(() => load()).catch((e) => props.toast(errMsg(e)))}>
                    {ev.active ? '停用' : '启用'}
                  </button>
                </td>
              </tr>
            ))}
            {!multEvents.length && <tr><td colSpan={5}>暂无倍率活动</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="inline-row" style={{ gap: 8, marginBottom: 20 }}>
        <input className="input" style={{ maxWidth: 160 }} placeholder="活动名称（如 周年庆）" value={newEvent.name} onChange={(e) => setNewEvent({ ...newEvent, name: e.target.value })} />
        <input className="input" style={{ maxWidth: 90 }} type="number" min={0} step="0.1" placeholder="倍率" value={newEvent.multiplier} onChange={(e) => setNewEvent({ ...newEvent, multiplier: e.target.value })} />
        <input className="input" style={{ maxWidth: 150 }} type="date" value={newEvent.startDate} onChange={(e) => setNewEvent({ ...newEvent, startDate: e.target.value })} />
        <input className="input" style={{ maxWidth: 150 }} type="date" value={newEvent.endDate} onChange={(e) => setNewEvent({ ...newEvent, endDate: e.target.value })} />
        <button
          className="btn btn-red btn-sm"
          type="button"
          onClick={async () => {
            try {
              await api.createMultiplierEvent({ name: newEvent.name.trim(), multiplier: Number(newEvent.multiplier), startDate: newEvent.startDate, endDate: newEvent.endDate });
              setNewEvent({ name: '', multiplier: '', startDate: '', endDate: '' });
              props.toast('倍率活动已新增');
              await load();
            } catch (e) {
              props.toast(errMsg(e));
            }
          }}
        >
          新增活动
        </button>
      </div>

      <h2 className="section-title">储值充赠阶梯（命中多档取赠送最高一档）</h2>
      {rules.length === 0 ? (
        <Empty text="暂无充赠阶梯。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th className="num">充值满（¥）</th>
                <th className="num">赠送（¥）</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td className="num">{fmtMoney(r.thresholdAmount)}</td>
                  <td className="num">{fmtMoney(r.giftAmount)}</td>
                  <td>{r.active ? <Tag text="启用" tone="green" /> : <Tag text="停用" />}</td>
                  <td>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => void api.updateMemberRechargeRule(r.id, { active: !r.active }).then(() => load()).catch((e) => props.toast(errMsg(e)))}
                    >
                      {r.active ? '停用' : '启用'}
                    </button>{' '}
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => void api.deleteMemberRechargeRule(r.id).then(() => load()).catch((e) => props.toast(errMsg(e)))}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="inline-row" style={{ gap: 8, marginTop: 10 }}>
        <input className="input" style={{ maxWidth: 150 }} type="number" min={0} placeholder="充值满（元）" value={newRule.thresholdAmount} onChange={(e) => setNewRule({ ...newRule, thresholdAmount: e.target.value })} />
        <input className="input" style={{ maxWidth: 150 }} type="number" min={0} placeholder="赠送（元）" value={newRule.giftAmount} onChange={(e) => setNewRule({ ...newRule, giftAmount: e.target.value })} />
        <button className="btn btn-red btn-sm" type="button" onClick={() => void addRule()}>新增阶梯</button>
      </div>
    </div>
  );
}
