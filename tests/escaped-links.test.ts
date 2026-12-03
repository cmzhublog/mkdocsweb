import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEscapedLinks } from '../src/escaped-links.ts';
const example = String.raw`[参考链接 hami]\(https\://project-hami.io/zh/)&#x20;`;
test('imported escaped link and trailing entity become a valid Markdown link', () => {
  assert.equal(
    normalizeEscapedLinks(example),
    '[参考链接 hami](https://project-hami.io/zh/)&#x20;',
  );
  assert.equal(
    normalizeEscapedLinks(String.raw`前文 [hami]\(https\://project-hami.io/zh/\) 后文`),
    '前文 [hami](https://project-hami.io/zh/) 后文',
  );
});
test('standard links, images and intentionally escaped brackets stay untouched', () => {
  for (const s of [
    '[hami](https://project-hami.io/zh/)',
    String.raw`![hami]\(https\://example.com/a.png)`,
    String.raw`\[hami]\(https\://example.com/)`,
  ])
    assert.equal(normalizeEscapedLinks(s), s);
});
test('code fences, indented code and inline code retain exact source', () => {
  for (const s of [
    '```markdown\n' + example + '\n```',
    '~~~~md\n' + example + '\n~~~~',
    '    ' + example,
    '\t' + example,
    '`' + example + '`',
    '``a ` ' + example + '``',
    '> ~~~md\n> ' + example + '\n> ~~~',
    '`multiline\n' + example + '\ncode`',
  ])
    assert.equal(normalizeEscapedLinks(s), s);
  assert.equal(
    normalizeEscapedLinks('```md\n' + example + '\n```\n' + example),
    '```md\n' + example + '\n```\n[参考链接 hami](https://project-hami.io/zh/)&#x20;',
  );
});
test('HTML, unsafe schemes, credentials and malformed URLs are not rewritten', () => {
  for (const s of [
    '<code>' + example + '</code>',
    '<!-- ' + example + ' -->',
    '<a href="https://example.com">' + example + '</a>',
    String.raw`[bad]\(javascript\:alert(1))`,
    String.raw`[bad]\(https\://user:password@example.com/)`,
    String.raw`[bad]\(https\://)`,
  ])
    assert.equal(normalizeEscapedLinks(s), s);
});
test('multiple links, CRLF and repeated normalization preserve text', () => {
  const text = '段落\r\n' + example + ' ' + example + '\r\n';
  const result = normalizeEscapedLinks(text);
  assert.equal(result.match(/\]\(https:/g)?.length, 2);
  assert.equal(normalizeEscapedLinks(result), result);
  assert.ok(result.endsWith('\r\n'));
});
test('legacy rich editor serialization repairs escaped brackets and URL punctuation', () => {
  const saved = String.raw`\[参考链接 hami\]\(https://project\-hami\.io/zh/\) `;
  assert.equal(normalizeEscapedLinks(saved), '[参考链接 hami](https://project-hami.io/zh/) ');
  assert.equal(normalizeEscapedLinks('`' + saved + '`'), '`' + saved + '`');
  assert.equal(normalizeEscapedLinks('```md\n' + saved + '\n```'), '```md\n' + saved + '\n```');
});
