import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { asArray, type ImportResult, type Staff, type Store, type StoreAccount } from '../api';
import { Empty, Modal, useToast } from '../components/ui';

type ImportType = 'products' | 'members' | 'stock';

const IMPORT_LABEL: Record<ImportType, string> = {
  products: '导入商品',
  members: '导入会员',
  stock: '导入库存',
};

function isActiveStore(s: Store): boolean {
  if (typeof s.active === 'boolean') return s.active;
  if (typeof s.status === 'string') return s.status !== 'disabled' && s.status !== '停用';
  return true;
}
/** 员工角色：后端只认代码 admin/clerk；历史脏数据里的中文值一并归一。 */
function roleCode(role?: string | null): 'admin' | 'clerk' {
  return role === 'admin' || role === '管理员' ? 'admin' : 'clerk';
}
function roleLabel(role?: string | null): string {
  if (role === 'admin' || role === '管理员') return '管理员';
  if (role === 'clerk' || role === '店员') return '店员';
  return role || '—';
}

function isActiveStaff(s: Staff): boolean {
  if (typeof s.active === 'boolean') return s.active;
  if (typeof s.status === 'string') return s.status !== 'disabled' && s.status !== '停用';
  return true;
}

export default function ManagePage(props: {
  stores: Store[];
  onStoresChange: (list: Store[]) => void;
  toast: (m: string) => void;
  currentStoreName: string;
}) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [error, setError] = useState('');
  const [showStoreForm, setShowStoreForm] = useState(false);
  const [editingStore, setEditingStore] = useState<Store | null>(null);
  const [showStaffForm, setShowStaffForm] = useState(false);
  const [editingStaff, setEditingStaff] = useState<Staff | null>(null);
  const { toast, node: toastNode } = useToast();

  const loadStaff = useCallback(async () => {
    setStaffLoading(true);
    try {
      setStaff(asArray<Staff>(await api.staff()));
    } catch (e) {
      setError(e instanceof Error ? e.message : '员工加载失败');
    } finally {
      setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const reloadStores = async () => {
    try {
      props.onStoresChange(asArray<Store>(await api.stores()));
    } catch (e) {
      setError(e instanceof Error ? e.message : '门店列表刷新失败');
    }
  };

  const toggleStore = async (s: Store) => {
    const next = !isActiveStore(s);
    try {
      await api.updateStore(s.id, { active: next, status: next ? 'active' : 'disabled' });
      toast(next ? '门店已启用' : '门店已停用');
      await reloadStores();
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  const toggleStaff = async (s: Staff) => {
    const next = !isActiveStaff(s);
    try {
      await api.updateStaff(s.id, { active: next, status: next ? 'active' : 'disabled' });
      toast(next ? '员工已启用' : '员工已停用');
      await loadStaff();
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败');
    }
  };

  const storeNameOf = (storeId?: string) =>
    props.stores.find((s) => s.id === storeId)?.name || storeId || '—';

  return (
    <div>
      <h1 className="page-title">管理</h1>
      <p className="page-sub">门店、员工与数据导入</p>
      {error && <div className="error-box">{error}</div>}

      <h2 className="section-title">门店管理</h2>
      <div className="toolbar">
        <button className="btn btn-red" type="button" onClick={() => setShowStoreForm(true)}>
          新增门店
        </button>
      </div>
      {props.stores.length === 0 ? (
        <Empty text="暂无门店，请新增第一家门店。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>门店名称</th>
                <th>大区</th>
                <th>小区</th>
                <th>地址</th>
                <th>电话</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {props.stores.map((s) => (
                <tr key={s.id}>
                  <td className="bold">{s.name}</td>
                  <td>{s.region || '—'}</td>
                  <td>{s.district || '—'}</td>
                  <td>{s.address || '—'}</td>
                  <td>{s.phone || '—'}</td>
                  <td>{isActiveStore(s) ? <span className="tag tag-green">营业中</span> : <span className="tag">已停用</span>}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setEditingStore(s)}>
                      编辑
                    </button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => void toggleStore(s)}>
                      {isActiveStore(s) ? '停用' : '启用'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">员工与权限</h2>
      <div className="toolbar">
        <button className="btn btn-red" type="button" onClick={() => setShowStaffForm(true)}>
          新增员工
        </button>
      </div>
      {staffLoading ? (
        <div className="empty">正在加载员工…</div>
      ) : staff.length === 0 ? (
        <Empty text="暂无员工，请新增员工。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>姓名</th>
                <th>工号</th>
                <th>识别码</th>
                <th>角色</th>
                <th>归属门店</th>
                <th>手机号</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((s) => (
                <tr key={s.id}>
                  <td className="bold">{s.name}</td>
                  <td>{s.employeeNo || '—'}</td>
                  <td>{s.recogCode || '—'}</td>
                  <td>{roleLabel(s.role)}</td>
                  <td>{storeNameOf(s.storeId)}</td>
                  <td>{s.phone || '—'}</td>
                  <td>{isActiveStaff(s) ? <span className="tag tag-green">在职</span> : <span className="tag">已停用</span>}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setEditingStaff(s)}>
                      编辑
                    </button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => void toggleStaff(s)}>
                      {isActiveStaff(s) ? '停用' : '启用'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <StoreAccountsSection stores={props.stores} toast={toast} />

      <h2 className="section-title">导入现成数据</h2>
      <ImportSection stores={props.stores} currentStoreName={props.currentStoreName} />

      {(showStoreForm || editingStore) && (
        <StoreForm
          title={editingStore ? `编辑门店 — ${editingStore.name}` : '新增门店'}
          initial={editingStore}
          onClose={() => {
            setShowStoreForm(false);
            setEditingStore(null);
          }}
          onSaved={async () => {
            setShowStoreForm(false);
            setEditingStore(null);
            toast(editingStore ? '门店已更新' : '门店已新增');
            await reloadStores();
          }}
        />
      )}
      {(showStaffForm || editingStaff) && (
        <StaffForm
          title={editingStaff ? `编辑员工 — ${editingStaff.name}` : '新增员工'}
          initial={editingStaff}
          stores={props.stores}
          onClose={() => {
            setShowStaffForm(false);
            setEditingStaff(null);
          }}
          onSaved={async () => {
            setShowStaffForm(false);
            setEditingStaff(null);
            toast(editingStaff ? '员工已更新' : '员工已新增');
            await loadStaff();
          }}
        />
      )}
      {toastNode}
    </div>
  );
}

/* ---------------- 门店表单 ---------------- */

function StoreForm(props: {
  title: string;
  initial: Store | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(props.initial?.name || '');
  const [address, setAddress] = useState(props.initial?.address || '');
  const [phone, setPhone] = useState(props.initial?.phone || '');
  const [region, setRegion] = useState(props.initial?.region || '');
  const [district, setDistrict] = useState(props.initial?.district || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写门店名称');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (props.initial) {
        await api.updateStore(props.initial.id, {
          name: name.trim(), address: address.trim(), phone: phone.trim(),
          region: region.trim() || undefined, district: district.trim() || undefined,
        });
      } else {
        await api.createStore({
          name: name.trim(), address: address.trim(), phone: phone.trim(),
          region: region.trim() || undefined, district: district.trim() || undefined,
        });
      }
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
          <label htmlFor="sf-name">门店名称 *</label>
          <input id="sf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：总店" />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="sf-region">大区</label>
            <input id="sf-region" className="input" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如：华东" />
          </div>
          <div className="field">
            <label htmlFor="sf-district">小区</label>
            <input id="sf-district" className="input" value={district} onChange={(e) => setDistrict(e.target.value)} placeholder="如：苏州片区" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="sf-address">地址</label>
          <input id="sf-address" className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="门店地址" />
        </div>
        <div className="field">
          <label htmlFor="sf-phone">电话</label>
          <input id="sf-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="门店电话" inputMode="tel" />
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

/* ---------------- 员工表单 ---------------- */

function StaffForm(props: {
  title: string;
  initial: Staff | null;
  stores: Store[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(props.initial?.name || '');
  const [role, setRole] = useState<'admin' | 'clerk'>(roleCode(props.initial?.role));
  const [storeId, setStoreId] = useState(props.initial?.storeId || '');
  const [phone, setPhone] = useState(props.initial?.phone || '');
  const [employeeNo, setEmployeeNo] = useState(props.initial?.employeeNo || '');
  const [recogCode, setRecogCode] = useState(props.initial?.recogCode || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写员工姓名');
      return;
    }
    if (role === 'clerk' && !storeId) {
      setError('店员必须选择一家归属门店');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (props.initial) {
        await api.updateStaff(props.initial.id, {
          name: name.trim(), role,
          ...(storeId ? { storeId } : {}),
          phone: phone.trim(),
          employeeNo: employeeNo.trim() || undefined,
          recogCode: recogCode.trim() || undefined,
        });
      } else {
        await api.createStaff({
          name: name.trim(),
          role,
          ...(storeId ? { storeId } : {}),
          phone: phone.trim(),
          employeeNo: employeeNo.trim() || undefined,
          recogCode: recogCode.trim() || undefined,
        });
      }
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
          <label htmlFor="st-name">姓名 *</label>
          <input id="st-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="员工姓名" />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="st-employee-no">工号</label>
            <input id="st-employee-no" className="input" value={employeeNo} onChange={(e) => setEmployeeNo(e.target.value)} placeholder="如：E001" />
          </div>
          <div className="field">
            <label htmlFor="st-recog">识别码</label>
            <input id="st-recog" className="input" value={recogCode} onChange={(e) => setRecogCode(e.target.value)} placeholder="如：RC-2026-001" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="st-role">角色</label>
          <select id="st-role" className="select" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'clerk')}>
            <option value="admin">管理员</option>
            <option value="clerk">店员</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="st-store">归属门店{role === 'clerk' ? ' *' : ''}</label>
          <select id="st-store" className="select" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">请选择门店</option>
            {props.stores.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          {role === 'clerk' && <span className="small muted">店员必须选择一家门店。</span>}
        </div>
        <div className="field">
          <label htmlFor="st-phone">手机号</label>
          <input id="st-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="手机号" inputMode="tel" />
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

/* ---------------- 导入 ---------------- */

function ImportSection(props: { stores: Store[]; currentStoreName: string }) {
  const [type, setType] = useState<ImportType>('products');
  const [storeId, setStoreId] = useState('');
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const downloadTemplate = async () => {
    setDownloading(true);
    setError('');
    try {
      const text = await api.importTemplate(type);
      const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `导入模板-${IMPORT_LABEL[type]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : '模板下载失败');
    } finally {
      setDownloading(false);
    }
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => setError('文件读取失败，请重试');
    reader.readAsText(file);
  };

  const doImport = async () => {
    const csv = csvText.trim();
    if (!csv) {
      setError('请先选择 CSV 文件或粘贴表格内容');
      return;
    }
    if (type === 'stock' && !storeId) {
      setError('导入库存必须先选择目标门店');
      return;
    }
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const res = await api.importCsv(type, {
        ...(type === 'stock' ? { storeId } : {}),
        csv,
      });
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="hint">
        提示：先导商品再导库存；串号商品不走库存导入、走采购入库。
      </div>
      <div className="tabs">
        {(Object.keys(IMPORT_LABEL) as ImportType[]).map((t) => (
          <button key={t} type="button" className={type === t ? 'active' : ''} onClick={() => { setType(t); setResult(null); setError(''); }}>
            {IMPORT_LABEL[t]}
          </button>
        ))}
      </div>
      {error && <div className="error-box">{error}</div>}

      {type === 'stock' && (
        <div className="field" style={{ maxWidth: 360 }}>
          <label htmlFor="imp-store">目标门店 *</label>
          <select id="imp-store" className="select" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">请选择目标门店</option>
            {props.stores.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
      )}

      <div className="toolbar">
        <button className="btn" type="button" onClick={() => void downloadTemplate()} disabled={downloading}>
          {downloading ? '下载中…' : '下载模板'}
        </button>
        <label className="btn" style={{ cursor: 'pointer' }}>
          选择 CSV 文件{fileName ? `：${fileName}` : ''}
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            style={{ display: 'none' }}
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>
      </div>

      <div className="field">
        <label htmlFor="imp-csv">或直接粘贴表格内容（CSV）</label>
        <textarea
          id="imp-csv"
          className="textarea"
          style={{ minHeight: 140 }}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          placeholder={'商品名称,条码,品牌,分类,规格,成本价,零售价,串号管理\n示例行…'}
        />
      </div>

      <button className="btn btn-red" type="button" onClick={() => void doImport()} disabled={busy}>
        {busy ? '导入中…' : `开始${IMPORT_LABEL[type]}`}
      </button>

      {result && (
        <div className="import-result">
          <div className="bold">
            成功 {result.success} 行，失败 {result.failed} 行
          </div>
          {result.errors && result.errors.length > 0 && (
            <ul className="import-errors">
              {result.errors.map((er, i) => (
                <li key={i} className="red small">
                  第 {er.row} 行：{er.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- 门店登录账号（第四批） ---------------- */

function StoreAccountsSection(props: { stores: Store[]; toast: (m: string) => void }) {
  const [rows, setRows] = useState<StoreAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [storeId, setStoreId] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<StoreAccount | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(asArray<StoreAccount>(await api.storeAccounts()));
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      props.toast('请填写登录账号和密码');
      return;
    }
    if (!storeId) {
      props.toast('请选择绑定门店');
      return;
    }
    setBusy(true);
    try {
      await api.createStoreAccount({ username: username.trim(), password, storeId });
      props.toast('门店账号已创建');
      setUsername('');
      setPassword('');
      setStoreId('');
      await load();
    } catch (err) {
      props.toast(err instanceof Error ? err.message : '创建失败');
    } finally {
      setBusy(false);
    }
  };
  const toggle = async (a: StoreAccount) => {
    const next = a.active === false;
    try {
      await api.setStoreAccountActive(a.id, next);
      props.toast(next ? '账号已启用' : '账号已停用');
      await load();
    } catch (err) {
      props.toast(err instanceof Error ? err.message : '操作失败');
    }
  };
  const reset = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget || !newPassword) return;
    try {
      await api.resetStoreAccountPassword(resetTarget.id, newPassword);
      props.toast('密码已重置');
      setResetTarget(null);
      setNewPassword('');
    } catch (err) {
      props.toast(err instanceof Error ? err.message : '重置失败');
    }
  };
  return (
    <>
      <h2 className="section-title">门店登录账号</h2>
      <p className="page-sub">门店账号绑定一家门店，登录后只能处理本店的收银、订单、库存、采购入库与调拨确认。</p>
      <form onSubmit={create} className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input className="input" style={{ maxWidth: 180 }} placeholder="登录账号" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        <input className="input" style={{ maxWidth: 180 }} placeholder="初始密码" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        <select className="select" style={{ maxWidth: 200 }} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">选择绑定门店</option>
          {props.stores.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '创建中…' : '新建门店账号'}</button>
      </form>
      {loading ? (
        <div className="empty">正在加载门店账号…</div>
      ) : rows.length === 0 ? (
        <Empty text="暂无门店登录账号。" />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>登录账号</th>
                <th>绑定门店</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="bold">{a.username}</td>
                  <td>{a.store_name || '—'}</td>
                  <td>{a.active === false ? <span className="tag">已停用</span> : <span className="tag tag-green">启用中</span>}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => { setResetTarget(a); setNewPassword(''); }}>
                      重置密码
                    </button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => void toggle(a)}>
                      {a.active === false ? '启用' : '停用'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resetTarget && (
        <Modal title={`重置密码 — ${resetTarget.username}`} onClose={() => setResetTarget(null)}>
          <form onSubmit={reset}>
            <div className="form-grid">
              <label>新密码
                <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
              </label>
            </div>
            <div className="modal-actions">
              <button className="btn" type="button" onClick={() => setResetTarget(null)}>取消</button>
              <button className="btn btn-red" type="submit" disabled={!newPassword}>确认重置</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
