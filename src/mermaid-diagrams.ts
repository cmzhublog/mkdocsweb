import DOMPurify from 'dompurify';
import { checkMermaidSource, mermaidSourceForRender } from './mermaid-source.ts';

type MermaidModule = (typeof import('mermaid'))['default'];
let library: Promise<MermaidModule> | undefined;
let configuredTheme = '';
let svgSequence = 0;

const themeKey = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

async function loadMermaid(): Promise<MermaidModule> {
  library ??= import('mermaid')
    .then((module) => module.default)
    .catch((error) => {
      library = undefined;
      throw error;
    });
  return library;
}

async function configure(mermaid: MermaidModule, theme: string) {
  const colors = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) =>
    colors.getPropertyValue(name).trim() || fallback;
  const ink = color('--ink', '#263a30');
  const accent = color('--green', '#34664c');
  const paper = color('--paper', '#ffffff');
  const soft = color('--green-soft', '#eef3ef');
  const line = color('--line', '#dfe7e2');
  const code = color('--code', '#f4f6f5');
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: 'base',
    themeVariables: {
      fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
      fontSize: '14px',
      primaryColor: soft,
      primaryTextColor: ink,
      primaryBorderColor: accent,
      secondaryColor: code,
      secondaryTextColor: ink,
      secondaryBorderColor: line,
      tertiaryColor: paper,
      tertiaryTextColor: ink,
      tertiaryBorderColor: line,
      lineColor: accent,
      textColor: ink,
      background: 'transparent',
      noteBkgColor: code,
      noteTextColor: ink,
      noteBorderColor: line,
      actorBkg: soft,
      actorBorder: accent,
      actorTextColor: ink,
      signalColor: accent,
      signalTextColor: ink,
      labelBackgroundColor: paper,
      edgeLabelBackground: paper,
      clusterBkg: code,
      clusterBorder: line,
    },
    flowchart: { useMaxWidth: true },
    class: { useMaxWidth: true },
    sequence: { useMaxWidth: true },
    gantt: { useMaxWidth: true },
    er: { useMaxWidth: true },
    journey: { useMaxWidth: true },
    mindmap: { useMaxWidth: true },
    timeline: { useMaxWidth: true },
    pie: { useMaxWidth: true },
  });
}

/** Keep only theme rules scoped to this diagram; drop anything that can load remote content. */
function scopedStyles(raw: string, id: string) {
  const chunks: string[] = [];
  const styles = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = styles.exec(raw))) chunks.push(match[1]);
  if (!chunks.length) return '';
  const cleaned = chunks
    .join('\n')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/javascript:/gi, '');
  const scope = `#${id}`;
  return (cleaned.match(/[^{}]+\{[^{}]*\}/g) ?? [])
    .filter((rule) => {
      const selector = rule.slice(0, rule.indexOf('{')).trim();
      if (!selector || selector.startsWith('@')) return false;
      return selector.split(',').every((part) => part.trim().startsWith(scope));
    })
    .join('\n');
}

/** Sanitize generated SVG and strip anything that could load or execute remote content. */
function sanitize(raw: string, id: string) {
  if (raw.length > 2_000_000) throw new Error('图表渲染结果过大，请简化内容。');
  const clean = DOMPurify.sanitize(raw, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_ATTR: [
      'role',
      'aria-label',
      'aria-labelledby',
      'tabindex',
      'dominant-baseline',
      'marker-end',
      'marker-start',
    ],
    FORBID_TAGS: [
      'a',
      'image',
      'foreignObject',
      'script',
      'animate',
      'set',
      'iframe',
      'object',
      'embed',
      'video',
      'audio',
    ],
    FORBID_ATTR: ['href', 'xlink:href', 'onclick', 'onload', 'onerror', 'onmouseover'],
  });
  const css = scopedStyles(raw, id);
  const template = document.createElement('template');
  template.innerHTML = clean;
  const svg = template.content.querySelector('svg');
  if (!svg) throw new Error('图表渲染结果无效，请检查语法。');
  const viewBox = raw.match(/viewBox="\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*"/i);
  const styledWidth = raw.match(/<svg[^>]*style="[^"]*max-width:\s*([\d.]+)px/i)?.[1];
  const width = styledWidth ? Number(styledWidth) : viewBox ? Number(viewBox[1]) : 0;
  svg.setAttribute('id', id);
  if (css) {
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = css;
    svg.insertBefore(style, svg.firstChild);
  }
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Mermaid 图表');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  if (width > 0) {
    const height = viewBox ? Math.round((width * Number(viewBox[2])) / Number(viewBox[1])) : 0;
    svg.setAttribute('width', String(Math.round(width)));
    if (height > 0) svg.setAttribute('height', String(height));
  }
  svg.style.cssText = 'display:block;max-width:none;height:auto;margin:0 auto';
  return svg.outerHTML;
}

export async function mermaidSVG(source: string): Promise<string> {
  checkMermaidSource(source);
  const mermaid = await loadMermaid();
  const theme = themeKey();
  if (theme !== configuredTheme) {
    await configure(mermaid, theme);
    configuredTheme = theme;
  }
  const id = `mkdocs-mermaid-${++svgSequence}`;
  const { svg } = await mermaid.render(id, mermaidSourceForRender(source));
  return sanitize(svg, id);
}

function viewerButton(label: string, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (className) button.className = className;
  button.onmousedown = (event) => event.preventDefault();
  return button;
}

