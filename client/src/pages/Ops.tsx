import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

export default function OpsPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('service');
  return (
    <div>
      <h1 className="page-title">运营</h1>
      <p className="page-sub">投诉评价、巡店整改、激励排行、考勤陈列、任务兼职与三方订单。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'service', label: '投诉 / 评价' },
          { key: 'inspect', label: '巡店 / 整改' },
          { key: 'rank', label: '排行 / 激励' },
          { key: 'daily', label: '考勤 / 陈列 / 乐捐' },
          { key: 'tasks', label: '任务 / 兼职 / 三方' },
          { key: 'stats', label: '运营概览' },
        ]}
      />
      {tab === 'service' && <ServiceSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'inspect' && <InspectSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'rank' && <RankSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'daily' && <DailySection storeId={props.storeId} toast={props.toast} />}
      {tab === 'tasks' && <TasksSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'stats' && <StatsSection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 投诉 / 评价 ---------------- */

function ServiceSection(props: { storeId: string; toast: (m: string) => void }) {
  const [complaints, setComplaints] = useState<R[]>([]);
  const [counts, setCounts] = useState<R | null>(null);
  const [reviews, setReviews] = useState<R[]>([]);
  const [reviewStats, setReviewStats] = useState<R | null>(null);
  const [tags, setTags] = useState<R[]>([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showComplaint, setShowComplaint] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [showTag, setShowTag] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [c, r, t] = await Promise.all([
        apiRaw.get<R>(`/api/ops/list-complaints${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, status, limit: 200 })}`),
        apiRaw.get<R>(`/api/ops/list-reviews${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>('/api/ops/list-review-tags'),
      ]);
      setComplaints(arrOf(c, 'complaints'));
      setCounts(c);
      setReviews(arrOf(r, 'reviews'));
      setReviewStats(r);
      setTags(arrOf(t, 'tags'));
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
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats
        items={[
          { label: '待处理投诉', value: String(num(counts, 'pending_count', 'pendingCount')) },
          { label: '处理中投诉', value: String(num(counts, 'processing_count', 'processingCount')) },
          { label: '已解决投诉', value: String(num(counts, 'resolved_count', 'resolvedCount')) },
          { label: '评价数', value: String(num(reviewStats, 'review_count', 'reviewCount')) },
          { label: '平均分', value: String(num(reviewStats, 'avg_rating', 'avgRating')) },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>投诉</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 150 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">全部状态</option>
          <option value="pending">待处理</option>
          <option value="processing">处理中</option>
          <option value="resolved">已解决</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowComplaint(true)}>登记投诉</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无投诉。"
        cols={[
          { label: '类型', render: (r) => <span className="bold">{str(r, 'type')}</span> },
          { label: '内容', render: (r) => str(r, 'content') || '—' },
          { label: '定性', render: (r) => (str(r, 'classification') === 'valid' ? '有效投诉' : str(r, 'classification') === 'invalid' ? '无效投诉' : '未定性') },
          { label: '扣分', render: (r) => String(num(r, 'deduction_points', 'deductionPoints')) },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'resolved' ? '已解决' : str(r, 'status') === 'processing' ? '处理中' : '待处理'} tone={str(r, 'status') === 'resolved' ? 'green' : 'amber'} /> },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={complaints}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>评价</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowTag(true)}>新增评价标签</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowReview(true)}>登记评价</button>
      </div>
      <p className="muted small">评价标签：{tags.filter((t) => t.active !== false).map((t) => `${str(t, 'name')}（${str(t, 'sentiment') === 'positive' ? '正面' : '负面'}）`).join('、') || '暂无'}</p>
      <Tbl
        loading={loading}
        emptyText="暂无评价。"
        cols={[
          { label: '评分', render: (r) => `${num(r, 'rating')} 星` },
          { label: '内容', render: (r) => str(r, 'content') || '—' },
          { label: '标签', render: (r) => (arrOf(r, 'tags') as unknown[]).join('、') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={reviews}
      />
      {showComplaint && (
        <ComplaintForm
          storeId={props.storeId}
          onClose={() => setShowComplaint(false)}
          onSaved={async () => {
            setShowComplaint(false);
            toast('投诉已登记');
            await load();
          }}
        />
      )}
      {showReview && (
        <ReviewForm
          storeId={props.storeId}
          tags={tags}
          onClose={() => setShowReview(false)}
          onSaved={async () => {
            setShowReview(false);
            toast('评价已登记');
            await load();
          }}
        />
      )}
      {showTag && (
        <TagForm
          onClose={() => setShowTag(false)}
          onSaved={async () => {
            setShowTag(false);
            toast('评价标签已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ComplaintForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [type, setType] = useState('');
  const [content, setContent] = useState('');
  const [status, setStatus] = useState('pending');
  const [classification, setClassification] = useState('');
  const [respArea, setRespArea] = useState('store');
  const [deduction, setDeduction] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!type.trim() || !content.trim()) {
      setError('请填写投诉类型与内容');
      return;
    }
    // 后端：状态为 resolved 时处理结果必填
    if (status === 'resolved' && !result.trim()) {
      setError('标记已解决时请填写处理结果');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-complaint', {
        storeId, type: type.trim(), content: content.trim(), status,
        ...(classification ? { classification } : {}),
        ...(result.trim() ? { result: result.trim() } : {}),
        respArea, ...(deduction ? { deductionPoints: Number(deduction) } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记投诉" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>投诉类型 *</label>
            <input className="input" value={type} onChange={(e) => setType(e.target.value)} placeholder="如：服务态度" />
          </div>
          <div className="field">
            <label>状态</label>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">待处理</option>
              <option value="processing">处理中</option>
              <option value="resolved">已解决</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label>内容 *</label>
          <textarea className="textarea" value={content} onChange={(e) => setContent(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>定性</label>
            <select className="select" value={classification} onChange={(e) => setClassification(e.target.value)}>
              <option value="">未定性</option>
              <option value="valid">有效投诉</option>
              <option value="invalid">无效投诉</option>
            </select>
          </div>
          <div className="field">
            <label>责任归属</label>
            <select className="select" value={respArea} onChange={(e) => setRespArea(e.target.value)}>
              <option value="store">门店</option>
              <option value="region">大区</option>
            </select>
          </div>
        </div>
        {status === 'resolved' && (
          <div className="field">
            <label>处理结果 *</label>
            <input className="input" value={result} onChange={(e) => setResult(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label>扣分（有效投诉未填时取排行配置默认值）</label>
          <input className="input" type="number" min={0} value={deduction} onChange={(e) => setDeduction(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ReviewForm(props: { storeId: string; tags: R[]; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [rating, setRating] = useState('5');
  const [content, setContent] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toggleTag = (name: string) => {
    setSelectedTags((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-review', { storeId, rating: Number(rating), content: content.trim() || undefined, tags: selectedTags });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记评价" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>评分（1–5 星）</label>
          <select className="select" value={rating} onChange={(e) => setRating(e.target.value)}>
            {['5', '4', '3', '2', '1'].map((r) => (
              <option key={r} value={r}>{r} 星</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>评价内容</label>
          <textarea className="textarea" value={content} onChange={(e) => setContent(e.target.value)} />
        </div>
        <div className="field">
          <label>标签</label>
          <div className="inline-row">
            {props.tags.filter((t) => t.active !== false).map((t) => (
              <label key={str(t, 'id')} className="small">
                <input type="checkbox" checked={selectedTags.includes(str(t, 'name'))} onChange={() => toggleTag(str(t, 'name'))} /> {str(t, 'name')}
              </label>
            ))}
            {props.tags.length === 0 && <span className="muted small">暂无标签，可先新增评价标签。</span>}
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

function TagForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [sentiment, setSentiment] = useState('positive');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写标签名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-review-tag', { name: name.trim(), sentiment, active: true });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增评价标签" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>标签名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>情感</label>
            <select className="select" value={sentiment} onChange={(e) => setSentiment(e.target.value)}>
              <option value="positive">正面</option>
              <option value="negative">负面</option>
            </select>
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

/* ---------------- 巡店 / 整改 ---------------- */

function InspectSection(props: { storeId: string; toast: (m: string) => void }) {
  const [items, setItems] = useState<R[]>([]);
  const [inspections, setInspections] = useState<R[]>([]);
  const [rects, setRects] = useState<R[]>([]);
  const [kind, setKind] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showItem, setShowItem] = useState(false);
  const [showInspection, setShowInspection] = useState(false);
  const [rectInsp, setRectInsp] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [i, s, r] = await Promise.all([
        apiRaw.get<R>('/api/ops/list-check-items'),
        apiRaw.get<R>(`/api/ops/list-inspections${qs({ kind, storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/ops/list-rectifications${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
      ]);
      setItems(arrOf(i, 'items'));
      setInspections(arrOf(s, 'inspections'));
      setRects(arrOf(r, 'rectifications'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, props.storeId]);
  const review = async (insp: R, result: 'pass' | 'fail') => {
    const reviewer = window.prompt('复核人姓名：') || '';
    if (!reviewer.trim()) return;
    try {
      await apiRaw.post('/api/ops/review-inspection', { inspectionId: str(insp, 'id'), reviewerName: reviewer.trim(), result });
      toast(result === 'pass' ? '复核通过' : '复核不通过');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const updateRect = async (r: R, op: 'assign' | 'submit' | 'accept') => {
    try {
      const body: Record<string, unknown> = { id: str(r, 'id'), op };
      if (op === 'accept') {
        const ok = window.confirm('验收通过吗？点“确定”通过，点“取消”则退回整改中。');
        body.acceptResult = ok ? 'pass' : 'fail';
      }
      if (op === 'submit') body.acceptorName = '';
      await apiRaw.post('/api/ops/update-rectification', body);
      toast('整改已推进');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>检查项目配置</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowItem(true)}>新增检查项目</button>
      </div>
      <p className="muted small">
        {items.filter((i) => i.active !== false).map((i) => `${str(i, 'name')}（满分 ${num(i, 'max_score', 'maxScore')}）`).join('、') || '暂无检查项目。'}
      </p>
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>巡店 / 自检记录</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 150 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="all">全部</option>
          <option value="inspect">巡店</option>
          <option value="self">自检</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowInspection(true)}>登记巡店 / 自检</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无巡店 / 自检记录。"
        cols={[
          { label: '类型', render: (r) => (str(r, 'kind') === 'self' ? '自检' : '巡店') },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '检查人', render: (r) => str(r, 'inspector_name', 'inspectorName') || '—' },
          { label: '总分', render: (r) => String(num(r, 'total_score', 'totalScore')) },
          { label: '问题', render: (r) => str(r, 'issues') || '—' },
          { label: '复核', render: (r) => (str(r, 'review_result', 'reviewResult') ? str(r, 'review_result', 'reviewResult') : '未复核') },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'kind') === 'self' && !str(r, 'review_result', 'reviewResult') && (
                  <>
                    <button className="btn btn-sm" type="button" onClick={() => void review(r, 'pass')}>复核通过</button>
                    <button className="btn btn-sm" type="button" onClick={() => void review(r, 'fail')}>复核不通过</button>
                  </>
                )}
                <button className="btn btn-sm" type="button" onClick={() => setRectInsp(r)}>新建整改</button>
              </span>
            ),
          },
        ]}
        rows={inspections}
      />
      <h2 className="section-title">整改项（超时未完成排最前）</h2>
      <Tbl
        loading={loading}
        emptyText="暂无整改项。"
        cols={[
          { label: '问题', render: (r) => <span className="bold">{str(r, 'problem') || '—'}</span> },
          { label: '负责人', render: (r) => str(r, 'assignee_name', 'assigneeName') || '—' },
          { label: '截止', render: (r) => (num(r, 'due_at', 'dueAt') ? dt(num(r, 'due_at', 'dueAt')) : '—') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'done' ? '已完成' : str(r, 'status') === 'review' ? '待验收' : str(r, 'status') === 'doing' ? '整改中' : '待分配'} tone={str(r, 'status') === 'done' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'pending' && (
                  <button className="btn btn-sm" type="button" onClick={() => void updateRect(r, 'assign')}>派发</button>
                )}
                {str(r, 'status') === 'doing' && (
                  <button className="btn btn-sm" type="button" onClick={() => void updateRect(r, 'submit')}>提交验收</button>
                )}
                {str(r, 'status') === 'review' && (
                  <button className="btn btn-sm" type="button" onClick={() => void updateRect(r, 'accept')}>验收</button>
                )}
              </span>
            ),
          },
        ]}
        rows={rects}
      />
      {showItem && (
        <CheckItemForm
          onClose={() => setShowItem(false)}
          onSaved={async () => {
            setShowItem(false);
            toast('检查项目已保存');
            await load();
          }}
        />
      )}
      {showInspection && (
        <InspectionForm
          storeId={props.storeId}
          items={items}
          onClose={() => setShowInspection(false)}
          onSaved={async () => {
            setShowInspection(false);
            toast('巡店 / 自检已登记');
            await load();
          }}
        />
      )}
      {rectInsp && (
        <RectForm
          insp={rectInsp}
          onClose={() => setRectInsp(null)}
          onSaved={async () => {
            setRectInsp(null);
            toast('整改项已新建');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function CheckItemForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [maxScore, setMaxScore] = useState('10');
  const [kind, setKind] = useState('both');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写项目名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-check-item', { name: name.trim(), maxScore: Number(maxScore) || 10, kind, active: true });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增检查项目" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>项目名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>满分（1–100）</label>
            <input className="input" type="number" min={1} max={100} value={maxScore} onChange={(e) => setMaxScore(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>适用</label>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="both">巡店与自检</option>
            <option value="inspect">仅巡店</option>
            <option value="self">仅自检</option>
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

function InspectionForm(props: { storeId: string; items: R[]; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [kind, setKind] = useState('inspect');
  const [inspectorName, setInspectorName] = useState('');
  const [issues, setIssues] = useState('');
  const [scores, setScores] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!inspectorName.trim()) {
      setError('请填写检查人姓名');
      return;
    }
    const activeItems = props.items.filter((i) => i.active !== false);
    const items = activeItems.map((i) => ({
      item: str(i, 'name'),
      score: Number(scores[str(i, 'id')] ?? num(i, 'max_score', 'maxScore')),
      max: num(i, 'max_score', 'maxScore'),
    }));
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-inspection', { storeId, kind, inspectorName: inspectorName.trim(), items, issues: issues.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记巡店 / 自检" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>类型</label>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="inspect">巡店</option>
              <option value="self">自检</option>
            </select>
          </div>
          <div className="field">
            <label>检查人 *</label>
            <input className="input" value={inspectorName} onChange={(e) => setInspectorName(e.target.value)} />
          </div>
        </div>
        {props.items.filter((i) => i.active !== false).length === 0 ? (
          <p className="muted small">暂无检查项目，请先新增检查项目。</p>
        ) : (
          props.items.filter((i) => i.active !== false).map((i) => (
            <div className="field" key={str(i, 'id')}>
              <label>{str(i, 'name')}（满分 {num(i, 'max_score', 'maxScore')}）</label>
              <input
                className="input"
                type="number"
                min={0}
                max={num(i, 'max_score', 'maxScore')}
                value={scores[str(i, 'id')] ?? String(num(i, 'max_score', 'maxScore'))}
                onChange={(e) => setScores((prev) => ({ ...prev, [str(i, 'id')]: e.target.value }))}
              />
            </div>
          ))
        )}
        <div className="field">
          <label>发现的问题</label>
          <textarea className="textarea" value={issues} onChange={(e) => setIssues(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function RectForm(props: { insp: R; onClose: () => void; onSaved: () => void }) {
  const [problem, setProblem] = useState(str(props.insp, 'issues') || '');
  const [assigneeName, setAssigneeName] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!assigneeName.trim()) {
      setError('请填写整改负责人');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/create-rectification', {
        inspectionId: str(props.insp, 'id'),
        ...(problem.trim() ? { problem: problem.trim() } : {}),
        assigneeName: assigneeName.trim(),
        ...(dueAt ? { dueAt: new Date(dueAt).getTime() } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新建整改项" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>问题描述</label>
          <textarea className="textarea" value={problem} onChange={(e) => setProblem(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>负责人 *</label>
            <input className="input" value={assigneeName} onChange={(e) => setAssigneeName(e.target.value)} />
          </div>
          <div className="field">
            <label>截止时间</label>
            <input className="input" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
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

/* ---------------- 排行 / 激励 ---------------- */

function RankSection(props: { storeId: string; toast: (m: string) => void }) {
  const [ranking, setRanking] = useState<R[]>([]);
  const [plans, setPlans] = useState<R[]>([]);
  const [payouts, setPayouts] = useState<R[]>([]);
  const [totalPayout, setTotalPayout] = useState(0);
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showPlan, setShowPlan] = useState(false);
  const [showGenerate, setShowGenerate] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [r, p, o] = await Promise.all([
        apiRaw.get<R>(`/api/ops/get-ranking${qs({ from, to })}`),
        apiRaw.get<R>('/api/ops/list-incentive-plans'),
        apiRaw.get<R>(`/api/ops/list-incentive-payouts${qs({ limit: 200 })}`),
      ]);
      setRanking(arrOf(r, 'rows', 'ranking'));
      setPlans(arrOf(p, 'plans'));
      setPayouts(arrOf(o, 'payouts'));
      setTotalPayout(num(o, 'total_cents', 'totalYuan'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to]);
  const togglePlan = async (p: R) => {
    try {
      await apiRaw.post('/api/ops/save-incentive-plan', {
        id: str(p, 'id'), name: str(p, 'name'),
        basis: str(p, 'basis') || 'sales', mode: str(p, 'mode') || 'flat',
        thresholdYuan: num(p, 'threshold_cents', 'thresholdYuan'),
        thresholdQty: num(p, 'threshold_qty', 'thresholdQty'),
        rewardYuan: num(p, 'reward_cents', 'rewardYuan'),
        rateBp: num(p, 'rate_bp', 'rateBp'),
        active: p.active === false,
      });
      toast(p.active === false ? '激励方案已启用' : '激励方案已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <h2 className="section-title">服务运营排行</h2>
      <Tbl
        loading={loading}
        emptyText="所选时间段暂无排行数据。"
        cols={[
          { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName', 'label')}</span> },
          { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
          { label: '有效投诉', render: (r) => String(num(r, 'valid_complaints', 'validComplaints')) },
          { label: '扣分', render: (r) => String(num(r, 'complaint_deduction') + num(r, 'review_deduction')) },
          { label: '平均分', render: (r) => String(num(r, 'review_avg', 'avgRating')) },
          { label: '巡店分', render: (r) => String(num(r, 'inspection_score', 'inspectScore')) },
        ]}
        rows={ranking}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>激励方案</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowGenerate(true)}>生成激励发放</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowPlan(true)}>新增激励方案</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无激励方案。"
        cols={[
          { label: '方案', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '口径', render: (r) => (str(r, 'basis') === 'qty' ? '按销量' : '按销售额') },
          { label: '方式', render: (r) => (str(r, 'mode') === 'percent' ? `比例 ${num(r, 'rate_bp', 'rateBp') / 100}%` : str(r, 'mode') === 'perunit' ? '按台' : '固定') },
          { label: '门槛', render: (r) => (str(r, 'basis') === 'qty' ? `${num(r, 'threshold_qty', 'thresholdQty')} 台` : fmtMoney(num(r, 'threshold_cents', 'thresholdYuan'))) },
          { label: '奖励', num: true, render: (r) => yuanOf(r, 'reward_cents', 'rewardYuan') },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void togglePlan(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={plans}
      />
      <h2 className="section-title">激励发放记录（发放总额 {fmtMoney(totalPayout)}）</h2>
      <Tbl
        loading={loading}
        emptyText="暂无激励发放记录。"
        cols={[
          { label: '方案', render: (r) => str(r, 'plan_name', 'planName') || '—' },
          { label: '员工', render: (r) => str(r, 'staff_name', 'staffName') || '—' },
          { label: '周期', render: (r) => str(r, 'period') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={payouts}
      />
      {showPlan && (
        <IncentivePlanForm
          onClose={() => setShowPlan(false)}
          onSaved={async () => {
            setShowPlan(false);
            toast('激励方案已保存');
            await load();
          }}
        />
      )}
      {showGenerate && (
        <GeneratePayoutForm
          plans={plans}
          storeId={props.storeId}
          onClose={() => setShowGenerate(false)}
          onSaved={async () => {
            setShowGenerate(false);
            toast('激励发放已生成');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function IncentivePlanForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [basis, setBasis] = useState('sales');
  const [mode, setMode] = useState('flat');
  const [thresholdYuan, setThresholdYuan] = useState('');
  const [thresholdQty, setThresholdQty] = useState('');
  const [rewardYuan, setRewardYuan] = useState('');
  const [rate, setRate] = useState('');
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
      await apiRaw.post('/api/ops/save-incentive-plan', {
        name: name.trim(), basis, mode,
        thresholdYuan: basis === 'sales' ? Number(thresholdYuan) || 0 : 0,
        thresholdQty: basis === 'qty' ? Number(thresholdQty) || 0 : 0,
        rewardYuan: Number(rewardYuan) || 0,
        rateBp: mode === 'percent' ? Math.round(Number(rate) * 100) : 0,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增激励方案" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>方案名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>考核口径</label>
            <select className="select" value={basis} onChange={(e) => setBasis(e.target.value)}>
              <option value="sales">按销售额</option>
              <option value="qty">按销量</option>
            </select>
          </div>
          <div className="field">
            <label>奖励方式</label>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="flat">固定金额</option>
              <option value="percent">按比例</option>
              <option value="perunit">按台</option>
            </select>
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>{basis === 'qty' ? '销量门槛（台）' : '销售额门槛（元）'}</label>
            <input
              className="input"
              type="number"
              min={0}
              step="0.01"
              value={basis === 'qty' ? thresholdQty : thresholdYuan}
              onChange={(e) => (basis === 'qty' ? setThresholdQty(e.target.value) : setThresholdYuan(e.target.value))}
            />
          </div>
          <div className="field">
            <label>奖励金额（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={rewardYuan} onChange={(e) => setRewardYuan(e.target.value)} />
          </div>
        </div>
        {mode === 'percent' && (
          <div className="field">
            <label>比例（%）</label>
            <input className="input" type="number" min={0} max={100} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
          </div>
        )}
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

function GeneratePayoutForm(props: { plans: R[]; storeId: string; onClose: () => void; onSaved: () => void }) {
  const [planId, setPlanId] = useState('');
  const [storeId, setStoreId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [period, setPeriod] = useState(todayStr().slice(0, 7));
  const [staffNames, setStaffNames] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const names = staffNames.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
    if (!planId || !storeId || names.length === 0) {
      setError('请选择方案、门店并填写至少一名员工姓名（逗号分隔）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/generate-incentive-payouts', {
        planId, storeId, period, staffNames: names, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="生成激励发放" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>未达门槛的员工会被服务端拦截；每人一份。</p>
        <div className="field">
          <label>激励方案 *</label>
          <select className="select" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            <option value="">请选择</option>
            {props.plans.filter((p) => p.active !== false).map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>周期（YYYY-MM）*</label>
            <input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </div>
          <div className="field">
            <label>门店 *</label>
            <input className="input" value={storeId} onChange={(e) => setStoreId(e.target.value)} placeholder="门店 id" />
          </div>
        </div>
        <div className="field">
          <label>员工姓名（逗号分隔）*</label>
          <textarea className="textarea" value={staffNames} onChange={(e) => setStaffNames(e.target.value)} placeholder="张三,李四" />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '生成中…' : '生成发放'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 考勤 / 陈列 / 乐捐 ---------------- */

function DailySection(props: { storeId: string; toast: (m: string) => void }) {
  const [leaves, setLeaves] = useState<R[]>([]);
  const [checkins, setCheckins] = useState<R[]>([]);
  const [displayItems, setDisplayItems] = useState<R[]>([]);
  const [displayChecks, setDisplayChecks] = useState<R[]>([]);
  const [donations, setDonations] = useState<R[]>([]);
  const [donStats, setDonStats] = useState<R | null>(null);
  const [peakConfigs, setPeakConfigs] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showLeave, setShowLeave] = useState(false);
  const [showCheckin, setShowCheckin] = useState(false);
  const [showDisplay, setShowDisplay] = useState(false);
  const [showDisplayCheck, setShowDisplayCheck] = useState(false);
  const [showDonation, setShowDonation] = useState(false);
  const [showPeak, setShowPeak] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [l, c, di, dc, d, p] = await Promise.all([
        apiRaw.get<R>(`/api/ops/list-leaves${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/ops/list-checkins${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>('/api/ops/list-display-items'),
        apiRaw.get<R>(`/api/ops/list-display-checks${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/ops/list-donations${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>(`/api/ops/list-peak-configs${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`),
      ]);
      setLeaves(arrOf(l, 'leaves'));
      setCheckins(arrOf(c, 'checkins'));
      setDisplayItems(arrOf(di, 'items'));
      setDisplayChecks(arrOf(dc, 'checks'));
      setDonations(arrOf(d, 'donations'));
      setDonStats(d);
      setPeakConfigs(arrOf(p, 'configs'));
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
  const endLeave = async (l: R) => {
    try {
      await apiRaw.post('/api/ops/end-leave', { id: str(l, 'id') });
      toast('已回岗');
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
          { label: '暂离中人数', value: String(num(donStats, 'leaving_count', 'leavingCount') || leaves.filter((l) => !l.end_at && !l.endAt).length) },
          { label: '乐捐结余', value: fmtMoney(num(donStats, 'don_balance_cents', 'donBalanceYuan', 'balance_cents')) },
          { label: '乐捐收入', value: fmtMoney(num(donStats, 'in_cents', 'donInYuan')) },
          { label: '乐捐支出', value: fmtMoney(num(donStats, 'out_cents', 'donOutYuan')) },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>暂离登记</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowLeave(true)}>登记暂离</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无暂离记录。"
        cols={[
          { label: '员工', render: (r) => <span className="bold">{str(r, 'staff_name', 'staffName')}</span> },
          { label: '原因', render: (r) => str(r, 'reason') || '—' },
          { label: '开始', render: (r) => dt(str(r, 'start_at', 'startAt')) },
          { label: '结束', render: (r) => (str(r, 'end_at', 'endAt') ? dt(str(r, 'end_at', 'endAt')) : '暂离中') },
          {
            label: '操作',
            render: (r) =>
              !str(r, 'end_at', 'endAt') ? (
                <button className="btn btn-sm" type="button" onClick={() => void endLeave(r)}>回岗</button>
              ) : (
                '—'
              ),
          },
        ]}
        rows={leaves}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>外出签到</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowCheckin(true)}>登记外出签到</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无外出签到。"
        cols={[
          { label: '员工', render: (r) => <span className="bold">{str(r, 'staff_name', 'staffName')}</span> },
          { label: '地点', render: (r) => str(r, 'place') || '—' },
          { label: '事由', render: (r) => str(r, 'purpose') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={checkins}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>陈列检查</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowDisplay(true)}>新增陈列物料</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowDisplayCheck(true)}>登记陈列检查</button>
      </div>
      <p className="muted small">陈列物料：{displayItems.filter((i) => i.active !== false).map((i) => str(i, 'name')).join('、') || '暂无'}</p>
      <Tbl
        loading={loading}
        emptyText="暂无陈列检查记录。"
        cols={[
          { label: '检查人', render: (r) => <span className="bold">{str(r, 'checker_name', 'checkerName')}</span> },
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '合格项', render: (r) => String((arrOf(r, 'results') as R[]).filter((x) => x.ok).length) },
          { label: '不合格项', render: (r) => String((arrOf(r, 'results') as R[]).filter((x) => !x.ok).length) },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={displayChecks}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>乐捐</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowDonation(true)}>登记乐捐</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无乐捐记录。"
        cols={[
          { label: '方向', render: (r) => (str(r, 'direction') === 'in' ? '捐入' : '支出') },
          { label: '人员', render: (r) => str(r, 'person_name', 'personName') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '原因', render: (r) => str(r, 'reason') || '—' },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={donations}
      />
      <h2 className="section-title">高峰预警配置</h2>
      <Tbl
        loading={loading}
        emptyText="暂无高峰预警配置。"
        cols={[
          { label: '门店', render: (r) => str(r, 'store_name', 'storeName') || '—' },
          { label: '时段', render: (r) => `${str(r, 'start_time', 'startTime') || ''} ~ ${str(r, 'end_time', 'endTime') || ''}` },
          { label: '阈值（人次）', render: (r) => String(num(r, 'threshold_count', 'thresholdCount')) },
          { label: '备注', render: (r) => str(r, 'note') || '—' },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
        ]}
        rows={peakConfigs}
      />
      <div className="toolbar">
        <button className="btn btn-sm" type="button" onClick={() => setShowPeak(true)}>新增高峰预警配置</button>
      </div>
      {showLeave && (
        <LeaveForm
          storeId={props.storeId}
          onClose={() => setShowLeave(false)}
          onSaved={async () => {
            setShowLeave(false);
            toast('暂离已登记');
            await load();
          }}
        />
      )}
      {showCheckin && (
        <CheckinForm
          storeId={props.storeId}
          onClose={() => setShowCheckin(false)}
          onSaved={async () => {
            setShowCheckin(false);
            toast('外出签到已登记');
            await load();
          }}
        />
      )}
      {showDisplay && (
        <DisplayItemForm
          onClose={() => setShowDisplay(false)}
          onSaved={async () => {
            setShowDisplay(false);
            toast('陈列物料已保存');
            await load();
          }}
        />
      )}
      {showDisplayCheck && (
        <DisplayCheckForm
          storeId={props.storeId}
          items={displayItems}
          onClose={() => setShowDisplayCheck(false)}
          onSaved={async () => {
            setShowDisplayCheck(false);
            toast('陈列检查已登记');
            await load();
          }}
        />
      )}
      {showDonation && (
        <DonationForm
          storeId={props.storeId}
          onClose={() => setShowDonation(false)}
          onSaved={async () => {
            setShowDonation(false);
            toast('乐捐已登记');
            await load();
          }}
        />
      )}
      {showPeak && (
        <PeakForm
          storeId={props.storeId}
          onClose={() => setShowPeak(false)}
          onSaved={async () => {
            setShowPeak(false);
            toast('高峰预警配置已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function LeaveForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [staffName, setStaffName] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId || !staffName.trim()) {
      setError('请填写门店与员工姓名');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/start-leave', { storeId, staffName: staffName.trim(), reason: reason.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记暂离" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>员工姓名 *</label>
            <input className="input" value={staffName} onChange={(e) => setStaffName(e.target.value)} />
          </div>
          <div className="field">
            <label>暂离原因</label>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="如：外出送货" />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

function CheckinForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [staffName, setStaffName] = useState('');
  const [place, setPlace] = useState('');
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId || !staffName.trim() || !place.trim()) {
      setError('请填写门店、员工姓名与外出地点');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-checkin', { storeId, staffName: staffName.trim(), place: place.trim(), purpose: purpose.trim() || undefined, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记外出签到" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>员工姓名 *</label>
            <input className="input" value={staffName} onChange={(e) => setStaffName(e.target.value)} />
          </div>
          <div className="field">
            <label>外出地点 *</label>
            <input className="input" value={place} onChange={(e) => setPlace(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>事由</label>
            <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </div>
          <div className="field">
            <label>备注</label>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DisplayItemForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [spec, setSpec] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写物料名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-display-item', { name: name.trim(), spec: spec.trim() || undefined, note: note.trim() || undefined, active: true });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增陈列物料" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>物料名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>规格</label>
            <input className="input" value={spec} onChange={(e) => setSpec(e.target.value)} />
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

function DisplayCheckForm(props: { storeId: string; items: R[]; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [checkerName, setCheckerName] = useState('');
  const [results, setResults] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId || !checkerName.trim()) {
      setError('请填写门店与检查人');
      return;
    }
    const active = props.items.filter((i) => i.active !== false);
    if (active.length === 0) {
      setError('暂无陈列物料，请先新增');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-display-check', {
        storeId, checkerName: checkerName.trim(),
        results: active.map((i) => ({ itemId: str(i, 'id'), ok: results[str(i, 'id')] !== false })),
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
    <Modal title="登记陈列检查" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>检查人 *</label>
          <input className="input" value={checkerName} onChange={(e) => setCheckerName(e.target.value)} />
        </div>
        <div className="field">
          <label>逐项检查（默认合格，取消勾选为不合格）</label>
          {props.items.filter((i) => i.active !== false).map((i) => (
            <label key={str(i, 'id')} className="small" style={{ display: 'block', marginBottom: 6 }}>
              <input
                type="checkbox"
                checked={results[str(i, 'id')] !== false}
                onChange={(e) => setResults((prev) => ({ ...prev, [str(i, 'id')]: e.target.checked }))}
              />{' '}
              {str(i, 'name')} {str(i, 'spec') ? `· ${str(i, 'spec')}` : ''}
            </label>
          ))}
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

function DonationForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [direction, setDirection] = useState('in');
  const [personName, setPersonName] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!personName.trim()) {
      setError('请填写人员姓名');
      return;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setError('请输入大于 0 的金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-donation', {
        ...(storeId ? { storeId } : {}), direction, personName: personName.trim(),
        amountYuan: n, reason: reason.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记乐捐" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>方向</label>
            <select className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="in">捐入</option>
              <option value="out">支出</option>
            </select>
          </div>
          <div className="field">
            <label>人员 *</label>
            <input className="input" value={personName} onChange={(e) => setPersonName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label>原因</label>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认登记'}</button>
        </div>
      </form>
    </Modal>
  );
}

function PeakForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [threshold, setThreshold] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!storeId || !startTime || !endTime) {
      setError('请填写门店与起止时间');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-peak-config', {
        storeId, startTime, endTime, thresholdCount: Number(threshold) || 0,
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
    <Modal title="新增高峰预警配置" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>开始时间 *</label>
            <input className="input" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          </div>
          <div className="field">
            <label>结束时间 *</label>
            <input className="input" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>阈值（人次）</label>
          <input className="input" type="number" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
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

/* ---------------- 任务 / 兼职 / 三方 ---------------- */

function TasksSection(props: { storeId: string; toast: (m: string) => void }) {
  const [tasks, setTasks] = useState<R[]>([]);
  const [taskCounts, setTaskCounts] = useState<R | null>(null);
  const [activities, setActivities] = useState<R[]>([]);
  const [parttimers, setParttimers] = useState<R[]>([]);
  const [merchants, setMerchants] = useState<R[]>([]);
  const [thirdOrders, setThirdOrders] = useState<R[]>([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showTask, setShowTask] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showParttimer, setShowParttimer] = useState(false);
  const [showMerchant, setShowMerchant] = useState(false);
  const [showThirdOrder, setShowThirdOrder] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [t, a, p, m, o] = await Promise.all([
        apiRaw.get<R>(`/api/ops/list-tasks${qs({ status, storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 200 })}`),
        apiRaw.get<R>('/api/ops/list-pt-activities'),
        apiRaw.get<R>('/api/ops/list-parttimers'),
        apiRaw.get<R>('/api/ops/list-third-merchants'),
        apiRaw.get<R>(`/api/ops/list-third-orders${qs({ limit: 200 })}`),
      ]);
      setTasks(arrOf(t, 'tasks'));
      setTaskCounts(t);
      setActivities(arrOf(a, 'activities'));
      setParttimers(arrOf(p, 'parttimers'));
      setMerchants(arrOf(m, 'merchants'));
      setThirdOrders(arrOf(o, 'orders'));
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
  const setTaskStatus = async (t: R, next: 'todo' | 'doing' | 'done') => {
    let note = '';
    if (next === 'done') note = window.prompt('完成说明（可选）：') || '';
    try {
      await apiRaw.post('/api/ops/set-task-status', { id: str(t, 'id'), status: next, ...(note ? { completeNote: note } : {}) });
      toast('任务状态已更新');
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
          { label: '待办任务', value: String(num(taskCounts, 'todo_count', 'todoCount')) },
          { label: '进行中任务', value: String(num(taskCounts, 'doing_count', 'doingCount')) },
          { label: '已完成任务', value: String(num(taskCounts, 'done_count', 'doneCount')) },
        ]}
      />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>任务</h2>
        <div className="spacer" />
        <select className="select" style={{ maxWidth: 140 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">全部</option>
          <option value="todo">待办</option>
          <option value="doing">进行中</option>
          <option value="done">已完成</option>
        </select>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowTask(true)}>派发任务</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无任务。"
        cols={[
          { label: '任务', render: (r) => <span className="bold">{str(r, 'title')}</span> },
          { label: '负责人', render: (r) => str(r, 'assignee_name', 'assigneeName') || '—' },
          { label: '截止', render: (r) => (num(r, 'due_at', 'dueAt') ? dt(num(r, 'due_at', 'dueAt')) : '—') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'done' ? '已完成' : str(r, 'status') === 'doing' ? '进行中' : '待办'} tone={str(r, 'status') === 'done' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'todo' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setTaskStatus(r, 'doing')}>开始</button>
                )}
                {str(r, 'status') === 'doing' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setTaskStatus(r, 'done')}>完成</button>
                )}
                {str(r, 'status') === 'done' && (
                  <button className="btn btn-sm" type="button" onClick={() => void setTaskStatus(r, 'todo')}>退回</button>
                )}
              </span>
            ),
          },
        ]}
        rows={tasks}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>兼职招聘活动</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowParttimer(true)}>登记兼职人员</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowActivity(true)}>新增招聘活动</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无兼职招聘活动。"
        cols={[
          { label: '活动', render: (r) => <span className="bold">{str(r, 'title')}</span> },
          { label: '工作日期', render: (r) => str(r, 'work_date', 'workDate') || '—' },
          { label: '人数', render: (r) => String(num(r, 'headcount')) },
          { label: '薪酬说明', render: (r) => str(r, 'pay_note', 'payNote') || '—' },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'done' ? '已结束' : str(r, 'status') === 'ongoing' ? '进行中' : '招聘中'} tone={str(r, 'status') === 'done' ? 'green' : 'amber'} /> },
        ]}
        rows={activities}
      />
      <p className="muted small">兼职库：{parttimers.filter((p) => p.active !== false).map((p) => `${str(p, 'name')}（${str(p, 'skills') || '无技能备注'}）`).join('、') || '暂无'}</p>
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>三方商户与订单</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowMerchant(true)}>新增三方商户</button>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowThirdOrder(true)}>登记三方订单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无三方订单。"
        cols={[
          { label: '商户', render: (r) => <span className="bold">{str(r, 'merchant_name', 'merchantName') || '—'}</span> },
          { label: '外部单号', render: (r) => str(r, 'external_no', 'externalNo') || '—' },
          { label: '客户', render: (r) => str(r, 'customer_name', 'customerName') || '—' },
          { label: '商品描述', render: (r) => str(r, 'product_desc', 'productDesc') || '—' },
          { label: '金额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '状态', render: (r) => <Tag text={str(r, 'status') === 'done' ? '已完成' : str(r, 'status') === 'cancelled' ? '已取消' : '待处理'} tone={str(r, 'status') === 'done' ? 'green' : str(r, 'status') === 'cancelled' ? 'red' : 'amber'} /> },
        ]}
        rows={thirdOrders}
      />
      <p className="muted small">三方商户：{merchants.filter((m) => m.active !== false).map((m) => `${str(m, 'name')}（订单 ${num(m, 'order_count', 'orderCount')} 笔，${fmtMoney(num(m, 'total_cents', 'totalAmountYuan'))}）`).join('、') || '暂无'}</p>
      {showTask && (
        <TaskForm
          storeId={props.storeId}
          onClose={() => setShowTask(false)}
          onSaved={async () => {
            setShowTask(false);
            toast('任务已派发');
            await load();
          }}
        />
      )}
      {showActivity && (
        <ActivityForm
          storeId={props.storeId}
          onClose={() => setShowActivity(false)}
          onSaved={async () => {
            setShowActivity(false);
            toast('招聘活动已保存');
            await load();
          }}
        />
      )}
      {showParttimer && (
        <ParttimerForm
          onClose={() => setShowParttimer(false)}
          onSaved={async () => {
            setShowParttimer(false);
            toast('兼职人员已登记');
            await load();
          }}
        />
      )}
      {showMerchant && (
        <MerchantForm
          onClose={() => setShowMerchant(false)}
          onSaved={async () => {
            setShowMerchant(false);
            toast('三方商户已保存');
            await load();
          }}
        />
      )}
      {showThirdOrder && (
        <ThirdOrderForm
          merchants={merchants}
          storeId={props.storeId}
          onClose={() => setShowThirdOrder(false)}
          onSaved={async () => {
            setShowThirdOrder(false);
            toast('三方订单已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function TaskForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [assigneeName, setAssigneeName] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !assigneeName.trim()) {
      setError('请填写任务标题与负责人');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-task', {
        title: title.trim(), detail: detail.trim() || undefined, assigneeName: assigneeName.trim(),
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        ...(dueAt ? { dueAt: new Date(dueAt).getTime() } : {}),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="派发任务" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>任务标题 *</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label>任务详情</label>
          <textarea className="textarea" value={detail} onChange={(e) => setDetail(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>负责人 *</label>
            <input className="input" value={assigneeName} onChange={(e) => setAssigneeName(e.target.value)} />
          </div>
          <div className="field">
            <label>截止时间</label>
            <input className="input" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '派发中…' : '确认派发'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ActivityForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('');
  const [workDate, setWorkDate] = useState('');
  const [headcount, setHeadcount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [status, setStatus] = useState('recruiting');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写活动标题');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-pt-activity', {
        title: title.trim(),
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        workDate: workDate || undefined, headcount: Number(headcount) || 0,
        payNote: payNote.trim() || undefined, status, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增兼职招聘活动" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>活动标题 *</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>工作日期</label>
            <input className="input" type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
          </div>
          <div className="field">
            <label>招聘人数</label>
            <input className="input" type="number" min={0} value={headcount} onChange={(e) => setHeadcount(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>薪酬说明</label>
            <input className="input" value={payNote} onChange={(e) => setPayNote(e.target.value)} />
          </div>
          <div className="field">
            <label>状态</label>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="recruiting">招聘中</option>
              <option value="ongoing">进行中</option>
              <option value="done">已结束</option>
            </select>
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

function ParttimerForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [skills, setSkills] = useState('');
  const [availableTime, setAvailableTime] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写兼职人员姓名');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-parttimer', {
        name: name.trim(), phone: phone.trim() || undefined, skills: skills.trim() || undefined,
        availableTime: availableTime.trim() || undefined, note: note.trim() || undefined, active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记兼职人员" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>姓名 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>电话</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>技能</label>
            <input className="input" value={skills} onChange={(e) => setSkills(e.target.value)} />
          </div>
          <div className="field">
            <label>可工作时间</label>
            <input className="input" value={availableTime} onChange={(e) => setAvailableTime(e.target.value)} placeholder="如：周末全天" />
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

function MerchantForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [channel, setChannel] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写三方商户名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-third-merchant', {
        name: name.trim(), channel: channel.trim() || undefined, contact: contact.trim() || undefined,
        phone: phone.trim() || undefined, note: note.trim() || undefined, active: true,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增三方商户" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>商户名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>渠道</label>
            <input className="input" value={channel} onChange={(e) => setChannel(e.target.value)} />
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

function ThirdOrderForm(props: { merchants: R[]; storeId: string; onClose: () => void; onSaved: () => void }) {
  const [merchantId, setMerchantId] = useState('');
  const [externalNo, setExternalNo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [productDesc, setProductDesc] = useState('');
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState('pending');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!merchantId) {
      setError('请选择三方商户');
      return;
    }
    if (!Number.isFinite(n) || n < 0) {
      setError('请输入订单金额');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/ops/save-third-order', {
        merchantId,
        ...(props.storeId !== 'all' ? { storeId: props.storeId } : {}),
        externalNo: externalNo.trim() || undefined,
        customerName: customerName.trim() || undefined,
        productDesc: productDesc.trim() || undefined,
        amountYuan: n, status, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记三方订单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>三方商户 *</label>
          <select className="select" value={merchantId} onChange={(e) => setMerchantId(e.target.value)}>
            <option value="">请选择</option>
            {props.merchants.filter((m) => m.active !== false).map((m) => (
              <option key={str(m, 'id')} value={str(m, 'id')}>{str(m, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>外部单号</label>
            <input className="input" value={externalNo} onChange={(e) => setExternalNo(e.target.value)} />
          </div>
          <div className="field">
            <label>客户姓名</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>商品描述</label>
          <input className="input" value={productDesc} onChange={(e) => setProductDesc(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>金额（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label>状态</label>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">待处理</option>
              <option value="done">已完成</option>
              <option value="cancelled">已取消</option>
            </select>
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

/* ---------------- 运营概览 ---------------- */

function StatsSection(props: { storeId: string }) {
  const [stats, setStats] = useState<R | null>(null);
  const [recog, setRecog] = useState<R[]>([]);
  const [rankCfg, setRankCfg] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-01`;
  });
  const [to, setTo] = useState(todayStr());
  const [deduction, setDeduction] = useState('');
  const { toast } = useToast();
  useEffect(() => {
    setLoading(true);
    setError('');
    Promise.all([
      apiRaw.get<R>('/api/ops/get-ops-stats'),
      apiRaw.get<R>(`/api/ops/get-recog-code-stats${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, from, to })}`),
      apiRaw.get<R>('/api/ops/get-rank-config'),
    ])
      .then(([s, r, c]) => {
        setStats(s);
        setRecog(arrOf(r, 'rows'));
        setRankCfg(c);
        setDeduction(String(num(c, 'default_deduction_points', 'defaultDeductionPoints') || ''));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId, from, to]);
  const saveRankCfg = async () => {
    try {
      await apiRaw.post('/api/ops/save-rank-config', { defaultDeductionPoints: Number(deduction) || 0 });
      toast('排行配置已保存');
    } catch (e) {
      toast(errMsg(e));
    }
  };
  if (loading) return <div className="empty">正在加载运营概览…</div>;
  if (error) return <div className="error-box">{error}</div>;
  return (
    <div>
      <Stats
        items={[
          { label: '投诉总数', value: String(num(stats, 'complaint_count', 'complaintCount')) },
          { label: '评价总数', value: String(num(stats, 'review_count', 'reviewCount')) },
          { label: '巡店 / 自检', value: String(num(stats, 'inspection_count', 'inspectionCount')) },
          { label: '待整改', value: String(num(stats, 'pending_rectification_count', 'pendingRectificationCount')) },
          { label: '待办任务', value: String(num(stats, 'todo_task_count', 'todoTaskCount')) },
          { label: '乐捐结余', value: fmtMoney(num(stats, 'donation_balance_cents', 'donationBalanceYuan')) },
        ]}
      />
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="muted">至</span>
        <input className="input" style={{ maxWidth: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <h2 className="section-title">识别码加单统计（按店员识别码汇总已付款订单）</h2>
      <Tbl
        cols={[
          { label: '识别码', render: (r) => <span className="bold">{str(r, 'recog_code', 'recogCode') || '—'}</span> },
          { label: '店员', render: (r) => str(r, 'staff_name', 'staffName') || '—' },
          { label: '单数', render: (r) => String(num(r, 'order_count', 'orderCount')) },
          { label: '销售额', num: true, render: (r) => yuanOf(r, 'sales_cents', 'salesYuan') },
        ]}
        rows={recog}
        emptyText="所选时间段暂无识别码加单数据（店员识别码在「管理」中维护）。"
      />
      <h2 className="section-title">排行配置</h2>
      <div className="card" style={{ maxWidth: 480 }}>
        <div className="field">
          <label>有效投诉默认扣分</label>
          <input className="input" type="number" min={0} value={deduction} onChange={(e) => setDeduction(e.target.value)} />
        </div>
        <button className="btn btn-red" type="button" onClick={() => void saveRankCfg()}>保存配置</button>
        {rankCfg && <p className="muted small" style={{ marginTop: 10 }}>当前默认值：{num(rankCfg, 'default_deduction_points', 'defaultDeductionPoints')} 分。</p>}
      </div>
    </div>
  );
}
