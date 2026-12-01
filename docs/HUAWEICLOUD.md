# 华为云多账号账单模块

管理员从管理中心打开“华为云账单”（`/?app=huaweicloud`）。通过独立服务调用华为云官方 [huaweicloud-devkit](https://github.com/huaweicloud/huaweicloud-devkit)，支持多个中国站独立账号、逐月分页同步、暂停续传、账单统计、原始 JSON 下载及应用 AI 分析。当前不执行资源创建、续费、支付、退订或任意命令。

## 安装与启动

```sh
./scripts/setup-huaweicloud-mcp.sh
# 参照 deploy/huaweicloud-mcp/accounts.json.example，编辑本机：
# .secrets/huaweicloud_accounts.json
# 启动独立 MCP，并将默认内部连接交给应用：
docker compose -f compose.yaml -f compose.huaweicloud.yaml --profile huaweicloud \
  up -d --build --wait app huaweicloud-mcp
```

初始化脚本原子创建空账号数组和随机 MCP 令牌，不覆盖现有凭据；文件为 `0600`，父目录 `0700`。`.deploy/huaweicloud/app.env` 只保存 MCP 代理令牌，用于同源平台后端自动连接；云 AK/SK 不进入应用环境、数据库、浏览器或 AI。

账号文件格式如下（替换示例值，不向聊天发送真实凭据）：

```json
[
  {"id":"production","name":"生产账号","ak":"只读 IAM 用户 AK","sk":"对应 SK"},
  {"id":"testing","name":"测试账号","ak":"另一账号 AK","sk":"另一账号 SK"}
]
```

每个独立账号有唯一、稳定的 `id`，目前最多 50 个。名称用于页面显示。账号 id 一旦用于某个云账号，不要改指向另一云账号，否则会混淆旧快照的身份；新增账号应使用新 id。服务端按各自 profile 配置 KooCLI，查询显式携带 profile；独立 worker 进程执行官方只读工具。账号文件启动时读取，更新后使用 `up -d --force-recreate huaweicloud-mcp` 重新创建容器。

空数组允许服务启动与 MCP 健康检查，此时页面显示“尚未配置云账号”。没有真实账号时不代表已完成真实账单联调。

## IAM 权限

使用各云账号下具有账单读取权限的 IAM 用户。按官方 [账单 API](https://support.huaweicloud.com/api-oce/mbc_00000.html) 为所需接口授予只读身份策略：月度汇总需要 `billing:bill:view`，资源详单/消费记录使用 `billing:billDetail:view`；流水账单按对应官方 API 的当前授权表配置。旧版角色与策略授权使用该模式下的只读账单策略，不能直接混用两种策略语法。

不要因缺少读取权限就授予 Administrator、BSS Administrator 或写权限。平台的只读工具约束不能证明 IAM 用户本身没有其他权限。

## 使用

1. 进入模块，点击“测试连接并加载账号”。本机 Compose 自动使用内部服务地址与令牌，无需在浏览器提交 AK/SK。自有部署可在设置中指定允许范围内的 MCP 地址与访问令牌。
2. 选择一个云账号、起止账期和账单类型。默认全部四种，分别保存和计算，不将不同口径叠加。
3. 开始同步。每一页成功后写入当前管理员所属的加密数据库；页面显示已获取/总条数。“暂停”在当前页完成后生效，返回同一账号和账期可继续。离开页面停止后续分页，已保存的数据仍在。
4. 选择账单查看服务、金额及原始明细（每页 100 条）；完整 JSON 下载包含所有已同步行和完整性标记。勾选“重新同步”会创建新快照，保留旧快照；后续续传使用最新快照。
5. 点击“交给 AI 分析”，自动选择该账单来源。用户点击发送后，才向其配置的 DeepSeek 发送程序统计。也可在 AI 页面手动选择多个账号或月份进行比较。

AI 来源包括账号、账期、类型、查询时间、完整性、精确十进制求和的服务/区域/账单类型统计与金额最高的前 20 个资源分组（同时提供资源分组总数）。不发送逐条完整账单或凭据。AI 不能把统计描述为已逐条审查全部明细；判断资源闲置还需要监控指标。金额使用 `consume_amount` 原始符号，含券及退款/调账，不能当作纯现金支出或不同口径的可直接相加金额。

## 范围与完整性

- 中国站 BSS，按独立账号自身 (`method=oneself`) 查询所有区域。不包含企业子账号自动展开；若子账号作为独立配置提供，则分别同步，不会把它与主账号合计而重复计费。当前不接入 BSSINTL。
- 四种接口：`ShowCustomerMonthlySum`、`ListCustomerselfResourceRecordDetails`、`ListCustomerBillsFeeRecords`、`ListCustomerselfResourceRecords`。不包含发票、订单、账户余额或成本摊销账单。
- 账期上限为当前月，历史范围最多三年；实际可用范围以具体 API 和账号权限为准。当前月存在延迟出账、退款和调账；分页取完也不是最终结算证明。
- 官方 DevKit 输出超过 50000 字符会保存到服务端文件并截取。适配器每页最多 10 条，遇到截取自动减小到 5/2/1 条；单行仍超限时明确失败，不把截取数据写成完整账单。
- 按实际返回条数推进 offset，必须存在可验证的 total_count、币种和正确记录数组。发现总数/币种变化、空页未到总数或格式异常时保留已有进度并报错。API 不提供稳定快照令牌；总数相同的分页内容变化无法完全检测，尤其当月需最终出账后重新同步。
- 单份“账号 × 账期 × 类型 × 快照”最大 32 MiB，超过时明确停止，仍标为不完整。不是无限历史归档系统。旧快照持续占用数据库，需按自身备份与保留策略管理。
- 默认管理员可见。各应用管理员的连接、账单与 AI 来源按登录账号隔离；同一部署的管理员均可使用部署端配置的云账号列表。若需要让不同管理员只能访问部分云账号，应配置独立 MCP 服务和平台连接，再扩展业务级授权。
- 移除或更换平台连接会切换快照命名空间，旧数据保留在加密存储中，不再作为新连接来源。移除云账号配置阻止后续查询，不删除此前同步的快照。

## 运行架构与维护

固定官方 DevKit **1.1.18**、配套 KooCLI **7.3.12**，npm 锁文件固定依赖和完整性摘要。不修改上游代码、不向 Codex 个人配置安装整套插件、不自动升级工具。通过 `--ignore-scripts` 安装 npm 包，关闭官方遥测和升级，使用项目自有的固定账单 MCP 网关；网关只暴露 `billing_accounts` 与 `billing_query`，执行由官方 `huaweicloud_run_readonly_command` 完成。

独立网关带 Bearer 鉴权，不映射宿主机端口。启动先读取挂载的账号与代理令牌，再切换 UID/GID 10001；执行进程实际无有效 capabilities，开启 no-new-privileges。KooCLI 配置在容器 `/tmp/hwc` 的临时文件系统中，随容器移除；官方截取的大结果在 `/tmp/huaweicloud-devkit`。账号文件、代理令牌及临时 CLI 文件均不得提交仓库或输出到日志。诊断账号初始化失败时不记录子进程原始参数与输出。

```sh
docker compose -f compose.yaml -f compose.huaweicloud.yaml --profile huaweicloud ps
npm run test:huaweicloud-mcp
# 真正的官方 DevKit + 模拟 CLI，验证配置项隔离、截取重试及工具拒绝：
docker run --rm --user 10001 --read-only --tmpfs /tmp -e HOME=/tmp/hwc \
  -v "$PWD/tests:/tests:ro" \
  -v "$PWD/tests/fixtures/hcloud-mock.mjs:/usr/local/bin/hcloud:ro" \
  --entrypoint node mkdocsweb-huaweicloud-mcp:local --test /tests/huaweicloud-runtime.mjs
# PostgreSQL 临时 schema 全套测试（不修改现有用户数据）：
docker compose --profile test run --rm --build test
```

Kubernetes 可按 `deploy/k8s/huaweicloud-mcp.yaml.example` 加入可选 Service/Deployment/NetworkPolicy，并生成 Secret。应用 Deployment 用 `secretKeyRef` 将同一代理令牌设置为 `HUAWEICLOUD_MCP_TOKEN`。修改允许来源时设置 `HUAWEICLOUD_MCP_ALLOWED_ORIGINS`。该示例不包含公网 Ingress；需使用支持 NetworkPolicy 的 CNI，目标集群部署需自行验证。
