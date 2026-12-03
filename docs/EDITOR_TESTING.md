# 编辑器浏览器回归

本地运行：

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

测试由 Playwright 启动真实 Chromium、完整应用入口和实际编辑器插件，默认使用独立端口 `127.0.0.1:5197`。测试服务不加载 `.env` 或 Vite 用户配置，不连接本机正式 Go 服务、PostgreSQL、GitHub、云 MCP 或 AI；每个用例使用独立 cookie 和内存工作区，浏览器外部请求被阻止。端口被占用时直接报错，不复用未知服务。

保存和恢复通过 `/api/workspace` HTTP 契约验证：服务端夹具检查 revision、CSRF 和会话用户头，保存成功后再次 GET 核对内容，再刷新完整页面检查恢复。它验证前端的真实保存流程，不替代后端 PostgreSQL 持久化、鉴权和加密集成测试。

当前覆盖：

- 当前段落源码的进入、编辑、离开和渲染。
- 首行长标题和一至六级标题的源码可见性、实际点击命中、字号保持、滚动后编辑与保存。
- 源码光标中间回车、回车后的撤销/重做、末尾回车继续输入。
- 源码输入撤销/重做、回到富文本后撤销、初次载入不能被撤销清空。
- 中文 composition 事件期间保持焦点、不提交半成品，compositionend 后保存最终文字。
- 连续输入空格和标点时不误切换源码层或吞字。
- 切换两份文档、刷新后恢复，邻近段落和其他文档不被改动。
- 整篇源码模式与富文本互切后内容和格式保留。
- HTTP 保存确认前不显示已保存，确认后刷新恢复。
- 缺少 secure-context `crypto.randomUUID` 时仍可编辑。
- Markdown 表格纯文本粘贴、行间空行兼容、旧版转义表格恢复、一次撤销、原生 HTML 表格和代码块保护。
- 内容块上下插行快捷键（含当前段落源码）、图片原生选中及上下方向键续写、文首文末方向键补行、中间留白不插行、文末点击复用空行；保存刷新后图片和文字保留。
- 每个用例同时检查未捕获页面异常。

中文用例模拟标准 compositionstart/input/compositionend 协议，不能替代操作系统输入法候选窗的实际验收。当前自动化浏览器为 Chromium，其他浏览器可后续增加 project。

GitHub Actions 的 `editor-e2e` job 在 main 推送和 PR 时运行；失败保留截图、trace 和 HTML 报告 7 天。本地失败产物为 `test-results/`，已被 Git 和 Docker 构建忽略。排查时可以运行 `npx playwright show-trace <trace.zip>`。

需要手动查看隔离界面时：

```sh
node tests/e2e/server.mjs
```

打开 `http://127.0.0.1:5197/__fixture/start` 即创建独立的演示工作区。停止此服务后再执行 `npm run test:e2e`。
