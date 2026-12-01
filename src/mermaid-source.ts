export const isMermaidLanguage = (language: string) => /^mermaid$/i.test(language);

// Keep the accepted list explicit so unknown diagram types fail with a useful hint.
const diagramTypes = /^(flowchart|graph|sequenceDiagram|classDiagram|classDiagram-v2|stateDiagram|stateDiagram-v2|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|architecture-beta|kanban|radar-beta|treemap-beta)\b/;

function firstMeaningfulLine(source: string) {
  const lines = source.split('\n');
  let index = 0;
  const isTrimmed = (line: string) => line.trim();
  if (isTrimmed(lines[0] ?? '') === '---') {
    index = 1;
    while (index < lines.length && isTrimmed(lines[index]) !== '---') index++;
    index++;
  }
  for (; index < lines.length; index++) {
    const line = isTrimmed(lines[index]);
    if (!line || line.startsWith('%%')) continue;
    return line;
  }
  return '';
}

export function checkMermaidSource(source: string) {
  if (!source.trim()) throw new Error('请输入 Mermaid 图表定义，例如 graph TD; A-->B。');
  if (source.length > 30000 || source.split('\n').length > 500) throw new Error('Mermaid 图表过大，请拆分后预览。');
  if (!diagramTypes.test(firstMeaningfulLine(source))) throw new Error('无法识别图表类型，请以 graph、flowchart、sequenceDiagram 等开头。');
}
