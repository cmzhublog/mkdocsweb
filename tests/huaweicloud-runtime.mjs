import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
// Run inside the installed MCP image with the mock CLI mounted at /usr/local/bin/hcloud.
const { startGateway } = await import('/app/gateway.mjs');
test('official DevKit runtime selects distinct profiles, retries truncated pages, rejects arbitrary commands', async () => {
  mkdirSync('/tmp/hwc', { recursive: true });
  const dir = mkdtempSync('/tmp/hwc-runtime-');
  const accountsFile = join(dir, 'accounts'),
    tokenFile = join(dir, 'token');
  writeFileSync(
    accountsFile,
    JSON.stringify([
      { id: 'prod', name: '生产', ak: 'FAKE_A', sk: 'FAKE_A_SK' },
      { id: 'test', name: '测试', ak: 'FAKE_B', sk: 'FAKE_B_SK' },
    ]),
  );
  writeFileSync(tokenFile, 'x'.repeat(64));
  const server = startGateway({ accountsFile, tokenFile, host: '127.0.0.1', port: 0 });
  await new Promise((r) => server.once('listening', r));
  try {
    const call = async (name, args) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${'x'.repeat(64)}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      return (await response.json()).result;
    };
    const results = await Promise.all(
      ['prod', 'test'].map((account) =>
        call('billing_query', { account, kind: 'summary', month: '2026-01', limit: 10 }),
      ),
    );
    for (let i = 0; i < 2; i++) {
      assert.equal(results[i].isError, false, JSON.stringify(results[i]));
      const data = JSON.parse(results[i].content[0].text);
      assert.equal(data.limit, 1);
      assert.equal(JSON.parse(data.raw).bill_sums[0].service_type_name, ['prod', 'test'][i]);
      assert.equal(JSON.parse(data.raw).bill_sums[0].note, 'complete');
      assert.ok(!JSON.stringify(data).includes('FAKE_'));
    }
    assert.equal(
      (
        await call('billing_query', {
          account: 'prod',
          kind: 'summary',
          month: '2026-01',
          args: ['IAM', 'DeleteUser'],
        })
      ).isError,
      true,
    );
    assert.equal(
      (await call('huaweicloud_run_approved_command', { args: ['BSS', 'PayOrder'] })).isError,
      true,
    );
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
