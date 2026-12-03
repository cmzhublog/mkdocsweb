// Optional Docker integration test. No real cluster or credentials are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
test('pinned Kubernetes MCP: allowlist, single-context rejection, credential permissions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mkdocsweb-k8s-'));
  const name = `mkdocsweb-k8s-test-${process.pid}`;
  try {
    writeFileSync(
      join(dir, 'kubeconfig'),
      `apiVersion: v1
kind: Config
clusters:
- name: fixture
  cluster:
    server: https://127.0.0.1:9
contexts:
- name: fixture
  context:
    cluster: fixture
    user: fixture
current-context: fixture
users:
- name: fixture
  user:
    token: disposable-fixture-token
`,
      { mode: 0o600 },
    );
    docker('build', '-t', 'mkdocsweb-k8s-mcp:local', 'deploy/kubernetes-mcp');
    docker(
      'run',
      '-d',
      '--name',
      name,
      '-p',
      '127.0.0.1::8080',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'CHOWN',
      '--cap-add',
      'DAC_OVERRIDE',
      '--cap-add',
      'SETUID',
      '--cap-add',
      'SETGID',
      '--security-opt',
      'no-new-privileges:true',
      '-v',
      `${join(dir, 'kubeconfig')}:/run/secrets/k8s_kubeconfig:ro`,
      '-v',
      `${resolve('deploy/kubernetes-mcp/config.toml')}:/etc/kubernetes-mcp/config.toml:ro`,
      'mkdocsweb-k8s-mcp:local',
    );
    const binding = JSON.parse(
      docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', name),
    )['8080/tcp'][0];
    const url = `http://127.0.0.1:${binding.HostPort}/mcp`;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(url.replace('/mcp', '/healthz'));
        if (r.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    async function rpc(body) {
      const r = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(r.ok, true, await r.clone().text());
      if (r.headers.has('mcp-session-id'))
        headers['Mcp-Session-Id'] = r.headers.get('mcp-session-id');
      const raw = await r.text();
      if (!raw) return;
      return r.headers.get('Content-Type')?.includes('text/event-stream')
        ? JSON.parse(
            raw
              .split('\n')
              .find((l) => l.startsWith('data: '))
              .slice(6),
          )
        : JSON.parse(raw);
    }
    await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'fixture', version: '1' },
      },
    });
    await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })).result
      .tools;
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'events_list',
      'pods_get',
      'pods_list_in_namespace',
      'pods_log',
      'resources_list',
    ]);
    const result = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'pods_log',
        arguments: {
          context: 'nonexistent-context-marker',
          namespace: 'default',
          name: 'web',
          tail: 20,
        },
      },
    });
    // Upstream omits context from the schema for a single target but still validates it at call time.
    assert.equal(result.result.isError, true);
    assert.match(JSON.stringify(result), /nonexistent-context-marker.*unknown target/);
    const status = docker('exec', name, 'cat', '/proc/1/status');
    assert.match(status, /Uid:\s+65532\s+65532\s+65532\s+65532/);
    assert.match(status, /CapEff:\s+0000000000000000/);
  } finally {
    try {
      docker('rm', '-f', name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
