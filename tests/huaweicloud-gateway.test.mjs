import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billArgs, startGateway } from '../deploy/huaweicloud-mcp/gateway.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('billing adapter fixes service and operations; rejects injection and writes', () => {
  const args = billArgs({ kind: 'details', month: '2026-01', offset: 10, limit: 5 });
  assert.ok(args.includes('ListCustomerselfResourceRecordDetails'));
  assert.ok(args.includes('--method=oneself'));
  assert.ok(args.includes('--offset=10'));
  assert.ok(
    billArgs({ kind: 'consumption', month: '2026-01' }).includes('--include_zero_record=true'),
  );
  for (const patch of [
    { kind: 'DeleteOrder' },
    { kind: '__proto__' },
    { month: '2026-13' },
    { month: '2026-01;echo secret' },
    { offset: -1 },
    { limit: 1000 },
  ])
    assert.throws(() => billArgs({ kind: 'summary', month: '2026-01', ...patch }));
});
test('MCP gateway authenticates, exposes only billing tools, and rejects unconfigured accounts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-gateway-'));
  writeFileSync(join(dir, 'accounts'), '[]');
  writeFileSync(join(dir, 'token'), 'x'.repeat(64));
  const server = startGateway({
    accountsFile: join(dir, 'accounts'),
    tokenFile: join(dir, 'token'),
    port: 0,
    host: '127.0.0.1',
  });
  await new Promise((r) => server.once('listening', r));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/mcp`;
    const call = async (method, params = {}, auth = true) => {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(auth ? { Authorization: `Bearer ${'x'.repeat(64)}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return { status: r.status, data: await r.json() };
    };
    assert.equal((await call('tools/list', {}, false)).status, 401);
    assert.deepEqual(
      (await call('tools/list')).data.result.tools.map((t) => t.name),
      ['billing_accounts', 'billing_query'],
    );
    assert.deepEqual(
      JSON.parse(
        (await call('tools/call', { name: 'billing_accounts' })).data.result.content[0].text,
      ).accounts,
      [],
    );
    assert.equal(
      (await call('tools/call', { name: 'huaweicloud_run_approved_command' })).data.result.isError,
      true,
    );
    assert.equal(
      (
        await call('tools/call', {
          name: 'billing_query',
          arguments: { account: 'no', month: '2026-01', kind: 'summary' },
        })
      ).data.result.isError,
      true,
    );
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
