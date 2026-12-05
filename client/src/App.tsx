import { useCallback, useEffect, useState } from 'react';
import api, { type AuthState } from './api';
import LoginPage, { SetupPage } from './pages/Auth';
import PlatformShell from './pages/Platform';
import Workbench from './pages/Workbench';

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refreshAuth = useCallback(async () => {
    try {
      const s = await api.authState();
      setAuth(s);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法连接服务器，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // 退出失败也回到登录页
    }
    await refreshAuth();
  };

  if (loading) {
    // index.html 里的静态启动提示仍在展示，这里保持一致，不做无限转圈之外的事。
    return null;
  }

  if (error && !auth) {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <h1>手机零售销售系统</h1>
          <p className="sub">{error}</p>
          <button className="btn btn-red btn-block" type="button" onClick={() => void refreshAuth()}>
            重新打开
          </button>
        </div>
      </div>
    );
  }

  if (auth && !auth.initialized) {
    return <SetupPage onDone={refreshAuth} />;
  }

  if (!auth || !auth.loggedIn || !auth.user) {
    return <LoginPage onDone={refreshAuth} />;
  }

  const user = auth.user;
  const viewingTenant = user.viewingTenantId;

  // 超管且不在查看商户 → 平台控制台
  if (user.role === 'super_admin' && !viewingTenant) {
    return <PlatformShell user={user} onLogout={handleLogout} onAuthChange={refreshAuth} />;
  }

  // 商户管理员，或超管正在查看某商户 → 门店工作台
  return (
    <Workbench
      user={user}
      viewingTenant={viewingTenant ?? null}
      onLogout={handleLogout}
      onExitView={async () => {
        await api.exitView();
        await refreshAuth();
      }}
    />
  );
}
