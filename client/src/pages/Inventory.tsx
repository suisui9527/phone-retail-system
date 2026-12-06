import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import api, {
  apiRaw,
  asArray,
  fmtMoney,
  type AuthUser,
  type Movement,
  type Product,
  type Purchase,
  type PurchaseReturnOrder,
  type ReturnOrder,
  type ReturnedSerial,
  type SerialTraceResult,
  type StockRow,
  type StocktakeDetail,
  type StocktakeOrder,
  type Store,
  type TransferOrder,
} from '../api';
import { Empty, Modal } from '../components/ui';

type SubTab = 'stock' | 'purchase' | 'transfer' | 'returns' | 'movements' | 'purchases' | 'trace' | 'types' | 'returned' | 'stale' | 'alerts';

function isSerialManaged(p: Product): boolean {
  return p.serialManaged === true || p.hasSerial === true;
}

/** 手机串码规范（与服务端统一校验一致）：去空白后恰好 15 位纯数字。 */
const SERIAL_RE = /^\d{15}$/;
function serialFormatOk(v: string): boolean {
  return SERIAL_RE.test(v.replace(/\s+/g, ''));
}

export default function InventoryPage(props: {
  stores: Store[];
  storeId: string;
  toast: (m: string) => void;
}) {
  const { stores, storeId, toast } = props;
  const [tab, setTab] = useState<SubTab>('stock');
  // 库存预警角标（第十五批）：按当前门店筛选口径的预警总数
  const [alertTotal, setAlertTotal] = useState(0);
  useEffect(() => {
    api
      .inventoryAlerts(storeId)
      .then((r) => setAlertTotal(r.totals?.total_alerts ?? 0))
      .catch(() => setAlertTotal(0));
  }, [storeId, tab]);
  // 采购/调拨/盘点需要一家具体门店；顶部选了「全部」时默认用第一家门店
  const concreteStoreId = storeId === 'all' ? (stores[0]?.id ?? '') : storeId;
  const concreteStore = stores.find((s) => s.id === concreteStoreId);

  return (
    <div>
      <h1 className="page-title">库存</h1>
      <p className="page-sub">
        {concreteStore ? `当前门店：${concreteStore.name}` : '暂无门店'}（顶部可切换门店）
      </p>
      <div className="tabs">
        <button type="button" className={tab === 'stock' ? 'active' : ''} onClick={() => setTab('stock')}>库存</button>
        <button type="button" className={tab === 'purchase' ? 'active' : ''} onClick={() => setTab('purchase')}>采购入库</button>
        <button type="button" className={tab === 'transfer' ? 'active' : ''} onClick={() => setTab('transfer')}>门店调拨</button>
        <button type="button" className={tab === 'returns' ? 'active' : ''} onClick={() => setTab('returns')}>退库单</button>
        <button type="button" className={tab === 'movements' ? 'active' : ''} onClick={() => setTab('movements')}>流水台账</button>
        <button type="button" className={tab === 'purchases' ? 'active' : ''} onClick={() => setTab('purchases')}>入库单</button>
        <button type="button" className={tab === 'trace' ? 'active' : ''} onClick={() => setTab('trace')}>串码轨迹</button>
        <button type="button" className={tab === 'types' ? 'active' : ''} onClick={() => setTab('types')}>机器类型</button>
        <button type="button" className={tab === 'returned' ? 'active' : ''} onClick={() => setTab('returned')}>退货机转库存</button>
        <button type="button" className={tab === 'stale' ? 'active' : ''} onClick={() => setTab('stale')}>库龄积压</button>
        <button type="button" className={tab === 'alerts' ? 'active' : ''} onClick={() => setTab('alerts')}>
          库存预警{alertTotal > 0 ? <span className="tag tag-red" style={{ marginLeft: 6 }}>{alertTotal}</span> : null}
        </button>
      </div>

      {tab === 'stock' && <StockTab storeId={storeId} concreteStoreId={concreteStoreId} toast={toast} />}
      {tab === 'purchase' && (
        <PurchaseTab storeId={concreteStoreId} stores={stores} toast={toast} />
      )}
      {tab === 'transfer' && (
        <TransferTab stores={stores} fromStoreId={concreteStoreId} toast={toast} />
      )}
      {tab === 'returns' && (
        <ReturnsTab stores={stores} fromStoreId={concreteStoreId} toast={toast} />
      )}
      {tab === 'movements' && <MovementsTab storeId={storeId} />}
      {tab === 'purchases' && (
        <div>
          <PurchasesTab storeId={storeId} toast={toast} />
          <PurchaseReturnsSection stores={stores} toast={toast} />
          <PriceAdjustSection stores={stores} toast={toast} />
          <StoreRequestsSection stores={stores} toast={toast} />
        </div>
      )}
      {tab === 'trace' && <SerialTraceTab />}
      {tab === 'types' && <UnitTypesTab storeId={concreteStoreId} toast={toast} />}
      {tab === 'returned' && <ReturnedSerialsTab storeId={storeId} toast={toast} />}
      {tab === 'stale' && <StaleTab toast={toast} />}
      {tab === 'alerts' && <AlertsTab stores={stores} storeId={storeId} toast={toast} />}
    </div>
  );
}

/* ---------------- 库存列表 + 盘点 ---------------- */

