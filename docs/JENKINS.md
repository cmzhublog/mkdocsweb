# Jenkins 只读控制台与 MCP 接入

本平台采用独立的 [jenkins-read-only-mcp](https://github.com/vesislavdimitrov/jenkins-read-only-mcp)，Jenkins 无需安装插件。当前实现的是任务、构建、日志、队列和 AI 分析的只读维护控制台，不是 SSH/Web Shell，也不执行任意命令、触发或停止构建。

```text
浏览器 → 平台 Go 后端（会话、管理员权限、CSRF、只读白名单）
                    ↓ 官方 Go MCP SDK / Streamable HTTP
              独立 Jenkins MCP 服务 → Jenkins REST GET API
                    ↓ 查询快照
              应用 AI 助手 → 维护记录 → mkdocsme
```

## 权限与数据边界

- 当前仅平台管理员可访问控制台和相关 API。普通用户的页面不展示入口，直接访问 API 返回 403。
- MCP 服务持有部署侧专用 Jenkins 账号，能读取什么取决于这个账号的 Jenkins 权限。建议使用仅有必要任务和日志读取权限的账号，不授予构建、配置、脚本或管理员权限。
- MCP 地址和可选代理 Bearer Token 按平台账号加密保存，Token 不回显。不同管理员的连接配置、最近查询和 AI 上下文隔离。当前每个管理员保存一个 MCP 连接，切换服务地址会清除该账号旧查询快照，避免混合不同 Jenkins 的数据。
- 上游 MCP HTTP 服务本身未配置访问认证，不应暴露到公网或浏览器。Compose 不映射它的端口；Kubernetes 提供 ClusterIP 与只允许应用 Pod 访问的 NetworkPolicy（需要支持策略的 CNI）。跨主机部署时使用受保护网络或有认证的 HTTPS 代理。
- Go 后端仅接受 `JENKINS_MCP_ALLOWED_ORIGINS` 内的地址，拒绝重定向、URL 内凭据和查询参数。允许值是逗号分隔的完整来源，如 `http://jenkins-mcp:8000,https://mcp.internal.example.com`，不含路径。
- 控制台日志、任务名和返回数据按文本显示，不执行其中的 HTML。查询参数有长度、目录深度、任务数、日志行数和产物大小限制，禁用正则搜索。

## Docker Compose 接入

在已经完成基础部署的项目根目录操作：

```sh
./scripts/setup-jenkins-mcp.sh
```

脚本将上游源码固定到提交 `6229a9f021ca2f2589b9dddc98a3a105728721ea`，放入忽略目录 `.deploy/jenkins-mcp/source`，准备独立镜像构建文件。直接依赖为 `mcp==1.30.0`、`httpx==0.29.0`，完整依赖版本保存在 `requirements.lock`；上游 MIT 许可保留在镜像中。重复运行不覆盖已有部署参数和 Jenkins Token。

编辑 `.deploy/jenkins-mcp/jenkins.env`：

```dotenv
JENKINS_URL=https://你的Jenkins地址
JENKINS_USER=专用只读用户名
JENKINS_TIMEOUT=15
```

在 `.secrets/jenkins_token` 中填写该 Jenkins 用户的 API Token（单行，不写引号）。不要把真实 Token 放到 Git、聊天或命令行参数。文件通过 Secret 挂载，启动包装器读取后再启动未改动的上游服务；用户名已设置但 Token 为空时会明确失败，不会退回匿名账号。

准备脚本将 Token 文件设为 `0600`，其父目录为 `0700`。Compose 容器仅在启动时以 root 读取挂载文件，随后清空附加组并切换到 UID/GID `10001` 运行 MCP；仅保留切换身份所需的启动 capabilities，降权后的服务无有效 capabilities。镜像内程序文件显式设为可读，避免宿主机的严格 umask 导致启动失败。

基础 `.env` 中的默认允许来源已包括：

```dotenv
JENKINS_MCP_ALLOWED_ORIGINS=http://jenkins-mcp:8000
```

启动应用与可选 MCP 服务：

```sh
docker compose -f compose.yaml -f compose.jenkins.yaml --profile jenkins up -d --build --wait
docker compose -f compose.yaml -f compose.jenkins.yaml --profile jenkins ps -a
docker compose -f compose.yaml -f compose.jenkins.yaml --profile jenkins logs --tail=100 jenkins-mcp
```

这是对现有项目的更新，沿用数据库卷和主密钥。没有 Jenkins 配置时，只用原 `compose.yaml` 启动平台即可，MCP 连接缺失不会阻止其他模块。

MCP 容器健康检查只证明 HTTP 端口已监听；真实 Jenkins 的网络、Token 和任务权限通过平台里的“测试连接”和实际只读查询确认。

### 本机 MCP 客户端访问

需要在宿主机直接访问时，增加本地覆盖文件；只监听回环地址，不向局域网开放：

```sh
docker compose -f compose.yaml -f compose.jenkins.yaml -f compose.jenkins.local.yaml \
  --profile jenkins up -d --build --wait jenkins-mcp
```

本机 MCP 地址为 `http://127.0.0.1:18000/mcp`，可用 `JENKINS_MCP_PORT` 调整端口。该地址是 MCP 协议入口，不是 Jenkins 网页。平台容器仍使用内部地址 `http://jenkins-mcp:8000/mcp`，不需要把宿主机地址加入平台的允许列表。启动前仍须填写实际 Jenkins 配置与 Token。

当前固定上游版本会先取得完整日志，再返回所选尾部或搜索结果；返回行数限制不代表只从 Jenkins 下载这些行。MCP 容器限制为 512 MiB，超大日志可能需要调整服务资源或改进上游读取方式，平台不会把超时/失败当作有效查询结果。

### 使用预构建镜像

在构建机先运行准备脚本，再构建与推送你自己的固定版本镜像：

```sh
docker build -t registry.example.com/team/jenkins-readonly-mcp:2026-11-28-1 .deploy/jenkins-mcp
docker push registry.example.com/team/jenkins-readonly-mcp:2026-11-28-1
```

目标环境设置 `JENKINS_MCP_IMAGE` 为对应镜像，保留同样的 env 文件和 Token Secret，然后用 `--no-build` 启动。不能假定上游提供某个已验证的公开镜像标签。

## Kubernetes 接入

先完成 [基础部署手册](DEPLOYMENT.md) 中的 overlay 准备，并构建可供集群拉取的 MCP 镜像。将可选资源复制到本地 overlay：

```sh
cp deploy/k8s/jenkins-mcp.yaml.example .deploy/k8s/jenkins-mcp.yaml
# 仅复制自己已有的 Token；不要覆盖不同环境的凭据。
cp .secrets/jenkins_token .deploy/k8s/secrets/jenkins_token
chmod 600 .deploy/k8s/secrets/jenkins_token
```

向 `.deploy/k8s/kustomization.yaml` 的相应列表追加以下条目，不要创建重复的 YAML 顶层键：

```yaml
resources:
  # 保留原有 resources
  - jenkins-mcp.yaml
images:
  # 保留原有应用镜像
  - name: mkdocsweb-jenkins-mcp:local
    newName: registry.example.com/team/jenkins-readonly-mcp
    newTag: 2026-11-28-1
configMapGenerator:
  # 保留 app-config / postgres-init
  - name: jenkins-config
    literals:
      - JENKINS_URL=https://jenkins.example.com
      - JENKINS_USER=platform-readonly
      - JENKINS_TIMEOUT=15
secretGenerator:
  # 保留原有 Secret
  - name: jenkins-secrets
    files:
      - jenkins_token=secrets/jenkins_token
```

在已有 `app-config` 的 literals 中确认包含 `JENKINS_MCP_ALLOWED_ORIGINS=http://jenkins-mcp:8000`。如果使用私有仓库，应给 MCP Deployment 配置对应 `imagePullSecrets`，与基础应用相同。配置完成后：

```sh
kubectl apply -k .deploy/k8s
kubectl -n mkdocsweb rollout status deployment/jenkins-mcp --timeout=300s
kubectl -n mkdocsweb rollout status deployment/app --timeout=300s
kubectl -n mkdocsweb logs deployment/jenkins-mcp --tail=100
```

替换为实际命名空间。MCP 需要访问 Jenkins 和集群 DNS；不要为它创建公共 Ingress/LoadBalancer。NetworkPolicy 只约束入站，目标集群还应按实际出站策略允许 Jenkins HTTPS。

## 在平台中使用

1. 用管理员登录，在管理中心打开 **Jenkins 控制台**（`/?app=jenkins`）。
2. 填写连接名称与 `http://jenkins-mcp:8000/mcp`。这里的名称是平台标签，不是 Jenkins 用户名。默认服务没有代理认证，可选“代理访问令牌”留空；该字段不是 Jenkins API Token。
3. 保存后点击 **测试连接并加载功能**。后端会完成 MCP 初始化和工具发现，仅展示本平台支持的只读工具。
4. 查询任务列表、构建详情、队列或日志。任务路径使用 `文件夹/任务名`，不要填写 Jenkins 完整 URL；构建编号支持数字、`lastBuild`、`lastFailedBuild` 等上游别名。
5. 返回的任务和构建可点击“详情”继续查询。日志可按普通文本词搜索，默认取末尾 200 行，平台最多 2000 行；文本产物读取上限 100000 字节。
6. 点击 **交给 AI 分析**。平台会打开应用 AI 助手并选中该次查询快照；仍需点击发送才把内容交给 DeepSeek。可以生成排查步骤或维护记录，再保存到 mkdocsme。

最近 10 次成功查询按平台账号加密保留。AI 使用的是带时间的查询快照，不会把旧快照声称为实时状态，也不会声称已执行维护操作。单份 AI 快照最多保留前 40000 字节，截取有明确提示；控制台单次结构化结果最多 1 MiB。较多快照超过 AI 总上下文上限时，需要只选择相关条目。Jenkins 日志和产物可能含业务敏感内容，发送 AI 前可以在来源预览中核对。

## 排障与边界

| 情况                               | 处理                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| MCP 地址不在允许范围               | 在部署侧设置准确的 `JENKINS_MCP_ALLOWED_ORIGINS` 并更新应用；不要扩大到任意来源            |
| 连接成功但查询失败                 | 检查 MCP 到 Jenkins 网络、API Token、任务路径和 Jenkins 读取权限                           |
| API Token 填在平台仍不能连 Jenkins | 平台字段是 MCP 代理 Token；Jenkins Token 应配置到 MCP 服务 Secret                          |
| 未发现支持的工具                   | 确认连接的是所选 Jenkins MCP 的 `/mcp` 地址，而不是 Jenkins 网页或其他 MCP                 |
| 任务名称包含上游不支持的字符       | 当前固定上游版本有自己的任务路径字符校验，需要在后续版本验证兼容性，不能绕过成任意代理 URL |
| AI 快照不存在                      | 最近查询超过 10 条、连接地址改变或连接已移除后，重新查询并从控制台进入 AI                  |
| 需要触发构建、停止任务或执行 Shell | 当前只读实现不支持，后续需单独设计执行能力；不会通过 MCP 来源接口执行                      |

协议使用官方 [Go MCP SDK](https://github.com/modelcontextprotocol/go-sdk) 的 Streamable HTTP 客户端，连接和调用有超时及响应大小保护。当前保留的是查询快照，不是不可篡改、长期保留的审计日志；若需合规审计，应增加独立审计存储与保留策略。
