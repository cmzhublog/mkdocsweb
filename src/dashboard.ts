import {
  createIcons,
  LayoutDashboard,
  BookOpen,
  GitBranch,
  UserRound,
  Users,
  ArrowUpRight,
  LogOut,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Cloud,
} from 'lucide';
import { api, type Session } from './api';
import { accountPanel } from './account';
import { appURL } from './navigation';
import './dashboard.css';

const icon = (name: string) => `<i data-lucide="${name}" aria-hidden="true"></i>`;

export function mountDashboard(
  session: Session,
  view: 'dashboard' | 'ai' | 'jenkins' | 'huaweicloud' | 'k8s' = 'dashboard',
) {
  const app = document.querySelector<HTMLElement>('#app')!;
  const ai = view === 'ai';
  const jenkins = view === 'jenkins';
  const admin = session.user.role === 'admin';
  document.title = '管理中心 · MkDocs Web';
  app.className = 'dashboard-shell';
  app.innerHTML = `
    <aside class="dashboard-nav" aria-label="管理中心导航">
      <a class="brand" href="./"><span class="brand-mark">m<span>k</span></span><span>MkDocs <b>Web</b></span></a>
      <nav>
        <a class="dashboard-nav-item ${view === 'dashboard' ? 'is-current' : ''}" href="./" ${view === 'dashboard' ? 'aria-current="page"' : ''}>${icon('layout-dashboard')}<span>管理中心</span></a>
        <a class="dashboard-nav-item" href="${appURL('mkdocsme')}">${icon('book-open')}<span>mkdocsme</span></a>
        <a class="dashboard-nav-item" href="${appURL('mkdocsme', true)}">${icon('git-branch')}<span>GitHub 仓库</span></a>
        <a class="dashboard-nav-item ${ai ? 'is-current' : ''}" href="${appURL('ai')}" ${ai ? 'aria-current="page"' : ''}>${icon('sparkles')}<span>应用 AI 助手</span></a>
        ${admin ? `<a class="dashboard-nav-item ${jenkins ? 'is-current' : ''}" href="${appURL('jenkins')}" ${jenkins ? 'aria-current="page"' : ''}>${icon('terminal-square')}<span>Jenkins 控制台</span></a>` : ''}
        ${admin ? `<a class="dashboard-nav-item ${view === 'huaweicloud' ? 'is-current' : ''}" href="${appURL('huaweicloud')}" ${view === 'huaweicloud' ? 'aria-current="page"' : ''}>${icon('cloud')}<span>华为云账单</span></a>` : ''}
        ${admin ? `<a class="dashboard-nav-item ${view === 'k8s' ? 'is-current' : ''}" href="${appURL('k8s')}" ${view === 'k8s' ? 'aria-current="page"' : ''}>${icon('cloud')}<span>Kubernetes 故障查询</span></a>` : ''}
        <div class="dashboard-nav-divider"></div>
        <button class="dashboard-nav-item" data-account="password">${icon('user-round')}<span>账号设置</span></button>
        ${admin ? `<button class="dashboard-nav-item" data-account="users">${icon('users')}<span>用户管理</span></button>` : ''}
      </nav>
      <div class="dashboard-profile"><span class="dashboard-avatar" aria-hidden="true"></span><div><strong data-username></strong><small>${admin ? '管理员' : '普通用户'}</small></div><button class="icon-button" id="dashboard-logout" aria-label="退出登录" title="退出登录">${icon('log-out')}</button></div>
    </aside>
    <main class="dashboard-main">
      <header class="dashboard-topbar"><span>我的工作台</span><span class="dashboard-session">${icon('shield-check')} 已登录</span></header>
      <div class="dashboard-content">
        <div class="dashboard-intro"><h1>管理中心</h1><p><span data-username></span>，欢迎回来。选择一个功能，开始今天的工作。</p></div>
        <section aria-labelledby="dashboard-apps-heading">
          <div class="dashboard-section-heading"><h2 id="dashboard-apps-heading">我的应用</h2><span>写作与文档</span></div>
          <a class="dashboard-writing" href="${appURL('mkdocsme')}">
            <div class="dashboard-writing-copy"><span class="dashboard-app-icon">${icon('book-open')}</span><h3>mkdocsme</h3><p>打开你的 Markdown 写作空间。<br>整理文档、记录想法，让内容持续生长。</p><span class="dashboard-open">进入写作空间 ${icon('arrow-up-right')}</span></div>
            <div class="dashboard-paper" aria-hidden="true"><div class="dashboard-paper-title">从一个想法开始</div><div class="dashboard-paper-line"></div><div class="dashboard-paper-line short"></div><div class="dashboard-paper-rule"></div><div class="dashboard-paper-line"></div><div class="dashboard-paper-line"></div><div class="dashboard-paper-line short"></div><span>Markdown · 你的写作空间</span></div>
          </a>
          <a class="dashboard-repository" href="${appURL('mkdocsme', true)}"><span class="dashboard-app-icon">${icon('git-branch')}</span><div><h3>GitHub 仓库</h3><p>连接仓库、拉取文档，审阅更改后提交与推送。</p></div>${icon('arrow-up-right')}</a>
          <a class="dashboard-repository" href="${appURL('ai')}"><span class="dashboard-app-icon">${icon('sparkles')}</span><div><h3>应用 AI 助手</h3><p>结合应用信息问答、分析工作事项，生成文档与记录。</p></div>${icon('arrow-up-right')}</a>
          ${admin ? `<a class="dashboard-repository" href="${appURL('jenkins')}"><span class="dashboard-app-icon">${icon('terminal-square')}</span><div><h3>Jenkins 控制台</h3><p>通过 MCP 查看任务、构建、日志和队列，交给 AI 分析。</p></div>${icon('arrow-up-right')}</a>` : ''}
          ${admin ? `<a class="dashboard-repository" href="${appURL('huaweicloud')}"><span class="dashboard-app-icon">${icon('cloud')}</span><div><h3>华为云账单</h3><p>按账号同步账单、查看费用统计，交给 AI 分析。</p></div>${icon('arrow-up-right')}</a>` : ''}
          ${admin ? `<a class="dashboard-repository" href="${appURL('k8s')}"><span class="dashboard-app-icon">${icon('cloud')}</span><div><h3>Kubernetes 故障查询</h3><p>查看 Pod、告警事件、日志和工作负载状态，交给 AI 分析。</p></div>${icon('arrow-up-right')}</a>` : ''}
        </section>
        <section class="dashboard-settings" aria-labelledby="dashboard-settings-heading">
          <div class="dashboard-section-heading"><h2 id="dashboard-settings-heading">账号与管理</h2></div>
          <div class="dashboard-setting-list"><button data-account="password">${icon('user-round')}<span><strong>账号设置</strong><small>修改登录密码，管理当前账号</small></span>${icon('arrow-up-right')}</button>${admin ? `<button data-account="users">${icon('users')}<span><strong>用户管理</strong><small>创建账号、调整权限与重置密码</small></span>${icon('arrow-up-right')}</button>` : ''}</div>
        </section>
        <p id="dashboard-status" role="alert"></p>
        <footer class="dashboard-footer">文档与 Git 连接按账号独立保存。</footer>
      </div>
    </main>`;
  app.querySelectorAll<HTMLElement>('[data-username]').forEach((el) => {
    el.textContent = session.user.username;
  });
  app.querySelector<HTMLElement>('.dashboard-avatar')!.textContent = session.user.username
    .slice(0, 1)
    .toUpperCase();
  app.querySelectorAll<HTMLButtonElement>('[data-account]').forEach((button) => {
    button.onclick = () =>
      accountPanel(
        session,
        async () => {},
        button.dataset.account === 'users' ? 'users' : 'password',
      );
  });
  const logout = app.querySelector<HTMLButtonElement>('#dashboard-logout')!;
  logout.onclick = async () => {
    logout.disabled = true;
    const status = app.querySelector<HTMLElement>('#dashboard-status')!;
    status.textContent = '';
    try {
      await api('/auth/logout', 'POST');
      location.assign(appURL('dashboard'));
    } catch (error) {
      status.textContent = `退出失败：${(error as Error).message}`;
      logout.disabled = false;
    }
  };
  createIcons({
    icons: {
      LayoutDashboard,
      BookOpen,
      GitBranch,
      UserRound,
      Users,
      ArrowUpRight,
      LogOut,
      ShieldCheck,
      Sparkles,
      TerminalSquare,
      Cloud,
    },
    attrs: { 'stroke-width': 1.7 },
  });
}
