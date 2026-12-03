import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkMermaidSource,
  isMermaidLanguage,
  mermaidSourceForRender,
} from '../src/mermaid-source.ts';

test('accepts common Mermaid diagram types, frontmatter and init directives', () => {
  const sources = [
    'graph TD\nA[开始] --> B{判断}\nB -->|是| C[结束]',
    'flowchart LR\nA --> B --> C',
    'sequenceDiagram\nA->>B: 请求\nB-->>A: 响应',
    'classDiagram\nclass Animal\nAnimal : +name',
    'stateDiagram-v2\n[*] --> 待处理',
    'erDiagram\n用户 ||--o{ 文档 : 拥有',
    'gantt\ntitle 发布计划\nsection 构建\n打包 :a1, 2026-01-01, 2d',
    'pie title 比例\n"A" : 60\n"B" : 40',
    '---\ntitle: 发布流程\n---\ngraph TD; A-->B',
    '%%{init: {"theme": "base"}}%%\nsequenceDiagram\nA->>B: ok',
  ];
  for (const source of sources) assert.doesNotThrow(() => checkMermaidSource(source));
  for (const name of ['mermaid', 'Mermaid', 'MERMAID']) assert.equal(isMermaidLanguage(name), true);
  assert.equal(isMermaidLanguage('flow'), false);
  assert.equal(isMermaidLanguage('flowchart'), false);
  assert.equal(isMermaidLanguage('python'), false);
});

test('repairs paste artifacts: titles, language lines, wrapping fences and invisible characters', () => {
  const title = '运维体系架构图\n\nflowchart TB\n  A --> B';
  assert.doesNotThrow(() => checkMermaidSource(title));
  assert.match(mermaidSourceForRender(title), /^flowchart TB/);

  const language = 'mermaid\nflowchart LR\n  A --> B';
  assert.doesNotThrow(() => checkMermaidSource(language));
  assert.match(mermaidSourceForRender(language), /^flowchart LR/);

  const fenced = '```mermaid\nflowchart TD\n  A --> B\n```';
  assert.doesNotThrow(() => checkMermaidSource(fenced));
  assert.equal(mermaidSourceForRender(fenced), 'flowchart TD\n  A --> B');

  const invisibleChars = '\u200Bgraph TD\n  A --> B';
  assert.doesNotThrow(() => checkMermaidSource(invisibleChars));
  assert.match(mermaidSourceForRender(invisibleChars), /^graph TD/);

  const frontmatter = '---\ntitle: 发布流程\n---\ngraph TD; A-->B';
  assert.equal(mermaidSourceForRender(frontmatter).startsWith('---\ntitle: 发布流程'), true);
});

test('reports empty, unknown, oversized and overly long diagrams', () => {
  assert.throws(() => checkMermaidSource(''), /请输入/);
  assert.throws(() => checkMermaidSource('   '), /请输入/);
  assert.throws(() => checkMermaidSource('hello world'), /图表类型/);
  assert.throws(() => checkMermaidSource('graph TD\n' + 'A-->B\n'.repeat(600)), /过大/);
  assert.throws(() => checkMermaidSource('graph TD; ' + 'A'.repeat(30000)), /过大/);
});
