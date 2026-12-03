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
  path: { label: '文件夹路径', value: '' },
  job_path: { label: '任务路径', value: '' },
  root: { label: '搜索根目录', value: '' },
  build_number: { label: '构建编号或别名', value: 'lastBuild' },
  count: { label: '最近构建数量', value: '10', type: 'number', max: 50 },
  include_recent: { label: '附带最近构建', value: '5', type: 'number', max: 50 },
  tail_lines: { label: '日志末尾行数', value: '200', type: 'number', max: 2000 },
  pattern: { label: '搜索词', value: '' },
  context: { label: '匹配上下文行数', value: '3', type: 'number', max: 50 },
  relative_path: { label: '产物相对路径', value: '' },
  max_bytes: { label: '最大读取字节', value: '100000', type: 'number', max: 100000 },
  depth: { label: '目录深度', value: '3', type: 'number', max: 5 },
  max_jobs: { label: '最多任务数', value: '100', type: 'number', max: 200 },
  status: { label: '状态筛选', value: '' },
  kind: { label: '类型筛选（folder / job / pipeline）', value: '' },
};
export function mountJenkins(session: Session) {
  document.title = 'Jenkins 只读控制台 · MkDocs Web';
  const root = document.querySelector<HTMLElement>('.dashboard-content')!;
  if (session.user.role !== 'admin') {
    root.textContent = 'Jenkins 控制台当前仅管理员可用。';
    return;
  }
  root.innerHTML = `<div class="dashboard-intro"><h1>Jenkins 只读控制台</h1><p>查看任务、构建与日志，把排查过程整理为维护记录。</p></div>
    <details class="ai-settings jenkins-settings" open><summary>MCP 连接设置 <span id="jenkins-connection-status">正在读取…</span></summary><form id="jenkins-connection-form"><p class="ai-help">连接独立的 jenkins-read-only-mcp HTTP 服务，无需 Jenkins 插件。Jenkins 账号和 API Token 在 MCP 服务的部署配置中管理。</p><label>连接名称<input name="name" required maxlength="60" placeholder="例如：内部 Jenkins" /></label><label>MCP 服务地址<input name="endpoint" type="url" required placeholder="http://jenkins-mcp:8000/mcp" /></label><label>MCP 代理访问令牌（可选）<input name="token" type="password" autocomplete="off" maxlength="4096" placeholder="仅用于自有代理的 Bearer 鉴权，留空保留" /></label><p class="ai-help" id="jenkins-origins"></p><div class="ai-actions"><button class="primary" type="submit">保存连接</button><button type="button" id="jenkins-disconnect">移除连接与查询记录</button></div></form></details>
    <div class="jenkins-workspace"><section class="jenkins-query" aria-labelledby="jenkins-query-heading"><h2 id="jenkins-query-heading">查询终端</h2><button type="button" id="jenkins-connect" class="jenkins-connect">测试连接并加载功能</button><div class="jenkins-shortcuts"><button type="button" data-tool="list_jobs">任务列表</button><button type="button" data-tool="list_queue">构建队列</button><button type="button" data-tool="list_running">运行中</button></div><form id="jenkins-query-form"><label>查询功能<select id="jenkins-tool" aria-label="查询功能"><option value="">请先连接 MCP 服务</option></select></label><div id="jenkins-fields"></div><button class="primary" id="jenkins-run" disabled>执行只读查询</button></form><p class="ai-help">所有查询均经过平台鉴权和只读工具白名单。查询结果按当前平台账号保留最近 10 条，供 AI 分析时选择。</p><h3>最近查询</h3><div id="jenkins-history"><p class="ai-help">尚无查询记录。</p></div></section>
    <section class="jenkins-result" aria-labelledby="jenkins-result-heading"><div class="jenkins-result-heading"><h2 id="jenkins-result-heading">查询结果</h2><a class="jenkins-ai-link" id="jenkins-analyze" hidden>交给 AI 分析</a></div><p id="jenkins-result-meta" class="ai-help">连接服务后，选择功能执行查询。</p><div id="jenkins-table"></div><details id="jenkins-raw"><summary>结构化结果</summary><pre id="jenkins-output" class="jenkins-console" tabindex="0">查询结果将显示在这里。</pre></details><div id="jenkins-log-view" hidden><h3>控制台日志</h3><pre id="jenkins-log" class="jenkins-console" tabindex="0"></pre></div></section></div><p id="jenkins-status" role="status" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const form = $<HTMLFormElement>('#jenkins-connection-form');
  const query = $<HTMLFormElement>('#jenkins-query-form');
  const select = $<HTMLSelectElement>('#jenkins-tool');
  const status = $('#jenkins-status');
  const ai = $<HTMLAnchorElement>('#jenkins-analyze');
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
    $<HTMLButtonElement>('#jenkins-connect').disabled = busy || !configured;
    $<HTMLButtonElement>('#jenkins-disconnect').disabled = busy || !configured;
    select.disabled = busy || !tools.length;
    $<HTMLButtonElement>('#jenkins-run').disabled = busy || !tools.length;
    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
      button.disabled = busy || !tools.some((tool) => tool.name === button.dataset.tool);
    });
  }
  function showConnection(cfg: Connection) {
    configured = cfg.configured;
    (form.elements.namedItem('name') as HTMLInputElement).value = cfg.name;
    (form.elements.namedItem('endpoint') as HTMLInputElement).value = cfg.endpoint;
    (form.elements.namedItem('token') as HTMLInputElement).value = '';
    $('#jenkins-connection-status').textContent = configured ? '连接已保存' : '尚未配置';
    $('#jenkins-origins').textContent =
      `部署允许的 MCP 来源：${cfg.allowedOrigins || '未配置，请设置 JENKINS_MCP_ALLOWED_ORIGINS'}。令牌加密保存，不会回显。`;
    $<HTMLDetailsElement>('.jenkins-settings').open = !configured;
    controls();
  }
  function rememberFields() {
    $('#jenkins-fields')
      .querySelectorAll<HTMLInputElement>('input')
      .forEach((input) => {
        remembered[input.name] = input.value;
      });
  }
  function renderFields() {
    const target = $('#jenkins-fields');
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
        input.min = ['include_recent', 'context'].includes(name) ? '0' : '1';
      }
      input.required =
        name === 'job_path' ||
        name === 'relative_path' ||
        (name === 'pattern' && tool?.name === 'search_jobs');
      label.append(input);
      target.append(label);
    }
  }
  select.onchange = () => {
    rememberFields();
    renderFields();
  };
  function showSnapshot(snapshot: Snapshot, data?: unknown) {
    $('#jenkins-output').textContent =
      data === undefined ? snapshot.text : JSON.stringify(data, null, 2);
    $('#jenkins-result-meta').textContent =
      `${snapshot.title}；查询于 ${new Date(snapshot.createdAt).toLocaleString('zh-CN')}${snapshot.truncated ? '；AI 快照已截取前 40000 字节' : ''}。`;
    const object = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const consoleText = typeof object?.console === 'string' ? object.console : '';
    $<HTMLElement>('#jenkins-log-view').hidden = !consoleText;
    $('#jenkins-log').textContent = consoleText;
    $<HTMLDetailsElement>('#jenkins-raw').open = !consoleText;
    ai.href = `${appURL('ai')}&source=jenkins&context=${encodeURIComponent(snapshot.id)}`;
    ai.hidden = false;
    renderTable(object);
  }
  function renderHistory() {
    const target = $('#jenkins-history');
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
      button.onclick = () => {
        let data: unknown;
        try {
          data = JSON.parse(snapshot.text);
        } catch {}
        showSnapshot(snapshot, data);
      };
      target.append(button);
    });
  }
  function renderTable(object?: Record<string, unknown>) {
    const target = $('#jenkins-table');
    target.replaceChildren();
    if (!object) return;
    const rows = Array.isArray(object.jobs)
      ? object.jobs
      : Array.isArray(object.builds)
        ? object.builds
        : null;
    if (!rows?.length) return;
    const isJobs = Array.isArray(object.jobs);
    const table = document.createElement('table');
    table.className = 'jenkins-data-table';
    const head = document.createElement('thead');
    const heading = document.createElement('tr');
    for (const text of [isJobs ? '任务' : '构建', '状态', '查看']) {
      const th = document.createElement('th');
      th.textContent = text;
      heading.append(th);
    }
    head.append(heading);
    table.append(head);
    const body = document.createElement('tbody');
    rows.slice(0, 200).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const row = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = String(item.name ?? item.number ?? '—');
      const state = document.createElement('td');
      state.textContent = String(item.status ?? item.result ?? (item.building ? '运行中' : '—'));
      const action = document.createElement('td');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = item.is_folder ? '打开目录' : '详情';
      button.onclick = () => {
        rememberFields();
        if (isJobs) {
          const parent = remembered.path ?? '';
          remembered.job_path = String(item.path ?? [parent, item.name].filter(Boolean).join('/'));
          remembered.path = remembered.job_path;
          select.value = item.is_folder ? 'list_jobs' : 'get_job_status';
        } else {
          remembered.build_number = String(item.number);
          select.value = 'get_build_info';
        }
        renderFields();
        query.requestSubmit();
      };
      action.append(button);
      row.append(name, state, action);
      body.append(row);
    });
    table.append(body);
    target.append(table);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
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
    showConnection(await api<Connection>('/jenkins/config'));
    const result = await api<{ history: Snapshot[] }>('/jenkins/history');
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
      showConnection(await api<Connection>('/jenkins/config', 'PUT', data));
      tools = [];
      select.replaceChildren(new Option('请测试连接加载功能', ''));
      history = (await api<{ history: Snapshot[] }>('/jenkins/history')).history;
      renderHistory();
      ai.hidden = true;
      status.textContent = '连接已保存，请测试连接后查询。';
    });
  };
  $('#jenkins-connect').onclick = () => {
    void run(async () => {
      const result = await api<{ tools: Tool[] }>('/jenkins/tools');
      tools = result.tools;
      select.replaceChildren(...tools.map((tool) => new Option(tool.label, tool.name)));
      renderFields();
      status.textContent = tools.length
        ? `连接成功，可用只读功能 ${tools.length} 项。`
        : '服务连接成功，但未发现支持的只读工具。';
    });
  };
  $('#jenkins-disconnect').onclick = () => {
    if (!confirm('移除当前账号的 MCP 连接及已保存的查询快照？Jenkins 本身不会改变。')) return;
    void run(async () => {
      showConnection(await api<Connection>('/jenkins/config', 'DELETE'));
      tools = [];
      history = [];
      renderHistory();
      select.replaceChildren(new Option('请先连接 MCP 服务', ''));
      renderFields();
      ai.hidden = true;
      $('#jenkins-output').textContent = '连接已移除。';
      $('#jenkins-table').replaceChildren();
      $('#jenkins-log-view').hidden = true;
      status.textContent = '连接与查询记录已移除。';
    });
  };
  query.onsubmit = (event) => {
    event.preventDefault();
    if (!tools.some((tool) => tool.name === select.value)) return;
    rememberFields();
    const args: Record<string, string | number> = {};
    $('#jenkins-fields')
      .querySelectorAll<HTMLInputElement>('input')
      .forEach((input) => {
        if (input.value !== '')
          args[input.name] = input.type === 'number' ? Number(input.value) : input.value;
      });
    void run(async () => {
      ai.hidden = true;
      const result = await api<{ data: unknown; snapshot: Snapshot }>('/jenkins/call', 'POST', {
        tool: select.value,
        args,
      });
      showSnapshot(result.snapshot, result.data);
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