function StockTab(props: { storeId: string; concreteStoreId: string; toast: (m: string) => void }) {
  const [rows, setRows] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [takeRow, setTakeRow] = useState<StockRow | null>(null);
  const [takeQty, setTakeQty] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(asArray<StockRow>(await api.stock(props.storeId)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '库存加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const doStocktake = async (e: FormEvent) => {
    e.preventDefault();
    if (!takeRow) return;
    const qty = Number(takeQty);
    if (!Number.isFinite(qty) || qty < 0) {
      setError('请输入正确的盘点数量');
      return;
    }
    setBusy(true);
    try {
      await api.stocktake({ storeId: props.concreteStoreId, productId: takeRow.productId, qty });
      props.toast('盘点已提交');
      setTakeRow(null);
      setTakeQty('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '盘点失败');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="empty">正在加载库存…</div>;
  if (error) return <div className="error-box">{error}</div>;

  return (
    <>
      {rows.length === 0 ? (
        <Empty text="暂无库存，请先采购入库。" />
      ) : (
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>商品</th>
              <th>规格</th>
              <th>门店</th>
              <th className="num">在库数量</th>
              <th>串码</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const serial = (r.serials?.length ?? 0) > 0;
              return (
                <tr key={`${r.productId}-${r.storeId || ''}-${i}`}>
                  <td className="bold">{r.productName || r.productId}</td>
                  <td>{r.spec || '—'}</td>
                  <td>{r.storeName || '—'}</td>
                  <td className="num">{serial ? `${r.serials!.length} 台` : `${r.qty} 件`}</td>
                  <td className="small muted">
                    {serial ? r.serials!.join('、') : '—'}
                  </td>
                  <td>
                    {serial ? (
                      <span className="muted small">串号商品不盘点</span>
                    ) : (
                      <button
                        className="btn btn-sm"
                        type="button"
                        onClick={() => {
                          setTakeRow(r);
                          setTakeQty(String(r.qty));
                        }}
                      >
                        盘点
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}

      {takeRow && (
        <Modal title={`盘点 — ${takeRow.productName || takeRow.productId}`} onClose={() => setTakeRow(null)}>
          <form onSubmit={doStocktake}>
            <p className="muted" style={{ marginTop: 0 }}>
              当前在库 {takeRow.qty} 件，请输入实盘数量。
            </p>
            <div className="field">
              <label htmlFor="take-qty">实盘数量</label>
              <input
                id="take-qty"
                className="input"
                type="number"
                min={0}
                value={takeQty}
                onChange={(e) => setTakeQty(e.target.value)}
              />
            </div>
            <div className="form-actions">
              <button className="btn" type="button" onClick={() => setTakeRow(null)}>
                取消
              </button>
              <button className="btn btn-red" type="submit" disabled={busy}>
                {busy ? '提交中…' : '确认盘点'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <StocktakeOrdersSection storeId={props.concreteStoreId} toast={props.toast} onChanged={() => void load()} />
    </>
  );
}

/* ---------------- 采购入库 ---------------- */

interface PurchaseRow {
  key: string;
  productId: string;
  qty: string;
  costPrice: string;
  serials: string[];
}

function PurchaseTab(props: { storeId: string; stores: Store[]; toast: (m: string) => void }) {
  const [mode, setMode] = useState<'normal' | 'batch'>('normal');
  const [auth, setAuth] = useState<AuthUser | null>(null);
  const [selStoreId, setSelStoreId] = useState(props.storeId);
  const touchedRef = useRef(false);

  useEffect(() => {
    api
      .authState()
      .then((s) => setAuth(s.user || null))
      .catch(() => setAuth(null));
  }, []);

  // 可选门店范围：商户管理员 = 全部门店；门店账号 = 本店 + 额外授权门店（第七批字段，未下发时只有本店）
  const options = useMemo(() => {
    if (auth?.role === 'store_admin') {
      const extra = ((auth as unknown as { extraStoreIds?: string[] }).extraStoreIds || []) as string[];
      const allowed = new Set<string>([auth.storeId || '', ...extra].filter(Boolean));
      const scoped = props.stores.filter((s) => allowed.has(s.id));
      if (scoped.length) return scoped;
      return props.stores.filter((s) => s.id === props.storeId);
    }
    return props.stores;
  }, [auth, props.stores, props.storeId]);

  // 默认跟随页面顶部门店切换器；用户在表单里手动改选后不再被切换器覆盖
  useEffect(() => {
    if (touchedRef.current) return;
    if (options.some((o) => o.id === props.storeId)) setSelStoreId(props.storeId);
    else if (options.length) setSelStoreId(options[0].id);
  }, [options, props.storeId]);

  const selStore = options.find((s) => s.id === selStoreId) || props.stores.find((s) => s.id === selStoreId);
  const effectiveStoreId = selStore?.id || selStoreId;

  return (
    <div>
      <div className="form-grid" style={{ marginBottom: 12 }}>
        <div className="field">
          <label htmlFor="pur-store">入库门店（本单落库门店，可逐单改选）</label>
          <select
            id="pur-store"
            className="select"
            value={effectiveStoreId}
            onChange={(e) => {
              touchedRef.current = true;
              setSelStoreId(e.target.value);
            }}
          >
            {options.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={mode === 'normal' ? 'active' : ''} onClick={() => setMode('normal')}>普通入库</button>
        <button type="button" className={mode === 'batch' ? 'active' : ''} onClick={() => setMode('batch')}>批量入库</button>
      </div>
      {mode === 'normal' ? (
        <NormalPurchaseTab storeId={effectiveStoreId} storeName={selStore?.name || ''} toast={props.toast} />
      ) : (
        <BatchPurchase storeId={effectiveStoreId} storeName={selStore?.name || ''} toast={props.toast} />
      )}
    </div>
  );
}

function NormalPurchaseTab(props: { storeId: string; storeName: string; toast: (m: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [supplier, setSupplier] = useState('');
  const [remark, setRemark] = useState('');
  const [rows, setRows] = useState<PurchaseRow[]>([
    { key: 'r1', productId: '', qty: '1', costPrice: '', serials: [''] },
  ]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .products('')
      .then((list) => setProducts(asArray<Product>(list)))
      .catch(() => setProducts([]));
  }, []);

  const productOf = (id: string) => products.find((p) => p.id === id);

  const setRow = (key: string, patch: Partial<PurchaseRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const setSerial = (key: string, idx: number, value: string) =>
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const serials = [...r.serials];
        serials[idx] = value;
        return { ...r, serials };
      }),
    );

  const addRow = () =>
    setRows((prev) => [
      ...prev,
      { key: `r${Date.now()}`, productId: '', qty: '1', costPrice: '', serials: [''] },
    ]);

  const totalCost = rows.reduce(
    (s, r) => s + (Number(r.qty) || 0) * (Number(r.costPrice) || 0),
    0,
  );

  // 输入即时校验：格式不对、或与别的行重复的串码输入框标红
  const serialCounts = new Map<string, number>();
  for (const r of rows) {
    for (const s of r.serials) {
      const k = s.replace(/\s+/g, '');
      if (k) serialCounts.set(k, (serialCounts.get(k) || 0) + 1);
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!props.storeId) {
      setError('请先在「管理」中新增一家门店');
      return;
    }
    const items: { productId: string; qty: number; costPrice: number; serials: string[] }[] = [];
    const allSerials: string[] = [];
    for (const r of rows) {
      const p = productOf(r.productId);
      if (!p) {
        setError('请为每一行选择商品');
        return;
      }
      const qty = Math.floor(Number(r.qty) || 0);
      if (qty <= 0) {
        setError(`「${p.name}」的数量不正确`);
        return;
      }
      const costPrice = Number(r.costPrice);
      if (!Number.isFinite(costPrice) || costPrice < 0) {
        setError(`「${p.name}」的进价不正确`);
        return;
      }
      let serials: string[] = [];
      if (isSerialManaged(p)) {
        serials = r.serials.map((s) => s.trim()).filter(Boolean);
        if (serials.length !== qty) {
          setError(`「${p.name}」是串号商品，需逐行贴 ${qty} 个 IMEI（已填 ${serials.length} 个）`);
          return;
        }
        const badSerial = serials.find((x) => !serialFormatOk(x));
        if (badSerial) {
          setError(`串码 ${badSerial} 不合格：手机串码必须是 15 位纯数字`);
          return;
        }
        allSerials.push(...serials);
      }
      items.push({ productId: p.id, qty, costPrice, serials });
    }
    const dupSerial = allSerials.find((x, i) => allSerials.indexOf(x) !== i);
    if (dupSerial) {
      setError(`串码 ${dupSerial} 在本次提交中重复`);
      return;
    }
    if (items.length === 0) {
      setError('请至少添加一行商品');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await api.createPurchase({
        storeId: props.storeId,
        supplier: supplier.trim(),
        remark: remark.trim(),
        items,
      });
      props.toast((created as { pending?: boolean }).pending ? '已提交，等待商户管理员审核入库' : '采购入库成功');
      setRows([{ key: `r${Date.now()}`, productId: '', qty: '1', costPrice: '', serials: [''] }]);
      setSupplier('');
      setRemark('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '入库失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="hint">
        串号商品（手机等整机）请逐行贴 IMEI；非串号商品按数量入库。
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="form-grid">
        <div className="field">
          <label htmlFor="pur-supplier">供应商</label>
          <input
            id="pur-supplier"
            className="input"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="供应商名称"
          />
        </div>
        <div className="field">
          <label htmlFor="pur-remark">备注</label>
          <input
            id="pur-remark"
            className="input"
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            placeholder="备注（可选）"
          />
        </div>
      </div>

      {rows.map((r, idx) => {
        const p = productOf(r.productId);
        const serial = p ? isSerialManaged(p) : false;
        const qtyNum = Math.max(0, Math.floor(Number(r.qty) || 0));
        return (
          <div className="card" key={r.key} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
              <span className="bold">第 {idx + 1} 行</span>
              {rows.length > 1 && (
                <button
                  className="btn btn-sm btn-ghost red"
                  type="button"
                  onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                >
                  删除本行
                </button>
              )}
            </div>
            <div className="form-grid">
              <div className="field">
                <label>商品</label>
                <select
                  className="select"
                  value={r.productId}
                  onChange={(e) => {
                    const np = productOf(e.target.value);
                    setRow(r.key, {
                      productId: e.target.value,
                      costPrice:
                        np && typeof np.costPrice === 'number' ? String(np.costPrice) : r.costPrice,
                      serials: np && isSerialManaged(np) ? Array.from({ length: qtyNum || 1 }, () => '') : [''],
                    });
                  }}
                >
                  <option value="">请选择商品</option>
                  {products.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                      {x.spec ? ` · ${x.spec}` : ''}
                      {isSerialManaged(x) ? '（串码）' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>数量</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={r.qty}
                  onChange={(e) => {
                    const q = Math.max(0, Math.floor(Number(e.target.value) || 0));
                    setRow(r.key, {
                      qty: e.target.value,
                      serials:
                        p && isSerialManaged(p)
                          ? Array.from({ length: Math.max(q, 1) }, (_, i) => r.serials[i] || '')
                          : r.serials,
                    });
                  }}
                />
              </div>
              <div className="field">
                <label>进价（元 / 件）</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="0.01"
                  value={r.costPrice}
                  onChange={(e) => setRow(r.key, { costPrice: e.target.value })}
                  placeholder="0.00"
                />
              </div>
              <div className="field">
                <label>小计</label>
                <div style={{ padding: '9px 0' }} className="bold">
                  {fmtMoney((Number(r.qty) || 0) * (Number(r.costPrice) || 0))}
                </div>
              </div>
            </div>
            {serial && (
              <div className="field">
                <label>逐行贴 IMEI（{qtyNum} 台）</label>
                <div className="serial-inputs">
                  {Array.from({ length: Math.max(qtyNum, 1) }, (_, i) => {
                    const sv = r.serials[i] || '';
                    const sBad =
                      sv.trim() !== '' &&
                      (!serialFormatOk(sv) || (serialCounts.get(sv.replace(/\s+/g, '')) || 0) > 1);
                    return (
                      <input
                        key={i}
                        className="input"
                        value={sv}
                        style={sBad ? { borderColor: '#e5484d', background: '#fff5f5' } : undefined}
                        onChange={(e) => setSerial(r.key, i, e.target.value)}
                        placeholder={`第 ${i + 1} 台 IMEI（15 位数字）`}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn" type="button" onClick={addRow}>
          + 添加一行
        </button>
        <span className="bold">总成本：{fmtMoney(totalCost)}</span>
        <div className="spacer" style={{ flex: 1 }} />
        <button className="btn btn-red" type="submit" disabled={busy || !props.storeId}>
          {busy ? '入库中…' : `确认入库到「${props.storeName || '未选门店'}」`}
        </button>
      </div>
    </form>
  );
}

/* ---------------- 采购批量入库（扫码枪 / Excel·CSV） ----------------
 * 两个子模式只负责把串码整理成明细，最终统一调 api.createPurchase
 * （POST /purchases）落库：serials 建档与逐台 stock_movements 和普通入库完全一致。
 * 提交前用 api.checkSerials 预检已建档串码并剔除，避免整单被服务端整单拒绝。 */

interface BatchGroup {
  key: string;
  productId: string;
  costPrice: string;
  serials: string[];
  draft: string;
}

interface FileGroup {
  key: string;
  productId: string;
  productName: string;
  costPrice: number;
  serials: string[];
  serialManaged: boolean;
  rows: number;
}

function splitSerialText(text: string): string[] {
  return text
    .split(/[\s,，;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function BatchPurchase(props: { storeId: string; storeName: string; toast: (m: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [supplier, setSupplier] = useState('');
  const [remark, setRemark] = useState('');
  const [subMode, setSubMode] = useState<'scan' | 'file'>('scan');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /* ---- 扫码模式 ---- */
  const [groups, setGroups] = useState<BatchGroup[]>([
    { key: 'g1', productId: '', costPrice: '', serials: [], draft: '' },
  ]);
  const [dupSkipped, setDupSkipped] = useState(0);
  const [existSkipped, setExistSkipped] = useState(0);
  const [existList, setExistList] = useState<{ serial: string; status: string }[]>([]);
  const [invalidSkipped, setInvalidSkipped] = useState(0);
  const [invalidList, setInvalidList] = useState<string[]>([]);

  /* ---- 文件模式 ---- */
  const [fileGroups, setFileGroups] = useState<FileGroup[]>([]);
  const [fileUnmatched, setFileUnmatched] = useState<{ serial: string; name: string }[]>([]);
  const [fileDup, setFileDup] = useState<string[]>([]);
  const [fileInvalid, setFileInvalid] = useState<string[]>([]);
  const [fileExisting, setFileExisting] = useState<{ serial: string; status: string }[]>([]);
  const [fileParsed, setFileParsed] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parsing, setParsing] = useState(false);

  useEffect(() => {
    api
      .products('')
      .then((list) => setProducts(asArray<Product>(list)))
      .catch(() => setProducts([]));
  }, []);

  const productOf = (id: string) => products.find((p) => p.id === id);
  const serialProducts = products.filter((p) => isSerialManaged(p));
  const scanTotal = groups.reduce((s, g) => s + g.serials.length, 0);
  const scanCost = groups.reduce(
    (s, g) => s + g.serials.length * (Number(g.costPrice) || 0),
    0,
  );

  const checkExisting = async (list: string[]) => {
    try {
      const res = await api.checkSerials(list);
      const bad = res.existing || [];
      if (!bad.length) return;
      const badSet = new Set(bad.map((b) => b.serial));
      setGroups((prev) =>
        prev.map((g) => ({ ...g, serials: g.serials.filter((x) => !badSet.has(x)) })),
      );
      setExistSkipped((n) => n + bad.length);
      setExistList((prev) => [...prev, ...bad]);
    } catch {
      /* 预检失败不阻塞：提交时服务端仍会整单校验 */
    }
  };

  const addSerialsToGroup = (groupKey: string, rawList: string[]) => {
    const cleaned = rawList.map((x) => x.trim()).filter(Boolean);
    if (!cleaned.length) return;
    const seen = new Set<string>();
    for (const g of groups) for (const x of g.serials) seen.add(x);
    const fresh: string[] = [];
    let dup = 0;
    for (const x of cleaned) {
      if (seen.has(x)) dup += 1;
      else {
        seen.add(x);
        fresh.push(x);
      }
    }
    if (dup) setDupSkipped((n) => n + dup);
    if (!fresh.length) return;
    // 格式即时校验：不是 15 位纯数字的当场剔除并红字计数，不进列表
    const valid: string[] = [];
    const invalid: string[] = [];
    for (const x of fresh) (SERIAL_RE.test(x) ? valid : invalid).push(x);
    if (invalid.length) {
      setInvalidSkipped((n) => n + invalid.length);
      setInvalidList((prev) => [...prev, ...invalid]);
    }
    if (!valid.length) return;
    setGroups((prev) =>
      prev.map((g) => (g.key === groupKey ? { ...g, serials: [...g.serials, ...valid] } : g)),
    );
    void checkExisting(valid);
  };

  const setGroup = (key: string, patch: Partial<BatchGroup>) =>
    setGroups((prev) => prev.map((g) => (g.key === key ? { ...g, ...patch } : g)));

  const removeSerial = (groupKey: string, serial: string) =>
    setGroups((prev) =>
      prev.map((g) =>
        g.key === groupKey ? { ...g, serials: g.serials.filter((x) => x !== serial) } : g,
      ),
    );

  const submitItems = async (
    items: { productId: string; qty: number; costPrice: number; serials: string[] }[],
  ) => {
    if (!props.storeId) {
      setError('请先在「管理」中新增一家门店');
      return;
    }
    if (!items.length) {
      setError('没有可入库的明细');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await api.createPurchase({
        storeId: props.storeId,
        supplier: supplier.trim(),
        remark: remark.trim(),
        items,
      });
      props.toast((created as { pending?: boolean }).pending ? '已提交，等待商户管理员审核入库' : '批量入库成功');
      setGroups([{ key: `g${Date.now()}`, productId: '', costPrice: '', serials: [], draft: '' }]);
      setDupSkipped(0);
      setExistSkipped(0);
      setExistList([]);
      setInvalidSkipped(0);
      setInvalidList([]);
      setFileGroups([]);
      setFileParsed(false);
      setFileName('');
      setSupplier('');
      setRemark('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '入库失败');
    } finally {
      setBusy(false);
    }
  };

  const submitScan = async (e: FormEvent) => {
    e.preventDefault();
    const items: { productId: string; qty: number; costPrice: number; serials: string[] }[] = [];
    for (let i = 0; i < groups.length; i += 1) {
      const g = groups[i];
      if (!g.productId && g.serials.length === 0) continue;
      if (!g.productId) {
        setError(`第 ${i + 1} 组已扫了 ${g.serials.length} 台，还没选商品`);
        return;
      }
      if (g.serials.length === 0) {
        setError(`第 ${i + 1} 组已选商品但还没扫码`);
        return;
      }
      const costPrice = Number(g.costPrice);
      if (!Number.isFinite(costPrice) || costPrice < 0) {
        setError(`第 ${i + 1} 组的进价不正确`);
        return;
      }
      items.push({ productId: g.productId, qty: g.serials.length, costPrice, serials: g.serials });
    }
    await submitItems(items);
  };

  /* ---- 文件模式 ---- */
  const matchProduct = (name: string): Product | undefined => {
    if (!name) return undefined;
    const flat = (v: string) => v.replace(/\s+/g, '');
    return (
      products.find((p) => p.name === name) ||
      products.find((p) => `${p.name} ${p.spec || ''}`.trim() === name) ||
      products.find((p) => flat(p.name) === flat(name))
    );
  };

  const processRows = async (rows: string[][]) => {
    const SERIAL_KEYS = ['串码', 'imei', '序列号', '串号'];
    const NAME_KEYS = ['商品名称', '商品', '型号', '名称'];
    const COST_KEYS = ['成本价', '进价', '成本'];
    let serialIdx = 0;
    let nameIdx = 1;
    let costIdx = 2;
    let start = 0;
    if (rows.length) {
      const header = rows[0].map((c) => c.toLowerCase());
      const find = (keys: string[]) =>
        header.findIndex((h) => keys.some((k) => h.includes(k)));
      const si = find(SERIAL_KEYS);
      const ni = find(NAME_KEYS);
      const ci = find(COST_KEYS);
      if (si >= 0 || ni >= 0) {
        serialIdx = si >= 0 ? si : 0;
        nameIdx = ni >= 0 ? ni : 1;
        costIdx = ci;
        start = 1;
      }
    }
    const unmatched: { serial: string; name: string }[] = [];
    const dupInFile: string[] = [];
    const invalidInFile: string[] = [];
    const seen = new Set<string>();
    const groupMap = new Map<string, FileGroup>();
    let seq = 0;
    for (let i = start; i < rows.length; i += 1) {
      const r = rows[i];
      const serial = (r[serialIdx] || '').replace(/\s+/g, '');
      const name = (r[nameIdx] || '').trim();
      const costRaw = costIdx >= 0 ? String(r[costIdx] || '').replace(/[¥元,\s]/g, '') : '';
      const costNum = Number(costRaw);
      const cp = Number.isFinite(costNum) && costNum > 0 ? Math.round(costNum * 100) / 100 : 0;
      if (!serial) continue;
      if (!SERIAL_RE.test(serial)) {
        invalidInFile.push(serial);
        continue;
      }
      if (seen.has(serial)) {
        dupInFile.push(serial);
        continue;
      }
      seen.add(serial);
      const p = matchProduct(name);
      if (!p) {
        unmatched.push({ serial, name });
        continue;
      }
      const gk = `${p.id}|${cp}`;
      let g = groupMap.get(gk);
      if (!g) {
        seq += 1;
        g = {
          key: `f${seq}`,
          productId: p.id,
          productName: p.name,
          costPrice: cp,
          serials: [],
          serialManaged: isSerialManaged(p),
          rows: 0,
        };
        groupMap.set(gk, g);
      }
      g.rows += 1;
      if (g.serialManaged) g.serials.push(serial);
    }
    const allSerials = [...groupMap.values()].flatMap((g) => g.serials);
    let existing: { serial: string; status: string }[] = [];
    if (allSerials.length) {
      try {
        existing = (await api.checkSerials(allSerials)).existing || [];
      } catch {
        existing = [];
      }
    }
    if (existing.length) {
      const badSet = new Set(existing.map((x) => x.serial));
      for (const g of groupMap.values()) {
        const before = g.serials.length;
        g.serials = g.serials.filter((x) => !badSet.has(x));
        g.rows -= before - g.serials.length;
      }
    }
    setFileGroups([...groupMap.values()].filter((g) => g.rows > 0));
    setFileUnmatched(unmatched);
    setFileDup(dupInFile);
    setFileInvalid(invalidInFile);
    setFileExisting(existing);
    setFileParsed(true);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setParsing(true);
    setError('');
    setFileName(file.name);
    try {
      let rows: string[][] = [];
      if (/\.csv$/i.test(file.name)) {
        const text = await file.text();
        rows = text
          .replace(/^﻿/, '')
          .split(/\r?\n/)
          .map((line) => line.split(/[,，;\t]/).map((c) => c.trim()))
          .filter((r) => r.some((c) => c !== ''));
      } else if (/\.xlsx?$/i.test(file.name)) {
        const XLSX = await import('xlsx');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const raw = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true }) as unknown[][];
        rows = raw
          .map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? '' : String(c).trim())) : []))
          .filter((r) => r.some((c) => c !== ''));
      } else {
        setError('只支持 .csv / .xlsx / .xls 文件');
        return;
      }
      if (!rows.length) {
        setError('文件里没有读到数据行');
        return;
      }
      await processRows(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : '文件解析失败');
    } finally {
      setParsing(false);
    }
  };

  const downloadTemplate = () => {
    const csv = '串码,商品名称,成本价\n868123456789012,示例商品名称,1999\n';
    const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '批量入库模板.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const submitFile = async () => {
    const items = fileGroups.map((g) =>
      g.serialManaged
        ? { productId: g.productId, qty: g.serials.length, costPrice: g.costPrice, serials: g.serials }
        : { productId: g.productId, qty: g.rows, costPrice: g.costPrice, serials: [] as string[] },
    );
    await submitItems(items);
  };

  const fileTotal = fileGroups.reduce((s, g) => s + g.rows, 0);
  const fileCost = fileGroups.reduce((s, g) => s + g.rows * g.costPrice, 0);

  return (
    <div>
      <div className="hint">
        批量入库只做串码整理，最终仍走采购入库同一套落库（建档 + 逐台流水）。
        扫码枪模式只针对串号商品；文件模式三列：串码、商品名称、成本价（可选）。
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="form-grid">
        <div className="field">
          <label htmlFor="bp-supplier">供应商</label>
          <input
            id="bp-supplier"
            className="input"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="供应商名称（可空）"
          />
        </div>
        <div className="field">
          <label htmlFor="bp-remark">备注</label>
          <input
            id="bp-remark"
            className="input"
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            placeholder="备注（可选）"
          />
        </div>
      </div>
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={subMode === 'scan' ? 'active' : ''} onClick={() => setSubMode('scan')}>扫码枪</button>
        <button type="button" className={subMode === 'file' ? 'active' : ''} onClick={() => setSubMode('file')}>Excel / CSV 上传</button>
      </div>

      {subMode === 'scan' && (
        <form onSubmit={submitScan}>
          {(dupSkipped > 0 || existSkipped > 0 || invalidSkipped > 0) && (
            <div className="error-box" style={{ marginBottom: 12 }}>
              {invalidSkipped > 0 && (
                <div>
                  已跳过格式不合格的串码 {invalidSkipped} 个（须为 15 位纯数字）：
                  {invalidList.join('、')}
                </div>
              )}
              {dupSkipped > 0 && <div>本次已跳过重复扫码 {dupSkipped} 个（已在本次列表中）。</div>}
              {existSkipped > 0 && (
                <div>
                  已跳过系统中已存在的串码 {existSkipped} 个：
                  {existList.map((x) => x.serial).join('、')}
                </div>
              )}
            </div>
          )}
          {groups.map((g, idx) => {
            const p = productOf(g.productId);
            return (
              <div className="card" key={g.key} style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                  <span className="bold">商品组 {idx + 1} · 已扫 {g.serials.length} 台</span>
                  {groups.length > 1 && (
                    <button
                      className="btn btn-sm btn-ghost red"
                      type="button"
                      onClick={() => setGroups((prev) => prev.filter((x) => x.key !== g.key))}
                    >
                      删除本组
                    </button>
                  )}
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>商品（仅串号商品）</label>
                    <select
                      className="select"
                      value={g.productId}
                      onChange={(e) => {
                        const np = productOf(e.target.value);
                        setGroup(g.key, {
                          productId: e.target.value,
                          costPrice:
                            np && typeof np.costPrice === 'number' && !g.costPrice
                              ? String(np.costPrice)
                              : g.costPrice,
                        });
                      }}
                    >
                      <option value="">请选择商品</option>
                      {serialProducts.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                          {x.spec ? ` · ${x.spec}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>统一进价（元 / 台）</label>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step="0.01"
                      value={g.costPrice}
                      onChange={(e) => setGroup(g.key, { costPrice: e.target.value })}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="field">
                    <label>扫码框（回车确认，可整列粘贴）</label>
                    <input
                      className="input"
                      value={g.draft}
                      autoFocus={idx === 0}
                      onChange={(e) => setGroup(g.key, { draft: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addSerialsToGroup(g.key, splitSerialText(g.draft));
                          setGroup(g.key, { draft: '' });
                        }
                      }}
                      onPaste={(e) => {
                        const text = e.clipboardData.getData('text');
                        if (/[\n\r,，;；\t]/.test(text)) {
                          e.preventDefault();
                          addSerialsToGroup(g.key, splitSerialText(text));
                          setGroup(g.key, { draft: '' });
                        }
                      }}
                      placeholder={p ? `对着「${p.name}」连续扫码` : '先选商品，再连续扫码'}
                    />
                  </div>
                </div>
                {g.serials.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {g.serials.map((x) => (
                      <span
                        key={x}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          border: '1px solid var(--border, #ddd)', borderRadius: 999,
                          padding: '2px 6px 2px 10px', fontSize: 13,
                        }}
                      >
                        {x}
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost red"
                          style={{ padding: '0 4px' }}
                          onClick={() => removeSerial(g.key, x)}
                          aria-label={`删除串码 ${x}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              className="btn"
              type="button"
              onClick={() =>
                setGroups((prev) => [
                  ...prev,
                  { key: `g${Date.now()}`, productId: '', costPrice: '', serials: [], draft: '' },
                ])
              }
            >
              + 换商品继续扫
            </button>
            <span className="bold">合计 {scanTotal} 台 · 总成本：{fmtMoney(scanCost)}</span>
            <div className="spacer" style={{ flex: 1 }} />
            <button className="btn btn-red" type="submit" disabled={busy || !props.storeId || scanTotal === 0}>
              {busy ? '入库中…' : `确认入库到「${props.storeName || '未选门店'}」`}
            </button>
          </div>
        </form>
      )}

      {subMode === 'file' && (
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <label className="btn" style={{ cursor: 'pointer' }}>
              {parsing ? '解析中…' : '选择 Excel / CSV 文件'}
              <input type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} onChange={onFile} />
            </label>
            <button className="btn" type="button" onClick={downloadTemplate}>下载模板（CSV）</button>
            {fileName && <span className="muted small">{fileName}</span>}
          </div>
          {fileParsed && (
            <div>
              <p className="bold" style={{ marginTop: 0 }}>
                预览：共 {fileTotal} 台 · 总成本 {fmtMoney(fileCost)}（问题行已自动剔除，确认后一张入库单）
              </p>
              {fileGroups.length === 0 && <Empty text="没有可入库的行，请检查文件内容。" />}
              {fileGroups.map((g) => (
                <div className="card" key={g.key} style={{ marginBottom: 10, padding: '10px 14px' }}>
                  <span className="bold">{g.productName}</span>
                  <span className="muted small">
                    {' '}· {g.rows} 台 · 进价 {fmtMoney(g.costPrice)} · 小计 {fmtMoney(g.rows * g.costPrice)}
                    {g.serialManaged ? '' : ' · 非串号商品：按行数计数量，串码不建档'}
                  </span>
                </div>
              ))}
              {fileInvalid.length > 0 && (
                <div className="error-box" style={{ marginTop: 10 }}>
                  <div className="bold">串码格式不合格（{fileInvalid.length} 个，已剔除；须为 15 位纯数字）</div>
                  <div className="small">{fileInvalid.slice(0, 50).join('、')}{fileInvalid.length > 50 ? '…' : ''}</div>
                </div>
              )}
              {fileUnmatched.length > 0 && (
                <div className="error-box" style={{ marginTop: 10 }}>
                  <div className="bold">未匹配到商品（{fileUnmatched.length} 行，已剔除）</div>
                  {fileUnmatched.slice(0, 50).map((x, i) => (
                    <div key={i} className="small">{x.serial}（商品名：{x.name || '空'}）</div>
                  ))}
                  {fileUnmatched.length > 50 && <div className="small">…其余 {fileUnmatched.length - 50} 行略</div>}
                </div>
              )}
              {fileDup.length > 0 && (
                <div className="error-box" style={{ marginTop: 10 }}>
                  <div className="bold">文件内重复串码（{fileDup.length} 个，已剔除）</div>
                  <div className="small">{fileDup.slice(0, 50).join('、')}{fileDup.length > 50 ? '…' : ''}</div>
                </div>
              )}
              {fileExisting.length > 0 && (
                <div className="error-box" style={{ marginTop: 10 }}>
                  <div className="bold">系统中已存在的串码（{fileExisting.length} 个，已剔除）</div>
                  <div className="small">
                    {fileExisting.slice(0, 50).map((x) => `${x.serial}（${x.status === 'sold' ? '已售出' : '已在库'}）`).join('、')}
                    {fileExisting.length > 50 ? '…' : ''}
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14 }}>
                <div className="spacer" style={{ flex: 1 }} />
                <button
                  className="btn btn-red"
                  type="button"
                  disabled={busy || !props.storeId || fileGroups.length === 0}
                  onClick={() => void submitFile()}
                >
                  {busy ? '入库中…' : `确认入库到「${props.storeName || '未选门店'}」`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- 门店调拨 ---------------- */

function TransferTab(props: { stores: Store[]; fromStoreId: string; toast: (m: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [stockRows, setStockRows] = useState<StockRow[]>([]);
  const [productId, setProductId] = useState('');
  const [toStoreId, setToStoreId] = useState('');
  const [qty, setQty] = useState('1');
  const [serial, setSerial] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [listKey, setListKey] = useState(0);

  useEffect(() => {
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
  }, []);
  useEffect(() => {
    if (!props.fromStoreId) return;
    api.stock(props.fromStoreId).then((l) => setStockRows(asArray<StockRow>(l))).catch(() => setStockRows([]));
  }, [props.fromStoreId]);

  const inStock = useMemo(() => stockRows.filter((r) => r.qty > 0 || (r.serials?.length ?? 0) > 0), [stockRows]);
  const selected = products.find((p) => p.id === productId);
  const selectedStock = stockRows.find((r) => r.productId === productId);
  const isSerialProduct = selected ? isSerialManaged(selected) : false;
  const availableQty = isSerialProduct
    ? selectedStock?.serials?.length ?? 0
    : selectedStock?.qty ?? 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!props.fromStoreId || !selected) {
      setError('请选择要调拨的商品');
      return;
    }
    if (!toStoreId || toStoreId === props.fromStoreId) {
      setError('请选择调入门店（不能与调出门店相同）');
      return;
    }
    const q = isSerialProduct ? 1 : Math.floor(Number(qty) || 0);
    if (q <= 0) {
      setError('请输入调拨数量');
      return;
    }
    if (isSerialProduct && !serial.trim()) {
      setError('串号商品请填写要调拨的串码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.transfer({
        fromStoreId: props.fromStoreId,
        toStoreId,
        productId: selected.id,
        qty: q,
        ...(isSerialProduct ? { serial: serial.trim() } : {}),
      });
      props.toast('调拨单已创建，等待调入店确认');
      setListKey((k) => k + 1);
      setProductId('');
      setToStoreId('');
      setQty('1');
      setSerial('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '调拨失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
    <form onSubmit={submit} style={{ maxWidth: 560 }}>
      {error && <div className="error-box">{error}</div>}
      <div className="field">
        <label htmlFor="tr-product">本店有货商品</label>
        <select
          id="tr-product"
          className="select"
          value={productId}
          onChange={(e) => {
            setProductId(e.target.value);
            setSerial('');
          }}
        >
          <option value="">请选择商品</option>
          {inStock.map((r) => {
            const p = products.find((x) => x.id === r.productId);
            return (
              <option key={r.productId} value={r.productId}>
                {(p?.name || r.productName || r.productId)}
                {p?.spec ? ` · ${p.spec}` : ''}
                {' — 在库 '}
                {(r.serials?.length ?? 0) > 0 ? `${r.serials!.length} 台` : `${r.qty} 件`}
              </option>
            );
          })}
        </select>
        {selected && <span className="small muted">本店在库：{isSerialProduct ? `${availableQty} 台` : `${availableQty} 件`}</span>}
      </div>
      <div className="field">
        <label htmlFor="tr-to">调入门店</label>
        <select id="tr-to" className="select" value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
          <option value="">请选择调入门店</option>
          {props.stores.filter((s) => s.id !== props.fromStoreId).map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </div>
      {isSerialProduct ? (
        <div className="field">
          <label htmlFor="tr-serial">串码（IMEI）</label>
          <input
            id="tr-serial"
            className="input"
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            placeholder="填写要调拨的串码"
            list="tr-serial-list"
          />
          <datalist id="tr-serial-list">
            {(selectedStock?.serials || []).map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="tr-qty">数量</label>
          <input id="tr-qty" className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
        </div>
      )}
      <div className="form-actions">
        <button className="btn btn-red" type="submit" disabled={busy}>
          {busy ? '提交中…' : '发起调拨'}
        </button>
        <span className="small muted" style={{ marginLeft: 8 }}>提交后只生成调拨单，调入店确认后才真正挪库存。</span>
      </div>
    </form>
    <InTransitSummary refreshKey={listKey} />
    <TransferOrdersList toast={props.toast} refreshKey={listKey} />
    </div>
  );
}

/* ---------------- 调拨单列表（确认流） ---------------- */

/* 调拨在途汇总（第八批，只读）：待确认调拨按门店/商品汇总。 */
function InTransitSummary(props: { refreshKey: number }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    api
      .transferInTransit()
      .then((r) => {
        setRows(r.rows || []);
        setTotal(r.total_orders || 0);
      })
      .catch(() => setRows([]));
  }, [props.refreshKey]);
  if (!rows.length) return null;
  return (
    <div style={{ marginTop: 18 }}>
      <h2 className="section-title">调拨在途（待确认 {total} 单）</h2>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>调出门店</th>
              <th>调入门店</th>
              <th>商品</th>
              <th className="num">在途数量</th>
              <th className="num">单数</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{String(r.from_store_name || '')}</td>
                <td>{String(r.to_store_name || '')}</td>
                <td>{String(r.product_name || '')}</td>
                <td className="num">{String(r.qty ?? 0)}</td>
                <td className="num">{String(r.orders ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TransferOrdersList(props: { toast: (m: string) => void; refreshKey: number }) {
  const [scope, setScope] = useState<'all' | 'pending_mine' | 'created_mine'>('all');
  const [role, setRole] = useState('');
  const [rows, setRows] = useState<TransferOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(asArray<TransferOrder>(await api.transferOrders(scope)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '调拨单加载失败');
    } finally {
      setLoading(false);
    }
  }, [scope]);
  useEffect(() => {
    void load();
  }, [load, props.refreshKey]);
  useEffect(() => {
    api
      .authState()
      .then((s) => setRole(s.user?.role || ''))
      .catch(() => setRole(''));
  }, []);
  const act = async (id: string, kind: 'confirm' | 'reject' | 'cancel') => {
    setBusyId(id);
    try {
      if (kind === 'confirm') await api.confirmTransferOrder(id);
      else if (kind === 'reject') await api.rejectTransferOrder(id);
      else await api.cancelTransferOrder(id);
      props.toast(kind === 'confirm' ? '已确认，库存已调拨' : kind === 'reject' ? '已驳回该调拨单' : '已撤销该调拨单');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusyId('');
    }
  };
  const statusLabel = (s: string) =>
    s === 'confirmed' ? '已确认' : s === 'rejected' ? '已驳回' : s === 'cancelled' ? '已撤销' : '待确认';
  return (
    <div style={{ marginTop: 24 }}>
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>调拨单</h2>
        <div className="spacer" />
        {role !== 'store_admin' && (
          <button type="button" className={scope === 'all' ? 'btn btn-sm btn-red' : 'btn btn-sm'} onClick={() => setScope('all')}>
            全部
          </button>
        )}
        <button type="button" className={scope === 'pending_mine' ? 'btn btn-sm btn-red' : 'btn btn-sm'} onClick={() => setScope('pending_mine')}>
          待我确认
        </button>
        <button type="button" className={scope === 'created_mine' ? 'btn btn-sm btn-red' : 'btn btn-sm'} onClick={() => setScope('created_mine')}>
          我发起的
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {loading ? (
        <p className="muted">加载中…</p>
      ) : rows.length === 0 ? (
        <Empty text="暂无调拨单。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th>
                <th>调出 → 调入</th>
                <th>商品</th>
                <th>数量/串码</th>
                <th>状态</th>
                <th>发起人</th>
                <th>时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.transfer_no}</td>
                  <td>
                    {r.from_store_name} → {r.to_store_name}
                  </td>
                  <td>{r.product_name}</td>
                  <td>{r.serials && r.serials.length ? r.serials.join('、') : `${r.qty} 件`}</td>
                  <td>{statusLabel(r.status)}</td>
                  <td>{r.created_by_name || '—'}</td>
                  <td>{r.created_at ? String(r.created_at).replace('T', ' ').slice(0, 16) : '—'}</td>
                  <td>
                    <span style={{ display: 'inline-flex', gap: 6 }}>
                      {r.can_confirm && (
                        <button type="button" className="btn btn-sm btn-red" disabled={busyId === r.id} onClick={() => void act(r.id, 'confirm')}>
                          确认
                        </button>
                      )}
                      {r.can_reject && (
                        <button type="button" className="btn btn-sm" disabled={busyId === r.id} onClick={() => void act(r.id, 'reject')}>
                          驳回
                        </button>
                      )}
                      {r.can_cancel && (
                        <button type="button" className="btn btn-sm" disabled={busyId === r.id} onClick={() => void act(r.id, 'cancel')}>
                          撤销
                        </button>
                      )}
                      {!r.can_confirm && !r.can_reject && !r.can_cancel && '—'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 流水台账 ---------------- */

function MovementsTab(props: { storeId: string }) {
  const [rows, setRows] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // /movements 返回原始流水行（productId/storeId/qtyChange），名称与数量在此映射
  const [nameMaps, setNameMaps] = useState<{ products: Map<string, string>; stores: Map<string, string> }>({
    products: new Map(),
    stores: new Map(),
  });

  useEffect(() => {
    let alive = true;
    Promise.all([api.products(), api.stores()])
      .then(([ps, ss]) => {
        if (!alive) return;
        setNameMaps({
          products: new Map(asArray<Product>(ps).map((p) => [p.id, p.name])),
          stores: new Map(asArray<Store>(ss).map((s) => [s.id, s.name])),
        });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .movements(props.storeId)
      .then((l) => {
        if (alive) setRows(asArray<Movement>(l));
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : '流水加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [props.storeId]);

  if (loading) return <div className="empty">正在加载流水…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (rows.length === 0) return <Empty text="暂无库存流水。" />;

  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>时间</th>
            <th>类型</th>
            <th>商品</th>
            <th>门店</th>
            <th className="num">数量</th>
            <th>串码</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m, i) => (
            <tr key={m.id || i}>
              <td>{m.createdAt || '—'}</td>
              <td>{m.type || '—'}</td>
              <td>{m.productName || (m.productId ? nameMaps.products.get(m.productId) : undefined) || '—'}</td>
              <td>{m.storeName || (m.storeId ? nameMaps.stores.get(m.storeId) : undefined) || '—'}</td>
              <td className="num">{m.qty ?? m.qtyChange ?? '—'}</td>
              <td>{m.serial || '—'}</td>
              <td>{m.remark || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- 入库单 ---------------- */

function PurchasesTab(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [editing, setEditing] = useState<Purchase | null>(null);
  // 采购单接口只返回 storeId，门店名按 id 映射
  const [storeNames, setStoreNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    api
      .stores()
      .then((ss) => setStoreNames(new Map(asArray<Store>(ss).map((s) => [s.id, s.name]))))
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setList(asArray<Purchase>(await api.purchases(props.storeId)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '入库单加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api.authState().then((s) => setIsAdmin(s.user?.role !== 'store_admin')).catch(() => setIsAdmin(false));
  }, []);

  const audit = async (p: Purchase, approve: boolean) => {
    try {
      await api.auditPurchase(p.id, approve);
      props.toast(approve ? '采购单已审核通过并入库' : '采购单已驳回');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '审核失败');
    }
  };

  const delPurchase = async (p: Purchase) => {
    if (!window.confirm('确认删除这张待审核采购单吗？删除会留操作日志。')) return;
    try {
      await api.deletePurchase(p.id);
      props.toast('采购单已删除');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '删除失败');
    }
  };

  const editNote = async (p: Purchase) => {
    const supplier = window.prompt('供应商（可改）', p.supplier || '');
    if (supplier === null) return;
    const remark = window.prompt('备注（可改）', p.remark || '');
    if (remark === null) return;
    try {
      await api.updatePurchaseNote(p.id, { supplier, remark });
      props.toast('已保存');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '保存失败');
    }
  };

  if (loading) return <div className="empty">正在加载入库单…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (list.length === 0) return <Empty text="暂无入库单。" />;

  const statusTag = (p: Purchase) =>
    p.status === 'pending' ? (
      <span className="tag tag-amber">待审核</span>
    ) : p.status === 'rejected' ? (
      <span className="tag tag-red">已驳回</span>
    ) : (
      <span className="tag tag-green">已入库</span>
    );

  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>时间</th>
            <th>供应商</th>
            <th>门店</th>
            <th className="num">总成本</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {list.map((p, i) => {
            const total =
              p.totalCost ??
              (p.items || []).reduce((s, it) => s + it.qty * it.costPrice, 0);
            const open = expanded === p.id;
            return (
              <>
                <tr key={p.id || i}>
                  <td>{p.createdAt || '—'}</td>
                  <td>{p.supplier || '—'}</td>
                  <td>{p.storeName || (p.storeId ? storeNames.get(p.storeId) : undefined) || '—'}</td>
                  <td className="num bold">{fmtMoney(total)}</td>
                  <td>{statusTag(p)}</td>
                  <td>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => setExpanded(open ? null : p.id)}
                    >
                      {open ? '收起明细' : '查看明细'}
                    </button>
                    {p.status === 'pending' && isAdmin && (
                      <>
                        {' '}
                        <button className="btn btn-sm" type="button" onClick={() => void audit(p, true)}>
                          审核入库
                        </button>{' '}
                        <button className="btn btn-sm" type="button" onClick={() => void audit(p, false)}>
                          驳回
                        </button>
                      </>
                    )}
                    {p.status === 'pending' && !isAdmin && <span className="small muted"> 等待商户管理员审核</span>}
                    {p.status === 'pending' && (
                      <>
                        {' '}
                        <button className="btn btn-sm" type="button" onClick={() => setEditing(p)}>
                          编辑
                        </button>{' '}
                        <button className="btn btn-sm" type="button" onClick={() => void delPurchase(p)}>
                          删除
                        </button>
                      </>
                    )}
                    {p.status !== 'pending' && (
                      <>
                        {' '}
                        <button className="btn btn-sm" type="button" onClick={() => void editNote(p)}>
                          改供应商/备注
                        </button>
                        <span className="small muted"> 已生效单据不能改明细/删除</span>
                      </>
                    )}
                  </td>
                </tr>
                {open && (
                  <tr key={`${p.id}-detail`}>
                    <td colSpan={6} style={{ background: '#fafafa' }}>
                      {p.remark && <p className="small muted">备注：{p.remark}</p>}
                      {(p.items || []).length === 0 ? (
                        <p className="muted small">无明细。</p>
                      ) : (
                        <ul style={{ margin: '4px 0', paddingLeft: 18, lineHeight: 1.8 }}>
                          {(p.items || []).map((it, j) => (
                            <li key={j}>
                              {it.productName || it.productId} × {it.qty} · 进价{' '}
                              {fmtMoney(it.costPrice)} · 小计 {fmtMoney(it.qty * it.costPrice)}
                              {it.serials && it.serials.length > 0 && (
                                <span className="muted small">（IMEI：{it.serials.join('、')}）</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                )}
              </>
            );
          })}
        </tbody>
      </table>
      {editing && (
        <PurchaseEditModal
          purchase={editing}
          toast={props.toast}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function PurchaseEditModal(props: { purchase: Purchase; toast: (m: string) => void; onClose: () => void; onSaved: () => void }) {
  const [supplier, setSupplier] = useState(props.purchase.supplier || '');
  const [remark, setRemark] = useState(props.purchase.remark || '');
  const [items, setItems] = useState(
    (props.purchase.items || []).map((it) => ({
      productId: it.productId || '',
      productName: it.productName || '',
      qty: String(it.qty),
      costPrice: String(it.costPrice),
      serialsText: (it.serials || []).join('\n'),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const payload = items.map((it) => ({
      productId: it.productId,
      qty: Math.floor(Number(it.qty) || 0),
      costPrice: Number(it.costPrice) || 0,
      serials: it.serialsText.split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean),
    }));
    if (!payload.length || payload.some((i) => !i.productId || i.qty < 1 || !(i.costPrice > 0))) {
      setError('每行都要有商品、数量 ≥1、进价 >0');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.updatePurchase(props.purchase.id, { supplier, remark, items: payload });
      props.toast('采购单已保存（仍为待审核）');
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="编辑待审核采购单" onClose={props.onClose} wide>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>供应商</label>
            <input className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
          </div>
          <div className="field">
            <label>备注</label>
            <input className="input" value={remark} onChange={(e) => setRemark(e.target.value)} />
          </div>
        </div>
        {items.map((it, idx) => (
          <div key={idx} className="form-grid" style={{ alignItems: 'end' }}>
            <div className="field">
              <label>商品</label>
              <input className="input" value={it.productName || it.productId} disabled />
            </div>
            <div className="field">
              <label>数量</label>
              <input
                className="input"
                type="number"
                min={1}
                value={it.qty}
                onChange={(e) => setItems(items.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)))}
              />
            </div>
            <div className="field">
              <label>进价（元）</label>
              <input
                className="input"
                type="number"
                min={0}
                step="0.01"
                value={it.costPrice}
                onChange={(e) => setItems(items.map((x, i) => (i === idx ? { ...x, costPrice: e.target.value } : x)))}
              />
            </div>
            <div className="field">
              <label>串码（每行一个，可空）</label>
              <textarea
                className="textarea"
                rows={2}
                value={it.serialsText}
                onChange={(e) => setItems(items.map((x, i) => (i === idx ? { ...x, serialsText: e.target.value } : x)))}
              />
            </div>
          </div>
        ))}
        <p className="muted small">商品不可在此更换（换商品请删除该单后重开）；保存后仍需商户管理员审核入库。</p>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 串码轨迹 ---------------- */

const TRACE_TYPE_LABEL: Record<string, string> = {
  purchase: '采购入库',
  transfer_out: '调拨出',
  transfer_in: '调拨入',
  sale: '销售出库',
  void: '订单作废',
  stocktake: '盘点',
  opening: '期初导入',
  import: '转入建档',
  dist_out: '分销出库',
  dist_return: '分销退货',
  dist_exchange_in: '分销换货退回',
  dist_exchange_out: '分销换货换出',
  aftersales: '售后',
};

function fmtTraceTime(isoStr: string): string {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------------- 机器类型（第二十一批）：类型配置 + 转类型单 ---------------- */
function UnitTypesTab({ storeId, toast }: { storeId: string; toast: (m: string) => void }) {
  const [options, setOptions] = useState<{ key: string; label: string }[]>([]);
  const [noSale, setNoSale] = useState(true);
  const [noTransfer, setNoTransfer] = useState(true);
  const [newTypeKey, setNewTypeKey] = useState('');
  const [newTypeLabel, setNewTypeLabel] = useState('');
  const [toType, setToType] = useState('display');
  const [serialText, setSerialText] = useState('');
  const [note, setNote] = useState('');
  const [convs, setConvs] = useState<Record<string, unknown>[]>([]);
  const [typeFilter, setTypeFilter] = useState('');
  const [typeRows, setTypeRows] = useState<Record<string, unknown>[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api.unitTypeSettings();
      setOptions(s.options || []);
      setNoSale(s.display_no_sale !== false);
      setNoTransfer(s.display_no_transfer !== false);
      const c = await api.typeConversions();
      setConvs(c.conversions || []);
    } catch {
      /* 权限不足（门店账号部分接口受限）时静默 */
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const saveSettings = async (patch: { options?: { key: string; label: string }[]; displayNoSale?: boolean; displayNoTransfer?: boolean }) => {
    try {
      await api.saveUnitTypeSettings(patch);
      toast('配置已保存');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败');
    }
  };

  const submitConversion = async () => {
    const serials = [...new Set(serialText.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean))];
    if (!storeId) return toast('请先选择门店');
    if (!serials.length) return toast('请填写要转换的串码');
    setBusy(true);
    try {
      const r = await api.createTypeConversion({ storeId, toType, serials, note: note || undefined });
      toast(`转类型单 ${r.conv_no} 已提交，等待管理员审核`);
      setSerialText('');
      setNote('');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : '提交失败');
    } finally {
      setBusy(false);
    }
  };

  const audit = async (id: string, approve: boolean) => {
    try {
      await api.auditTypeConversion(id, approve);
      toast(approve ? '已通过，机器类型已生效' : '已驳回');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : '审核失败');
    }
  };

  const queryByType = async (t: string) => {
    setTypeFilter(t);
    if (!t) {
      setTypeRows(null);
      return;
    }
    try {
      const r = await api.serialsByStatus('在库', storeId, t);
      setTypeRows(r.serials || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : '查询失败');
    }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="bold" style={{ marginBottom: 8 }}>类型与开关配置（商户管理员）</div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="small">
            <input type="checkbox" checked={noSale} onChange={(e) => { setNoSale(e.target.checked); void saveSettings({ displayNoSale: e.target.checked }); }} /> 陈列机禁止销售
          </label>
          <label className="small">
            <input type="checkbox" checked={noTransfer} onChange={(e) => { setNoTransfer(e.target.checked); void saveSettings({ displayNoTransfer: e.target.checked }); }} /> 陈列机禁止调拨
          </label>
          <span className="muted small">当前类型：{options.map((o) => `${o.label}(${o.key})`).join('、')}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <input className="input" style={{ width: 140 }} placeholder="新类型 key（如 demo）" value={newTypeKey} onChange={(e) => setNewTypeKey(e.target.value)} />
          <input className="input" style={{ width: 140 }} placeholder="显示名（如 演示机）" value={newTypeLabel} onChange={(e) => setNewTypeLabel(e.target.value)} />
          <button
            className="btn"
            type="button"
            onClick={() => {
              const key = newTypeKey.trim();
              if (!/^[a-z0-9_]+$/.test(key)) return toast('类型 key 只能用小写字母、数字和下划线');
              if (options.some((o) => o.key === key)) return toast('该类型已存在');
              void saveSettings({ options: [...options, { key, label: newTypeLabel.trim() || key }] });
              setNewTypeKey('');
              setNewTypeLabel('');
            }}
          >
            添加类型
          </button>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <div className="bold" style={{ marginBottom: 8 }}>发起转类型单（提交后需管理员审核才生效，成本不变）</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="input" value={toType} onChange={(e) => setToType(e.target.value)}>
            {options.map((o) => (
              <option key={o.key} value={o.key}>转成：{o.label}</option>
            ))}
          </select>
          <input className="input" placeholder="备注（可选）" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn btn-red" type="button" disabled={busy} onClick={() => void submitConversion()}>
            {busy ? '提交中…' : '提交转类型单'}
          </button>
          <select className="input" value={typeFilter} onChange={(e) => void queryByType(e.target.value)}>
            <option value="">按类型看在库串码…</option>
            {options.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </select>
        </div>
        <textarea
          className="input"
          style={{ width: '100%', minHeight: 64, marginTop: 8 }}
          placeholder="串码（多个可用逗号/空格/换行分隔；同单串码当前类型须一致）"
          value={serialText}
          onChange={(e) => setSerialText(e.target.value)}
        />
        {typeRows && (
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="tbl">
              <thead><tr><th>串码</th><th>商品</th><th>类型</th><th>状态</th></tr></thead>
              <tbody>
                {typeRows.map((r) => (
                  <tr key={String(r.id)}>
                    <td className="bold">{String(r.serial || '')}</td>
                    <td>{String(r.product_name || '')}</td>
                    <td>{String(r.unit_type_label || '')}</td>
                    <td>{String(r.status_label || '')}</td>
                  </tr>
                ))}
                {!typeRows.length && <tr><td colSpan={4}>该类型暂无在库串码</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr><th>单号</th><th>门店</th><th>转换</th><th>串码</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            {convs.map((c) => (
              <tr key={String(c.id)}>
                <td className="bold">{String(c.conv_no || '')}</td>
                <td>{String(c.store_name || '')}</td>
                <td>{String(c.from_type_label || '')} → {String(c.to_type_label || '')}</td>
                <td className="small">{(c.serials as string[] | undefined)?.join('、') || ''}</td>
                <td>{c.status === 'pending' ? '待审核' : c.status === 'approved' ? '已通过' : '已驳回'}</td>
                <td>
                  {c.status === 'pending' && (
                    <>
                      <button className="btn btn-sm btn-red" type="button" onClick={() => void audit(String(c.id), true)}>通过</button>{' '}
                      <button className="btn btn-sm" type="button" onClick={() => void audit(String(c.id), false)}>驳回</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!convs.length && <tr><td colSpan={6}>暂无转类型单</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SerialTraceTab() {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SerialTraceResult | null>(null);
  const [batch, setBatch] = useState<Record<string, unknown>[] | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [statusRows, setStatusRows] = useState<Record<string, unknown>[] | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [chgOld, setChgOld] = useState('');
  const [chgNew, setChgNew] = useState('');
  const [chgReason, setChgReason] = useState('');

  const queryByStatus = async (label: string) => {
    setStatusFilter(label);
    if (!label) {
      setStatusRows(null);
      return;
    }
    setStatusLoading(true);
    try {
      const r = await api.serialsByStatus(label);
      setStatusRows(r.serials || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '按状态查询失败');
    } finally {
      setStatusLoading(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const tokens = [...new Set(input.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean))];
    if (!tokens.length) {
      setError('请输入串码（IMEI）');
      return;
    }
    setLoading(true);
    setError('');
    setResult(null);
    setBatch(null);
    try {
      if (tokens.length > 1) {
        if (tokens.length > 100) {
          setError('一次最多查询 100 个串码');
          return;
        }
        const r = await api.serialTraces(tokens.join(','));
        setBatch(r.results || []);
      } else {
        const r = await api.serialTrace(tokens[0]);
        setResult(r);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询失败');
    } finally {
      setLoading(false);
    }
  };

  const p = result?.profile;

  return (
    <div>
      <form className="toolbar" onSubmit={submit}>
        <input
          className="input"
          style={{ minWidth: 260 }}
          placeholder="输入串码 / IMEI 后点查询（多个可用逗号/空格/换行分隔，上限 100）"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="btn btn-red" type="submit" disabled={loading}>
          {loading ? '查询中…' : '查询'}
        </button>
        <select className="input" value={statusFilter} onChange={(e) => void queryByStatus(e.target.value)} title="按业务状态筛选串码">
          <option value="">按状态筛选串码…</option>
          {['在库', '在途', '退货中', '售后中', '已报损', '已售出', '已退供应商'].map((x) => (
            <option key={x} value={x}>{x}</option>
          ))}
        </select>
      </form>

      {statusRows && (
        <div className="table-wrap" style={{ marginBottom: 12 }}>
          <table className="tbl">
            <thead>
              <tr><th>串码</th><th>商品</th><th>门店</th><th>状态</th><th>库龄（天）</th></tr>
            </thead>
            <tbody>
              {statusRows.map((r) => (
                <tr key={String(r.id)}>
                  <td className="bold">{String(r.serial || '')}</td>
                  <td>{String(r.product_name || '')}</td>
                  <td>{String(r.store_name || '')}</td>
                  <td>{String(r.status_label || '')}</td>
                  <td>{String(r.age_days ?? '')}</td>
                </tr>
              ))}
              {!statusRows.length && (
                <tr><td colSpan={5}>{statusLoading ? '查询中…' : `没有「${statusFilter}」状态的串码`}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {error && <div className="error-box">{error}</div>}

      <details style={{ marginBottom: 12 }}>
        <summary className="small" style={{ cursor: 'pointer' }}>改串（仅商户管理员）：录错串码时更正档案串码</summary>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <input className="input" placeholder="原串码" value={chgOld} onChange={(e) => setChgOld(e.target.value)} />
          <input className="input" placeholder="新串码（15 位纯数字）" value={chgNew} onChange={(e) => setChgNew(e.target.value)} />
          <input className="input" placeholder="改串原因（必填）" value={chgReason} onChange={(e) => setChgReason(e.target.value)} />
          <button
            className="btn"
            type="button"
            onClick={async () => {
              try {
                const r = await api.changeSerial({ oldSerial: chgOld.trim(), newSerial: chgNew.trim(), reason: chgReason.trim() });
                setError('');
                setResult(null);
                setBatch(null);
                setInput(r.new_serial);
                alert(`改串成功：${r.old_serial} → ${r.new_serial}。历史单据上的旧串码不会回改，新旧号在轨迹里互相可查。`);
                setChgOld('');
                setChgNew('');
                setChgReason('');
              } catch (err) {
                setError(err instanceof Error ? err.message : '改串失败');
              }
            }}
          >
            执行改串
          </button>
        </div>
        <p className="muted small" style={{ marginTop: 6 }}>改串只更正串码档案：库存、订单等按档案关联不受影响；已生成的历史单据仍显示旧串码（当时记录为准）。</p>
      </details>

      {!error && !result && !batch && !loading && <Empty text="输入任意一台机的串码，就能看到它从入库到售出、售后的全程轨迹；批量粘贴多个串码可一次看摘要。" />}

      {batch && (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>串码</th>
                <th>商品</th>
                <th>当前门店</th>
                <th>状态</th>
                <th>入库</th>
                <th>售出订单</th>
                <th>最近动态</th>
              </tr>
            </thead>
            <tbody>
              {batch.map((r, i) => (
                <tr key={i}>
                  <td className="bold">{String(r.serial || '')}</td>
                  {r.found ? (
                    <>
                      <td>{String(r.product_name || '—')}</td>
                      <td>{String(r.store_name || '—')}</td>
                      <td>{String(r.status_label || '')}</td>
                      <td>{r.purchase_at ? fmtTraceTime(String(r.purchase_at)) : '—'}{r.purchase_supplier ? ` · ${String(r.purchase_supplier)}` : ''}</td>
                      <td>{String(r.sale_order_no || '—')}</td>
                      <td>{r.last_event_at ? `${fmtTraceTime(String(r.last_event_at))} ${TRACE_TYPE_LABEL[String(r.last_event_type)] ?? String(r.last_event_type || '')}` : '—'}</td>
                    </>
                  ) : (
                    <td colSpan={6} className="muted">未找到该串码档案</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {p && (
        <>
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="inline-row" style={{ marginBottom: 10 }}>
              <span className="bold" style={{ fontSize: 16 }}>{p.product_name || '—'}</span>
              <span className={p.status === 'sold' ? 'tag tag-red' : 'tag tag-green'}>{p.status_label}</span>
            </div>
            <div className="trace-profile">
              <div>
                <div className="trace-k">串码</div>
                <div>{p.serial}</div>
              </div>
              <div>
                <div className="trace-k">当前门店</div>
                <div>{p.store_name || '—'}</div>
              </div>
              <div>
                <div className="trace-k">入库时间</div>
                <div>{fmtTraceTime(p.created_at)}</div>
              </div>
              <div>
                <div className="trace-k">来源采购</div>
                <div>{p.purchase_id ? `${p.purchase_supplier || '采购单'}${p.purchase_at ? ` · ${fmtTraceTime(p.purchase_at)}` : ''}` : '—'}</div>
              </div>
              {p.status === 'sold' && (
                <>
                  <div>
                    <div className="trace-k">售出订单</div>
                    <div>{p.order_no || '—'}</div>
                  </div>
                  <div>
                    <div className="trace-k">售出时间</div>
                    <div>{p.sold_at ? fmtTraceTime(p.sold_at) : '—'}</div>
                  </div>
                  <div>
                    <div className="trace-k">购买会员</div>
                    <div>{p.buyer_name || '—'}</div>
                  </div>
                </>
              )}
            </div>
          </div>

          <h2 className="section-title">全程轨迹</h2>
          {result.timeline.length === 0 ? (
            <Empty text="暂无轨迹记录。" />
          ) : (
            <div className="trace-list">
              {result.timeline.map((ev, i) => (
                <div className="trace-item" key={i}>
                  <div className="inline-row">
                    <span className="bold">{TRACE_TYPE_LABEL[ev.type] ?? ev.type}</span>
                    {ev.store_name && <span className="tag">{ev.store_name}</span>}
                    {ev.ref_label && <span className="small muted">{ev.ref_label}</span>}
                  </div>
                  <div className="small muted" style={{ marginTop: 2 }}>{fmtTraceTime(ev.time)}</div>
                  {ev.remark && <div style={{ marginTop: 2 }}>{ev.remark}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------------- 盘点单（第八批）：建单 → 录实盘 → 提交 → 管理员确认调账 ---------------- */

const STOCKTAKE_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  pending: '待审核',
  confirmed: '已确认调账',
  rejected: '已驳回',
};

function StocktakeOrdersSection(props: { storeId: string; toast: (m: string) => void; onChanged: () => void }) {
  const [list, setList] = useState<StocktakeOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setList(asArray<StocktakeOrder>(await api.stocktakes(props.storeId || 'all')));
    } catch {
      setList([]);
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api.authState().then((s) => setIsAdmin(s.user?.role !== 'store_admin')).catch(() => setIsAdmin(false));
  }, []);

  const create = async () => {
    if (!props.storeId) {
      props.toast('请先选择一家门店');
      return;
    }
    setBusy(true);
    try {
      const r = await api.createStocktake(props.storeId);
      props.toast(`盘点单 ${r.stocktake_no} 已创建，请录入实盘结果`);
      await load();
      setDetailId(r.id);
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '创建盘点单失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (o: StocktakeOrder, kind: 'confirm' | 'reject') => {
    try {
      if (kind === 'confirm') await api.confirmStocktake(o.id);
      else await api.rejectStocktake(o.id);
      props.toast(kind === 'confirm' ? '盘点单已确认，库存已按实盘调整' : '盘点单已驳回');
      await load();
      props.onChanged();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  return (
    <div style={{ marginTop: 22 }}>
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>盘点单（审核制）</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => void create()} disabled={busy}>
          新建盘点单（当前门店）
        </button>
      </div>
      <p className="page-sub">流程：建单（快照系统库存）→ 逐项录实盘（串号商品逐码勾选）→ 提交 → 商户管理员确认后才调账；确认前不改库存。库存列表行内的「盘点」按钮为即时盘点（提交即调账），仅限数量商品。</p>
      {loading ? (
        <div className="empty">正在加载盘点单…</div>
      ) : list.length === 0 ? (
        <Empty text="暂无盘点单。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>盘点单号</th>
                <th>门店</th>
                <th>状态</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.id}>
                  <td className="bold">{o.stocktake_no}</td>
                  <td>{o.store_name || '—'}</td>
                  <td>{STOCKTAKE_STATUS_LABEL[o.status] || o.status}</td>
                  <td>{o.created_at ? fmtTraceTime(String(o.created_at)) : '—'}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setDetailId(o.id)}>
                      {o.status === 'draft' ? '录入实盘' : '查看'}
                    </button>
                    {o.status === 'pending' && isAdmin && (
                      <>
                        {' '}
                        <button className="btn btn-sm" type="button" onClick={() => void act(o, 'confirm')}>确认调账</button>{' '}
                        <button className="btn btn-sm" type="button" onClick={() => void act(o, 'reject')}>驳回</button>
                      </>
                    )}
                    {o.status === 'draft' && (
                      <>
                        {' '}
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={async () => {
                            if (!window.confirm('确认删除这张草稿盘点单吗？')) return;
                            try {
                              await api.deleteStocktake(o.id);
                              props.toast('草稿盘点单已删除');
                              await load();
                            } catch (e) {
                              props.toast(e instanceof Error ? e.message : '删除失败');
                            }
                          }}
                        >
                          删除
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {detailId && (
        <StocktakeDetailModal
          id={detailId}
          toast={props.toast}
          onClose={() => setDetailId(null)}
          onChanged={async () => {
            await load();
            props.onChanged();
          }}
        />
      )}
    </div>
  );
}

function StocktakeDetailModal(props: { id: string; toast: (m: string) => void; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<StocktakeDetail | null>(null);
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({});
  const [serialSel, setSerialSel] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api.stocktakeDetail(props.id);
      setDetail(d);
      const q: Record<string, string> = {};
      const ss: Record<string, string[]> = {};
      for (const it of d.items) {
        if (it.counted_qty != null) q[it.id] = String(it.counted_qty);
        ss[it.id] = it.counted_serials || [];
      }
      setQtyMap(q);
      setSerialSel(ss);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, [props.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) {
    return (
      <Modal title="盘点单" onClose={props.onClose}>
        {error ? <div className="error-box">{error}</div> : <div className="empty">正在加载…</div>}
      </Modal>
    );
  }
  const editable = detail.status === 'draft';

  const save = async (submit: boolean) => {
    setBusy(true);
    setError('');
    try {
      const items = detail.items.map((it) =>
        it.serial_managed
          ? { itemId: it.id, countedSerials: serialSel[it.id] || [] }
          : { itemId: it.id, countedQty: Math.max(0, Math.floor(Number(qtyMap[it.id] ?? it.system_qty) || 0)) },
      );
      await api.saveStocktakeItems(detail.id, items);
      if (submit) {
        await api.submitStocktake(detail.id);
        props.toast('盘点单已提交，等待管理员确认调账');
      } else {
        props.toast('实盘结果已保存');
      }
      props.onChanged();
      props.onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`盘点单 ${detail.stocktake_no} · ${STOCKTAKE_STATUS_LABEL[detail.status] || detail.status}`} onClose={props.onClose}>
      {error && <div className="error-box">{error}</div>}
      <div style={{ maxHeight: '55vh', overflowY: 'auto' }}>
        {detail.items.map((it) => (
          <div key={it.id} style={{ borderBottom: '1px solid #eee', padding: '8px 0' }}>
            <div>
              <span className="bold">{it.product_name}</span>
              <span className="muted small">　系统库存 {it.system_qty}{it.serial_managed ? ' 台' : ' 件'}</span>
            </div>
            {it.serial_managed ? (
              <div className="inline-row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                {it.serials.map((sn) => {
                  const checked = (serialSel[it.id] || []).includes(sn);
                  return (
                    <label key={sn} className="small">
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={checked}
                        onChange={(e) => {
                          const cur = serialSel[it.id] || [];
                          setSerialSel({ ...serialSel, [it.id]: e.target.checked ? [...cur, sn] : cur.filter((x) => x !== sn) });
                        }}
                      />{' '}
                      {sn}
                    </label>
                  );
                })}
                {it.serials.length === 0 && <span className="muted small">无在库串码</span>}
                <span className="small muted">已点 {(serialSel[it.id] || []).length} 台，未点到的确认时按缺失处理</span>
              </div>
            ) : (
              <label className="small">
                实盘数量{' '}
                <input
                  className="input"
                  style={{ width: 100, display: 'inline-block' }}
                  type="number"
                  min={0}
                  disabled={!editable}
                  value={qtyMap[it.id] ?? ''}
                  placeholder={String(it.system_qty)}
                  onChange={(e) => setQtyMap({ ...qtyMap, [it.id]: e.target.value })}
                />
              </label>
            )}
          </div>
        ))}
        {detail.items.length === 0 && <Empty text="该门店暂无可盘点商品。" />}
      </div>
      {editable && (
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn" type="button" disabled={busy} onClick={() => void save(false)}>保存草稿</button>
          <button className="btn btn-red" type="button" disabled={busy} onClick={() => void save(true)}>保存并提交审核</button>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- 库龄积压（第八批） ---------------- */

/* ---------------- 退货机转库存（第二十七批） ----------------
 * 销售退货回库的串码被置「售后中」隔离：数量在库但不可配串/销售。
 * 在此勾选确认后清除隔离态恢复可售（与售后页「退货机转库存」共用同一组接口）。 */
function ReturnedSerialsTab(props: { storeId: string; toast: (m: string) => void }) {
  const [rows, setRows] = useState<ReturnedSerial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api.returnedSerials(props.storeId);
      setRows(r.serials || []);
      setPicked(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : '退货机列表加载失败');
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (serial: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(serial)) next.delete(serial);
      else next.add(serial);
      return next;
    });
  };

  const release = async () => {
    if (!picked.size) return props.toast('请先勾选要转库存的退货机');
    setBusy(true);
    try {
      const r = await api.releaseReturnedSerials([...picked]);
      props.toast(`已确认 ${r.released} 台退货机转库存，恢复可售`);
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '转库存失败');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="empty">正在加载退货机…</div>;
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="bold" style={{ marginBottom: 6 }}>待转库存退货机（共 {rows.length} 台）</div>
        <p className="small muted" style={{ margin: '0 0 10px' }}>
          销售退货回库的机器会被先隔离：库存数量已回库，但系统配串会跳过、收银台也不能销售。检查无误后勾选确认转库存，才恢复正常可售。
        </p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="btn btn-red btn-sm" type="button" disabled={busy || !picked.size} onClick={() => void release()}>
            确认转库存（已选 {picked.size} 台）
          </button>
          <button className="btn btn-sm" type="button" onClick={() => setPicked(new Set(rows.map((r) => r.serial)))}>全选</button>
          <button className="btn btn-sm" type="button" onClick={() => void load()}>刷新</button>
        </div>
      </div>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr><th></th><th>串码</th><th>商品</th><th>门店</th><th>退货单号</th><th>退货时间</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" checked={picked.has(r.serial)} onChange={() => toggle(r.serial)} /></td>
                <td className="bold">{r.serial}</td>
                <td>{r.product_name}</td>
                <td>{r.store_name}</td>
                <td>{r.return_no || '—'}</td>
                <td>{r.returned_at ? new Date(r.returned_at).toLocaleString('zh-CN') : '—'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6}>暂无待转库存的退货机</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StaleTab(props: { toast: (m: string) => void }) {
  const [days, setDays] = useState(90);
  const [daysInput, setDaysInput] = useState('90');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const load = useCallback(async (d?: number) => {
    setLoading(true);
    try {
      const r = await api.staleStock(d);
      setRows(r.rows || []);
      setDays(r.days);
      setDaysInput(String(r.days));
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const s = await api.staleSetting();
        await load(s.stale_days);
      } catch {
        await load();
      }
    })();
  }, [load]);

  useEffect(() => {
    api.authState().then((s) => setIsAdmin(s.user?.role !== 'store_admin')).catch(() => setIsAdmin(false));
  }, []);

  const saveDays = async () => {
    const v = Math.floor(Number(daysInput));
    if (!Number.isFinite(v) || v < 1) {
      props.toast('阈值天数不正确');
      return;
    }
    try {
      if (isAdmin) await api.saveStaleSetting(v);
      await load(v);
      props.toast(`积压阈值已设为 ${v} 天`);
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '保存失败');
    }
  };

  const exportCsv = () => {
    const header = '类型,串码,商品,门店,数量,在库天数,入库/批次时间,是否近似';
    const lines = rows.map((r) =>
      [
        r.kind === 'serial' ? '串码机' : '数量机（批次近似）',
        String(r.serial || ''),
        String(r.product_name || ''),
        String(r.store_name || ''),
        String(r.qty ?? 0),
        String(r.age_days ?? 0),
        String(r.since || '').slice(0, 10),
        r.approx ? '近似' : '精确',
      ].join(','),
    );
    const blob = new Blob([`﻿${header}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '库龄积压清单.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span>在库超过</span>
        <input className="input" style={{ maxWidth: 90 }} type="number" min={1} value={daysInput} onChange={(e) => setDaysInput(e.target.value)} />
        <span>天的库存</span>
        <button className="btn btn-sm" type="button" onClick={() => void saveDays()}>应用{isAdmin ? '并保存' : ''}</button>
        <div className="spacer" />
        <button className="btn btn-sm" type="button" onClick={exportCsv} disabled={!rows.length}>导出 CSV</button>
      </div>
      <p className="page-sub">串码机逐台按建档时间算库龄；数量机无逐件时间，按入库批次近似（老批次量截断到当前库存，标注「近似」）。当前阈值 {days} 天。</p>
      {loading ? (
        <div className="empty">正在加载积压清单…</div>
      ) : rows.length === 0 ? (
        <Empty text="暂无超阈值的积压库存。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>类型</th>
                <th>串码</th>
                <th>商品</th>
                <th>门店</th>
                <th className="num">数量</th>
                <th className="num">在库天数</th>
                <th>起算时间</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.kind === 'serial' ? '串码机' : '数量机（近似）'}</td>
                  <td>{String(r.serial || '—')}</td>
                  <td className="bold">{String(r.product_name || '')}</td>
                  <td>{String(r.store_name || '')}</td>
                  <td className="num">{String(r.qty ?? 0)}</td>
                  <td className="num">{String(r.age_days ?? 0)} 天</td>
                  <td>{String(r.since || '').slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 退库单（第十四批）：门店 → 总仓，管理员确认收货才过户 ---------------- */

function ReturnsTab(props: { stores: Store[]; fromStoreId: string; toast: (m: string) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [stockRows, setStockRows] = useState<StockRow[]>([]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [serialsText, setSerialsText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [listKey, setListKey] = useState(0);

  useEffect(() => {
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
  }, []);
  useEffect(() => {
    if (!props.fromStoreId) return;
    api.stock(props.fromStoreId).then((l) => setStockRows(asArray<StockRow>(l))).catch(() => setStockRows([]));
  }, [props.fromStoreId, listKey]);

  const inStock = useMemo(() => stockRows.filter((r) => r.qty > 0 || (r.serials?.length ?? 0) > 0), [stockRows]);
  const selected = products.find((p) => p.id === productId);
  const selectedStock = stockRows.find((r) => r.productId === productId);
  const isSerialProduct = selected ? isSerialManaged(selected) : false;
  const availableQty = isSerialProduct ? selectedStock?.serials?.length ?? 0 : selectedStock?.qty ?? 0;
  const fromStore = props.stores.find((s) => s.id === props.fromStoreId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!props.fromStoreId || !selected) {
      setError('请选择要退库的商品');
      return;
    }
    const serials = splitSerialText(serialsText);
    if (isSerialProduct && serials.length === 0) {
      setError('串号商品请填写要退库的串码（可多个，换行或逗号分隔）');
      return;
    }
    if (isSerialProduct && serials.some((x) => !serialFormatOk(x))) {
      setError('串码须为 15 位纯数字，请检查');
      return;
    }
    const q = isSerialProduct ? serials.length : Math.floor(Number(qty) || 0);
    if (q <= 0) {
      setError('请输入退库数量');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.createReturnOrder({
        fromStoreId: props.fromStoreId,
        productId: selected.id,
        ...(isSerialProduct ? { serials } : { qty: q }),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      props.toast('退库单已提交，等待总仓（管理员）确认收货');
      setListKey((k) => k + 1);
      setProductId('');
      setQty('1');
      setSerialsText('');
      setNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '退库提交失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <form onSubmit={submit} style={{ maxWidth: 560 }}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label htmlFor="rt-product">本店在库商品（退往总仓）</label>
          <select
            id="rt-product"
            className="select"
            value={productId}
            onChange={(e) => {
              setProductId(e.target.value);
              setSerialsText('');
            }}
          >
            <option value="">请选择商品</option>
            {inStock.map((r) => {
              const p = products.find((x) => x.id === r.productId);
              return (
                <option key={r.productId} value={r.productId}>
                  {(p?.name || r.productName || r.productId)}
                  {p?.spec ? ` · ${p.spec}` : ''}
                  {' — 在库 '}
                  {(r.serials?.length ?? 0) > 0 ? `${r.serials!.length} 台` : `${r.qty} 件`}
                </option>
              );
            })}
          </select>
          {selected && <span className="small muted">{fromStore?.name ?? ''}在库：{isSerialProduct ? `${availableQty} 台` : `${availableQty} 件`}</span>}
        </div>
        {isSerialProduct ? (
          <div className="field">
            <label htmlFor="rt-serials">退库串码（可多个，换行/逗号/空格分隔）</label>
            <textarea
              id="rt-serials"
              className="input"
              rows={3}
              value={serialsText}
              onChange={(e) => setSerialsText(e.target.value)}
              placeholder="逐个填写要退库的串码"
            />
            {(selectedStock?.serials?.length ?? 0) > 0 && (
              <span className="small muted">本店在库串码：{selectedStock!.serials!.join('、')}</span>
            )}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="rt-qty">退库数量</label>
            <input id="rt-qty" className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="rt-note">备注（可选）</label>
          <input id="rt-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：滞销退仓" />
        </div>
        <div className="form-actions">
          <button className="btn btn-red" type="submit" disabled={busy}>
            {busy ? '提交中…' : '提交退库单'}
          </button>
          <span className="small muted" style={{ marginLeft: 8 }}>提交后只生成退库单，管理员确认收货后库存才过户到总仓。</span>
        </div>
      </form>
      <ReturnOrdersList toast={props.toast} refreshKey={listKey} onChanged={() => setListKey((k) => k + 1)} />
    </div>
  );
}

function ReturnOrdersList(props: { toast: (m: string) => void; refreshKey: number; onChanged: () => void }) {
  const [rows, setRows] = useState<ReturnOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(asArray<ReturnOrder>(await api.returnOrders()));
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, props.refreshKey]);

  const act = async (id: string, kind: 'confirm' | 'reject' | 'cancel') => {
    const label = kind === 'confirm' ? '确认收货' : kind === 'reject' ? '驳回' : '撤销';
    if (!window.confirm(`确定要${label}这张退库单吗？`)) return;
    setActing(id);
    try {
      if (kind === 'confirm') await api.confirmReturnOrder(id);
      else if (kind === 'reject') await api.rejectReturnOrder(id);
      else await api.cancelReturnOrder(id);
      props.toast(`退库单已${label}`);
      await load();
      props.onChanged();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : `${label}失败`);
    } finally {
      setActing('');
    }
  };

  const statusText: Record<string, string> = { pending: '待确认', confirmed: '已退库', rejected: '已驳回', cancelled: '已撤销' };
  return (
    <div style={{ marginTop: 20 }}>
      <h3 className="section-title">退库单列表</h3>
      {loading ? (
        <div className="empty">正在加载退库单…</div>
      ) : rows.length === 0 ? (
        <Empty text="暂无退库单。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th>
                <th>退库门店</th>
                <th>商品</th>
                <th className="num">数量</th>
                <th>串码</th>
                <th>状态</th>
                <th>发起人</th>
                <th>时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.return_no}</td>
                  <td>{r.from_store_name}</td>
                  <td>{r.product_name}</td>
                  <td className="num">{r.qty}</td>
                  <td className="small">{(r.serials || []).join('、') || '—'}</td>
                  <td>{statusText[r.status] ?? r.status}</td>
                  <td>{r.created_by_name || '—'}</td>
                  <td className="small">{String(r.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                  <td>
                    {r.status === 'pending' && (
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        {r.can_confirm && (
                          <button className="btn btn-sm" type="button" disabled={acting === r.id} onClick={() => void act(r.id, 'confirm')}>确认收货</button>
                        )}
                        {r.can_reject && (
                          <button className="btn btn-sm" type="button" disabled={acting === r.id} onClick={() => void act(r.id, 'reject')}>驳回</button>
                        )}
                        {r.can_cancel && (
                          <button className="btn btn-sm" type="button" disabled={acting === r.id} onClick={() => void act(r.id, 'cancel')}>撤销</button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 采购退货（第十四批，仅商户管理员） ---------------- */

function PurchaseReturnsSection(props: { stores: Store[]; toast: (m: string) => void }) {
  const [visible, setVisible] = useState(false);
  const [rows, setRows] = useState<PurchaseReturnOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState('');
  // 建单表单
  const [supplier, setSupplier] = useState('');
  const [storeId, setStoreId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stockRows, setStockRows] = useState<StockRow[]>([]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [serialsText, setSerialsText] = useState('');
  const [returnPrice, setReturnPrice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(asArray<PurchaseReturnOrder>(await api.purchaseReturns()));
      setVisible(true);
    } catch {
      setVisible(false); // 门店账号无权限时整块不显示
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!visible) return;
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
    apiRaw
      .get<{ accounts?: { id: string; name: string }[] }>('/api/finance/list-fin-accounts')
      .then((r) => setAccounts((r?.accounts || []).map((a) => ({ id: a.id, name: a.name }))))
      .catch(() => setAccounts([]));
  }, [visible]);

  useEffect(() => {
    if (!storeId) {
      setStockRows([]);
      return;
    }
    api.stock(storeId).then((l) => setStockRows(asArray<StockRow>(l))).catch(() => setStockRows([]));
  }, [storeId]);

  const inStock = useMemo(() => stockRows.filter((r) => r.qty > 0 || (r.serials?.length ?? 0) > 0), [stockRows]);
  const selected = products.find((p) => p.id === productId);
  const selectedStock = stockRows.find((r) => r.productId === productId);
  const isSerialProduct = selected ? isSerialManaged(selected) : false;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supplier.trim()) {
      setError('请填写供应商');
      return;
    }
    if (!storeId || !selected) {
      setError('请选择出库门店与退货商品');
      return;
    }
    const serials = splitSerialText(serialsText);
    if (isSerialProduct && serials.length === 0) {
      setError('串号商品请填写要退货的串码');
      return;
    }
    if (isSerialProduct && serials.some((x) => !serialFormatOk(x))) {
      setError('串码须为 15 位纯数字，请检查');
      return;
    }
    const q = isSerialProduct ? serials.length : Math.floor(Number(qty) || 0);
    if (q <= 0) {
      setError('请输入退货数量');
      return;
    }
    const price = returnPrice.trim() === '' ? undefined : Number(returnPrice);
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) {
      setError('退货价不正确');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.createPurchaseReturn({
        supplier: supplier.trim(),
        storeId,
        accountId: accountId || null,
        items: [{ productId: selected.id, ...(isSerialProduct ? { serials } : { qty: q }), ...(price !== undefined ? { returnPrice: price } : {}) }],
      });
      props.toast('采购退货单已创建，确认执行后库存出库');
      setProductId('');
      setQty('1');
      setSerialsText('');
      setReturnPrice('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (id: string, kind: 'confirm' | 'cancel') => {
    const label = kind === 'confirm' ? '确认执行退货' : '撤销';
    if (!window.confirm(`确定要${label}这张采购退货单吗？`)) return;
    setActing(id);
    try {
      if (kind === 'confirm') await api.confirmPurchaseReturn(id);
      else await api.cancelPurchaseReturn(id);
      props.toast(`采购退货单已${kind === 'confirm' ? '执行' : '撤销'}`);
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActing('');
    }
  };

  if (!visible && !loading) return null;
  const statusText: Record<string, string> = { pending: '待确认', done: '已退货', cancelled: '已撤销' };
  return (
    <div style={{ marginTop: 28 }}>
      <h3 className="section-title">采购退货（退供应商）</h3>
      <form onSubmit={submit} style={{ maxWidth: 560 }}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label htmlFor="pr-supplier">供应商</label>
          <input id="pr-supplier" className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="退货供应商名称" />
        </div>
        <div className="field">
          <label htmlFor="pr-store">出库门店（可总仓）</label>
          <select id="pr-store" className="select" value={storeId} onChange={(e) => { setStoreId(e.target.value); setProductId(''); }}>
            <option value="">请选择门店</option>
            {props.stores.map((s) => (
              <option key={s.id} value={s.id}>{s.name}{s.isWarehouse ? '（总仓）' : ''}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pr-product">退货商品</label>
          <select id="pr-product" className="select" value={productId} onChange={(e) => { setProductId(e.target.value); setSerialsText(''); }}>
            <option value="">请选择商品</option>
            {inStock.map((r) => {
              const p = products.find((x) => x.id === r.productId);
              return (
                <option key={r.productId} value={r.productId}>
                  {(p?.name || r.productName || r.productId)}
                  {p?.spec ? ` · ${p.spec}` : ''}
                  {' — 在库 '}
                  {(r.serials?.length ?? 0) > 0 ? `${r.serials!.length} 台` : `${r.qty} 件`}
                </option>
              );
            })}
          </select>
        </div>
        {isSerialProduct ? (
          <div className="field">
            <label htmlFor="pr-serials">退货串码（可多个，换行/逗号/空格分隔）</label>
            <textarea id="pr-serials" className="input" rows={3} value={serialsText} onChange={(e) => setSerialsText(e.target.value)} placeholder="逐个填写要退货的串码" />
            {(selectedStock?.serials?.length ?? 0) > 0 && (
              <span className="small muted">在库串码：{selectedStock!.serials!.join('、')}</span>
            )}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="pr-qty">退货数量</label>
            <input id="pr-qty" className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="pr-price">退货单价（元，留空=按入库成本）</label>
          <input id="pr-price" className="input" type="number" min={0} step="0.01" value={returnPrice} onChange={(e) => setReturnPrice(e.target.value)} placeholder="默认取入库成本" />
        </div>
        <div className="field">
          <label htmlFor="pr-account">退款到账账户（可选，选了才记退款流水）</label>
          <select id="pr-account" className="select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">不记退款流水</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
        <div className="form-actions">
          <button className="btn btn-red" type="submit" disabled={busy}>
            {busy ? '提交中…' : '新建采购退货单'}
          </button>
        </div>
      </form>
      {loading ? (
        <div className="empty">正在加载采购退货单…</div>
      ) : rows.length === 0 ? (
        <Empty text="暂无采购退货单。" />
      ) : (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th>
                <th>供应商</th>
                <th>出库门店</th>
                <th>明细</th>
                <th className="num">退货金额</th>
                <th>退款账户</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.return_no}</td>
                  <td>{r.supplier}</td>
                  <td>{r.store_name}</td>
                  <td className="small">
                    {r.items.map((it, i) => (
                      <div key={i}>{it.product_name} × {it.qty}（退货价 {fmtMoney(it.return_price)}）{it.serials?.length ? `：${it.serials.join('、')}` : ''}</div>
                    ))}
                  </td>
                  <td className="num">{fmtMoney(r.total_amount)}</td>
                  <td>{r.account_name || '—'}</td>
                  <td>{statusText[r.status] ?? r.status}</td>
                  <td>
                    {r.status === 'pending' && (
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        {r.can_confirm && (
                          <button className="btn btn-sm" type="button" disabled={acting === r.id} onClick={() => void act(r.id, 'confirm')}>确认执行</button>
                        )}
                        {r.can_cancel && (
                          <button className="btn btn-sm" type="button" disabled={acting === r.id} onClick={() => void act(r.id, 'cancel')}>撤销</button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 库存预警中心（第十五批） ---------------- */

function AlertsTab(props: { stores: Store[]; storeId: string; toast: (m: string) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.inventoryAlerts>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  // 阈值覆盖表单
  const [ovKind, setOvKind] = useState<'store' | 'product'>('store');
  const [ovTarget, setOvTarget] = useState('');
  const [ovDays, setOvDays] = useState('');
  const [globalDays, setGlobalDays] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.inventoryAlerts(props.storeId));
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [props.storeId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api.authState().then((s) => setIsAdmin(s.user?.role !== 'store_admin')).catch(() => setIsAdmin(false));
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
  }, []);
  useEffect(() => {
    if (data) setGlobalDays(String(data.thresholds.global_days));
  }, [data]);

  const saveGlobal = async () => {
    const v = Math.floor(Number(globalDays));
    if (!Number.isFinite(v) || v < 1) {
      props.toast('全局阈值天数不正确');
      return;
    }
    try {
      await api.saveStaleThreshold({ kind: 'global', days: v });
      props.toast(`滞销预警阈值已设为 ${v} 天`);
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '保存失败');
    }
  };
  const saveOverride = async () => {
    const v = Math.floor(Number(ovDays));
    if (!ovTarget) {
      props.toast(ovKind === 'store' ? '请选择门店' : '请选择商品');
      return;
    }
    if (!Number.isFinite(v) || v < 1) {
      props.toast('覆盖阈值天数不正确');
      return;
    }
    try {
      await api.saveStaleThreshold({ kind: ovKind, targetId: ovTarget, days: v });
      props.toast('覆盖阈值已保存');
      setOvDays('');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '保存失败');
    }
  };
  const clearOverride = async (kind: 'global' | 'store' | 'product', targetId?: string) => {
    try {
      await api.saveStaleThreshold({ kind, targetId, days: null });
      props.toast('已清除该阈值设置');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '清除失败');
    }
  };

  const exportStaleCsv = () => {
    const rows = data?.stale || [];
    const header = '类型,串码,商品,门店,数量,入库日期,库龄天数,成本价(元)';
    const lines = rows.map((r) =>
      [
        r.kind === 'serial' ? '串码机' : '数量机（批次近似）',
        String(r.serial || ''),
        String(r.product_name || ''),
        String(r.store_name || ''),
        String(r.qty ?? 0),
        String(r.since || '').slice(0, 10),
        String(r.age_days ?? 0),
        String(r.cost_price ?? ''),
      ].join(','),
    );
    const blob = new Blob([`﻿${header}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '滞销预警清单.csv';
    a.click();
    URL.revokeObjectURL(url);
  };
  const exportSafetyCsv = () => {
    const rows = data?.safety || [];
    const header = '商品,规格,门店,现库存,安全库存,缺口';
    const lines = rows.map((r) =>
      [String(r.product_name || ''), String(r.spec || ''), String(r.store_name || ''), String(r.stock_now ?? 0), String(r.safety_qty ?? 0), String(r.gap ?? 0)].join(','),
    );
    const blob = new Blob([`﻿${header}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '安全库存预警清单.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <div className="empty">正在加载库存预警…</div>;
  if (!data) return <Empty text="预警数据加载失败，请稍后重试。" />;
  const { stale, safety, thresholds, totals } = data;
  return (
    <div>
      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">滞销预警（台/件）</div>
          <div className="stat-value">{totals.stale_units}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">安全库存预警（项）</div>
          <div className="stat-value">{totals.safety_items}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">预警总数</div>
          <div className="stat-value">{totals.total_alerts}</div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h3 className="section-title">滞销阈值设置{isAdmin ? '' : '（仅查看，门店账号不可修改）'}</h3>
        <p className="page-sub">在库天数超过阈值即预警。优先级：单品覆盖 &gt; 单店覆盖 &gt; 全局阈值（默认 90 天）。</p>
        {isAdmin && (
          <div>
            <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span>全局阈值</span>
              <input className="input" style={{ maxWidth: 90 }} type="number" min={1} value={globalDays} onChange={(e) => setGlobalDays(e.target.value)} />
              <span>天</span>
              <button className="btn btn-sm" type="button" onClick={() => void saveGlobal()}>保存全局阈值</button>
            </div>
            <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              <select className="select" style={{ maxWidth: 110 }} value={ovKind} onChange={(e) => { setOvKind(e.target.value as 'store' | 'product'); setOvTarget(''); }}>
                <option value="store">按门店</option>
                <option value="product">按商品</option>
              </select>
              {ovKind === 'store' ? (
                <select className="select" style={{ maxWidth: 200 }} value={ovTarget} onChange={(e) => setOvTarget(e.target.value)}>
                  <option value="">请选择门店</option>
                  {props.stores.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              ) : (
                <select className="select" style={{ maxWidth: 260 }} value={ovTarget} onChange={(e) => setOvTarget(e.target.value)}>
                  <option value="">请选择商品</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.spec ? ` · ${p.spec}` : ''}</option>
                  ))}
                </select>
              )}
              <input className="input" style={{ maxWidth: 90 }} type="number" min={1} value={ovDays} onChange={(e) => setOvDays(e.target.value)} placeholder="天数" />
              <span>天</span>
              <button className="btn btn-sm" type="button" onClick={() => void saveOverride()}>保存覆盖</button>
            </div>
          </div>
        )}
        {(thresholds.store_overrides.length > 0 || thresholds.product_overrides.length > 0) && (
          <div style={{ marginTop: 8 }}>
            {thresholds.store_overrides.map((o) => (
              <span key={o.store_id} className="tag" style={{ marginRight: 6 }}>
                门店「{o.store_name}」{o.days} 天
                {isAdmin && (
                  <button className="btn btn-sm btn-ghost" type="button" onClick={() => void clearOverride('store', o.store_id)}>清除</button>
                )}
              </span>
            ))}
            {thresholds.product_overrides.map((o) => (
              <span key={o.product_id} className="tag" style={{ marginRight: 6 }}>
                商品「{o.product_name}」{o.days} 天
                {isAdmin && (
                  <button className="btn btn-sm btn-ghost" type="button" onClick={() => void clearOverride('product', o.product_id)}>清除</button>
                )}
              </span>
            ))}
          </div>
        )}
      </div>

      <div style={{ marginTop: 20 }}>
        <div className="toolbar">
          <h3 className="section-title" style={{ margin: 0 }}>滞销预警</h3>
          <div className="spacer" />
          <button className="btn btn-sm" type="button" onClick={exportStaleCsv} disabled={!stale.length}>导出 CSV</button>
        </div>
        {stale.length === 0 ? (
          <Empty text="暂无滞销预警。" />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>类型</th>
                  <th>商品</th>
                  <th>串码</th>
                  <th>门店</th>
                  <th>入库日期</th>
                  <th className="num">库龄（天）</th>
                  <th className="num">数量</th>
                  <th className="num">成本价</th>
                </tr>
              </thead>
              <tbody>
                {stale.map((r, i) => (
                  <tr key={i}>
                    <td>{r.kind === 'serial' ? '串码机' : '数量机（近似）'}</td>
                    <td>{String(r.product_name || '')}</td>
                    <td>{String(r.serial || '—')}</td>
                    <td>{String(r.store_name || '')}</td>
                    <td>{String(r.since || '').slice(0, 10)}</td>
                    <td className="num">{String(r.age_days ?? 0)}</td>
                    <td className="num">{String(r.qty ?? 0)}</td>
                    <td className="num">{fmtMoney(Number(r.cost_price ?? 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={{ marginTop: 20 }}>
        <div className="toolbar">
          <h3 className="section-title" style={{ margin: 0 }}>安全库存预警</h3>
          <div className="spacer" />
          <button className="btn btn-sm" type="button" onClick={exportSafetyCsv} disabled={!safety.length}>导出 CSV</button>
        </div>
        {safety.length === 0 ? (
          <Empty text="暂无安全库存预警（在「库存」页可设置各商品的安全库存）。" />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>商品</th>
                  <th>规格</th>
                  <th>门店</th>
                  <th className="num">现库存</th>
                  <th className="num">安全库存</th>
                  <th className="num">缺口</th>
                </tr>
              </thead>
              <tbody>
                {safety.map((r, i) => (
                  <tr key={i}>
                    <td>{String(r.product_name || '')}</td>
                    <td>{String(r.spec || '—')}</td>
                    <td>{String(r.store_name || '')}</td>
                    <td className="num">{String(r.stock_now ?? 0)}</td>
                    <td className="num">{String(r.safety_qty ?? 0)}</td>
                    <td className="num">{String(r.gap ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- 价保 / 成本调整（第十八批） ----------------
 * 价保单与成本调整单共用一张单据（类型区分），流程 草稿→提交→审核→办理；
 * 办理后：生成供应商应收预挂，并调减在库实际成本（串码逐台留痕、非串码调门店均价）；
 * 返利单只生成应收、不调成本。实际成本 = 采购成本 − 价保 − 成本调整。 */

type CashbackDoc = {
  id: string; doc_no: string; title: string; store_id: string; store_name: string;
  biz_type: string; supplier: string; product_name: string; serial_no: string;
  unit_adj_cents: number; qty: number; total_adj_cents: number; hang_cents: number;
  status: string; created_at: string;
};
type CostAdjRow = {
  id: string; store_name: string; kind: string; serial: string; doc_no: string;
  biz_type: string; qty: number; amount: number; before_cost: number | null;
  after_cost: number | null; created_at: string; product_id: string;
};

const CASHBACK_STATUS: Record<string, string> = { draft: '草稿', pending: '待审核', approved: '已审核', processed: '已办理' };
const CASHBACK_TYPE: Record<string, string> = { price: '价保', adjust: '成本调整', rebate: '返利' };

/* ---------------- 门店要货单（第二十五批）：列表/新建/编辑/撤销 + 管理员审核 ---------------- */
function StoreRequestsSection(props: { stores: Store[]; toast: (m: string) => void }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [storeId, setStoreId] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const [editId, setEditId] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editReason, setEditReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.storeRequests(statusFilter);
      setRows(r.requests || []);
    } catch {
      setRows([]);
    }
  }, [statusFilter]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
    api.authState().then((st) => setIsAdmin(!!st.user && st.user.role !== 'store_admin')).catch(() => undefined);
  }, []);

  const statusLabel = (x: unknown) =>
    x === 'pending' ? '待审核' : x === 'approved' ? '已通过（已转待备货）' : x === 'rejected' ? '已驳回' : x === 'cancelled' ? '已撤销' : String(x || '');

  const submit = async () => {
    if (!storeId) return props.toast('请选择要货门店');
    if (!productId) return props.toast('请选择商品');
    setBusy(true);
    try {
      await api.createStoreRequest({ storeId, productId, qty: Number(qty) || 0, reason: reason || undefined });
      props.toast('要货单已提交，等待管理员审核');
      setShowForm(false);
      setReason('');
      setQty('1');
      void load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '提交失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    try {
      await fn();
      props.toast(okMsg);
      setEditId('');
      void load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  return (
    <div style={{ marginTop: 24 }}>
      <h2 className="section-title">门店要货单</h2>
      <div className="toolbar">
        <select className="input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">全部状态</option>
          <option value="pending">待审核</option>
          <option value="approved">已通过</option>
          <option value="rejected">已驳回</option>
          <option value="cancelled">已撤销</option>
        </select>
        <button className="btn btn-red" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? '收起' : '新建要货单'}
        </button>
      </div>
      {showForm && (
        <div className="card" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select className="input" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">选择门店…</option>
              {props.stores.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
            <select className="input" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">选择商品…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <input className="input" style={{ width: 100 }} type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} placeholder="数量" />
            <input className="input" style={{ minWidth: 200 }} placeholder="要货原因（如 门店缺货）" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button className="btn btn-red" type="button" disabled={busy} onClick={() => void submit()}>
              {busy ? '提交中…' : '提交要货单'}
            </button>
          </div>
        </div>
      )}
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr><th>门店</th><th>商品</th><th className="num">要货数量</th><th className="num">本店现存 / 全店库存</th><th>原因</th><th>提交人</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.id)}>
                <td>{String(r.store_name || '')}</td>
                <td className="bold">{String(r.product_name || '')}</td>
                <td className="num">
                  {editId === String(r.id) ? (
                    <input className="input" style={{ width: 80 }} type="number" min={1} value={editQty} onChange={(e) => setEditQty(e.target.value)} />
                  ) : (
                    String(r.request_qty ?? '')
                  )}
                  {r.approved_qty != null && r.status === 'approved' ? <span className="muted small">（批准 {String(r.approved_qty)}）</span> : null}
                </td>
                <td className="num">{String(r.stock_now ?? '')} / {String(r.total_stock ?? '')}</td>
                <td className="small">
                  {editId === String(r.id) ? (
                    <input className="input" style={{ width: 140 }} value={editReason} onChange={(e) => setEditReason(e.target.value)} />
                  ) : (
                    String(r.reason || '')
                  )}
                </td>
                <td className="small">{String(r.submitter || '')}</td>
                <td>{statusLabel(r.status)}</td>
                <td>
                  {r.status === 'pending' && editId !== String(r.id) && (
                    <>
                      <button className="btn btn-sm" type="button" onClick={() => { setEditId(String(r.id)); setEditQty(String(r.request_qty ?? '1')); setEditReason(String(r.reason || '')); }}>编辑</button>{' '}
                      <button className="btn btn-sm" type="button" onClick={() => void act(() => api.cancelStoreRequest(String(r.id)), '要货单已撤销')}>撤销</button>
                      {isAdmin && (
                        <>
                          {' '}
                          <button className="btn btn-sm btn-red" type="button" onClick={() => void act(() => api.auditStoreRequests({ ids: [String(r.id)], decision: 'approve' }), '已审核通过，转入待备货')}>通过</button>{' '}
                          <button className="btn btn-sm" type="button" onClick={() => void act(() => api.auditStoreRequests({ ids: [String(r.id)], decision: 'reject' }), '已驳回')}>驳回</button>
                        </>
                      )}
                    </>
                  )}
                  {r.status === 'pending' && editId === String(r.id) && (
                    <>
                      <button className="btn btn-sm btn-red" type="button" onClick={() => void act(() => api.updateStoreRequest({ id: String(r.id), qty: Number(editQty) || 0, reason: editReason }), '要货单已更新')}>保存</button>{' '}
                      <button className="btn btn-sm" type="button" onClick={() => setEditId('')}>取消</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8}>暂无要货单</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PriceAdjustSection(props: { stores: Store[]; toast: (m: string) => void }) {
  const [visible, setVisible] = useState(false);
  const [rows, setRows] = useState<CashbackDoc[]>([]);
  const [adjs, setAdjs] = useState<CostAdjRow[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [acting, setActing] = useState('');
  const [bizType, setBizType] = useState('price');
  const [supplier, setSupplier] = useState('');
  const [storeId, setStoreId] = useState('');
  const [productId, setProductId] = useState('');
  const [serialsText, setSerialsText] = useState('');
  const [qty, setQty] = useState('1');
  const [unitAdj, setUnitAdj] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiRaw.get<{ cashbacks?: CashbackDoc[] }>('/api/purchase/list-pur-cashbacks?limit=100');
      setRows(r?.cashbacks ?? []);
      setVisible(true);
      const a = await apiRaw.get<{ adjustments?: CostAdjRow[] }>('/api/purchase/list-cost-adjustments?limit=50');
      setAdjs(a?.adjustments ?? []);
    } catch {
      setVisible(false);
      setRows([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!visible) return;
    api.products('').then((l) => setProducts(asArray<Product>(l))).catch(() => setProducts([]));
  }, [visible]);

  if (!visible) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const prod = products.find((p) => p.id === productId);
    if (!storeId || !prod) {
      setError('请选择门店与商品');
      return;
    }
    const serials = splitSerialText(serialsText);
    const q = serials.length > 0 ? serials.length : Math.floor(Number(qty) || 0);
    if (q <= 0) {
      setError('请输入数量');
      return;
    }
    const ua = Number(unitAdj);
    if (!Number.isFinite(ua) || ua <= 0) {
      setError('请输入单台调减金额（元）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/purchase/save-pur-cashback', {
        bizType, supplier: supplier.trim(), storeId, productId: prod.id,
        serialNo: serials.join(','), qty: q, unitAdjYuan: ua, title: title.trim(),
      });
      props.toast('单据已保存为草稿，提交并审核后办理生效');
      setShowForm(false);
      setSerialsText('');
      setQty('1');
      setUnitAdj('');
      setTitle('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (row: CashbackDoc, action: 'submit' | 'approve' | 'reject' | 'process') => {
    if (action === 'process' && !window.confirm('办理后将调减在库实际成本并生成供应商应收，确定办理吗？')) return;
    setActing(row.id + action);
    try {
      if (action === 'process') {
        const r = await apiRaw.post<{ cost_adjusted?: { mode?: string; serials?: number; qty?: number; amount?: number } | null }>(
          '/api/purchase/process-pur-cashback',
          { id: row.id },
        );
        const ca = r?.cost_adjusted;
        props.toast(ca ? `已办理，调减成本 ${ca.amount ?? 0} 元（${ca.mode === 'serial' ? `串码 ${ca.serials ?? 0} 台` : `数量 ${ca.qty ?? 0}`}）` : '已办理');
      } else {
        await apiRaw.post('/api/purchase/set-pur-cashback-status', { id: row.id, action });
        props.toast(action === 'submit' ? '已提交审核' : action === 'approve' ? '已审核通过' : '已驳回回草稿');
      }
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActing('');
    }
  };

  const prodName = (id: string) => products.find((p) => p.id === id)?.name ?? id;

  return (
    <div style={{ marginTop: 28 }}>
      <div className="section-head">
        <h3 className="section-title">价保 / 成本调整</h3>
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm((v) => !v)}>
          {showForm ? '收起' : '新建单据'}
        </button>
      </div>
      <p className="page-sub">
        供应商降价补差走价保单，盘亏外成本修正走成本调整单：草稿 → 提交 → 审核 → 办理。办理后调减在库实际成本
        （串码逐台留痕、非串码调门店均价），已售出的不回溯；返利单只生成供应商应收、不调成本。
      </p>
      {showForm && (
        <form className="card" onSubmit={submit} style={{ marginBottom: 16 }}>
          <div className="form-grid">
            <label>
              单据类型
              <select className="input" value={bizType} onChange={(e) => setBizType(e.target.value)}>
                <option value="price">价保</option>
                <option value="adjust">成本调整</option>
                <option value="rebate">返利（不调成本）</option>
              </select>
            </label>
            <label>
              供应商
              <input className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="如：华为 MSC" />
            </label>
            <label>
              门店
              <select className="input" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                <option value="">请选择门店</option>
                {props.stores.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            <label>
              商品
              <select className="input" value={productId} onChange={(e) => setProductId(e.target.value)}>
                <option value="">请选择商品</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.spec ? ` ${p.spec}` : ''}</option>
                ))}
              </select>
            </label>
            <label>
              单台调减金额（元）
              <input className="input" value={unitAdj} onChange={(e) => setUnitAdj(e.target.value)} inputMode="decimal" placeholder="如：200" />
            </label>
            <label>
              数量（不填串码时生效）
              <input className="input" value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" />
            </label>
            <label>
              标题
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="可空，默认政策名·商品名" />
            </label>
          </div>
          <label style={{ display: 'block', marginTop: 10 }}>
            串码（可选，一行一个；填写后按串码逐台调减，数量以串码个数为准）
            <textarea className="input" rows={3} value={serialsText} onChange={(e) => setSerialsText(e.target.value)} placeholder="15 位串码，一行一个" />
          </label>
          {error && <div className="error" style={{ marginTop: 10 }}>{error}</div>}
          <div style={{ marginTop: 12 }}>
            <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存草稿'}</button>
          </div>
        </form>
      )}
      {rows.length === 0 ? (
        <Empty text="暂无价保/成本调整单。" />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>单号</th><th>类型</th><th>供应商</th><th>商品</th><th>门店</th>
                <th className="num">单台调减</th><th className="num">数量</th><th className="num">总调减</th>
                <th>状态</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.doc_no}</td>
                  <td>{CASHBACK_TYPE[r.biz_type] ?? r.biz_type}</td>
                  <td>{r.supplier || '—'}</td>
                  <td>{r.product_name || '—'}</td>
                  <td>{r.store_name || '—'}</td>
                  <td className="num">¥{Number(r.unit_adj_cents ?? 0).toFixed(2)}</td>
                  <td className="num">{r.qty}</td>
                  <td className="num">¥{Number(r.total_adj_cents ?? 0).toFixed(2)}</td>
                  <td>{CASHBACK_STATUS[r.status] ?? r.status}</td>
                  <td>
                    {r.status === 'draft' && (
                      <button className="btn btn-sm" type="button" disabled={acting === r.id + 'submit'} onClick={() => void act(r, 'submit')}>提交</button>
                    )}
                    {r.status === 'pending' && (
                      <>
                        <button className="btn btn-sm" type="button" disabled={acting === r.id + 'approve'} onClick={() => void act(r, 'approve')}>审核通过</button>{' '}
                        <button className="btn btn-sm" type="button" disabled={acting === r.id + 'reject'} onClick={() => void act(r, 'reject')}>驳回</button>
                      </>
                    )}
                    {r.status === 'approved' && (
                      <button className="btn btn-red btn-sm" type="button" disabled={acting === r.id + 'process'} onClick={() => void act(r, 'process')}>办理</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adjs.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <h4 className="section-title" style={{ fontSize: 15 }}>成本调整记录</h4>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>时间</th><th>来源单号</th><th>类型</th><th>商品</th><th>串码</th><th>门店</th>
                  <th className="num">数量</th><th className="num">调减额</th><th className="num">成本变化</th>
                </tr>
              </thead>
              <tbody>
                {adjs.map((a) => (
                  <tr key={a.id}>
                    <td>{a.created_at ? a.created_at.slice(0, 16).replace('T', ' ') : '—'}</td>
                    <td>{a.doc_no}</td>
                    <td>{CASHBACK_TYPE[a.biz_type] ?? a.biz_type}</td>
                    <td>{prodName(a.product_id)}</td>
                    <td>{a.serial || '—'}</td>
                    <td>{a.store_name || '—'}</td>
                    <td className="num">{a.qty}</td>
                    <td className="num">¥{Number(a.amount ?? 0).toFixed(2)}</td>
                    <td className="num">{a.before_cost != null && a.after_cost != null ? `${Number(a.before_cost).toFixed(2)} → ${Number(a.after_cost).toFixed(2)}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
