import { useEffect, useState, type FormEvent } from 'react';
import { apiRaw, fmtMoney } from '../api';
import { Modal, useToast } from '../components/ui';
import {
  arrOf, dt, num, qs, str, SubTabs, Stats, Tag, Tbl, todayStr, yuanOf, type R,
} from './modShared';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败';
}

/** 固定资产状态（服务端 status 枚举） */
const ASSET_STATUS: Record<string, string> = {
  in_use: '使用中', idle: '闲置', repair: '维修中', scrapped: '已报废', sold: '已售出',
};

export default function AssetsPage(props: { storeId: string; toast: (m: string) => void }) {
  const [tab, setTab] = useState('fixed');
  return (
    <div>
      <h1 className="page-title">资产</h1>
      <p className="page-sub">固定资产与办公用品。金额均为元；折旧按直线法按月计提。</p>
      <SubTabs
        cur={tab}
        onChange={setTab}
        tabs={[
          { key: 'fixed', label: '固定资产' },
          { key: 'office', label: '办公用品' },
          { key: 'products', label: '资产商品目录' },
          { key: 'records', label: '折旧 / 变动 / 售出' },
          { key: 'stats', label: '统计' },
        ]}
      />
      {tab === 'fixed' && <FixedSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'office' && <OfficeSection storeId={props.storeId} toast={props.toast} />}
      {tab === 'products' && <ProductsSection toast={props.toast} />}
      {tab === 'records' && <RecordsSection toast={props.toast} />}
      {tab === 'stats' && <StatsSection />}
    </div>
  );
}

/* ---------------- 固定资产 ---------------- */

function FixedSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [changeAsset, setChangeAsset] = useState<R | null>(null);
  const [sellAsset, setSellAsset] = useState<R | null>(null);
  const [period, setPeriod] = useState(todayStr().slice(0, 7));
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(
        `/api/assets/list-fixed-assets${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, status: status || undefined, limit: 300 })}`,
      );
      setList(arrOf(res, 'assets'));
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
  const postDepreciation = async () => {
    try {
      await apiRaw.post('/api/assets/post-depreciation', { period });
      toast(`已计提折旧至 ${period}`);
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 160 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="in_use">在用</option>
          <option value="idle">闲置</option>
          <option value="repair">送修</option>
          <option value="scrapped">已报废</option>
          <option value="sold">已售出</option>
        </select>
        <input className="input" style={{ maxWidth: 150 }} type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
        <button className="btn btn-sm" type="button" onClick={() => void postDepreciation()}>计提折旧至该月</button>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>登记固定资产</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无固定资产。"
        cols={[
          { label: '资产', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '分类', render: (r) => str(r, 'category') || '—' },
          { label: '购入日期', render: (r) => str(r, 'purchase_date', 'purchaseDate') || '—' },
          { label: '原值', num: true, render: (r) => yuanOf(r, 'original_cents', 'originalYuan') },
          { label: '累计折旧', num: true, render: (r) => yuanOf(r, 'accrued_cents', 'accruedYuan') },
          { label: '净值', num: true, render: (r) => yuanOf(r, 'net_cents', 'netYuan') },
          { label: '保管人', render: (r) => str(r, 'custodian_name', 'custodianName') || '—' },
          { label: '状态', render: (r) => <Tag text={ASSET_STATUS[str(r, 'status')] || str(r, 'status') || '—'} tone={str(r, 'status') === 'in_use' ? 'green' : str(r, 'status') === 'scrapped' || str(r, 'status') === 'sold' ? 'red' : 'amber'} /> },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => setChangeAsset(r)}>变动</button>
                {str(r, 'status') !== 'sold' && str(r, 'status') !== 'scrapped' && (
                  <button className="btn btn-sm" type="button" onClick={() => setSellAsset(r)}>出售</button>
                )}
              </span>
            ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <FixedForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('固定资产已登记');
            await load();
          }}
        />
      )}
      {changeAsset && (
        <ChangeForm
          asset={changeAsset}
          onClose={() => setChangeAsset(null)}
          onSaved={async () => {
            setChangeAsset(null);
            toast('资产变动已登记');
            await load();
          }}
        />
      )}
      {sellAsset && (
        <SellForm
          asset={sellAsset}
          onClose={() => setSellAsset(null)}
          onSaved={async () => {
            setSellAsset(null);
            toast('资产已售出');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function FixedForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayStr());
  const [original, setOriginal] = useState('');
  const [lifeYears, setLifeYears] = useState('5');
  const [custodianName, setCustodianName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const o = Number(original);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!name.trim()) {
      setError('请填写资产名称');
      return;
    }
    if (!Number.isFinite(o) || o <= 0) {
      setError('请输入大于 0 的原值');
      return;
    }
    const life = Number(lifeYears);
    if (!Number.isFinite(life) || life < 1 || life > 50) {
      setError('使用年限为 1–50 年');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/register-fixed-asset', {
        name: name.trim(), category: category.trim() || undefined, purchaseDate,
        originalYuan: o, lifeYears: life, storeId,
        custodianName: custodianName.trim() || undefined, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记固定资产（直线法折旧）" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>资产名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：收银电脑" />
          </div>
          <div className="field">
            <label>分类</label>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>购入日期 *</label>
            <input className="input" type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
          </div>
          <div className="field">
            <label>原值（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={original} onChange={(e) => setOriginal(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>使用年限（1–50 年）*</label>
            <input className="input" type="number" min={1} max={50} value={lifeYears} onChange={(e) => setLifeYears(e.target.value)} />
          </div>
          <div className="field">
            <label>保管人</label>
            <input className="input" value={custodianName} onChange={(e) => setCustodianName(e.target.value)} />
          </div>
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

function ChangeForm(props: { asset: R; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState('transfer');
  const [stores, setStores] = useState<R[]>([]);
  const [toStoreId, setToStoreId] = useState('');
  const [statusTarget, setStatusTarget] = useState('idle');
  const [cost, setCost] = useState('');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiRaw.get<R>('/api/stores').then((r) => setStores(arrOf(r, 'stores'))).catch(() => setStores([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (type === 'transfer' && !toStoreId) {
      setError('调拨请选择调入门店');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/change-fixed-asset', {
        assetId: str(props.asset, 'id'), type,
        ...(type === 'transfer' ? { toStoreId } : {}),
        ...(type === 'status' ? { statusTarget } : {}),
        ...(cost ? { costYuan: Number(cost) } : {}),
        detail: detail.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`资产变动 — ${str(props.asset, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>变动类型</label>
          <select className="select" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="transfer">调拨</option>
            <option value="repair">送修</option>
            <option value="repair_done">维修完成</option>
            <option value="scrap">报废</option>
            <option value="status">状态变更</option>
          </select>
        </div>
        {type === 'transfer' && (
          <div className="field">
            <label>调入门店 *</label>
            <select className="select" value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
              <option value="">请选择</option>
              {stores.map((s) => (
                <option key={str(s, 'id')} value={str(s, 'id')}>{str(s, 'name')}</option>
              ))}
            </select>
          </div>
        )}
        {type === 'status' && (
          <div className="field">
            <label>目标状态</label>
            <select className="select" value={statusTarget} onChange={(e) => setStatusTarget(e.target.value)}>
              <option value="in_use">在用</option>
              <option value="idle">闲置</option>
            </select>
          </div>
        )}
        {(type === 'repair' || type === 'repair_done') && (
          <div className="field">
            <label>维修费用（元）</label>
            <input className="input" type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
        )}
        <div className="field">
          <label>变动说明</label>
          <input className="input" value={detail} onChange={(e) => setDetail(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认变动'}</button>
        </div>
      </form>
    </Modal>
  );
}

function SellForm(props: { asset: R; onClose: () => void; onSaved: () => void }) {
  const [saleDate, setSaleDate] = useState(todayStr());
  const [price, setPrice] = useState('');
  const [buyer, setBuyer] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    if (!Number.isFinite(p) || p < 0) {
      setError('请输入售价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/sell-fixed-asset', {
        assetId: str(props.asset, 'id'), saleDate, priceYuan: p,
        buyer: buyer.trim() || undefined, note: note.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`出售资产 — ${str(props.asset, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>出售日期 *</label>
            <input className="input" type="date" value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
          </div>
          <div className="field">
            <label>售价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>买家</label>
          <input className="input" value={buyer} onChange={(e) => setBuyer(e.target.value)} />
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认出售'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 办公用品 ---------------- */

function OfficeSection(props: { storeId: string; toast: (m: string) => void }) {
  const [list, setList] = useState<R[]>([]);
  const [usages, setUsages] = useState<R[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [adjustSupply, setAdjustSupply] = useState<R | null>(null);
  const [useSupply, setUseSupply] = useState<R | null>(null);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [l, u] = await Promise.all([
        apiRaw.get<R>(`/api/assets/list-office-supplies${qs({ storeId: props.storeId !== 'all' ? props.storeId : undefined, limit: 300 })}`),
        apiRaw.get<R>(`/api/assets/list-office-usages${qs({ limit: 200 })}`),
      ]);
      const rows = arrOf(l, 'supplies');
      setList(rows);
      setTotalValue(rows.reduce((a, r) => a + num(r, 'qty') * num(r, 'price_cents', 'priceYuan'), 0));
      setUsages(arrOf(u, 'usages'));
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
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <Stats items={[{ label: '办公用品库存总值', value: fmtMoney(totalValue) }, { label: '在库品类', value: String(list.length) }]} />
      <div className="toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>办公用品库存</h2>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>登记入库</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无办公用品库存。"
        cols={[
          { label: '用品', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '规格', render: (r) => str(r, 'spec') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '单价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '库存总值', num: true, render: (r) => fmtMoney(num(r, 'qty') * num(r, 'price_cents', 'priceYuan')) },
          {
            label: '操作',
            render: (r) => (
              <span className="inline-row">
                <button className="btn btn-sm" type="button" onClick={() => setUseSupply(r)}>领用</button>
                <button className="btn btn-sm" type="button" onClick={() => setAdjustSupply(r)}>调整</button>
              </span>
            ),
          },
        ]}
        rows={list}
      />
      <h2 className="section-title">领用记录</h2>
      <Tbl
        loading={loading}
        emptyText="暂无领用记录。"
        cols={[
          { label: '用品', render: (r) => str(r, 'supply_name', 'supplyName') || '—' },
          { label: '领用人', render: (r) => str(r, 'user_name', 'userName') || '—' },
          { label: '数量', render: (r) => String(num(r, 'qty')) },
          { label: '用途', render: (r) => str(r, 'purpose') || '—' },
          { label: '领用日期', render: (r) => str(r, 'use_date', 'useDate') || dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={usages}
      />
      {showForm && (
        <OfficeForm
          storeId={props.storeId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('办公用品已入库');
            await load();
          }}
        />
      )}
      {adjustSupply && (
        <AdjustForm
          supply={adjustSupply}
          onClose={() => setAdjustSupply(null)}
          onSaved={async () => {
            setAdjustSupply(null);
            toast('调整已登记');
            await load();
          }}
        />
      )}
      {useSupply && (
        <UseForm
          supply={useSupply}
          onClose={() => setUseSupply(null)}
          onSaved={async () => {
            setUseSupply(null);
            toast('领用已登记');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function OfficeForm(props: { storeId: string; onClose: () => void; onSaved: () => void }) {
  const [storeId] = useState(props.storeId !== 'all' ? props.storeId : '');
  const [name, setName] = useState('');
  const [spec, setSpec] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = Number(qty);
    const p = Number(price);
    if (!storeId) {
      setError('请先选择一家门店');
      return;
    }
    if (!name.trim()) {
      setError('请填写用品名称');
      return;
    }
    if (!Number.isFinite(q) || q < 1 || !Number.isFinite(p) || p < 0) {
      setError('请输入数量与单价');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/register-office-supply', { name: name.trim(), spec: spec.trim() || undefined, storeId, qty: q, priceYuan: p });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记办公用品入库" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>用品名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>规格</label>
            <input className="input" value={spec} onChange={(e) => setSpec(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
          <div className="field">
            <label>单价（元）*</label>
            <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认入库'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AdjustForm(props: { supply: R; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState('restock');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = Number(qty);
    if (!Number.isFinite(q) || q <= 0) {
      setError('请输入大于 0 的数量');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/adjust-office-supply', { supplyId: str(props.supply, 'id'), type, qty: q, note: note.trim() || undefined });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`办公用品调整 — ${str(props.supply, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>调整类型</label>
            <select className="select" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="restock">入库</option>
              <option value="stocktake">盘点校准</option>
              <option value="loss">报损</option>
            </select>
          </div>
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>备注</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认调整'}</button>
        </div>
      </form>
    </Modal>
  );
}

function UseForm(props: { supply: R; onClose: () => void; onSaved: () => void }) {
  const [userName, setUserName] = useState('');
  const [qty, setQty] = useState('1');
  const [useDate, setUseDate] = useState(todayStr());
  const [purpose, setPurpose] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = Number(qty);
    if (!userName.trim()) {
      setError('请填写领用人');
      return;
    }
    if (!Number.isFinite(q) || q < 1) {
      setError('请输入领用数量');
      return;
    }
    if (q > num(props.supply, 'qty')) {
      setError(`库存不足，当前仅 ${num(props.supply, 'qty')} 件`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/use-office-supply', {
        supplyId: str(props.supply, 'id'), userName: userName.trim(), qty: q, useDate,
        purpose: purpose.trim() || undefined,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`办公用品领用 — ${str(props.supply, 'name')}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <p className="muted" style={{ marginTop: 0 }}>当前库存：{num(props.supply, 'qty')} 件</p>
        <div className="form-grid">
          <div className="field">
            <label>领用人 *</label>
            <input className="input" value={userName} onChange={(e) => setUserName(e.target.value)} />
          </div>
          <div className="field">
            <label>数量 *</label>
            <input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>领用日期 *</label>
            <input className="input" type="date" value={useDate} onChange={(e) => setUseDate(e.target.value)} />
          </div>
          <div className="field">
            <label>用途</label>
            <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '登记中…' : '确认领用'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 资产商品目录 ---------------- */

function ProductsSection(_props: { toast: (m: string) => void }) {
  const [kind, setKind] = useState('fixed');
  const [list, setList] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const { toast, node: toastNode } = useToast();
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<R>(`/api/assets/list-asset-products${qs({ kind, includeInactive: true })}`);
      setList(arrOf(res, 'products'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  const toggle = async (p: R) => {
    try {
      await apiRaw.post('/api/assets/set-asset-product-active', { id: str(p, 'id'), active: p.active === false });
      toast(p.active === false ? '已启用' : '已停用');
      await load();
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <select className="select" style={{ maxWidth: 180 }} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="fixed">固定资产商品</option>
          <option value="office">办公用品商品</option>
        </select>
        <div className="spacer" />
        <button className="btn btn-red btn-sm" type="button" onClick={() => setShowForm(true)}>新增资产商品</button>
      </div>
      <Tbl
        loading={loading}
        emptyText="暂无资产商品。"
        cols={[
          { label: '名称', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '分类', render: (r) => str(r, 'category') || '—' },
          { label: '规格', render: (r) => str(r, 'spec') || '—' },
          { label: '单位', render: (r) => str(r, 'unit') || '—' },
          { label: '参考价', num: true, render: (r) => yuanOf(r, 'ref_price_cents', 'refPriceYuan') },
          { label: '状态', render: (r) => <Tag text={r.active === false ? '停用' : '启用'} tone={r.active === false ? 'red' : 'green'} /> },
          {
            label: '操作',
            render: (r) => (
              <button className="btn btn-sm" type="button" onClick={() => void toggle(r)}>{r.active === false ? '启用' : '停用'}</button>
            ),
          },
        ]}
        rows={list}
      />
      {showForm && (
        <AssetProductForm
          kind={kind}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            toast('资产商品已保存');
            await load();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

function AssetProductForm(props: { kind: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [spec, setSpec] = useState('');
  const [unit, setUnit] = useState('台');
  const [refPrice, setRefPrice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写商品名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRaw.post('/api/assets/save-asset-product', {
        kind: props.kind, name: name.trim(), category: category.trim() || undefined,
        spec: spec.trim() || undefined, unit: unit.trim() || '台',
        refPriceYuan: Number(refPrice) || 0,
      });
      props.onSaved();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="新增资产商品" onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="form-grid">
          <div className="field">
            <label>名称 *</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>分类</label>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>规格</label>
            <input className="input" value={spec} onChange={(e) => setSpec(e.target.value)} />
          </div>
          <div className="field">
            <label>单位</label>
            <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>参考价（元）</label>
          <input className="input" type="number" min={0} step="0.01" value={refPrice} onChange={(e) => setRefPrice(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 折旧 / 变动 / 售出 ---------------- */

function RecordsSection(_props: { toast: (m: string) => void }) {
  const [deps, setDeps] = useState<R[]>([]);
  const [changes, setChanges] = useState<R[]>([]);
  const [sales, setSales] = useState<R[]>([]);
  const [totalSales, setTotalSales] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState(todayStr().slice(0, 7));
  const { toast } = useToast();
  void toast;
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [d, c, s] = await Promise.all([
        apiRaw.get<R>(`/api/assets/list-asset-depreciations${qs({ period, limit: 500 })}`),
        apiRaw.get<R>(`/api/assets/list-asset-changes${qs({ limit: 300 })}`),
        apiRaw.get<R>(`/api/assets/list-asset-sales${qs({ limit: 300 })}`),
      ]);
      setDeps(arrOf(d, 'depreciations'));
      setChanges(arrOf(c, 'changes'));
      setSales(arrOf(s, 'sales'));
      setTotalSales(num(s, 'total_cents', 'totalYuan'));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);
  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      <div className="toolbar">
        <label className="muted small">折旧月份</label>
        <input className="input" style={{ maxWidth: 150 }} type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
      </div>
      <h2 className="section-title">折旧明细（{period}）</h2>
      <Tbl
        loading={loading}
        emptyText="该月暂无折旧明细。"
        cols={[
          { label: '资产', render: (r) => <span className="bold">{str(r, 'asset_name', 'assetName') || '—'}</span> },
          { label: '月份', render: (r) => str(r, 'period') || '—' },
          { label: '折旧额', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
        ]}
        rows={deps}
      />
      <h2 className="section-title">变动明细</h2>
      <Tbl
        loading={loading}
        emptyText="暂无资产变动记录。"
        cols={[
          { label: '资产', render: (r) => str(r, 'asset_name', 'assetName') || '—' },
          { label: '类型', render: (r) => str(r, 'type') || '—' },
          { label: '说明', render: (r) => str(r, 'detail') || '—' },
          { label: '费用', num: true, render: (r) => yuanOf(r, 'amount_cents', 'amountYuan') },
          { label: '时间', render: (r) => dt(str(r, 'created_at', 'createdAt')) },
        ]}
        rows={changes}
      />
      <h2 className="section-title">售出明细（售价总额 {fmtMoney(totalSales)}）</h2>
      <Tbl
        loading={loading}
        emptyText="暂无资产售出记录。"
        cols={[
          { label: '资产', render: (r) => <span className="bold">{str(r, 'asset_name', 'assetName') || '—'}</span> },
          { label: '售价', num: true, render: (r) => yuanOf(r, 'price_cents', 'priceYuan') },
          { label: '买家', render: (r) => str(r, 'buyer') || '—' },
          { label: '出售日期', render: (r) => str(r, 'sale_date', 'saleDate') || '—' },
        ]}
        rows={sales}
      />
    </div>
  );
}

/* ---------------- 统计 ---------------- */

function StatsSection() {
  const [stats, setStats] = useState<R | null>(null);
  const [myAssets, setMyAssets] = useState<R[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRaw.get<R>('/api/assets/get-asset-stats'),
      apiRaw.get<R>('/api/assets/list-my-fixed-assets'),
    ])
      .then(([s, m]) => {
        setStats(s);
        setMyAssets(arrOf(m, 'assets'));
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, []);
  if (loading) return <div className="empty">正在加载统计…</div>;
  if (error) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="empty">暂无统计数据。</div>;
  const byStore = arrOf(stats, 'stores', 'by_store', 'byStore');
  return (
    <div>
      <Stats
        items={[
          { label: '固定资产总值', value: fmtMoney(num(stats, 'fixed_original_cents', 'totalOriginalYuan')) },
          { label: '累计折旧', value: fmtMoney(num(stats, 'fixed_accrued_cents', 'totalAccruedYuan')) },
          { label: '固定资产净值', value: fmtMoney(num(stats, 'fixed_net_cents', 'totalNetYuan')) },
          { label: '办公用品库存总值', value: fmtMoney(num(stats, 'office_value_cents', 'totalOfficeYuan')) },
        ]}
      />
      {byStore.length > 0 && (
        <>
          <h2 className="section-title">按门店</h2>
          <Tbl
            cols={[
              { label: '门店', render: (r) => <span className="bold">{str(r, 'store_name', 'storeName')}</span> },
              { label: '固定资产原值', num: true, render: (r) => yuanOf(r, 'original_cents', 'originalYuan') },
              { label: '累计折旧', num: true, render: (r) => yuanOf(r, 'accrued_cents', 'accruedYuan') },
              { label: '净值', num: true, render: (r) => yuanOf(r, 'net_cents', 'netYuan') },
              { label: '办公用品总值', num: true, render: (r) => yuanOf(r, 'office_value_cents', 'officeValueYuan') },
            ]}
            rows={byStore}
          />
        </>
      )}
      <h2 className="section-title">我保管的资产</h2>
      <Tbl
        cols={[
          { label: '资产', render: (r) => <span className="bold">{str(r, 'name')}</span> },
          { label: '净值', num: true, render: (r) => yuanOf(r, 'net_cents', 'netYuan') },
          { label: '状态', render: (r) => ASSET_STATUS[str(r, 'status')] || str(r, 'status') || '—' },
        ]}
        rows={myAssets}
        emptyText="当前登录账号名下暂无保管资产。"
      />
    </div>
  );
}
