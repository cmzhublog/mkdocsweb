function cells(line: string): string[] | null {
  if (/^(?: {4}|\t)/.test(line)) return null;
  let text = line.trim();
  if (!text.includes('|')) return null;
  if (text.startsWith('|')) text = text.slice(1);
  if (/(?<!\\)\|$/.test(text)) text = text.slice(0, -1);
  const result: string[] = [];
  let start = 0,
    code = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '`') {
      let end = i + 1;
      while (text[end] === '`') end++;
      const length = end - i;
      if (!code) code = length;
      else if (code === length) code = 0;
      i = end - 1;
    } else if (text[i] === '|' && !code) {
      result.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  result.push(text.slice(start).trim());
  return result;
}
const delimiter = (row: string[] | null) =>
  !!row?.length && row.every((cell) => /^:?-+:?$/.test(cell));
/** Repair blank lines only within a recognized pipe table, never in prose or code. */
export function clipboardMarkdown(text: string, legacy = false): string | null {
  if (text.length > 1 << 20) return null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let found = false,
    fence = '',
    length = 0,
    html = '';
  const rowLine = (index: number) => {
    const line = lines[index] ?? '';
    return legacy && /^ {0,3}\\\|/.test(line) && /\\\|\s*$/.test(line)
      ? line.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
      : line;
  };
  const next = (from: number) => {
    while (from < lines.length && !lines[from].trim()) from++;
    return from;
  };
  for (let i = 0; i < lines.length; i++) {
    const candidate = lines[i]
      .replace(/^(?: {0,3}>[ \t]?)+/, '')
      .replace(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/, '');
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(candidate);
    if (fence) {
      out.push(lines[i]);
      if (mark && mark[1][0] === fence && mark[1].length >= length && !mark[2].trim()) fence = '';
      continue;
    }
    if (html) {
      out.push(lines[i]);
      if (new RegExp(`</${html}\\s*>`, 'i').test(lines[i])) html = '';
      continue;
    }
    const tag = /^\s*<(pre|code|script|style|textarea)\b/i.exec(lines[i]);
    if (tag) {
      out.push(lines[i]);
      if (!new RegExp(`</${tag[1]}\\s*>`, 'i').test(lines[i])) html = tag[1];
      continue;
    }
    if (mark) {
      fence = mark[1][0];
      length = mark[1].length;
      out.push(lines[i]);
      continue;
    }
    const header = cells(rowLine(i));
    if (!header || delimiter(header)) {
      out.push(lines[i]);
      continue;
    }
    const separator = next(i + 1),
      rule = cells(rowLine(separator));
    if (!delimiter(rule) || header.length !== rule!.length) {
      out.push(lines[i]);
      continue;
    }
    found = true;
    out.push(rowLine(i));
    out.push('| ' + rule!.map((cell) => cell.replace(/-+/, '---')).join(' | ') + ' |');
    i = separator;
    while (i + 1 < lines.length) {
      const candidate = next(i + 1),
        candidateLine = rowLine(candidate),
        row = cells(candidateLine);
      // A following header/delimiter pair starts a separate table.
      if (!row || row.length !== header.length || delimiter(cells(rowLine(next(candidate + 1)))))
        break;
      if (
        candidate > i + 1 &&
        !(candidateLine.trim().startsWith('|') && /(?<!\\)\|$/.test(candidateLine.trim()))
      )
        break;
      out.push(candidateLine);
      i = candidate;
    }
  }
  return found ? out.join('\n') : null;
}
