import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webLinkURL } from '../src/editor-links.ts';
const base = 'https://docs.example.com/writing/';
test('web links retain target, query and fragment and resolve relative paths', () => {
  assert.equal(webLinkURL('https://project-hami.io/zh/', base), 'https://project-hami.io/zh/');
  assert.equal(
    webLinkURL('https://example.com/path?q=hello#section', base),
    'https://example.com/path?q=hello#section',
  );
  assert.equal(webLinkURL('../guide', base), 'https://docs.example.com/guide');
});
test('document links cannot execute scripts or open local/credential URLs', () => {
  for (const href of [
    'javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,test',
    'file:///etc/passwd',
    'https://user:password@example.com/',
    '',
    '#heading',
    'http://[invalid',
  ])
    assert.equal(webLinkURL(href, base), null, href);
});
