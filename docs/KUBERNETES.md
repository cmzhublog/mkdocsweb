# Kubernetes 故障查询

入口：管理中心 → **Kubernetes 故障查询**（`?app=k8s`），当前仅平台管理员可用。与 Jenkins 一样通过独立 MCP 服务查询，并把快照交给现有 AI 助手分析；支持继续追问和补充问题描述。

## 当前范围

- Pod 列表及详情：查看就绪状态、重启次数、调度及容器退出状态。
- 告警事件：默认 `type=Warning`，可用 `involvedObject.name=web-xxx,type=Warning` 定位 Pod。
- 容器当前日志和上次退出日志：默认末尾 200 行，上限 2000 行，可指定容器。
- 工作负载、PVC 和 Node 状态：仅支持界面列出的资源类型，按其 API 版本查询。
- 明确指定 kubeconfig context；命名空间内查询必须填写 namespace。支持多个 context，每次请求独立选择，不修改默认集群。
- 列表默认一页 100 条，上限 200；需要更多数据时，将结果中的 continue 令牌原样填到下一次查询。分页并不保证覆盖全部对象，AI 不应把单页当作完整巡检。

这是按需故障查询，不包含后台监控、告警推送或修复。不会调用 exec、删除、重启、扩缩容、apply，也不提供 Secret、ConfigMap、kubeconfig 读取工具。查询有响应大小及时间限制，快照最多 40000 字节，每个平台账号加密保留最近 10 条；AI 使用的是带时间和查询参数的快照。

## 准备集群身份

使用专用的只读 ServiceAccount，不使用集群管理员 kubeconfig。`deploy/kubernetes-mcp/rbac.yaml` 提供 default 命名空间的最小 Role 和绑定示例。按实际授权命名空间修改三个资源及 subject 的 namespace 后再应用；增加其他命名空间时分别绑定。不要直接授予 `cluster-admin` 或内置 `view` 扩大读取范围。

Node 查询需要另外授权集群级 `nodes` 的 get/list；示例未授予该权限，未授权时 Node 查询会明确失败。MCP 可能需要 API discovery 权限；按集群策略授权发现接口即可，无需增加业务资源写权限。

由集群管理员为该 ServiceAccount 生成 kubeconfig，使用可信 CA、有效且可轮换的凭据，确认 API server 能从 MCP 容器访问。token 到期需更新本机文件并重建 MCP 容器。多个独立集群可合并到同一个 kubeconfig，以唯一的 context 名区分。

kubeconfig 应自包含 CA/凭据，不能引用容器外路径；此镜像不附带云厂商认证插件，含 exec/auth-provider 的配置应替换为专用 ServiceAccount 配置。不要关闭 TLS 校验。Pod 详情和业务日志仍可能包含明文环境变量及业务敏感信息，配置前确认读取和交给 AI 的授权。

## 本机 Compose 接入

采用社区 [containers/kubernetes-mcp-server](https://github.com/containers/kubernetes-mcp-server/tree/v0.1.3) v0.1.3，镜像摘要固定在 Dockerfile；不是 Kubernetes 官方组件。配置依据该版本的 [配置说明](https://github.com/containers/kubernetes-mcp-server/blob/v0.1.3/docs/configuration.md)。平台和 MCP 双层工具白名单，最终权限由 Kubernetes RBAC 决定。

将只读 kubeconfig 保存为 `.secrets/k8s_kubeconfig`（目录 0700、文件 0600，已被 Git 和 Docker 构建上下文忽略），不要发送到聊天或提交仓库。已有文件不要覆盖，先备份再更新。配置未提供前不用启动服务。

```sh
# 已有华为云模块时保留其覆盖文件；按实际启用的模块增减 -f。
docker compose -f compose.yaml -f compose.huaweicloud.yaml -f compose.k8s.yaml \
  --profile k8s up -d --build k8s-mcp app
```

服务只加入内部 backend 网络，不映射主机端口。入口脚本读取本机 0600 Secret 后，把运行副本写入 tmpfs，并切换 UID/GID 65532；MCP 进程以无有效 capability 的非 root 身份运行。原始 kubeconfig 留在本机 Secret 文件中；修改后需重建容器。

平台页面保存：

| 字段         | 本机默认值                |
| ------------ | ------------------------- |
| 连接名称     | 自定义，例如生产环境      |
| MCP 服务地址 | `http://k8s-mcp:8080/mcp` |
| 代理令牌     | 内部 Compose 无代理时留空 |

点击“测试连接并加载功能”，填写 **context** 和 **namespace** 后查询。先看 Pod 状态，按 Pod 名查询详情、Warning 事件和 previous 日志；Deployment 等工作负载查询默认 `apps/v1`，Job/CronJob 用 `batch/v1`，Node/PVC 用 `v1`。Node 忽略命名空间。

平台地址允许范围由 `K8S_MCP_ALLOWED_ORIGINS` 设置，默认 `http://k8s-mcp:8080`。配置外部 MCP 时需改此部署变量并重建 app，页面不能绕过来源限制；跨主机或跨集群链路使用带 Bearer 鉴权的 HTTPS 代理，页面令牌仅用于 MCP 代理，不是 Kubernetes token。不要把无鉴权 MCP 公开到外部网络。

连接更换地址或移除后会清除当前账号的查询快照；失败查询不会创建成功快照。分析页可同时选择多条 Kubernetes/Jenkins 查询记录，补充故障现象后进行 AI 分析。仅有快照不能证明故障已恢复或修复已执行。

## 开发验证

`npm run test:k8s-mcp` 构建并启动一次性容器，使用假的单 context kubeconfig 验证实际工具白名单、错误 context 被拒绝以及 UID/capability；不连接真实集群。上游单集群模式的 tools/list 不显示 context 字段，但处理器仍解析并校验 context，测试专门覆盖这一行为。`scripts/check-deploy.sh` 仅渲染 Compose/RBAC，不应用到集群。
