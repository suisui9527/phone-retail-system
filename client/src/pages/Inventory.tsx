import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import api, {
  asArray,
  fmtMoney,
  type Movement,
  type Product,
  type Purchase,
  type SerialTraceResult,
  type StockRow,
  type Store,
} from '../api';
import { Empty, Modal } from '../components/ui';

type SubTab = 'stock' | 'purchase' | 'transfer' | 'movements' | 'purchases' | 'trace';

function isSerialManaged(p: Product): boolean {
  return p.serialManaged === true || p.hasSerial === true;
}

export default function InventoryPage(props: {
  stores: Store[];
  storeId: string;
  toast: (m: string) => void;
}) {
  const { stores, storeId, toast } = props;
  const [tab, setTab] = useState<SubTab>('stock');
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
        <button type="button" className={tab === 'movements' ? 'active' : ''} onClick={() => setTab('movements')}>流水台账</button>
        <button type="button" className={tab === 'purchases' ? 'active' : ''} onClick={() => setTab('purchases')}>入库单</button>
        <button type="button" className={tab === 'trace' ? 'active' : ''} onClick={() => setTab('trace')}>串码轨迹</button>
      </div>

      {tab === 'stock' && <StockTab storeId={storeId} concreteStoreId={concreteStoreId} toast={toast} />}
      {tab === 'purchase' && (
        <PurchaseTab storeId={concreteStoreId} storeName={concreteStore?.name || ''} toast={toast} />
      )}
      {tab === 'transfer' && (
        <TransferTab stores={stores} fromStoreId={concreteStoreId} toast={toast} />
      )}
      {tab === 'movements' && <MovementsTab storeId={storeId} />}
      {tab === 'purchases' && <PurchasesTab storeId={storeId} />}
      {tab === 'trace' && <SerialTraceTab />}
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
  if (rows.length === 0) return <Empty text="暂无库存，请先采购入库。" />;

  return (
    <>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>商品</th>
              <th>规格</th>
              <th>门店</th>
              <th className="num">在库数量</th>
              <th>串号</th>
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

function PurchaseTab(props: { storeId: string; storeName: string; toast: (m: string) => void }) {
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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!props.storeId) {
      setError('请先在「管理」中新增一家门店');
      return;
    }
    const items: { productId: string; qty: number; costPrice: number; serials: string[] }[] = [];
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
      }
      items.push({ productId: p.id, qty, costPrice, serials });
    }
    if (items.length === 0) {
      setError('请至少添加一行商品');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.createPurchase({
        storeId: props.storeId,
        supplier: supplier.trim(),
        remark: remark.trim(),
        items,
      });
      props.toast('采购入库成功');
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
                      {isSerialManaged(x) ? '（串号）' : ''}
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
                  {Array.from({ length: Math.max(qtyNum, 1) }, (_, i) => (
                    <input
                      key={i}
                      className="input"
                      value={r.serials[i] || ''}
                      onChange={(e) => setSerial(r.key, i, e.target.value)}
                      placeholder={`第 ${i + 1} 台 IMEI`}
                    />
                  ))}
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
      setError('串号商品请填写要调拨的串号');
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
      props.toast('调拨成功');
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
          <label htmlFor="tr-serial">串号（IMEI）</label>
          <input
            id="tr-serial"
            className="input"
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            placeholder="填写要调拨的串号"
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
          {busy ? '调拨中…' : '确认调拨'}
        </button>
      </div>
    </form>
  );
}

/* ---------------- 流水台账 ---------------- */

function MovementsTab(props: { storeId: string }) {
  const [rows, setRows] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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
            <th>串号</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m, i) => (
            <tr key={m.id || i}>
              <td>{m.createdAt || '—'}</td>
              <td>{m.type || '—'}</td>
              <td>{m.productName || '—'}</td>
              <td>{m.storeName || '—'}</td>
              <td className="num">{m.qty ?? '—'}</td>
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

function PurchasesTab(props: { storeId: string }) {
  const [list, setList] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .purchases(props.storeId)
      .then((l) => {
        if (alive) setList(asArray<Purchase>(l));
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : '入库单加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [props.storeId]);

  if (loading) return <div className="empty">正在加载入库单…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (list.length === 0) return <Empty text="暂无入库单。" />;

  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>时间</th>
            <th>供应商</th>
            <th>门店</th>
            <th className="num">总成本</th>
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
                  <td>{p.storeName || '—'}</td>
                  <td className="num bold">{fmtMoney(total)}</td>
                  <td>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => setExpanded(open ? null : p.id)}
                    >
                      {open ? '收起明细' : '查看明细'}
                    </button>
                  </td>
                </tr>
                {open && (
                  <tr key={`${p.id}-detail`}>
                    <td colSpan={5} style={{ background: '#fafafa' }}>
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
    </div>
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

function SerialTraceTab() {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SerialTraceResult | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (!q) {
      setError('请输入串码（IMEI）');
      return;
    }
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const r = await api.serialTrace(q);
      setResult(r);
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
          placeholder="输入串码 / IMEI 后点查询"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button className="btn btn-red" type="submit" disabled={loading}>
          {loading ? '查询中…' : '查询'}
        </button>
      </form>

      {error && <div className="error-box">{error}</div>}
      {!error && !result && !loading && <Empty text="输入任意一台机的串码，就能看到它从入库到售出、售后的全程轨迹。" />}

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
