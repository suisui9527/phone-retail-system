import { useEffect, useState, type ReactNode } from 'react';

/** 通用弹窗。默认点遮罩 / 按 ESC 不关闭（防数据录入类弹窗误关丢已填内容）；
 *  纯提示类弹窗可传 dismissable 恢复点遮罩 / ESC 关闭。 */
export function Modal(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  dismissable?: boolean;
}) {
  useEffect(() => {
    if (!props.dismissable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="modal-backdrop" onClick={props.dismissable ? props.onClose : undefined}>
      <div
        className={props.wide ? 'modal modal-lg' : 'modal'}
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <h3>{props.title}</h3>
        {props.children}
      </div>
    </div>
  );
}

/** 轻提示（toast），由调用方通过 useToast 管理 */
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3200);
    return () => clearTimeout(t);
  }, [msg]);
  const toast = (m: string) => setMsg(m);
  const node = msg ? <div className="toast">{msg}</div> : null;
  return { toast, node };
}

/** 空状态 */
export function Empty(props: { text: string }) {
  return <div className="empty">{props.text}</div>;
}
