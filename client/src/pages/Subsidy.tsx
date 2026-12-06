import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

const ORDER_STATUS: Record<string, string> = {
  draft: '草稿', submitted: '已提交', approved: '已通过', received: '已到账', rejected: '已驳回', cancelled: '已取消',
};

/** 补贴商品配置生效状态（服务端 effectStatus 枚举） */
const EFFECT_STATUS: Record<string, string> = {
  effective: '已生效', disabled: '已停用', not_started: '未开始', expired: '已过期',
};

export default function SubsidyPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('orders');
  return (
    <div>
      <h1 className="page-title">国补</h1>
      <p className="page-sub">国家补贴订单、政策、收银方式与申报结算。金额均为元。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'orders', label: '补贴订单' },
          { key: 'policies', label: '补贴政策' },
          { key: 'methods', label: '收银方式' },
          { key: 'configs', label: '商品配置' },
          { key: 'rules', label: '订单规则' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'orders' && <OrdersSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'policies' && <PoliciesSection toast={props.toast} />}
      {tab === 'methods' && <MethodsSection toast={props.toast} />}
      {tab === 'configs' && <ConfigsSection toast={props.toast} />}
      {tab === 'rules' && <RulesSection toast={props.toast} />}
      {tab === 'stats' && <StatsSection storeId={props.storeId} />}
    </div>
  );
}

/* ---------------- 补贴订单 ---------------- */

function OrdersSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [attachOrder, setAttachOrder] = useState<R | null>(null);
  const [progressOrder, setProgressOrder] = useState<R | null>(null);
  const [editOrder, setEditOrder] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/subsidy/list-subsidy-orders${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, status: status || undefined, keyword: keyword.trim() || undefined, limit: 200 })}`,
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
  const submitOrder = async (o: R) => {
    try {
      await apiRaw.post('/api/subsidy/submit-subsidy-order', { orderId: str(o, 'id') });
      toast('已提交审核');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const review = async (o: R, decision: 'approve' | 'reject') => {
    let note = '';
    if (decision === 'reject') {
      note = window.prompt('驳回原因（必填）：') || '';
      if (!note.trim()) {
        toast('驳回必须填写原因');
        return;
      }
    }
    try {
      await apiRaw.post('/api/subsidy/review-subsidy-order', { orderId: str(o, 'id'), decision, ...(note ? { note } : {}) });
      toast(decision === 'approve' ? '审核通过' : '已驳回');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const receive = async (o: R) => {
    try {
      await apiRaw.post('/api/subsidy/receive-subsidy-order', { orderId: str(o, 'id') });
      toast('已标记到账');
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
        <input className="input" style={{ maxWidth: 220 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="单号 / 客户 / 电话 / 身份证 / 商品 / 串码" />
        <button className="btn btn-sm" type="button" onClick={() => void load()}>搜索</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新建国补订单</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无国补订单。"
        cols={[
          { label: '单号', render: (r) => <span className="bold">{str(r, 'order_no', 'orderNo') || '—'}</span> },
          { label: '客户', render: (r) => `${str(r, 'customer_name', 'customerName') || ''} ${str(r, 'phone') || ''}`.trim() || '—' },
          { label: '商品', render: (r) => `${str(r, 'product_name', 'productName') || ''} ${str(r, 'imei') || ''}`.trim() || '—' },
          { label: '售价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '补贴', num: true, render: (r) => yuanOf(r, 'subsidy_cents', 'subsidyYuan') },
          { label: '实付', num: true, render: (r) => yuanOf(r, 'paid_cents', 'paidYuan') },
          { label: '状态', render: (r) => <Tag text={ORDER_STATUS[str(r, 'status')] || str(r, 'status')} tone={str(r, 'status') === 'received' ? 'green' : str(r, 'status') === 'rejected' ? 'red' : 'amber'} /> },
          { label: '附件审核', render: (r) => str(r, 'attach_review', 'attachReview') || '无附件' },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                {str(r, 'status') === 'draft' && (
                  <button className="btn btn-sm" type="button" onClick={() => void submitOrder(r)}>提交</button>
                )}
                {str(r, 'status') === 'submitted' && (
                  <>
                    <button className="btn btn-sm" type="button" onClick={() => void review(r, 'approve')}>通过</button>
                    <button className="btn btn-sm" type="button" onClick={() => void review(r, 'reject')}>驳回</button>
                  </>
                )}
                {str(r, 'status') === 'approved' && (
                  <button className="btn btn-sm btn-red" type="button" onClick={() => void receive(r)}>标记到账</button>
                )}
                <button className="btn btn-sm" type="button" onClick={() => setAttachOrder(r)}>附件</button>
                <button className="btn btn-sm" type="button" onClick={() => setProgressOrder(r)}>结算/申报</button>
                {str(r, 'status') !== 'cancelled' && (
                  <button className="btn btn-sm" type="button" onClick={() => setEditOrder(r)}>编辑</button>
                )}
                {(str(r, 'status') === 'draft' || str(r, 'status') === 'submitted') && (
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={async () => {
                      if (!window.confirm('确认取消这张国补订单吗？')) return;
                      try {
                        await apiRaw.post('/api/subsidy/cancel-subsidy-order', { orderId: str(r, 'id') });
                        toast('国补订单已取消');
                        await load();
                      } catch (e) {
                        toast(errMsg(e));
                      }
                    }}
                  >
                    取消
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
            toast('国补订单已新建');
            await load();
          }}
        />
      )}
      {attachOrder && (
        <AttachmentsModal
          order={attachOrder}
          onClose={() => setAttachOrder(null)}
        />
      )}
      {progressOrder && (
        <ProgressForm
          order={progressOrder}
          onClose={() => setProgressOrder(null)}
          onSaved={async () => {
            setProgressOrder(null);
            toast('结算/申报状态已更新');
            await load();
          }}
        />
      )}
      {editOrder && (
        <SubsidyOrderEditForm
          order={editOrder}
          onClose={() => setEditOrder(null)}
          onSaved={async () => {
            setEditOrder(null);
            toast('国补订单已保存');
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
  const [policies, setPolicies] = useState<R[]>([]);
  const [methods, setMethods] = useState<R[]>([]);
  const [products, setProducts] = useState<R[]>([]);
  const [policyId, setPolicyId] = useState('');
  const [cashierMethodId, setCashierMethodId] = useState('');
  const [productId, setProductId] = useState('');
  const [productName, setProductName] = useState('');
  const [imei, setImei] = useState('');
  const [price, setPrice] = useState('');
  const [subsidy, setSubsidy] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [idCard, setIdCard] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [staffName, setStaffName] = useState('');
  const [calc, setCalc] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/subsidy/list-subsidy-policies').then((r) => setPolicies(arrOf(r, 'policies'))).catch(() => setPolicies([]));
    void apiRaw.get<R>('/api/subsidy/list-subsidy-cashier-methods').then((r) => setMethods(arrOf(r, 'methods'))).catch(() => setMethods([]));
    void apiRaw.get<R>('/api/products').then((r) => setProducts(arrOf(r, 'products'))).catch(() => setProducts([]));
  }, []);
  const calcSubsidy = async () => {
    const p = Number(price);
    if (!policyId) {
      setError('请先选择补贴政策再试算');
      return;
    }
    if (!Number.isFinite(p) || p <= 0) {
      setError('请先填写商品售价');
      return;
    }
    setError('');
    try {
      const res = await apiRaw.post<R>('/api/subsidy/calc-subsidy', { policyId, priceYuan: p });
      setSubsidy(String(num(res, 'subsidyYuan', 'subsidy_cents')));
      setCalc(`试算补贴 ${fmtMoney(num(res, 'subsidyYuan', 'subsidy_cents'))}，实付 ${fmtMoney(num(res, 'paidYuan', 'paid_cents'))}${res.capped ? '（已触顶封顶）' : ''}`);
    } catch (err) {
      setError(errMsg(err));
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!customerName.trim() || !idCard.trim()) {
      setError('客户姓名与身份证号必填');
      return;
    }
    if (!cashierMethodId) {
      setError('请选择已启用的收银方式');
      return;
    }
    if (!Number.isFinite(p) || p <= 0) {
      setError('请输入大于 0 的商品售价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/create-subsidy-order', {
        storeId, customerName: customerName.trim(), idCard: idCard.trim(),
        phone: phone.trim() || undefined,
        ...(productId ? { productId } : {}),
        productName: productName.trim() || undefined,
        imei: imei.trim() || undefined,
        priceYuan: p,
        subsidyYuan: subsidy ? Number(subsidy) : null,
        ...(policyId ? { policyId } : {}),
        cashierMethodId, address: address.trim() || undefined,
        staffName: staffName.trim() || undefined, today: todayStr(),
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
    <Modal title="新建国补订单" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        {calc && <p className="small">{calc}</p>}
        <div className="form-grid">
          <div className="field">
            <label>客户姓名 *</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div className="field">
            <label>身份证号 *</label>
            <input className="input" value={idCard} onChange={(e) => setIdCard(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>电话</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
          <div className="field">
            <label>经办店员</label>
            <input className="input" value={staffName} onChange={(e) => setStaffName(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>补贴政策（可选，不选则按商品配置/默认规则）</label>
          <select className="select" value={policyId} onChange={(e) => setPolicyId(e.target.value)}>
            <option value="">不指定政策</option>
            {policies.filter((p) => p.active !== false).map((p) => (
              <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>收银方式 *</label>
          <select className="select" value={cashierMethodId} onChange={(e) => setCashierMethodId(e.target.value)}>
            <option value="">请选择已启用的收银方式</option>
            {methods.filter((m) => m.active !== false).map((m) => (
              <option key={str(m, 'id')} value={str(m, 'id')}>{str(m, 'name')}（{str(m, 'cashier_type', 'cashierType')}）</option>
            ))}
          </select>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>商品（可选）</label>
            <select
              className="select"
              value={productId}
              onChange={(e) => {
                setProductId(e.target.value);
                const p = products.find((x) => str(x, 'id') === e.target.value);
                if (p) {
                  setProductName(str(p, 'name'));
                  const rp = num(p, 'retailPrice', 'retail_price');
                  if (rp > 0) setPrice(String(rp));
                }
              }}
            >
              <option value="">手工填写商品名</option>
              {products.map((p) => (
                <option key={str(p, 'id')} value={str(p, 'id')}>{str(p, 'name')}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>商品名称</label>
            <input className="input" value={productName} onChange={(e) => setProductName(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>串码</label>
            <input className="input" value={imei} onChange={(e) => setImei(e.target.value)} />
          </div>
          <div className="field">
            <label>商品售价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>补贴金额（元，空=按政策自动算）</label>
            <input className="input" type="number" min={0} step="0.01" value={subsidy} onChange={(e) => setSubsidy(e.target.value)} />
          </div>
          <div className="field">
            <label>&nbsp;</label>
            <button className="btn" type="button" onClick={() => void calcSubsidy()}>按政策试算</button>
          </div>
        </div>
        <div className="field">
          <label>收货地址</label>
          <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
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

const ATTACH_KINDS = ['发票照片', '身份证照片', '旧机回收证明', '其他'];
const ATTACH_REVIEW_LABEL: Record<string, string> = { pending: '待审核', approved: '已通过', rejected: '已驳回' };

function AttachmentsModal(props: { order: R; onClose: () => void }) {
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [kind, setKind] = useState('发票照片');
  const [uploading, setUploading] = useState(false);
  const { toast, node: toastNode } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiRaw.get<R>(`/api/subsidy/list-subsidy-attachments${qs({ orderId: str(props.order, 'id') })}`);
      setList(arrOf(r, 'attachments'));
    } catch (e: unknown) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [props.order]);

  useEffect(() => {
    void load();
  }, [load]);

  const onFile = (f: File | undefined) => {
    if (!f) return;
    if (!/\.(jpe?g|png)$/i.test(f.name)) {
      setError('只支持 jpg / png 图片');
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      setError('单个文件不能超过 10MB');
      return;
    }
    setError('');
    setUploading(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        await apiRaw.post('/api/subsidy/add-subsidy-attachment', {
          orderId: str(props.order, 'id'),
          kind,
          fileName: f.name,
          dataBase64: dataUrl.split(',')[1] || '',
        });
        toast('附件已上传');
        await load();
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setUploading(false);
      }
    };
    reader.onerror = () => {
      setUploading(false);
      setError('读取文件失败');
    };
    reader.readAsDataURL(f);
  };

  const del = async (r: R) => {
    if (!window.confirm('确认删除这个附件吗？文件将一并删除。')) return;
    try {
      await apiRaw.post('/api/subsidy/delete-subsidy-attachment', { attachmentId: str(r, 'id') });
      toast('附件已删除');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };

  return (
    <Modal title={`订单附件 — ${str(props.order, 'order_no', 'orderNo') || ''}`} onClose={props.onClose}>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="select" style={{ maxWidth: 150 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          {ATTACH_KINDS.map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
        <label className="btn btn-red btn-sm" style={{ cursor: 'pointer' }}>
          {uploading ? '上传中…' : '上传图片（jpg/png ≤10MB）'}
          <input
            type="file"
            accept="image/jpeg,image/png"
            style={{ display: 'none' }}
            disabled={uploading}
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <span className="muted small">如激活照片、身份证正反面等；上传后走现有附件审核链。</span>
      </div>
      {loading ? (
        <div className="empty">正在加载附件…</div>
      ) : list.length === 0 ? (
        <p className="muted small" style={{ lineHeight: 1.7 }}>该订单暂无附件记录。附件审核状态：{str(props.order, 'attach_review', 'attachReview') || '无附件'}。</p>
      ) : (
        <div>
          {list.map((r) => (
            <div key={str(r, 'id')} className="inline-row" style={{ gap: 10, padding: '6px 0', borderBottom: '1px solid #eee', flexWrap: 'wrap' }}>
              {r.has_file ? (
                <img
                  src={str(r, 'file_url', 'fileUrl')}
                  alt={str(r, 'file_name', 'fileName')}
                  style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 6, border: '1px solid #ddd' }}
                />
              ) : (
                <span className="muted small">（无文件）</span>
              )}
              <span className="tag">{str(r, 'kind') || '其他'}</span>
              <span>{str(r, 'file_name', 'fileName') || '—'}</span>
              <span className="small muted">{ATTACH_REVIEW_LABEL[str(r, 'review_status', 'reviewStatus')] || str(r, 'review_status', 'reviewStatus')}</span>
              {str(r, 'review_note', 'reviewNote') && <span className="small muted">{str(r, 'review_note', 'reviewNote')}</span>}
              <span style={{ flex: 1 }} />
              {r.has_file ? (
                <a className="btn btn-sm" href={str(r, 'file_url', 'fileUrl')} target="_blank" rel="noreferrer">打开</a>
              ) : null}
              <button className="btn btn-sm" type="button" onClick={() => void del(r)}>删除</button>
            </div>
          ))}
        </div>
      )}
      <div className="form-actions">
        <button className="btn btn-red" type="button" onClick={props.onClose}>关闭</button>
      </div>
      {toastNode}
    </Modal>
  );
}

function ProgressForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const [settleStatus, setSettleStatus] = useState(str(props.order, 'settle_status', 'settleStatus') || 'unsettled');
  const [declareStatus, setDeclareStatus] = useState(str(props.order, 'declare_status', 'declareStatus') || 'undeclared');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/set-subsidy-order-progress', {
        orderId: str(props.order, 'id'), settleStatus, declareStatus,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="更新结算 / 申报状态" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>结算状态</label>
            <select className="select" value={settleStatus} onChange={(e) => setSettleStatus(e.target.value)}>
              <option value="unsettled">未结算</option>
              <option value="settling">结算中</option>
              <option value="settled">已结算</option>
            </select>
          </div>
          <div className="field">
            <label>申报状态</label>
            <select className="select" value={declareStatus} onChange={(e) => setDeclareStatus(e.target.value)}>
              <option value="undeclared">未申报</option>
              <option value="declared">已申报</option>
              <option value="passed">申报通过</option>
              <option value="failed">申报失败</option>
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

/* ---------------- 政策 ---------------- */

function PoliciesSection(_props: { toast: (m: string) => void }) {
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
      const res = await apiRaw.get<R>('/api/subsidy/list-subsidy-policies');
      setList(arrOf(res, 'policies'));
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
  const toggle = async (p: R) => {
    try {
      await apiRaw.post('/api/subsidy/set-subsidy-policy-active', { id: str(p, 'id'), active: p.active === false });
      toast(p.active === false ? '政策已启用' : '政策已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>补贴政策</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增政策</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无补贴政策。"
        cols={[
          { label: '政策', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '方式', render: (r) => (str(r, 'mode') === 'percent' ? `比例 ${num(r, 'rate_percent', 'ratePercent')}%` : `固定 ${fmtMoney(num(r, 'fixed_cents', 'fixedYuan'))}`) },
          { label: '封顶', render: (r) => (num(r, 'cap_cents', 'capYuan') === 0 ? '不限' : fmtMoney(num(r, 'cap_cents', 'capYuan'))) },
          { label: '适用分类', render: (r) => str(r, 'categories') || '全部' },
          { label: '有效期', render: (r) => `${str(r, 'valid_from', 'validFrom') || '—'} ~ ${str(r, 'valid_to', 'validTo') || '—'}` },
          { label: '每人限次', render: (r) => (num(r, 'per_customer_limit', 'perCustomerLimit') === 0 ? '不限' : String(num(r, 'per_customer_limit', 'perCustomerLimit'))) },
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
        <PolicyForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '政策已更新' : '政策已新增');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function PolicyForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(str(props.initial, 'name'));
  const [mode, setMode] = useState(str(props.initial, 'mode') || 'percent');
  const [rate, setRate] = useState(String(num(props.initial, 'rate_percent', 'ratePercent') || ''));
  const [fixed, setFixed] = useState(String(num(props.initial, 'fixed_cents', 'fixedYuan') || ''));
  const [cap, setCap] = useState(String(num(props.initial, 'cap_cents', 'capYuan') || ''));
  const [categories, setCategories] = useState(str(props.initial, 'categories'));
  const [validFrom, setValidFrom] = useState(str(props.initial, 'valid_from', 'validFrom'));
  const [validTo, setValidTo] = useState(str(props.initial, 'valid_to', 'validTo'));
  const [perLimit, setPerLimit] = useState(String(num(props.initial, 'per_customer_limit', 'perCustomerLimit') || ''));
  const [subsidyType, setSubsidyType] = useState(str(props.initial, 'subsidy_type', 'subsidyType'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写政策名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/save-subsidy-policy', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        name: name.trim(), mode,
        ratePercent: mode === 'percent' ? Number(rate) || 0 : undefined,
        fixedYuan: mode === 'fixed' ? Number(fixed) || 0 : undefined,
        capYuan: Number(cap) || 0,
        categories: categories.trim() || undefined,
        validFrom: validFrom || undefined, validTo: validTo || undefined,
        perCustomerLimit: Number(perLimit) || 0,
        subsidyType: subsidyType.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑补贴政策' : '新增补贴政策'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>政策名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>补贴方式</label>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="percent">按比例</option>
              <option value="fixed">固定金额</option>
            </select>
          </div>
          {mode === 'percent' ? (
            <div className="field">
              <label>比例（%）</label>
              <input className="input" type="number" min={0} max={100} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>固定补贴（元）</label>
              <input className="input" type="number" min={0} step="0.01" value={fixed} onChange={(e) => setFixed(e.target.value)} />
            </div>
          )}
        </div>
        <div className="form-grid">
          <div className="field">
            <label>封顶（元，0=不限）</label>
            <input className="input" type="number" min={0} step="0.01" value={cap} onChange={(e) => setCap(e.target.value)} />
          </div>
          <div className="field">
            <label>每人限次（0=不限）</label>
            <input className="input" type="number" min={0} value={perLimit} onChange={(e) => setPerLimit(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>适用分类（逗号分隔，空=全部）</label>
            <input className="input" value={categories} onChange={(e) => setCategories(e.target.value)} placeholder="如：手机,平板" />
          </div>
          <div className="field">
            <label>补贴类型</label>
            <input className="input" value={subsidyType} onChange={(e) => setSubsidyType(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>有效期开始</label>
            <input className="input" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </div>
          <div className="field">
            <label>有效期结束</label>
            <input className="input" type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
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

/* ---------------- 收银方式 ---------------- */

function MethodsSection(_props: { toast: (m: string) => void }) {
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
      const res = await apiRaw.get<R>('/api/subsidy/list-subsidy-cashier-methods');
      setList(arrOf(res, 'methods'));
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
  const toggle = async (m: R) => {
    try {
      await apiRaw.post('/api/subsidy/set-subsidy-cashier-method-active', { id: str(m, 'id'), active: m.active === false });
      toast(m.active === false ? '收银方式已启用' : '收银方式已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>收银方式</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => { setEditing(null); setShowForm(true); }}>新增收银方式</button>
      </div>
      <p className="muted small">国补订单必须选择一个已启用的收银方式。</p>
      <Tbl
        loading={loading}
        emptyText="暂无收银方式，请先新增。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '收银类型', render: (r) => str(r, 'cashier_type', 'cashierType') || '—' },
          { label: '开票户头', render: (r) => str(r, 'invoice_profile_name', 'invoiceProfileName') || '—' },
          { label: '条码校验', render: (r) => (r.barcode_check || r.barcodeCheck ? '是' : '否') },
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
        <MethodForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast(editing ? '收银方式已更新' : '收银方式已新增');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function MethodForm(props: { initial: R | null; onClose: () => void; onSaved: () => void }) {
  const [cashierType, setCashierType] = useState(str(props.initial, 'cashier_type', 'cashierType') || '第三方支付');
  const [name, setName] = useState(str(props.initial, 'name'));
  const [invoiceProfileName, setInvoiceProfileName] = useState(str(props.initial, 'invoice_profile_name', 'invoiceProfileName'));
  const [barcodeCheck, setBarcodeCheck] = useState(props.initial?.barcode_check === true || props.initial?.barcodeCheck === true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写收银方式名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/save-subsidy-cashier-method', {
        ...(props.initial ? { id: str(props.initial, 'id') } : {}),
        cashierType, name: name.trim(),
        invoiceProfileName: invoiceProfileName.trim() || undefined, barcodeCheck,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.initial ? '编辑收银方式' : '新增收银方式'} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>收银类型 *</label>
            <select className="select" value={cashierType} onChange={(e) => setCashierType(e.target.value)}>
              {['第三方支付', '刷卡支付', '现金'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>开票户头名称</label>
          <input className="input" value={invoiceProfileName} onChange={(e) => setInvoiceProfileName(e.target.value)} />
        </div>
        <div className="field">
          <label><input type="checkbox" checked={barcodeCheck} onChange={(e) => setBarcodeCheck(e.target.checked)} /> 条码校验</label>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 商品配置 / 自动开票 ---------------- */

function ConfigsSection(_props: { toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [invoices, setInvoices] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [c, i] = await Promise.all([
        apiRaw.get<R>(`/api/subsidy/list-subsidy-product-configs${qs({ today: todayStr() })}`),
        apiRaw.get<R>('/api/subsidy/list-subsidy-auto-invoice-configs'),
      ]);
      setList(arrOf(c, 'configs'));
      setInvoices(arrOf(i, 'configs'));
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
  const toggle = async (c: R) => {
    try {
      await apiRaw.post('/api/subsidy/set-subsidy-product-config-active', { id: str(c, 'id'), active: c.active === false });
      toast(c.active === false ? '商品配置已启用' : '商品配置已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const deleteInvoice = async (c: R) => {
    if (!window.confirm('确认删除这条自动开票配置吗？')) return;
    try {
      await apiRaw.post('/api/subsidy/delete-subsidy-auto-invoice-config', { id: str(c, 'id') });
      toast('已删除');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>补贴商品配置</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新增商品配置</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无补贴商品配置。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '地区', render: (r) => str(r, 'region') || '—' },
          { label: '维度', render: (r) => (str(r, 'dimension') === 'sku' ? '按商品' : '按分类') },
          { label: '目标', render: (r) => str(r, 'targets') || '—' },
          { label: '有效期', render: (r) => `${str(r, 'valid_from', 'validFrom') || '—'} ~ ${str(r, 'valid_to', 'validTo') || '—'}` },
          { label: '生效状态', render: (r) => <Tag text={EFFECT_STATUS[str(r, 'effect_status', 'effectStatus')] || str(r, 'effect_status', 'effectStatus') || '—'} tone={str(r, 'effect_status', 'effectStatus') === 'effective' ? 'green' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggle(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={list}
      />
      <div className="toolbar" style={{ marginTop: 8 }}>
        <h2 className="section-title" style={{ margin: 0 }}>自动开票配置</h2>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={() => setShowInvoiceForm(true)}>新增自动开票配置</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无自动开票配置。"
        cols={[
          { label: '模板名称', render: (r) => <span className="bold">{str(r, 'template_name', 'templateName')}</span> },
          { label: '自动模式', render: (r) => (str(r, 'auto_mode', 'autoMode') === 'auto' ? '自动开票' : '不开票') },
          { label: '发票类型', render: (r) => str(r, 'invoice_type', 'invoiceType') || '—' },
          { label: '商品分类', render: (r) => str(r, 'product_category', 'productCategory') || '—' },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void deleteInvoice(r)}>删除</button>
            ),
          },
        ]}
        rows={invoices}
      />
      {showForm && (
        <ProductConfigForm
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('商品配置已保存');
            await load();
          }}
        />
      )}
      {showInvoiceForm && (
        <AutoInvoiceForm
          onClose={() => setShowInvoiceForm(false)}
          onSaved={async () => {
            setShowInvoiceForm(false);
            toast('自动开票配置已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function ProductConfigForm(props: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [dimension, setDimension] = useState('category');
  const [targets, setTargets] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targets.trim()) {
      setError('请填写配置名称与目标（分类名或商品 id，逗号分隔）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/save-subsidy-product-config', {
        name: name.trim(), region: region.trim() || undefined,
        validFrom: validFrom || undefined, validTo: validTo || undefined,
        dimension, targets: targets.trim(),
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增补贴商品配置" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>配置名称 *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>地区</label>
            <input className="input" value={region} onChange={(e) => setRegion(e.target.value)} />
          </div>
          <div className="field">
            <label>维度</label>
            <select className="select" value={dimension} onChange={(e) => setDimension(e.target.value)}>
              <option value="category">按分类</option>
              <option value="sku">按商品</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label>目标（分类名或商品 id，逗号分隔）*</label>
          <input className="input" value={targets} onChange={(e) => setTargets(e.target.value)} placeholder="如：手机,平板" />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>有效期开始</label>
            <input className="input" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </div>
          <div className="field">
            <label>有效期结束</label>
            <input className="input" type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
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

function AutoInvoiceForm(props: { onClose: () => void; onSaved: () => void }) {
  const [templateName, setTemplateName] = useState('');
  const [autoMode, setAutoMode] = useState('auto');
  const [invoiceType, setInvoiceType] = useState('');
  const [invoiceTemplate, setInvoiceTemplate] = useState('');
  const [productCategory, setProductCategory] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!templateName.trim()) {
      setError('请填写模板名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/save-subsidy-auto-invoice-config', {
        templateName: templateName.trim(), autoMode,
        invoiceType: invoiceType.trim() || undefined,
        invoiceTemplate: invoiceTemplate.trim() || undefined,
        productCategory: productCategory.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增自动开票配置" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>模板名称 *</label>
          <input className="input" value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label>自动模式</label>
            <select className="select" value={autoMode} onChange={(e) => setAutoMode(e.target.value)}>
              <option value="auto">自动开票</option>
              <option value="none">不开票</option>
            </select>
          </div>
          <div className="field">
            <label>发票类型</label>
            <input className="input" value={invoiceType} onChange={(e) => setInvoiceType(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>发票模板</label>
            <input className="input" value={invoiceTemplate} onChange={(e) => setInvoiceTemplate(e.target.value)} />
          </div>
          <div className="field">
            <label>商品分类</label>
            <input className="input" value={productCategory} onChange={(e) => setProductCategory(e.target.value)} />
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

/* ---------------- 订单规则 ---------------- */

function RulesSection(_props: { toast: (m: string) => void }) {
  const [rules, setRules] = useState<R | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attachCheck, setAttachCheck] = useState(true);
  const [snCheck, setSnCheck] = useState(true);
  const [noPremium, setNoPremium] = useState(false);
  const [addressRequired, setAddressRequired] = useState(false);
  const [priceDiffRefund, setPriceDiffRefund] = useState(false);
  const [discountRefund, setDiscountRefund] = useState(false);
  const [watermarkCamera, setWatermarkCamera] = useState(false);
  const [anomalyHours, setAnomalyHours] = useState('24');
  const [attachNote, setAttachNote] = useState('');
  const { toast, node: toastNode } = useToast();
  useEffect(() => {
    apiRaw
      .get<R>('/api/subsidy/get-subsidy-rules')
      .then((r) => {
        setRules(r);
        if (r.attach_check !== undefined) setAttachCheck(r.attach_check === true);
        if (r.sn_check !== undefined) setSnCheck(r.sn_check === true);
        if (r.no_premium !== undefined) setNoPremium(r.no_premium === true);
        if (r.address_required !== undefined) setAddressRequired(r.address_required === true);
        if (r.price_diff_refund !== undefined) setPriceDiffRefund(r.price_diff_refund === true);
        if (r.discount_refund !== undefined) setDiscountRefund(r.discount_refund === true);
        if (r.watermark_camera !== undefined) setWatermarkCamera(r.watermark_camera === true);
        if (r.anomaly_hours !== undefined) setAnomalyHours(String(r.anomaly_hours));
        if (r.attach_note) setAttachNote(String(r.attach_note));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!attachNote.trim()) {
      setError('附件说明（attachNote）必填');
      return;
    }
    setError('');
    try {
      await apiRaw.post('/api/subsidy/save-subsidy-rules', {
        attachCheck, snCheck, noPremium, addressRequired, priceDiffRefund, discountRefund,
        watermarkCamera, anomalyHours: Number(anomalyHours) || 24, attachNote: attachNote.trim(),
      });
      toast('订单规则已保存');
    } catch (err) {
      setError(errMsg(err));
    }
  };
  if (loading) return <div className="empty">正在加载订单规则…</div>;
  void rules;
  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h3 style={{ marginBottom: 12 }}>国补订单规则</h3>
      {error && <div className="error-box">{error}</div>}
      <form onSubmit={submit}>
        {[
          ['attachCheck', '附件检查', attachCheck, setAttachCheck],
          ['snCheck', '串码检查', snCheck, setSnCheck],
          ['noPremium', '不加价', noPremium, setNoPremium],
          ['addressRequired', '地址必填', addressRequired, setAddressRequired],
          ['priceDiffRefund', '差价退款', priceDiffRefund, setPriceDiffRefund],
          ['discountRefund', '折扣退款', discountRefund, setDiscountRefund],
          ['watermarkCamera', '水印相机', watermarkCamera, setWatermarkCamera],
        ].map(([key, label, val, setter]) => (
          <div className="field" key={key as string}>
            <label>
              <input
                type="checkbox"
                checked={val as boolean}
                onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)}
              />{' '}
              {label as string}
            </label>
          </div>
        ))}
        <div className="field">
          <label>异常时限（小时，1–8760）</label>
          <input className="input" type="number" min={1} max={8760} value={anomalyHours} onChange={(e) => setAnomalyHours(e.target.value)} />
        </div>
        <div className="field">
          <label>附件说明 *</label>
          <textarea className="textarea" value={attachNote} onChange={(e) => setAttachNote(e.target.value)} placeholder="附件要求说明" />
        </div>
        <div className="form-actions">
          <button className="btn btn-red" type="submit">保存规则</button>
        </div>
      </form>
      {toastNode}
    </div>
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
      .get<R>(`/api/subsidy/get-subsidy-stats${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined })}`)
      .then((r) => setStats(r))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, [props.storeId]);
  if (loading) return <div className="empty">正在加载统计…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="empty">暂无统计数据。</div>;
  const byStore = arrOf(stats, 'byStore', 'by_store');
  return (
    <div>
      <Stats
        items={[
          { label: '订单数', value: String(num(stats, 'orderCount', 'order_count')) },
          { label: '补贴总额', value: fmtMoney(num(stats, 'subsidyYuan', 'subsidy_cents')) },
          { label: '已到账', value: fmtMoney(num(stats, 'receivedYuan', 'received_cents')) },
          { label: '待结算', value: fmtMoney(num(stats, 'pendingYuan', 'pending_cents')) },
          { label: '客户实付', value: fmtMoney(num(stats, 'paidYuan', 'paid_cents')) },
        ]}
      />
      {byStore.length > 0 && (
        <Tbl
          cols={[
            { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
            { label: '订单数', render: (r) => String(num(r, 'order_count', 'orderCount')) },
            { label: '补贴总额', num: true, render: (r) => yuanOf(r, 'subsidy_cents', 'subsidyYuan') },
            { label: '已到账', num: true, render: (r) => yuanOf(r, 'received_cents', 'receivedYuan') },
          ]}
          rows={byStore}
        />
      )}
    </div>
  );
}

function SubsidyOrderEditForm(props: { order: R; onClose: () => void; onSaved: () => void }) {
  const o = props.order;
  const [customerName, setCustomerName] = useState(str(o, 'customer_name', 'customerName'));
  const [phone, setPhone] = useState(str(o, 'phone'));
  const [address, setAddress] = useState(str(o, 'address'));
  const [note, setNote] = useState(str(o, 'note'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/subsidy/update-subsidy-order', { orderId: str(o, 'id'), customerName, phone, address, note });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑国补订单 — ${str(o, 'order_no', 'orderNo')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted small" style={{ marginTop: 0 }}>只可改客户姓名/电话/地址/备注；金额与补贴不对请取消后重开（已到账的不能取消）。</p>
        <div className="form-grid">
          <div className="field">
            <label>客户姓名</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </div>
          <div className="field">
            <label>客户电话</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>地址</label>
          <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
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
