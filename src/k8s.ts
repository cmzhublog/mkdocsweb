import { api, type Session } from './api';
import { appURL } from './navigation';
import './ai.css';
import './jenkins.css';
interface Connection {
  configured: boolean;
  name: string;
  endpoint: string;
  hasToken: boolean;
  allowedOrigins: string;
}
interface Tool {
  name: string;
  label: string;
  args: string[];
}
interface Snapshot {
  id: string;
  title: string;
  tool: string;
  text: string;
  createdAt: number;
  truncated: boolean;
}
const fields: Record<string, { label: string; value?: string; type?: string; max?: number }> = {
  context: { label: '集群 context（与 kubeconfig 一致）' },
  namespace: { label: '命名空间', value: 'default' },
  name: { label: 'Pod 名称' },
  container: { label: '容器名称（可选）' },
  previous: { label: '读取上一次退出容器的日志', type: 'checkbox' },
  tail: { label: '日志末尾行数', value: '200', type: 'number', max: 2000 },
  labelSelector: { label: '标签筛选（可选，例如 app=web）' },
  fieldSelector: { label: '事件筛选', value: 'type=Warning' },
  limit: { label: '每页最多条数', value: '100', type: 'number', max: 200 },
  continue: { label: '下一页令牌（如结果包含 continue，原样填写）' },
  apiVersion: { label: '资源 API 版本', value: 'apps/v1' },
  kind: {
    label:
      '资源类型（Deployment / StatefulSet / DaemonSet / ReplicaSet / Job / CronJob / Node / PersistentVolumeClaim）',
    value: 'Deployment',
  },
};
export function mountK8s(session: Session) {
  document.title = 'Kubernetes 故障查询 · MkDocs Web';
  const root = document.querySelector<HTMLElement>('.dashboard-content')!;
  if (session.user.role !== 'admin') {
    root.textContent = 'Kubernetes 控制台当前仅管理员可用。';
    return;
  }
  root.innerHTML = `<div class="dashboard-intro"><h1>Kubernetes 故障查询</h1><p>按集群与命名空间查看 Pod、告警事件和日志，结合 AI 分析故障。</p></div>
    <details class="ai-settings jenkins-settings" open><summary>MCP 连接设置 <span id="k8s-connection-status">正在读取…</span></summary><form id="k8s-connection-form"><p class="ai-help">连接 kubernetes-mcp-server 的 HTTP 服务。集群 kubeconfig 由部署端管理，请使用专用只读账号。</p><label>连接名称<input name="name" required maxlength="60" placeholder="例如：生产集群" /></label><label>MCP 服务地址<input name="endpoint" type="url" required placeholder="http://k8s-mcp:8080/mcp" /></label><label>MCP 代理访问令牌（可选）<input name="token" type="password" autocomplete="off" maxlength="4096" placeholder="Bearer 访问令牌，留空保留已保存值" /></label><p class="ai-help" id="k8s-origins"></p><div class="ai-actions"><button class="primary" type="submit">保存连接</button><button type="button" id="k8s-disconnect">移除连接与查询记录</button></div></form></details>
    <div class="jenkins-workspace"><section class="jenkins-query" aria-labelledby="k8s-query-heading"><h2 id="k8s-query-heading">查询终端</h2><button type="button" id="k8s-connect" class="jenkins-connect">测试连接并加载功能</button><div class="jenkins-shortcuts"><button type="button" data-tool="pods_list_in_namespace">Pod 状态</button><button type="button" data-tool="events_list">告警事件</button><button type="button" data-tool="pods_log">容器日志</button></div><form id="k8s-query-form"><label>查询功能<select id="k8s-tool" aria-label="查询功能"><option value="">请先连接 MCP 服务</option></select></label><div id="k8s-fields"></div><button class="primary" id="k8s-run" disabled>执行只读查询</button></form><p class="ai-help">所有查询均经过平台鉴权和只读工具白名单。查询结果按当前平台账号保留最近 10 条，供 AI 分析时选择。Pod 状态包含重启与就绪信息；默认事件只查 Warning。此页面按需查询，不进行后台监控。日志可能包含敏感业务信息。</p><h3>最近查询</h3><div id="k8s-history"><p class="ai-help">尚无查询记录。</p></div></section>
    <section class="jenkins-result" aria-labelledby="k8s-result-heading"><div class="jenkins-result-heading"><h2 id="k8s-result-heading">查询结果</h2><a class="jenkins-ai-link" id="k8s-analyze" hidden>交给 AI 分析</a></div><p id="k8s-result-meta" class="ai-help">连接服务后，选择功能执行查询。</p><details id="k8s-raw" open><summary>查询证据</summary><pre id="k8s-output" class="jenkins-console" tabindex="0">查询结果将显示在这里。</pre></details></section></div><p id="k8s-status" role="status" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const form = $<HTMLFormElement>('#k8s-connection-form');
  const query = $<HTMLFormElement>('#k8s-query-form');
  const select = $<HTMLSelectElement>('#k8s-tool');
  const status = $('#k8s-status');
  const ai = $<HTMLAnchorElement>('#k8s-analyze');
  let tools: Tool[] = [],
    history: Snapshot[] = [],
    busy = false,
    configured = false;
  const remembered: Record<string, string> = {};
  function controls() {
    root
      .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
        'input,button,select',
      )
      .forEach((el) => {
        el.disabled = busy;
      });
    $<HTMLButtonElement>('#k8s-connect').disabled = busy || !configured;
    $<HTMLButtonElement>('#k8s-disconnect').disabled = busy || !configured;
    select.disabled = busy || !tools.length;
    $<HTMLButtonElement>('#k8s-run').disabled = busy || !tools.length;
    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
      button.disabled = busy || !tools.some((tool) => tool.name === button.dataset.tool);
    });
  }
  function showConnection(cfg: Connection) {
    configured = cfg.configured;
    (form.elements.namedItem('name') as HTMLInputElement).value = cfg.name;
    (form.elements.namedItem('endpoint') as HTMLInputElement).value = cfg.endpoint;
    (form.elements.namedItem('token') as HTMLInputElement).value = '';
    $('#k8s-connection-status').textContent = configured ? '连接已保存' : '尚未配置';
    $('#k8s-origins').textContent =
      `部署允许的 MCP 来源：${cfg.allowedOrigins || '未配置，请设置 K8S_MCP_ALLOWED_ORIGINS'}。令牌加密保存，不会回显。`;
    $<HTMLDetailsElement>('.jenkins-settings').open = !configured;
    controls();
  }
  function rememberFields() {
    $('#k8s-fields')
      .querySelectorAll<HTMLInputElement>('input')
      .forEach((input) => {
        remembered[input.name] = input.type === 'checkbox' ? String(input.checked) : input.value;
      });
  }
  function renderFields() {
    const target = $('#k8s-fields');
    target.replaceChildren();
    const tool = tools.find((tool) => tool.name === select.value);
    for (const name of tool?.args ?? []) {
      if (!fields[name]) continue;
      const field = fields[name];
      const label = document.createElement('label');
      label.textContent = field.label;
      const input = document.createElement('input');
      input.name = name;
      input.type = field.type ?? 'text';
      input.value = remembered[name] ?? field.value ?? '';
      input.maxLength = 2048;
      if (field.max) {
        input.max = String(field.max);
        input.min = '1';
      }
      input.required =
        name === 'context' ||
        (name === 'namespace' && tool?.name !== 'resources_list') ||
        (name === 'name' && ['pods_get', 'pods_log'].includes(tool?.name ?? ''));
      if (input.type === 'checkbox') input.checked = remembered[name] === 'true';
      label.append(input);
      target.append(label);
    }
  }
  select.onchange = () => {
    rememberFields();
    renderFields();
  };
  function showSnapshot(snapshot: Snapshot) {
    $('#k8s-output').textContent = snapshot.text;
    $('#k8s-result-meta').textContent =
      `${snapshot.title}；查询于 ${new Date(snapshot.createdAt).toLocaleString('zh-CN')}${snapshot.truncated ? '；AI 快照已截取前 40000 字节' : ''}。`;
    ai.href = `${appURL('ai')}&source=k8s&context=${encodeURIComponent(snapshot.id)}`;
    ai.hidden = false;
  }
  function renderHistory() {
    const target = $('#k8s-history');
    target.replaceChildren();
    if (!history.length) {
      const p = document.createElement('p');
      p.className = 'ai-help';
      p.textContent = '尚无查询记录。';
      target.append(p);
    }
    history.forEach((snapshot) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jenkins-history-item';
      button.textContent = `${snapshot.title} · ${new Date(snapshot.createdAt).toLocaleTimeString('zh-CN')}`;
      button.onclick = () => showSnapshot(snapshot);
      target.append(button);
    });
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    ai.hidden = true;
    controls();
    status.textContent = '正在处理…';
    try {
      await action();
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      busy = false;
      controls();
    }
  }
  void run(async () => {
    showConnection(await api<Connection>('/k8s/config'));
    const result = await api<{ history: Snapshot[] }>('/k8s/history');
    history = result.history;
    renderHistory();
    status.textContent = configured
      ? '点击“测试连接并加载功能”开始查询。'
      : '请先保存独立 MCP 服务的连接。';
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    void run(async () => {
      showConnection(await api<Connection>('/k8s/config', 'PUT', data));
      tools = [];
      select.replaceChildren(new Option('请测试连接加载功能', ''));
      history = (await api<{ history: Snapshot[] }>('/k8s/history')).history;
      renderHistory();
      $('#k8s-output').textContent = '连接已更新，请重新查询。';
      $('#k8s-result-meta').textContent = '';
      ai.hidden = true;
      status.textContent = '连接已保存，请测试连接后查询。';
    });
  };
  $('#k8s-connect').onclick = () => {
    void run(async () => {
      const result = await api<{ tools: Tool[] }>('/k8s/tools');
      tools = result.tools;
      select.replaceChildren(...tools.map((tool) => new Option(tool.label, tool.name)));
      renderFields();
      status.textContent = tools.length
        ? `连接成功，可用只读功能 ${tools.length} 项。`
        : '服务连接成功，但未发现支持的只读工具。';
    });
  };
  $('#k8s-disconnect').onclick = () => {
    if (!confirm('移除当前账号的 MCP 连接及已保存的查询快照？Kubernetes 本身不会改变。')) return;
    void run(async () => {
      showConnection(await api<Connection>('/k8s/config', 'DELETE'));
      tools = [];
      history = [];
      renderHistory();
      select.replaceChildren(new Option('请先连接 MCP 服务', ''));
      renderFields();
      ai.hidden = true;
      $('#k8s-output').textContent = '连接已移除。';
      status.textContent = '连接与查询记录已移除。';
    });
  };
  query.onsubmit = (event) => {
    event.preventDefault();
    if (!tools.some((tool) => tool.name === select.value)) return;
    rememberFields();
    const args: Record<string, string | number | boolean> = {};
    $('#k8s-fields')
      .querySelectorAll<HTMLInputElement>('input')
      .forEach((input) => {
        if (input.type === 'checkbox') args[input.name] = input.checked;
        else if (input.value !== '')
          args[input.name] = input.type === 'number' ? Number(input.value) : input.value;
      });
    void run(async () => {
      ai.hidden = true;
      const result = await api<{ data: unknown; snapshot: Snapshot }>('/k8s/call', 'POST', {
        tool: select.value,
        args,
      });
      showSnapshot(result.snapshot);
      history = [result.snapshot, ...history].slice(0, 10);
      renderHistory();
      status.textContent = '只读查询完成。可查看结果，或交给 AI 分析并保存为记录。';
    });
  };
  root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
    button.onclick = () => {
      rememberFields();
      select.value = button.dataset.tool!;
      renderFields();
      query.requestSubmit();
    };
  });
}
