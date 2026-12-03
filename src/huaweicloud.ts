import { api, type Session } from './api';
import { appURL } from './navigation';
import './ai.css';
import './jenkins.css';
import './huaweicloud.css';
interface Connection {
  configured: boolean;
  endpoint: string;
  hasToken: boolean;
  allowedOrigins: string;
}
interface Account {
  id: string;
  name: string;
}
interface Dataset {
  id: string;
  account: string;
  name: string;
  month: string;
  kind: string;
  count: number;
  total: number;
  complete: boolean;
  updatedAt: number;
  currency: string;
}
interface Stats {
  amount: string;
  currency: string;
  missingAmounts: number;
  services: { service: string; amount: string }[];
  note: string;
}
const kinds: Record<string, string> = {
  summary: '月度汇总',
  details: '资源详单',
  transactions: '流水账单',
  consumption: '资源消费记录',
};
export function mountHuaweiCloud(session: Session) {
  document.title = '华为云账单 · MkDocs Web';
  const root = document.querySelector<HTMLElement>('.dashboard-content')!;
  if (session.user.role !== 'admin') {
    root.textContent = '华为云账单当前仅管理员可用。';
    return;
  }
  root.innerHTML = `<div class="dashboard-intro"><h1>华为云账单</h1><p>按账号与账期同步费用，核查支出并整理分析记录。</p></div>
 <details class="ai-settings" open><summary>MCP 连接设置 <span id="cloud-connection"></span></summary><form id="cloud-config"><p class="ai-help">连接独立的官方 DevKit 账单适配服务。多个云账号的 AK/SK 通过服务端本机文件配置，此处只填写 MCP 访问令牌。</p><label>MCP 服务地址<input name="endpoint" type="url" required value="http://huaweicloud-mcp:9528/mcp" /></label><label>MCP 访问令牌<input name="token" type="password" autocomplete="off" placeholder="留空保留已保存令牌" maxlength="4096" /></label><p class="ai-help" id="cloud-origins"></p><div class="ai-actions"><button class="primary">保存连接</button><button type="button" id="cloud-disconnect">移除连接</button></div></form></details>
 <section class="cloud-sync"><h2>同步账单</h2><div class="ai-actions cloud-connect-action"><button type="button" id="cloud-connect">测试连接并加载账号</button></div><form id="cloud-sync-form"><label>华为云账号<select name="account" required><option value="">请先测试连接</option></select></label><div class="cloud-months"><label>开始账期<input name="start" type="month" required /></label><label>结束账期<input name="end" type="month" required /></label></div><label>账单类型<select name="kind"><option value="all">全部四种账单（分别统计）</option>${Object.entries(
   kinds,
 )
   .map(([id, name]) => `<option value="${id}">${name}</option>`)
   .join(
     '',
   )}</select></label><label class="cloud-refresh"><input name="restart" type="checkbox" />重新同步，保留旧快照</label><p class="ai-help">中国站，查询各独立账号自身、所有区域的账单。逐月分页保存，可暂停后继续；完整表示已取完 API 分页，不代表当月已最终出账。历史范围以各接口为准，最多近三年。</p><div class="ai-actions"><button class="primary" id="cloud-sync" disabled>开始 / 继续同步</button><button type="button" id="cloud-pause" disabled>暂停同步</button></div></form></section>
 <p id="cloud-status" role="status" aria-live="polite"></p>
 <div class="cloud-workspace"><section><h2>已同步账单</h2><div id="cloud-datasets"></div></section><section class="cloud-result"><h2 id="cloud-result-title">账单详情</h2><p id="cloud-meta" class="ai-help">选择一份账单查看统计和明细。</p><div class="ai-actions"><a class="primary" id="cloud-ai" hidden>交给 AI 分析</a><button id="cloud-download" disabled>下载完整 JSON</button></div><p id="cloud-amount"></p><div id="cloud-services"></div><details id="cloud-rows"><summary>查看已同步原始明细</summary><pre id="cloud-json"></pre><div class="ai-actions"><button id="cloud-prev" disabled>上一页</button><span id="cloud-page"></span><button id="cloud-next" disabled>下一页</button></div></details></section></div>`;
  const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const config = $<HTMLFormElement>('#cloud-config'),
    form = $<HTMLFormElement>('#cloud-sync-form'),
    status = $('#cloud-status'),
    select = form.elements.namedItem('account') as HTMLSelectElement;
  const ai = $<HTMLAnchorElement>('#cloud-ai');
  let configured = false,
    busy = false,
    syncing = false,
    paused = false,
    accounts: Account[] = [],
    datasets: Dataset[] = [],
    selected: Dataset | undefined,
    page = 0;
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 7);
  for (const name of ['start', 'end']) {
    const input = form.elements.namedItem(name) as HTMLInputElement;
    input.value = month;
    input.max = month;
  }
  function controls() {
    root
      .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
        'input,select,button',
      )
      .forEach((el) => {
        el.disabled = busy;
      });
    $('#cloud-pause').toggleAttribute('disabled', !syncing);
    $('#cloud-sync').toggleAttribute('disabled', busy || !accounts.length);
    $('#cloud-connect').toggleAttribute('disabled', busy || !configured);
    $('#cloud-download').toggleAttribute('disabled', busy || !selected);
    $('#cloud-prev').toggleAttribute('disabled', busy || !selected || page === 0);
    $('#cloud-next').toggleAttribute(
      'disabled',
      busy || !selected || (page + 1) * 100 >= selected.count,
    );
  }
  function showConfig(c: Connection) {
    configured = c.configured;
    $('#cloud-connection').textContent = configured ? '已保存连接' : '尚未配置';
    if (c.endpoint) (config.elements.namedItem('endpoint') as HTMLInputElement).value = c.endpoint;
    $('#cloud-origins').textContent = `允许的服务来源：${c.allowedOrigins}`;
    (config.elements.namedItem('token') as HTMLInputElement).value = '';
    $<HTMLDetailsElement>('.ai-settings').open = !configured;
  }
  function clearResult() {
    selected = undefined;
    page = 0;
    ai.hidden = true;
    $('#cloud-json').textContent = '';
    $('#cloud-services').replaceChildren();
    $('#cloud-amount').textContent = '';
    $('#cloud-result-title').textContent = '账单详情';
    $('#cloud-meta').textContent = '请选择当前账号的账单。';
    $('#cloud-page').textContent = '';
  }
  function render() {
    const target = $('#cloud-datasets');
    target.replaceChildren();
    const visible = datasets
      .filter((d) => !select.value || d.account === select.value)
      .slice()
      .reverse();
    if (!visible.length) {
      target.textContent = '当前账号尚无同步记录。';
      controls();
      return;
    }
    for (const d of visible) {
      const button = document.createElement('button');
      button.className = 'jenkins-history-item';
      button.type = 'button';
      button.setAttribute('aria-pressed', String(selected?.id === d.id));
      button.textContent = `${d.name} · ${d.month} · ${kinds[d.kind]} · ${d.count}/${d.total < 0 ? '待查询' : d.total} 条${d.complete ? ' · 已取完' : ' · 未完成'}`;
      button.onclick = () => {
        page = 0;
        void run(() => showDataset(d.id));
      };
      target.append(button);
    }
    controls();
  }
  async function loadIndex() {
    datasets = (await api<{ datasets: Dataset[] }>('/huaweicloud/datasets')).datasets;
    render();
  }
  async function showDataset(id: string) {
    const result = await api<{ dataset: Dataset; rows: unknown[]; stats: Stats }>(
      `/huaweicloud/bills?id=${encodeURIComponent(id)}&page=${page}`,
    );
    selected = result.dataset;
    $('#cloud-result-title').textContent =
      `${selected.name} · ${selected.month} · ${kinds[selected.kind]}`;
    $('#cloud-meta').textContent =
      `查询于 ${new Date(selected.updatedAt).toLocaleString('zh-CN')}；${selected.complete ? '已取完分页' : '同步未完成'}，${selected.count}/${selected.total < 0 ? '待查询' : selected.total} 条。${result.stats.note}`;
    $('#cloud-amount').textContent =
      `已同步记录消费金额：${result.stats.amount} ${result.stats.currency || ''}${result.stats.missingAmounts ? `；${result.stats.missingAmounts} 条金额或单位未识别，未计入` : ''}`;
    const services = $('#cloud-services');
    services.replaceChildren();
    for (const entry of result.stats.services) {
      const row = document.createElement('p');
      row.className = 'cloud-service';
      const name = document.createElement('span');
      name.textContent = entry.service;
      const amount = document.createElement('strong');
      amount.textContent = `${entry.amount} ${result.stats.currency}`;
      row.append(name, amount);
      services.append(row);
    }
    $('#cloud-json').textContent = JSON.stringify(result.rows, null, 2);
    $('#cloud-page').textContent = `第 ${page + 1} 页，每页最多 100 条`;
    ai.href = `${appURL('ai')}&source=huaweicloud&context=${encodeURIComponent(selected.id)}`;
    ai.hidden = false;
    render();
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    controls();
    status.textContent = '正在处理…';
    try {
      await fn();
      if (status.textContent === '正在处理…') status.textContent = '操作完成。';
    } catch (e) {
      status.textContent = (e as Error).message;
    } finally {
      busy = false;
      syncing = false;
      controls();
    }
  }
  void run(async () => {
    showConfig(await api<Connection>('/huaweicloud/config'));
    if (configured) await loadIndex();
    status.textContent = '请测试连接加载云账号。';
  });
  config.onsubmit = (e) => {
    e.preventDefault();
    void run(async () => {
      showConfig(
        await api<Connection>(
          '/huaweicloud/config',
          'PUT',
          Object.fromEntries(new FormData(config)),
        ),
      );
      accounts = [];
      select.replaceChildren(new Option('请测试连接', ''));
      clearResult();
      await loadIndex();
      status.textContent = '连接已保存，请测试连接并加载账号。';
    });
  };
  $('#cloud-connect').onclick = () =>
    void run(async () => {
      const result = await api<{ accounts: Account[]; devkitVersion: string }>(
        '/huaweicloud/accounts',
      );
      accounts = result.accounts;
      select.replaceChildren(
        ...(accounts.length
          ? accounts.map((a) => new Option(a.name, a.id))
          : [new Option('尚未配置云账号', '')]),
      );
      render();
      status.textContent = accounts.length
        ? `连接成功，官方 DevKit ${result.devkitVersion}，可用账号 ${accounts.length} 个。`
        : 'MCP 已连接，尚未配置云账号。请参照部署手册配置云账号后重建 MCP 容器。';
    });
  select.onchange = () => {
    clearResult();
    render();
  };
  $('#cloud-disconnect').onclick = () => {
    if (!confirm('移除当前管理员的连接？旧账单会退出当前连接视图，华为云资源和费用不会改变。'))
      return;
    void run(async () => {
      showConfig(await api<Connection>('/huaweicloud/config', 'DELETE'));
      accounts = [];
      datasets = [];
      clearResult();
      select.replaceChildren(new Option('请先测试连接', ''));
      render();
      $('#cloud-json').textContent = '';
      $('#cloud-services').replaceChildren();
      $('#cloud-amount').textContent = '';
      status.textContent = '连接已移除。';
    });
  };
  $('#cloud-pause').onclick = () => {
    paused = true;
    status.textContent = '当前页保存后暂停…';
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form),
      start = String(data.get('start')),
      end = String(data.get('end'));
    if (start > end) {
      status.textContent = '开始账期不能晚于结束账期。';
      return;
    }
    const months: string[] = [];
    for (let cursor = start; cursor <= end;) {
      months.push(cursor);
      const [y, m] = cursor.split('-').map(Number);
      cursor = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
      if (months.length > 37) {
        status.textContent = '请选择近三年内的账期。';
        return;
      }
    }
    const types = data.get('kind') === 'all' ? Object.keys(kinds) : [String(data.get('kind'))];
    void run(async () => {
      syncing = true;
      paused = false;
      controls();
      for (const month of months)
        for (const kind of types) {
          if (paused) break;
          let d = await api<Dataset>('/huaweicloud/datasets', 'POST', {
            account: data.get('account'),
            month,
            kind,
            restart: data.get('restart') === 'on',
          });
          while (!d.complete && !paused) {
            status.textContent = `正在同步 ${d.name} · ${d.month} · ${kinds[d.kind]}，已保存 ${d.count}/${d.total < 0 ? '待查询' : d.total} 条…`;
            d = await api<Dataset>('/huaweicloud/sync', 'POST', { id: d.id, offset: d.count });
            datasets = datasets.filter((item) => item.id !== d.id);
            datasets.push(d);
            render();
          }
          selected = d;
        }
      await loadIndex();
      if (selected) {
        page = 0;
        await showDataset(selected.id);
      }
      status.textContent = paused
        ? '同步已暂停，已保存的分页可继续同步。'
        : '所选账号与账期同步完成。当前月数据仍可能变化，请在最终出账后复查。';
    });
  };
  $('#cloud-prev').onclick = () => {
    if (selected && page > 0) {
      page--;
      void run(() => showDataset(selected!.id));
    }
  };
  $('#cloud-next').onclick = () => {
    if (selected) {
      page++;
      void run(() => showDataset(selected!.id));
    }
  };
  $('#cloud-download').onclick = () => {
    if (!selected) return;
    void run(async () => {
      const data = await api<unknown>(
        `/huaweicloud/bills?id=${encodeURIComponent(selected!.id)}&download=1`,
      );
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selected!.account}-${selected!.month}-${selected!.kind}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = '已导出当前账单快照，完整性标记包含在文件中。';
    });
  };
  window.addEventListener('beforeunload', (e) => {
    if (syncing) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
