import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { asArray, fmtMoney, PRODUCT_CATEGORIES, type Product } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

function isSerialManaged(p: Product): boolean {
  return p.serialManaged === true || p.hasSerial === true;
}
function isActive(p: Product): boolean {
  if (typeof p.active === 'boolean') return p.active;
  if (typeof p.status === 'string') return p.status !== 'disabled' && p.status !== '停用';
  return true;
}
function unitPrice(p: Product): number {
  return typeof p.retailPrice === 'number' ? p.retailPrice : typeof p.price === 'number' ? p.price : 0;
}

interface FormState {
  name: string;
  spec: string;
  barcode: string;
  brand: string;
  category: string;
  costPrice: string;
  assessCostPrice: string;
  retailPrice: string;
  serialManaged: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  spec: '',
  barcode: '',
  brand: '',
  category: '手机',
  costPrice: '',
  assessCostPrice: '',
  retailPrice: '',
  serialManaged: false,
};

function toForm(p: Product): FormState {
  return {
    name: p.name || '',
    spec: p.spec || '',
    barcode: p.barcode || '',
    brand: p.brand || '',
    category: p.category || '手机',
    costPrice: typeof p.costPrice === 'number' ? String(p.costPrice) : '',
    assessCostPrice: typeof p.assessCostPrice === 'number' ? String(p.assessCostPrice) : '',
    retailPrice: String(unitPrice(p)),
    serialManaged: isSerialManaged(p),
  };
}

export default function ProductsPage() {
  const [search, setSearch] = useState('');
  const [list, setList] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Product | null>(null);
  const [creating, setCreating] = useState(false);
  const { toast, node: toastNode } = useToast();

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setError('');
    try {
      setList(asArray<Product>(await api.products(q)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '商品加载失败');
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

  const toggleActive = async (p: Product) => {
    const next = !isActive(p);
    try {
      await api.updateProduct(p.id, { active: next, status: next ? 'active' : 'disabled' });
      toast(next ? '已启用' : '已停用');
      await load(search.trim());
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  return (
    <div>
      <div className="toolbar">
        <h1 className="page-title" style={{ margin: 0 }}>商品</h1>
        <div className="spacer" />
        <input
          className="input"
          style={{ maxWidth: 260 }}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="搜索商品名称 / 条码"
        />
        <button className="btn btn-red" type="button" onClick={() => setCreating(true)}>
          新增商品
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {loading ? (
        <div className="empty">正在加载商品…</div>
      ) : list.length === 0 ? (
        <Empty text="暂无商品，点击右上角「新增商品」添加。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>商品名称</th>
                <th>规格</th>
                <th>条码</th>
                <th>品牌</th>
                <th>分类</th>
                <th className="num">成本价</th>
                <th className="num">零售价</th>
                <th>串号管理</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td className="bold">{p.name}</td>
                  <td>{p.spec || '—'}</td>
                  <td>{p.barcode || '—'}</td>
                  <td>{p.brand || '—'}</td>
                  <td>{p.category || '—'}</td>
                  <td className="num">{fmtMoney(p.costPrice)}</td>
                  <td className="num">{fmtMoney(unitPrice(p))}</td>
                  <td>{isSerialManaged(p) ? <span className="tag tag-red">IMEI</span> : '否'}</td>
                  <td>
                    {isActive(p) ? <span className="tag tag-green">在售</span> : <span className="tag">已停用</span>}
                  </td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setEditing(p)}>
                      编辑
                    </button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => void toggleActive(p)}>
                      {isActive(p) ? '停用' : '启用'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(creating || editing) && (
        <ProductForm
          initial={editing ? toForm(editing) : EMPTY_FORM}
          title={editing ? `编辑商品 — ${editing.name}` : '新增商品'}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={() => {
            setCreating(false);
            setEditing(null);
            toast(editing ? '商品已更新' : '商品已新增');
            void load(search.trim());
          }}
          editingId={editing?.id}
        />
      )}
      {toastNode}
    </div>
  );
}

function ProductForm(props: {
  initial: FormState;
  title: string;
  editingId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(props.initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('请填写商品名称');
      return;
    }
    const costPrice = Number(form.costPrice);
    const retailPrice = Number(form.retailPrice);
    if (!Number.isFinite(retailPrice) || retailPrice < 0) {
      setError('请填写正确的零售价');
      return;
    }
    if (form.costPrice !== '' && (!Number.isFinite(costPrice) || costPrice < 0)) {
      setError('请填写正确的成本价');
      return;
    }
    const assessCostPrice = form.assessCostPrice.trim() === '' ? null : Number(form.assessCostPrice);
    if (assessCostPrice !== null && (!Number.isFinite(assessCostPrice) || assessCostPrice < 0)) {
      setError('请填写正确的考核成本价（可留空）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = {
        name: form.name.trim(),
        spec: form.spec.trim(),
        barcode: form.barcode.trim(),
        brand: form.brand.trim(),
        category: form.category,
        costPrice: Number.isFinite(costPrice) ? costPrice : 0,
        assessCostPrice,
        retailPrice,
        serialManaged: form.serialManaged,
      };
      if (props.editingId) await api.updateProduct(props.editingId, body);
      else await api.createProduct(body);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={props.title} onClose={props.onClose} wide>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="pf-name">商品名称 *</label>
            <input id="pf-name" className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="如：iPhone 15 128G" />
          </div>
          <div className="field">
            <label htmlFor="pf-spec">规格</label>
            <input id="pf-spec" className="input" value={form.spec} onChange={(e) => set({ spec: e.target.value })} placeholder="如：128G 黑色" />
          </div>
          <div className="field">
            <label htmlFor="pf-barcode">条码</label>
            <input id="pf-barcode" className="input" value={form.barcode} onChange={(e) => set({ barcode: e.target.value })} placeholder="商品条码" />
          </div>
          <div className="field">
            <label htmlFor="pf-brand">品牌</label>
            <input id="pf-brand" className="input" value={form.brand} onChange={(e) => set({ brand: e.target.value })} placeholder="如：Apple" />
          </div>
          <div className="field">
            <label htmlFor="pf-category">分类</label>
            <select id="pf-category" className="select" value={form.category} onChange={(e) => set({ category: e.target.value })}>
              {PRODUCT_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pf-cost">成本价（元）</label>
            <input id="pf-cost" className="input" type="number" min={0} step="0.01" value={form.costPrice} onChange={(e) => set({ costPrice: e.target.value })} placeholder="0.00" />
          </div>
          <div className="field">
            <label htmlFor="pf-assess">考核成本价（元，留空=按实际成本）</label>
            <input id="pf-assess" className="input" type="number" min={0} step="0.01" value={form.assessCostPrice} onChange={(e) => set({ assessCostPrice: e.target.value })} placeholder="留空则按实际成本核算考核毛利" />
          </div>
          <div className="field">
            <label htmlFor="pf-retail">零售价（元） *</label>
            <input id="pf-retail" className="input" type="number" min={0} step="0.01" value={form.retailPrice} onChange={(e) => set({ retailPrice: e.target.value })} placeholder="0.00" />
          </div>
          <div className="field">
            <label>是否按串号（IMEI）管理</label>
            <div style={{ display: 'flex', gap: 16, padding: '9px 0' }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="radio" checked={form.serialManaged} onChange={() => set({ serialManaged: true })} /> 是
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="radio" checked={!form.serialManaged} onChange={() => set({ serialManaged: false })} /> 否
              </label>
            </div>
          </div>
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
