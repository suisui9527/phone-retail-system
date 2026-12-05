import { useState, type FormEvent } from 'react';
import api from '../api';

function submitError(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败，请重试';
}

export function SetupPage(props: { onDone: () => Promise<void> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请填写账号和密码');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.setup(username.trim(), password);
      await props.onDone();
    } catch (err) {
      setError(submitError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <h1>创建超级管理员</h1>
        <p className="sub">系统首次使用，请先创建一个超级管理员账号，用于管理全平台商户。</p>
        {error && <div className="error-box">{error}</div>}
        <form onSubmit={submit}>
          <div className="field">
            <label htmlFor="setup-username">账号</label>
            <input
              id="setup-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="请输入超级管理员账号"
            />
          </div>
          <div className="field">
            <label htmlFor="setup-password">密码</label>
            <input
              id="setup-password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="请输入密码"
            />
          </div>
          <div className="field">
            <label htmlFor="setup-confirm">确认密码</label>
            <input
              id="setup-confirm"
              className="input"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              placeholder="请再次输入密码"
            />
          </div>
          <button className="btn btn-red btn-block" type="submit" disabled={busy}>
            {busy ? '创建中…' : '创建超级管理员'}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function LoginPage(props: { onDone: () => Promise<void> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入账号和密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.login(username.trim(), password);
      await props.onDone();
    } catch (err) {
      setError(submitError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <h1>手机零售销售系统</h1>
        <p className="sub">请登录后继续使用。</p>
        {error && <div className="error-box">{error}</div>}
        <form onSubmit={submit}>
          <div className="field">
            <label htmlFor="login-username">账号</label>
            <input
              id="login-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="请输入账号"
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">密码</label>
            <input
              id="login-password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="请输入密码"
            />
          </div>
          <button className="btn btn-red btn-block" type="submit" disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </button>
        </form>
      </div>
    </div>
  );
}
