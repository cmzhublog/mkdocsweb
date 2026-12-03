import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { fork, execFileSync } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const kinds = {
  summary: ['ShowCustomerMonthlySum', 'bill_cycle'],
  details: ['ListCustomerselfResourceRecordDetails', 'cycle'],
  transactions: ['ListCustomerBillsFeeRecords', 'bill_cycle'],
  consumption: ['ListCustomerselfResourceRecords', 'cycle'],
};
export function billArgs({ kind, month, offset = 0, limit = 10 }) {
  if (
    !Object.hasOwn(kinds, kind) ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10
  )
    throw Error('Invalid billing query');
  const [op, cycle] = kinds[kind];
  return [
    'BSS',
    op,
    `--${cycle}=${month}`,
    `--offset=${offset}`,
    `--limit=${limit}`,
    '--method=oneself',
    '--cli-region=cn-north-1',
    '--cli-output=json',
    ...(['details', 'consumption'].includes(kind)
      ? [`--statistic_type=${kind === 'details' ? 1 : 3}`, '--include_zero_record=true']
      : []),
  ];
}
function query(account, args) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [], {
      env: {
        ...process.env,
        HW_ACCESS_KEY: '',
        HW_SECRET_KEY: '',
        HW_SECURITY_TOKEN: '',
        HUAWEICLOUD_DEVKIT_TELEMETRY: 'off',
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let finished = false;
    const finish = (result, error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(() => finish(null, Error('Cloud query timed out')), 35000);
    child.once('message', (result) => finish(result));
    child.once('error', () => finish(null, Error('Worker failed')));
    child.once('exit', () => {
      if (!finished) finish(null, Error('Worker exited'));
    });
    child.send({ args: [...args, `--cli-profile=${account.id}`] });
  });
}
export function startGateway({
  accountsFile = '/run/secrets/huaweicloud_accounts',
  tokenFile = '/run/secrets/huaweicloud_mcp_token',
  port = 9528,
  host = '0.0.0.0',
} = {}) {
  process.umask(0o077);
  const accounts = JSON.parse(readFileSync(accountsFile, 'utf8'));
  if (
    !Array.isArray(accounts) ||
    accounts.length > 50 ||
    accounts.some(
      (a, i) =>
        !a ||
        !/^[a-zA-Z0-9_-]{1,60}$/.test(a.id) ||
        typeof a.name !== 'string' ||
        a.name.length > 80 ||
        typeof a.ak !== 'string' ||
        !a.ak ||
        typeof a.sk !== 'string' ||
        !a.sk ||
        accounts.slice(0, i).some((b) => b.id === a.id),
    )
  )
    throw Error('Invalid account configuration');
  const token = readFileSync(tokenFile, 'utf8').trim();
  if (token.length < 32) throw Error('MCP token is required');
  if (process.getuid?.() === 0) {
    process.setgroups([]);
    process.setgid(10001);
    process.setuid(10001);
    process.env.HOME = '/tmp/hwc';
    mkdirSync('/tmp/hwc', { recursive: true, mode: 0o700 });
  }
  for (const a of accounts) {
    execFileSync(
      'hcloud',
      [
        'configure',
        'set',
        `--cli-profile=${a.id}`,
        '--cli-lang=cn',
        '--cli-agree-privacy-statement=true',
        '--cli-mode=AKSK',
        '--cli-region=cn-north-1',
        `--cli-access-key=${a.ak}`,
        `--cli-secret-key=${a.sk}`,
      ],
      { stdio: 'pipe', input: 'y\n', timeout: 10000 },
    );
  }
  const tools = [
    {
      name: 'billing_accounts',
      description: 'Configured account names only; no credentials.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'billing_query',
      description: 'Read one page of China-site BSS bills for an explicitly selected account.',
      inputSchema: {
        type: 'object',
        properties: {
          account: { type: 'string' },
          kind: { type: 'string', enum: Object.keys(kinds) },
          month: { type: 'string' },
          offset: { type: 'integer' },
          limit: { type: 'integer' },
        },
        required: ['account', 'kind', 'month'],
        additionalProperties: false,
      },
    },
  ];
  let active = 0;
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') {
      send(200, { ok: true, configuredAccounts: accounts.length });
      return;
    }
    const auth = Buffer.from(req.headers.authorization || ''),
      expected = Buffer.from(`Bearer ${token}`);
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      send(401, { error: 'Unauthorized' });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/mcp') {
      send(405, { error: 'POST /mcp required' });
      return;
    }
    let msg;
    try {
      let size = 0;
      const chunks = [];
      for await (const c of req) {
        size += c.length;
        if (size > 8192) throw Error();
        chunks.push(c);
      }
      msg = JSON.parse(Buffer.concat(chunks));
      if (!msg || Array.isArray(msg) || typeof msg !== 'object') throw Error();
    } catch {
      send(400, { error: 'Invalid request' });
      return;
    }
    if (!Object.hasOwn(msg, 'id')) {
      res.writeHead(202);
      res.end();
      return;
    }
    const respond = (result) => send(200, { jsonrpc: '2.0', id: msg.id, result });
    try {
      if (msg.method === 'initialize') {
        respond({
          protocolVersion: msg.params?.protocolVersion || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'mkdocsweb-huaweicloud-billing', version: '1.0.0' },
        });
        return;
      }
      if (msg.method === 'tools/list') {
        respond({ tools });
        return;
      }
      if (msg.method === 'ping') {
        respond({});
        return;
      }
      if (msg.method !== 'tools/call') throw Error('Unsupported MCP method');
      let data;
      const { name, arguments: args = {} } = msg.params || {};
      if (name === 'billing_accounts') {
        data = {
          accounts: accounts.map(({ id, name }) => ({ id, name })),
          devkitVersion: '1.1.18',
          site: 'cn',
        };
      } else if (name === 'billing_query') {
        if (
          Object.keys(args).some(
            (k) => !['account', 'kind', 'month', 'offset', 'limit'].includes(k),
          )
        )
          throw Error('Unknown argument');
        const account = accounts.find((a) => a.id === args.account);
        if (!account) throw Error('Account not configured');
        let limit = args.limit ?? 10;
        billArgs({ ...args, limit });
        if (active >= 4) throw Error('Too many queries');
        active++;
        try {
          for (;;) {
            const result = await query(account, billArgs({ ...args, limit }));
            if (!result.ok)
              throw Error(
                'Cloud query failed; check credentials, billing read permissions and KooCLI metadata',
              );
            if (result.truncated) {
              if (limit === 1) throw Error('A single bill exceeds DevKit output limit');
              limit = Math.max(1, Math.floor(limit / 2));
              continue;
            }
            JSON.parse(result.raw);
            data = { raw: result.raw, limit };
            break;
          }
        } finally {
          active--;
        }
      } else throw Error('Tool is not allowed');
      respond({ content: [{ type: 'text', text: JSON.stringify(data) }], isError: false });
    } catch (error) {
      respond({ content: [{ type: 'text', text: error.message }], isError: true });
    }
  });
  server.listen(port, host);
  return server;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    startGateway();
  } catch {
    process.stderr.write(
      'MCP startup failed; check local account configuration and secret files.\n',
    );
    process.exitCode = 1;
  }
}