/** Full-screen viewer keeps the diagram at a readable size with zoom and pan. */
function openMermaidViewer(read: () => string) {
  const dialog = document.createElement('dialog');
  dialog.className = 'mermaid-viewer';
  dialog.setAttribute('aria-label', 'Mermaid 图表全屏查看');
  const bar = document.createElement('div');
  bar.className = 'mermaid-viewer-bar';
  const title = document.createElement('strong');
  title.textContent = 'Mermaid 图表';
  const spacer = document.createElement('span');
  spacer.className = 'mermaid-viewer-spacer';
  const zoomOut = viewerButton('−');
  const zoomIn = viewerButton('+');
  const fitScreenButton = viewerButton('适应屏幕');
  const percent = document.createElement('span');
  percent.className = 'mermaid-viewer-zoom';
  percent.textContent = '100%';
  const close = viewerButton('关闭', 'mermaid-viewer-close');
  bar.append(title, spacer, zoomOut, percent, zoomIn, fitScreenButton, close);
  const stage = document.createElement('div');
  stage.className = 'mermaid-viewer-canvas';
  stage.tabIndex = 0;
  stage.textContent = '正在生成图表…';
  dialog.append(bar, stage);
  document.body.append(dialog);
  document.body.classList.add('mermaid-viewer-open');
  dialog.showModal();

  let natural = 0,
    scale = 1;
  const svgElement = () => stage.querySelector('svg');
  const apply = (next: number) => {
    const svg = svgElement();
    if (!svg || !natural) return;
    scale = Math.min(4, Math.max(0.2, next));
    svg.style.width = `${Math.round(natural * scale)}px`;
    svg.style.maxWidth = 'none';
    svg.style.height = 'auto';
    percent.textContent = `${Math.round(scale * 100)}%`;
  };
  const fitScreen = () => {
    if (!natural) return;
    apply(Math.max(200, stage.clientWidth - 48) / natural);
  };
  zoomOut.onclick = () => apply(scale - 0.25);
  zoomIn.onclick = () => apply(scale + 0.25);
  fitScreenButton.onclick = fitScreen;
  close.onclick = () => dialog.close();
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
    }
  });
  dialog.addEventListener('close', () => {
    document.body.classList.remove('mermaid-viewer-open');
    dialog.remove();
  });

  let pan: { x: number; y: number; left: number; top: number } | null = null;
  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pan = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('mermaid-panning');
  });
  stage.addEventListener('pointermove', (event) => {
    if (!pan) return;
    stage.scrollLeft = pan.left - (event.clientX - pan.x);
    stage.scrollTop = pan.top - (event.clientY - pan.y);
  });
  const endPan = () => {
    pan = null;
    stage.classList.remove('mermaid-panning');
  };
  stage.addEventListener('pointerup', endPan);
  stage.addEventListener('pointercancel', endPan);

  void mermaidSVG(read())
    .then((svg) => {
      stage.innerHTML = svg;
      stage.classList.remove('mermaid-error');
      const element = svgElement();
      natural =
        Number(element?.getAttribute('width')) ||
        Math.round(element?.getBoundingClientRect().width ?? 800);
      fitScreen();
    })
    .catch((error) => {
      stage.textContent = `Mermaid 图表暂时无法渲染：${(error as Error).message}`;
      stage.classList.add('mermaid-error');
    });
}

/** Diagram controls stay outside ProseMirror's contentDOM. Source remains canonical. */
export function mermaidPreview(
  shell: HTMLElement,
  read: () => string,
  editable: boolean,
  initiallyEditing = false,
) {
  const canvas = document.createElement('div');
  canvas.className = 'mermaid-canvas';
  canvas.contentEditable = 'false';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'region');
  canvas.setAttribute('aria-label', 'Mermaid 图表预览');
  const controls = document.createElement('div');
  controls.className = 'mermaid-controls';
  controls.contentEditable = 'false';
  if (editable) controls.style.left = '100px';
  const view = viewerButton('全屏查看');
  view.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    openMermaidViewer(read);
  };
  controls.append(view);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'mermaid-source-toggle';
  toggle.contentEditable = 'false';
  toggle.textContent = initiallyEditing ? '预览图表' : '编辑源码';
  toggle.setAttribute('aria-pressed', String(initiallyEditing));
  let editing = initiallyEditing,
    disposed = false,
    generation = 0,
    key = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function render() {
    const source = read();
    const nextKey = `${themeKey()}:${source}`;
    if (nextKey === key || disposed) return;
    key = nextKey;
    const current = ++generation;
    canvas.textContent = '正在生成图表…';
    try {
      const svg = await mermaidSVG(source);
      if (!disposed && current === generation) {
        canvas.innerHTML = svg;
        canvas.classList.remove('mermaid-error');
      }
    } catch (error) {
      if (!disposed && current === generation) {
        canvas.textContent = `Mermaid 图表暂时无法渲染：${(error as Error).message} ${editable ? '点击“编辑源码”修改。' : '请在源码模式中修改。'}`;
        canvas.classList.add('mermaid-error');
      }
    }
  }
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void render();
    }, 180);
  };
  toggle.onmousedown = (event) => event.preventDefault();
  toggle.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    editing = !editing;
    shell.classList.toggle('mermaid-editing', editing);
    toggle.textContent = editing ? '预览图表' : '编辑源码';
    toggle.setAttribute('aria-pressed', String(editing));
    if (!editing) void render();
  };
  shell.classList.add('mermaid-diagram');
  shell.classList.toggle('mermaid-editing', editing);
  shell.append(canvas, controls);
  if (editable) shell.append(toggle);
  const theme = new MutationObserver(refresh);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  canvas.textContent = '正在生成图表…';
  refresh();
  return {
    canvas,
    toggle,
    refresh,
    owns: (target: Node) =>
      canvas.contains(target) || toggle.contains(target) || controls.contains(target),
    destroy() {
      disposed = true;
      generation++;
      clearTimeout(timer);
      theme.disconnect();
      canvas.remove();
      toggle.remove();
      controls.remove();
      shell.classList.remove('mermaid-diagram', 'mermaid-editing');
    },
  };
}
