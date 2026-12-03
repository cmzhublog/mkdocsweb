// Test-only, loopback-only HTTP fixture. Never loads .env or contacts the real backend.
import { createServer } from 'vite';
import { randomUUID } from 'node:crypto';
const user = { id: 'editor-e2e', username: 'editor-e2e', role: 'user', disabled: false };
const sessions = new Map();
const initial = () => ({
  folders: [],
  activeId: 'a',
  notes: [
    {
      id: 'a',
      title: '回归文档 A',
      content:
        '第一段保持不变。\n\n开始 **加粗内容** 结束。\n\n[参考链接](https://example.invalid/guide)\n\n最后一段保持不变。',
      updatedAt: 1,
    },
    {
      id: 'c',
      title: '标题回归',
      content:
        '# 02_gitlab支持git 协议，不支持https 协议或未开放http 端口\n\n标题后的正文不变。\n\n## 二级标题\n\n正文段落。\n\n### 三级标题\n\n后续正文。\n\n#### 四级标题\n\n第四节正文。\n\n##### 五级标题\n\n第五节正文。\n\n###### 六级标题\n\n第六节正文。',
      updatedAt: 1,
    },
    {
      id: 'd',
      title: '旧版粘贴表格',
      content: String.raw`\| 组件 \| 职责 \|

\| \-\-\- \| \-\-\- \|

\| Vector \| data\_dir \|`,
      updatedAt: 1,
    },
    { id: 'e', title: '代码粘贴保护', content: '```text\n原始代码\n```', updatedAt: 1 },
    {
      id: 'f',
      title: '图片插行回归',
      content: '![测试图片](http://127.0.0.1:5197/__fixture/picture.svg)',
      updatedAt: 1,
    },
    {
      id: 'b',
      title: '回归文档 B',
      content: '文档 B 独立正文。\n\n第二份 **加粗段落**。',
      updatedAt: 1,
    },
  ],
  settings: { font: 'system' },
});
const server = await createServer({
  configFile: false,
  envDir: false,
  server: { host: '127.0.0.1', port: 5197, strictPort: true },
  plugins: [
    {
      name: 'isolated-workspace-fixture',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          const path = new URL(req.url, 'http://127.0.0.1').pathname;
          if (!path.startsWith('/api/') && !path.startsWith('/__fixture/')) return next();
          const reply = (status, value) => {
            res.statusCode = status;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(value));
          };
          if (path === '/__fixture/start') {
            res.statusCode = 302;
            res.setHeader(
              'Set-Cookie',
              `editor_fixture=${randomUUID()}; Path=/; SameSite=Strict; HttpOnly`,
            );
            res.setHeader('Location', '/?app=mkdocsme');
            return res.end();
          }
          if (path === '/__fixture/picture.svg') {
            res.setHeader('Content-Type', 'image/svg+xml');
            return res.end(
              '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="green"/></svg>',
            );
          }
          if (path === '/__fixture/health') return reply(200, { fixture: true });
          const id = /editor_fixture=([a-z0-9-]+)/.exec(req.headers.cookie ?? '')?.[1];
          if (!id) return reply(401, { error: 'Missing test fixture cookie' });
          if (!sessions.has(id)) sessions.set(id, { revision: 0, workspace: initial(), writes: 0 });
          const session = sessions.get(id);
          if (req.method === 'GET' && path === '/api/auth/session')
            return reply(200, { user, csrf: 'fixture-csrf' });
          if (
            req.method === 'GET' &&
            (path === '/api/workspace' || path === '/__fixture/workspace')
          )
            return reply(200, session);
          if (req.method === 'PUT' && path === '/api/workspace') {
            if (
              req.headers['x-csrf-token'] !== 'fixture-csrf' ||
              req.headers['x-session-user'] !== user.id
            )
              return reply(403, { error: 'Fixture auth mismatch' });
            let raw = '';
            for await (const chunk of req) {
              raw += chunk;
              if (raw.length > 1024 * 1024) return reply(413, { error: 'Fixture too large' });
            }
            const data = JSON.parse(raw);
            if (data.revision !== session.revision)
              return reply(409, { error: 'Fixture version conflict' });
            session.workspace = data.workspace;
            session.revision++;
            session.writes++;
            return reply(200, { revision: session.revision });
          }
          return reply(404, { error: 'Unexpected test API: ' + path });
        });
      },
    },
  ],
});
await server.listen();
