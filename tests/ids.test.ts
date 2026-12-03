import test from 'node:test';
import assert from 'node:assert/strict';
import { createID } from '../src/ids.ts';

test('在 HTTP 环境缺少 randomUUID 时仍使用安全随机数创建有效唯一 ID', () => {
  const random = { getRandomValues: crypto.getRandomValues.bind(crypto) };
  const ids = Array.from({ length: 100 }, () => createID(random));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids)
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('安全上下文继续使用浏览器原生 UUID', () => {
  const id = createID();
  assert.match(id, /^[0-9a-f-]{36}$/);
});
