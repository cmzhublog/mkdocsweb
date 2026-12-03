import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipboardMarkdown } from '../src/markdown-paste-source.ts';
const table = '| 组件 | 职责 |\n| --- | --- |\n| Kubernetes | etcd |\n| Vector | data_dir |';
test('standard tables and paragraph-spaced clipboard rows form a contiguous table', () => {
  assert.equal(clipboardMarkdown(table), table);
  assert.equal(clipboardMarkdown(table.replaceAll('\n', '\n\n')), table);
  assert.equal(clipboardMarkdown(table.replaceAll('\n', '\r\n')), table);
});
test('code fences, indented code and ordinary pipe prose stay unchanged', () => {
  for (const text of [
    '```md\n' + table + '\n```',
    '~~~md\n' + table + '\n~~~',
    '<pre>\n' + table + '\n</pre>',
    '- ```md\n' + table + '\n  ```',
    table
      .split('\n')
      .map((l) => '    ' + l)
      .join('\n'),
    'a | b\nplain text',
    '| a | b |\n| -- |',
  ])
    assert.equal(clipboardMarkdown(text), null);
});
test('alignment, escaped pipes and code pipes retain cell content', () => {
  const input = '| `a|b` | c \\| d |\n\n| :- | -: |\n\n| x | y |';
  assert.equal(clipboardMarkdown(input), '| `a|b` | c \\| d |\n| :--- | ---: |\n| x | y |');
});
test('prose gaps and distinct tables remain separated', () => {
  const fencedHTML = '```html\n<pre>\n```\n\n' + table;
  assert.equal(clipboardMarkdown(fencedHTML), fencedHTML);
  const text = '标题\n\n' + table + '\n\n说明文字\n\n' + table;
  assert.equal(clipboardMarkdown(text), text);
  assert.equal(clipboardMarkdown(table + '\n\n' + table), table + '\n\n' + table);
});

import { normalizeEditorMarkdown } from '../src/markdown-compat.ts';

test('legacy escaped pipe paragraphs recover as a table without touching code', () => {
  const legacy = String.raw`\| 组件 \| 职责 \|

\| \-\-\- \| \-\-\- \|

\| Vector \| data\_dir \|`;
  assert.equal(
    normalizeEditorMarkdown(legacy),
    '| 组件 | 职责 |\n| --- | --- |\n| Vector | data_dir |',
  );
  assert.equal(normalizeEditorMarkdown('```md\n' + legacy + '\n```'), '```md\n' + legacy + '\n```');
});
