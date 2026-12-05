/**
 * modShared.tsx — v26 新模块页面的共享小组件与取值工具。
 * 约定：接口响应里 *_cents 命名的字段值已经是“元”，直接当元显示，不要再除 100；
 * 唯一的例外是 orders.trade_in_cents（真正的分），各页面自行 ÷100。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { apiRaw, asArray, fmtInt, fmtMoney } from '../api';
import { Empty } from '../components/ui';

/** 任意行记录（服务端返回字段名以各 ENDPOINTS 文档为准，未做强类型收窄）。 */
export type R = Record<string, unknown>;

export function gv(r: R | null | undefined, ...keys: string[]): unknown {
  if (!r) return undefined;
  for (const k of keys) {
    const v = r[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function str(r: R | null | undefined, ...keys: string[]): string {
  const v = gv(r, ...keys);
  return v === undefined || v === null ? '' : String(v);
}

export function num(r: R | null | undefined, ...keys: string[]): number {
  const v = gv(r, ...keys);
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function bool(r: R | null | undefined, ...keys: string[]): boolean {
  return gv(r, ...keys) === true;
}

/** 金额：值已是元，直接格式化。 */
export function yuan(v: unknown): string {
  return fmtMoney(typeof v === 'number' ? v : Number(v));
}

/** 金额（字段值是元） */
export function yuanOf(r: R, ...keys: string[]): string {
  return yuan(num(r, ...keys));
}

/** 数量/整数 */
export function intOf(r: R, ...keys: string[]): string {
  return fmtInt(num(r, ...keys));
}

/** ISO 时间 → 本地可读串 */
export function dt(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'number') return new Date(v).toLocaleString('zh-CN');
  const s = String(v);
  return s.replace('T', ' ').slice(0, 19);
}

export function todayStr(): string {
  const d = new Date();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 拼 query：跳过空值 */
export function qs(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** 从对象响应里取数组字段（accounts/flows/bills/... 等键名各异）。 */
export function arrOf(res: unknown, ...keys: string[]): R[] {
  if (Array.isArray(res)) return res as R[];
  if (res && typeof res === 'object') {
    for (const k of keys) {
      const v = (res as R)[k];
      if (Array.isArray(v)) return v as R[];
    }
  }
  return asArray<R>(res);
}

/** 列表加载 hook：path 变化时重查，返回 asArray 容错后的数组。 */
export function useList<T = R>(path: string, deps: unknown[] = []): {
  list: T[];
  loading: boolean;
  error: string;
  reload: () => void;
} {
  const [list, setList] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRaw.get<unknown>(path);
      setList(asArray<T>(res));
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return { list, loading, error, reload: () => setTick((t) => t + 1) };
}

/** 二级页签 */
export function SubTabs(props: {
  tabs: { key: string; label: string }[];
  cur: string;
  onChange: (k: string) => void;
}) {
  return (
    <div className="subtabs">
      {props.tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          className={props.cur === t.key ? 'active' : ''}
          onClick={() => props.onChange(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** 浅色统计卡片 */
export function Stats(props: { items: { label: string; value: string }[] }) {
  if (props.items.length === 0) return null;
  return (
    <div className="stat-grid2">
      {props.items.map((it) => (
        <div className="stat2" key={it.label}>
          <div className="label">{it.label}</div>
          <div className="value">{it.value}</div>
        </div>
      ))}
    </div>
  );
}

export interface Col {
  label: string;
  num?: boolean;
  render: (r: R, i: number) => ReactNode;
}

/** 通用表格：空列表显示 Empty，不造假数据。 */
export function Tbl(props: { cols: Col[]; rows: R[]; emptyText?: string; loading?: boolean }) {
  if (props.loading) return <div className="empty">正在加载…</div>;
  if (props.rows.length === 0) return <Empty text={props.emptyText || '暂无数据。'} />;
  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            {props.cols.map((c) => (
              <th key={c.label} className={c.num ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((r, i) => (
            <tr key={String(gv(r, 'id') ?? i)}>
              {props.cols.map((c) => (
                <td key={c.label} className={c.num ? 'num' : undefined}>
                  {c.render(r, i)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 附件未上线提示（国补/维修报价/会员认证三处共用文案） */
export function UploadPendingNote(props: { where: string }) {
  return (
    <p className="note-box">
      附件上传暂未上线：{props.where}
      暂不支持上传附件文件，记录与审核流程可正常使用；上传功能上线后此处可补传附件。
    </p>
  );
}

/** 状态 tag 的简写 */
export function Tag(props: { text: string; tone?: 'green' | 'amber' | 'red' }) {
  const cls = props.tone === 'green' ? 'tag tag-green' : props.tone === 'amber' ? 'tag tag-amber' : props.tone === 'red' ? 'tag tag-red' : 'tag';
  return <span className={cls}>{props.text}</span>;
}
