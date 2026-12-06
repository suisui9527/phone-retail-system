import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api, { asArray, type ImportResult, type RegionEntity, type RolePermissions, type Staff, type Store, type StoreAccount, type SysRole } from '../api';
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

      <RolesSection toast={toast} />

      <RegionsSection toast={toast} />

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
  const [regionId, setRegionId] = useState(props.initial?.regionId || '');
  const [districtId, setDistrictId] = useState(props.initial?.districtId || '');
  const [regionEntities, setRegionEntities] = useState<RegionEntity[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.regions().then((rows) => setRegionEntities(asArray<RegionEntity>(rows))).catch(() => setRegionEntities([]));
  }, []);
  const regionOpts = regionEntities.filter((r) => r.kind === 'region');
  const districtOpts = regionEntities.filter((r) => r.kind === 'district' && (!regionId || !r.parent_id || r.parent_id === regionId));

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
          regionId: regionId || null, districtId: districtId || null,
        });
      } else {
        await api.createStore({
          name: name.trim(), address: address.trim(), phone: phone.trim(),
          regionId: regionId || null, districtId: districtId || null,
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
            <label htmlFor="sf-region">大区（在下方「大区 / 小区」中维护）</label>
            <select id="sf-region" className="select" value={regionId} onChange={(e) => { setRegionId(e.target.value); setDistrictId(''); }}>
              <option value="">未归属</option>
              {regionOpts.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sf-district">小区</label>
            <select id="sf-district" className="select" value={districtId} onChange={(e) => setDistrictId(e.target.value)}>
              <option value="">未归属</option>
              {districtOpts.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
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
  const [roles, setRoles] = useState<SysRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [storeId, setStoreId] = useState('');
  const [roleId, setRoleId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<StoreAccount | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [editTarget, setEditTarget] = useState<StoreAccount | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(asArray<StoreAccount>(await api.storeAccounts()));
      setRoles(asArray<SysRole>(await api.roles().catch(() => [])));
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
      await api.createStoreAccount({
        username: username.trim(),
        password,
        storeId,
        roleId: roleId || null,
        expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59`).toISOString() : null,
      });
      props.toast('门店账号已创建');
      setUsername('');
      setPassword('');
      setStoreId('');
      setRoleId('');
      setExpiresAt('');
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
      <p className="page-sub">门店账号绑定一家门店，登录后只能处理本店（及额外授权门店）的收银、订单、库存、采购入库与调拨确认；绑定角色后按角色权限矩阵再收口。</p>
      <form onSubmit={create} className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input className="input" style={{ maxWidth: 180 }} placeholder="登录账号" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        <input className="input" style={{ maxWidth: 180 }} placeholder="初始密码" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        <select className="select" style={{ maxWidth: 200 }} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
          <option value="">选择绑定门店</option>
          {props.stores.filter((s) => !s.isWarehouse).map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <select className="select" style={{ maxWidth: 160 }} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          <option value="">不绑角色（全权）</option>
          {roles.filter((r) => r.active).map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
        <label className="small">到期日
          <input className="input" style={{ maxWidth: 160, display: 'inline-block', marginLeft: 6 }} type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
        </label>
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
                <th>角色</th>
                <th>额外授权门店</th>
                <th>到期</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="bold">{a.username}</td>
                  <td>{a.store_name || '—'}</td>
                  <td>{a.role_name || '未绑定'}</td>
                  <td>{(a.extra_store_names || []).join('、') || '—'}</td>
                  <td>{a.expires_at ? String(a.expires_at).slice(0, 10) : '长期'}</td>
                  <td>{a.active === false ? <span className="tag">已停用</span> : <span className="tag tag-green">启用中</span>}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setEditTarget(a)}>
                      编辑权限
                    </button>{' '}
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
      {editTarget && (
        <StoreAccountEditForm
          account={editTarget}
          stores={props.stores}
          roles={roles}
          onClose={() => setEditTarget(null)}
          onSaved={async () => {
            setEditTarget(null);
            props.toast('账号权限已更新');
            await load();
          }}
        />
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

/* ---------------- 门店账号权限编辑（第七批） ---------------- */

function StoreAccountEditForm(props: {
  account: StoreAccount;
  stores: Store[];
  roles: SysRole[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const a = props.account;
  const [storeId, setStoreId] = useState(a.store_id || '');
  const [roleId, setRoleId] = useState(a.role_id || '');
  const [extras, setExtras] = useState<string[]>(a.extra_store_ids || []);
  const [expires, setExpires] = useState(a.expires_at ? String(a.expires_at).slice(0, 10) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.updateStoreAccount(a.id, {
        storeId,
        roleId: roleId || null,
        extraStoreIds: extras.filter((x) => x !== storeId),
        expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
      });
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`编辑权限 — ${a.username}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>绑定门店（本店）</label>
          <select className="select" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            {props.stores.filter((s) => !s.isWarehouse).map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>绑定角色（不绑 = 在门店范围内全权）</label>
          <select className="select" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            <option value="">不绑角色</option>
            {props.roles.filter((r) => r.active).map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>额外授权门店（可达范围 = 本店 + 以下门店）</label>
          <div className="inline-row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {props.stores.filter((s) => s.id !== storeId && !s.isWarehouse).map((s) => (
              <label key={s.id} className="small">
                <input
                  type="checkbox"
                  checked={extras.includes(s.id)}
                  onChange={(e) => setExtras(e.target.checked ? [...extras, s.id] : extras.filter((x) => x !== s.id))}
                />{' '}
                {s.name}
              </label>
            ))}
            {props.stores.length <= 1 && <span className="muted small">暂无其他门店</span>}
          </div>
        </div>
        <div className="field">
          <label>账号到期日（留空 = 长期有效；到期后禁止登录）</label>
          <input className="input" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
        </div>
        <div className="form-actions">
          <button className="btn" type="button" onClick={props.onClose}>取消</button>
          <button className="btn btn-red" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- 角色管理（第七批） ---------------- */

const MODULE_LABELS: [string, string][] = [
  ['dashboard', '概览'], ['pos', '收银'], ['inventory', '库存'], ['products', '商品'], ['members', '会员'],
  ['orders', '订单'], ['manage', '管理'], ['finance', '财务'], ['recycle', '回收'], ['carrier', '运营商'],
  ['reports', '报表'], ['subsidy', '国补'], ['distribution', '分销'], ['marketing', '营销'], ['ops', '运营'],
  ['assets', '资产'], ['aftersales', '售后'],
];
const OPS_LABELS: [keyof RolePermissions['ops'], string][] = [
  ['checkout', '开单'], ['void', '作废'], ['refund', '退货'], ['price', '改价'], ['export', '导出'],
];

function RolesSection(props: { toast: (m: string) => void }) {
  const [roles, setRoles] = useState<SysRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<SysRole | null>(null);
  const [newName, setNewName] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRoles(asArray<SysRole>(await api.roles()));
    } catch {
      setRoles([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const addRole = async () => {
    if (!newName.trim()) {
      props.toast('请填写角色名称');
      return;
    }
    try {
      const modules: Record<string, boolean> = {};
      for (const [k] of MODULE_LABELS) modules[k] = false;
      await api.createRole({
        name: newName.trim(),
        permissions: { modules, ops: { checkout: false, void: false, refund: false, price: false, export: false } },
      });
      setNewName('');
      props.toast('角色已新增，请点「编辑权限」勾选权限');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '新增失败');
    }
  };

  return (
    <>
      <h2 className="section-title">角色权限</h2>
      <p className="page-sub">账号绑定角色后，按矩阵收口：模块不可见且接口拒绝、关键操作（开单/作废/退货/改价/导出）逐项开关。不绑角色的账号保持原有全权行为。</p>
      {loading ? (
        <div className="empty">正在加载角色…</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>角色</th>
                <th>可用模块</th>
                <th>关键操作</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => (
                <tr key={r.id}>
                  <td className="bold">{r.name}</td>
                  <td className="small">{MODULE_LABELS.filter(([k]) => r.permissions.modules[k]).map(([, l]) => l).join('、') || '无'}</td>
                  <td className="small">{OPS_LABELS.filter(([k]) => r.permissions.ops[k]).map(([, l]) => l).join('、') || '无'}</td>
                  <td>{r.active ? <span className="tag tag-green">启用</span> : <span className="tag">已停用</span>}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => setEditing(r)}>编辑权限</button>{' '}
                    {r.active ? (
                      <button className="btn btn-sm" type="button" onClick={() => void api.deleteRole(r.id).then(() => load()).catch((e) => props.toast(e instanceof Error ? e.message : '停用失败'))}>停用</button>
                    ) : (
                      <button className="btn btn-sm" type="button" onClick={() => void api.updateRole(r.id, { active: true }).then(() => load()).catch((e) => props.toast(e instanceof Error ? e.message : '启用失败'))}>启用</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="inline-row" style={{ gap: 8, marginTop: 10 }}>
        <input className="input" style={{ maxWidth: 200 }} placeholder="新角色名称" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button className="btn btn-sm" type="button" onClick={() => void addRole()}>新增角色</button>
      </div>
      {editing && (
        <RoleEditForm
          role={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            props.toast('角色权限已保存');
            await load();
          }}
        />
      )}
    </>
  );
}

function RoleEditForm(props: { role: SysRole; onClose: () => void; onSaved: () => void }) {
  const [modules, setModules] = useState<Record<string, boolean>>({ ...props.role.permissions.modules });
  const [ops, setOps] = useState({ ...props.role.permissions.ops });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.updateRole(props.role.id, { permissions: { modules, ops } });
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`编辑权限 — ${props.role.name}`} onClose={props.onClose}>
      <form onSubmit={submit}>
        {error && <div className="error-box">{error}</div>}
        <div className="field">
          <label>模块权限</label>
          <div className="inline-row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {MODULE_LABELS.map(([k, l]) => (
              <label key={k} className="small">
                <input type="checkbox" checked={!!modules[k]} onChange={(e) => setModules({ ...modules, [k]: e.target.checked })} /> {l}
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <label>关键操作</label>
          <div className="inline-row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {OPS_LABELS.map(([k, l]) => (
              <label key={k} className="small">
                <input type="checkbox" checked={!!ops[k]} onChange={(e) => setOps({ ...ops, [k]: e.target.checked })} /> {l}
              </label>
            ))}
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

/* ---------------- 大区 / 小区（第七批） ---------------- */

function RegionsSection(props: { toast: (m: string) => void }) {
  const [rows, setRows] = useState<RegionEntity[]>([]);
  const [loading, setLoading] = useState(true);
  const [regionName, setRegionName] = useState('');
  const [districtName, setDistrictName] = useState('');
  const [districtParent, setDistrictParent] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(asArray<RegionEntity>(await api.regions()));
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const regions = rows.filter((r) => r.kind === 'region');
  const districts = rows.filter((r) => r.kind === 'district');
  const parentName = (id?: string | null) => regions.find((r) => r.id === id)?.name || '—';

  const add = async (kind: 'region' | 'district') => {
    const name = kind === 'region' ? regionName.trim() : districtName.trim();
    if (!name) {
      props.toast(kind === 'region' ? '请填写大区名称' : '请填写小区名称');
      return;
    }
    try {
      await api.createRegion({ name, kind, parentId: kind === 'district' ? districtParent || null : null });
      if (kind === 'region') setRegionName('');
      else setDistrictName('');
      props.toast('已新增');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '新增失败');
    }
  };

  const rename = async (r: RegionEntity) => {
    const name = window.prompt(`重命名${r.kind === 'region' ? '大区' : '小区'}`, r.name);
    if (!name || !name.trim() || name.trim() === r.name) return;
    try {
      await api.updateRegion(r.id, { name: name.trim() });
      props.toast('已重命名（门店归属名称已同步）');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '重命名失败');
    }
  };

  const remove = async (r: RegionEntity) => {
    if (!window.confirm(`确认删除${r.kind === 'region' ? '大区' : '小区'}「${r.name}」？门店的该归属会被清空（报表文本保留）。`)) return;
    try {
      await api.deleteRegion(r.id);
      props.toast('已删除');
      await load();
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '删除失败');
    }
  };

  return (
    <>
      <h2 className="section-title">大区 / 小区</h2>
      <p className="page-sub">组织层级实体：先建大区、再建归属大区的小区；门店编辑里从下拉选择归属，报表维度沿用归属名称。</p>
      {loading ? (
        <div className="empty">正在加载区域…</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>所属大区</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="bold">{r.name}</td>
                  <td>{r.kind === 'region' ? '大区' : '小区'}</td>
                  <td>{r.kind === 'district' ? parentName(r.parent_id) : '—'}</td>
                  <td>
                    <button className="btn btn-sm" type="button" onClick={() => void rename(r)}>重命名</button>{' '}
                    <button className="btn btn-sm" type="button" onClick={() => void remove(r)}>删除</button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">暂无区域，请在下方新增。</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <div className="inline-row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <input className="input" style={{ maxWidth: 180 }} placeholder="大区名称" value={regionName} onChange={(e) => setRegionName(e.target.value)} />
        <button className="btn btn-sm" type="button" onClick={() => void add('region')}>新增大区</button>
        <input className="input" style={{ maxWidth: 180 }} placeholder="小区名称" value={districtName} onChange={(e) => setDistrictName(e.target.value)} />
        <select className="select" style={{ maxWidth: 180 }} value={districtParent} onChange={(e) => setDistrictParent(e.target.value)}>
          <option value="">所属大区（可选）</option>
          {regions.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
        <button className="btn btn-sm" type="button" onClick={() => void add('district')}>新增小区</button>
      </div>
      {districts.length > 0 && <p className="muted small">共 {regions.length} 个大区、{districts.length} 个小区。</p>}
    </>
  );
}
