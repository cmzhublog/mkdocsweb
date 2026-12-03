import { api } from './api';

export interface AIContextSelection {
  source: string;
  ids?: string[];
}
interface ContextItem {
  id: string;
  label: string;
  description?: string;
}
interface ContextSource {
  id: string;
  label: string;
  description: string;
  items: ContextItem[];
}
interface ContextPreview {
  text: string;
  sources: string[];
  bytes: number;
}

/** The UI discovers context adapters from the server rather than naming modules. */
export function createAIContext(root: HTMLElement, onChange: () => void) {
  root.innerHTML = `<div class="ai-context-heading"><h3>应用来源</h3><button type="button" id="ai-refresh-context">刷新来源</button></div><p class="ai-help">选择 AI 可以参考的信息。新接入的来源会出现在这里，已保存的 API Key 和连接令牌不纳入来源。</p><label class="ai-context-all"><input type="checkbox" id="ai-all-context" />全部应用来源（当前账号）</label><div id="ai-context-list"></div><div class="ai-actions"><button type="button" id="ai-preview-context">预览选中内容</button></div><p id="ai-context-status" role="status"></p><details id="ai-context-preview" hidden><summary>将发送给 AI 的应用内容</summary><pre></pre></details>`;
  const list = root.querySelector<HTMLElement>('#ai-context-list')!;
  const all = root.querySelector<HTMLInputElement>('#ai-all-context')!;
  const status = root.querySelector<HTMLElement>('#ai-context-status')!;
  const preview = root.querySelector<HTMLDetailsElement>('#ai-context-preview')!;
  const refresh = root.querySelector<HTMLButtonElement>('#ai-refresh-context')!;
  const previewButton = root.querySelector<HTMLButtonElement>('#ai-preview-context')!;
  let groups: { source: ContextSource; toggle: HTMLInputElement; items: HTMLInputElement[] }[] = [];
  let pending = false;
  let loaded = false;
  let externallyBusy = false;
  function updateDisabled() {
    root.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button').forEach((el) => {
      el.disabled = externallyBusy || pending;
    });
    previewButton.disabled = externallyBusy || pending || !loaded;
  }
  function selections(): AIContextSelection[] {
    return groups.flatMap((group) =>
      group.toggle.checked
        ? [{ source: group.source.id }]
        : group.toggle.indeterminate
          ? [
              {
                source: group.source.id,
                ids: group.items.filter((item) => item.checked).map((item) => item.value),
              },
            ]
          : [],
    );
  }
  function changed() {
    all.checked = groups.length > 0 && groups.every((group) => group.toggle.checked);
    all.indeterminate =
      !all.checked && groups.some((group) => group.toggle.checked || group.toggle.indeterminate);
    preview.hidden = true;
    preview.querySelector('pre')!.textContent = '';
    status.textContent = selections().length
      ? `已选择 ${selections().length} 个应用来源。点击预览可核对具体内容。`
      : '未选择应用来源，仅使用手动填写的材料。';
    onChange();
  }
  function checkbox(value: string) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = value;
    return input;
  }
  function render(sources: ContextSource[], previous?: AIContextSelection[]) {
    list.replaceChildren();
    groups = [];
    for (const source of sources) {
      const group = document.createElement('div');
      group.className = 'ai-source';
      const label = document.createElement('label');
      label.className = 'ai-source-label';
      const toggle = checkbox(source.id);
      const title = document.createElement('span');
      title.textContent = source.label;
      label.append(toggle, title);
      group.append(label);
      const description = document.createElement('p');
      description.className = 'ai-help';
      description.textContent = source.description;
      group.append(description);
      const items: HTMLInputElement[] = [];
      if (source.items.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = `选择具体条目（${source.items.length}）`;
        details.append(summary);
        const options = document.createElement('div');
        options.className = 'ai-source-items';
        for (const item of source.items) {
          const option = document.createElement('label');
          option.className = 'ai-source-item';
          const input = checkbox(item.id);
          items.push(input);
          const name = document.createElement('span');
          name.textContent = item.label || '未命名文档';
          if (item.description) {
            const small = document.createElement('small');
            small.textContent = item.description;
            name.append(small);
          }
          option.append(input, name);
          options.append(option);
          input.onchange = () => {
            const selected = items.filter((item) => item.checked).length;
            toggle.checked = selected === items.length;
            toggle.indeterminate = selected > 0 && selected < items.length;
            changed();
          };
        }
        details.append(options);
        group.append(details);
      }
      const old = previous?.find((item) => item.source === source.id);
      toggle.checked = previous ? !!old && !old.ids?.length : source.id === 'application';
      items.forEach((item) => {
        item.checked = toggle.checked || !!old?.ids?.includes(item.value);
      });
      if (!toggle.checked && items.some((item) => item.checked)) {
        toggle.checked = items.every((item) => item.checked);
        toggle.indeterminate = !toggle.checked;
      }
      toggle.onchange = () => {
        toggle.indeterminate = false;
        items.forEach((item) => {
          item.checked = toggle.checked;
        });
        changed();
      };
      groups.push({ source, toggle, items });
      list.append(group);
    }
    changed();
  }
  all.onchange = () => {
    groups.forEach((group) => {
      group.toggle.checked = all.checked;
      group.toggle.indeterminate = false;
      group.items.forEach((item) => {
        item.checked = all.checked;
      });
    });
    changed();
  };
  async function load() {
    if (pending) return;
    pending = true;
    updateDisabled();
    status.textContent = '正在读取当前账号的应用来源…';
    try {
      const result = await api<{ sources: ContextSource[] }>('/ai/context');
      const previous = loaded ? selections() : undefined;
      const params = new URLSearchParams(location.search);
      const initial =
        ['jenkins', 'huaweicloud', 'k8s'].includes(params.get('source') ?? '') &&
        params.get('context')
          ? [
              { source: 'application' },
              { source: params.get('source')!, ids: [params.get('context')!] },
            ]
          : undefined;
      render(result.sources, previous ?? initial);
      loaded = true;
    } catch (error) {
      status.textContent = `来源读取失败：${(error as Error).message}`;
    } finally {
      pending = false;
      updateDisabled();
    }
  }
  refresh.onclick = () => {
    void load();
  };
  previewButton.onclick = async () => {
    if (pending) return;
    pending = true;
    updateDisabled();
    status.textContent = '正在读取选中内容…';
    try {
      const result = await api<ContextPreview>('/ai/context/preview', 'POST', {
        contexts: selections(),
      });
      preview.querySelector('pre')!.textContent = result.text || '未选择应用来源。';
      preview.hidden = false;
      preview.open = true;
      status.textContent = `选中内容共 ${result.bytes} 字节，来源：${result.sources.join('、') || '无'}。生成时会读取这些来源的最新内容。`;
    } catch (error) {
      preview.hidden = true;
      status.textContent = (error as Error).message;
    } finally {
      pending = false;
      updateDisabled();
    }
  };
  return {
    ready: load(),
    selections,
    select(refs: AIContextSelection[]) {
      for (const group of groups) {
        const ref = refs.find((ref) => ref.source === group.source.id);
        group.toggle.checked = !!ref && !ref.ids?.length;
        group.items.forEach((item) => {
          item.checked = !!ref && (!ref.ids?.length || ref.ids.includes(item.value));
        });
        if (ref?.ids?.length) {
          const count = group.items.filter((item) => item.checked).length;
          group.toggle.checked = count === group.items.length && count > 0;
          group.toggle.indeterminate = count > 0 && !group.toggle.checked;
        } else group.toggle.indeterminate = false;
      }
      changed();
    },
    setBusy(value: boolean) {
      externallyBusy = value;
      updateDisabled();
    },
    get pending() {
      return pending;
    },
  };
}
