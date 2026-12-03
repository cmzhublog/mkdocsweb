export const isMermaidLanguage = (language: string) => /^mermaid$/i.test(language);

// Keep the accepted list explicit so unknown diagram types fail with a useful hint.
const diagramTypes =
  /^(flowchart|graph|sequenceDiagram|classDiagram|classDiagram-v2|stateDiagram|stateDiagram-v2|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|architecture-beta|kanban|radar-beta|treemap-beta|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|info)\b/;

const invisible = /[\uFEFF\u200B-\u200D\u2060]/g;
const normalize = (source: string) => source.replace(/\r\n?/g, '\n').replace(invisible, '');
const isDirective = (line: string) => line.startsWith('%%');

function frontmatterEnd(lines: string[]) {
  if (lines[0]?.trim() !== '---') return -1;
  for (let index = 1; index < lines.length; index++)
    if (lines[index].trim() === '---') return index;
  return -1;
}

/**
 * Repair paste artifacts before rendering: wrapping code fences, a leaked
 * `mermaid` language line, titles or stray text ahead of the declaration.
 * The saved Markdown keeps its original text.
 */
export function mermaidSourceForRender(source: string) {
  const lines = normalize(source).split('\n');
  while (lines.length && /^\s*```/.test(lines[0])) lines.shift();
  while (lines.length && /^\s*```\s*$/.test(lines[lines.length - 1])) lines.pop();
  const end = frontmatterEnd(lines);
  const start = end >= 0 ? end + 1 : 0;
  for (let index = start; index < Math.min(lines.length, start + 20); index++) {
    const line = lines[index].trim();
    if (!line || isDirective(line)) continue;
    if (diagramTypes.test(line)) return lines.slice(end >= 0 ? 0 : index).join('\n');
  }
  return lines.join('\n');
}

function firstMeaningfulLine(source: string) {
  const lines = normalize(source).split('\n');
  const end = frontmatterEnd(lines);
  for (let index = end >= 0 ? end + 1 : 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line || isDirective(line)) continue;
    return line;
  }
  return '';
}

export function checkMermaidSource(source: string) {
  if (!normalize(source).trim()) throw new Error('请输入 Mermaid 图表定义，例如 graph TD; A-->B。');
  if (source.length > 30000 || source.split('\n').length > 500)
    throw new Error('Mermaid 图表过大，请拆分后预览。');
  const renderable = mermaidSourceForRender(source);
  if (!diagramTypes.test(firstMeaningfulLine(renderable))) {
    const first = firstMeaningfulLine(source).slice(0, 30);
    throw new Error(
      `无法识别图表类型（检测到首行“${first || '空'}”），请以 graph、flowchart、sequenceDiagram 等开头。`,
    );
  }
}
