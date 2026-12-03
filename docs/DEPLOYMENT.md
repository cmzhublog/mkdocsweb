# MkDocs Web 部署与运维手册

适用于包含 `scripts/setup-k8s.sh`、`deploy/k8s/` 和 `/readyz` 的版本。支持 Docker Compose 单机部署和 Kubernetes 部署。本文命令均从项目根目录执行，命令中的域名、镜像仓库、版本和 StorageClass 必须换成实际值。

## 1. 部署结构与初始化顺序

```text
浏览器 → Nginx / Ingress（可选 HTTPS） → Go 应用（内含前端） → PostgreSQL 17
                                                    ├→ GitHub API
                                                    └→ DeepSeek API
```

不依赖 Redis、消息队列或共享文件系统。账号、会话、文档、图片、Git 令牌、DeepSeek Key 都保存在数据库中；文档及凭据由服务端主密钥加密。应用容器没有需要持久化的本地业务文件。

初始化分为三个步骤，不能混淆：

1. **PostgreSQL 集群与业务数据库**：PostgreSQL 官方镜像首次启动空数据目录时运行 `deploy/postgres/01-app-user.sh`，创建普通登录角色 `mkdocsweb` 和它拥有的数据库 `mkdocsweb`。
2. **业务表与加密检查**：应用以 `mkdocsweb` 角色连接，自动建立 `encrypted_records` 表和主密钥检查记录，无须手工执行建表 SQL。应用不使用 PostgreSQL 超级用户。
3. **首个应用管理员**：运行 `bootstrap-admin`。仅数据库中完全没有用户时创建管理员；已有用户时直接成功退出，不修改密码或权限。Compose 的 `init` 服务、Kubernetes 的 `bootstrap-admin` initContainer 自动执行此步骤。

PostgreSQL 的 `postgres` 账号、业务数据库角色 `mkdocsweb`、网页管理员 `admin` 是不同账号，密码不通用。数据库初始化脚本只在空数据目录执行；修改 Secret 文件不会修改已有数据库角色密码。管理员改密后，初始化密码文件也不会自动更新。

## 2. 准备工作

- 准备包含本次部署文件的完整源码版本，或构建并传送对应镜像；仅复制编译后的 `dist` 不足以提供登录、保存与 AI 功能。
- Compose：Docker Engine / Desktop、Docker Compose v2、OpenSSL。建议使用 v2.30 或更高版本；文档使用 `docker compose`，不是旧的 Python `docker-compose`。
- Kubernetes：可用集群、兼容的 `kubectl`（含 Kustomize）、动态存储 StorageClass 或预先准备的 PV。自行提供镜像仓库；需要域名入口时，另行提供 Ingress Controller、DNS 和 TLS 证书。
- 模板为单实例 PostgreSQL，**不提供数据库高可用**。初始可为应用和数据库所在环境预留至少 2 CPU / 4 GiB 内存，并按文档规模和实际负载调整；这不是性能承诺。
- 容器需要访问 PostgreSQL；使用相应功能时需要 HTTPS 出站到 `api.github.com`、`api.deepseek.com`。Kubernetes 还需要 DNS，拉取镜像需访问镜像仓库。
- 全新安装可以生成新主密钥；迁移已有数据必须使用原主密钥。先看第 8 节再初始化迁移目标。

### 构建、分发镜像

在源码根目录构建目标环境架构的镜像，版本标签应固定，避免使用 `latest`：

```sh
docker build -t registry.example.com/team/mkdocsweb:2026-11-28-1 .
docker push registry.example.com/team/mkdocsweb:2026-11-28-1
```

需要同时支持 amd64、arm64 且已配置 Buildx 时：

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  -t registry.example.com/team/mkdocsweb:2026-11-28-1 --push .
```

无仓库的离线部署可使用 `docker save -o mkdocsweb-image.tar 镜像:版本` 和目标机器上的 `docker load -i mkdocsweb-image.tar`，同时准备目标架构的 `postgres:17-alpine` 镜像。Kubernetes 节点应能从仓库拉取镜像，或已按集群运行时要求导入镜像；仅在宿主机 `docker load` 不保证 Kubernetes 能看到镜像。

`.env`、`.secrets/`、`.deploy/`、备份文件不进入镜像构建上下文或 Git。

## 3. Docker Compose 全新部署

### 3.1 准备配置与密钥

将项目放到目标服务器的固定目录，运行：

```sh
./scripts/setup-compose.sh
```

脚本只生成缺少的文件，保留已有配置和密码。包含四个独立随机值：

| 文件                               | 用途                                                          |
| ---------------------------------- | ------------------------------------------------------------- |
| `.secrets/master_key`              | AES-256-GCM 主密钥，32 个随机字节的 Base64 表示；必须独立备份 |
| `.secrets/postgres_password`       | `mkdocsweb` 数据库角色密码                                    |
| `.secrets/postgres_admin_password` | PostgreSQL `postgres` 超级用户密码                            |
| `.secrets/admin_password`          | 首个网页管理员的初始化密码                                    |

`.secrets` 目录权限为 0700。Compose 直接挂载文件，文件可读使 UID 10001 应用进程能够读取其专用挂载；宿主机其他普通用户不能遍历目录。脚本拒绝覆盖空密钥。

编辑生成的 `.env`，例如先用服务器本机访问：

```dotenv
APP_ORIGIN=http://localhost:8080
APP_PORT=8080
BIND_ADDR=127.0.0.1
ALLOW_HTTP=true
ADMIN_USERNAME=admin
TRUSTED_PROXY_CIDR=
# 使用预构建镜像时设置：
# APP_IMAGE=registry.example.com/team/mkdocsweb:2026-11-28-1
```

`APP_ORIGIN` 必须等于浏览器地址的协议、主机名和端口，无路径、无末尾 `/`。`localhost` 与 `127.0.0.1` 不等价。管理员用户名限制为 3–40 个小写字母、数字、下划线或连字符。

远端服务器保持回环绑定时，可先通过 SSH 隧道访问：

```sh
ssh -L 8080:127.0.0.1:8080 your-user@your-server
```

然后浏览器访问 `http://localhost:8080`。若明确要在内网用服务器 IP 直接访问，需要自行把 `BIND_ADDR` 改为服务器内网 IP、`APP_ORIGIN` 改为对应 HTTP 地址，并配置访问范围。HTTP 不提供传输加密；正式域名部署建议使用下面的 HTTPS 入口。

### 3.2 启动

从源码构建：

```sh
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps -a
```

使用预构建镜像：在 `.env` 设置 `APP_IMAGE` 后执行：

```sh
docker compose pull app init db
docker compose up -d --no-build --wait
```

启动顺序是 `db` 健康 → `init` 成功退出 → `app` 就绪。`init` 状态为 `Exited (0)` 是正常结果，不是故障。数据库使用项目的 `postgres_data` 命名卷，不向宿主机映射 5432。

```sh
docker compose logs --tail=100 db init app
curl --fail http://localhost:8080/healthz
curl --fail http://localhost:8080/readyz
```

`/healthz` 只判断应用 HTTP 进程是否存活；`/readyz` 还检查数据库连接。两者无需登录，只返回简单状态，不返回配置或账号数据。业务请求仍按原规则鉴权。

### 3.3 管理员登录与用户初始化

在服务器本机读取初始化密码，不要提交进 Git 或发到聊天：

```sh
cat .secrets/admin_password
```

浏览器登录后进入管理中心，在“用户管理”中创建普通账号或其他管理员；不开放注册。使用“账号设置”修改自己的密码。修改密码、角色或停用账号会撤销对应已有会话。

首次成功登录后，按需在“应用 AI 助手 → DeepSeek 连接设置”填写每个账号自己的 Key，在 GitHub 面板配置仓库令牌。这些连接会加密存入数据库，后续数据库迁移时随数据迁移，无须放入 Compose 环境变量。

### 3.4 HTTPS 与反向代理

参考 `deploy/nginx.conf.example` 或 `deploy/Caddyfile`，先配置自己的域名、证书和代理，然后设置：

```dotenv
APP_ORIGIN=https://notes.example.com
ALLOW_HTTP=false
BIND_ADDR=127.0.0.1
TRUSTED_PROXY_CIDR=实际代理到达应用时的来源地址/32
```

`TRUSTED_PROXY_CIDR` 只支持一个真实来源 CIDR，不能填 `0.0.0.0/0`。Docker 中，应用看到的来源可能是容器网络网关而非宿主机 loopback；可以先查看网关，并结合实际网络路径核实：

```sh
docker inspect "$(docker compose ps -q app)" \
  --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}'
docker compose up -d --no-build --wait
```

代理须保留原始 `Host`（含实际端口），覆盖设置 `X-Forwarded-Proto: https`，允许 64 MiB 请求体及至少 120 秒读取超时。不能让客户端直连后端并伪造代理头。TLS 验证应在正式域名上进行，不能用 `curl -k` 当作成功验收。

## 4. Kubernetes 全新部署

### 4.1 准备本地部署目录

先确认当前上下文是目标集群：

```sh
kubectl config current-context
kubectl get nodes
kubectl get storageclass
./scripts/setup-k8s.sh
```

如需其他命名空间，在**首次生成**时使用：

```sh
K8S_NAMESPACE=your-namespace ./scripts/setup-k8s.sh
```

脚本不连接集群，生成被 Git 忽略的 `.deploy/k8s/`，复用或生成 `.secrets/` 中的随机值，复制一份到 overlay 下，供 Kustomize 使用。重复运行保留已编辑的配置和密钥；如果两处密钥不一致会报错，不会擅自覆盖。更改已有部署的命名空间会创建另一套资源和 PVC，不能用它搬迁数据。

编辑 `.deploy/k8s/kustomization.yaml`：

1. 把 `images.newName/newTag` 替换为已推送且节点能拉取的实际应用镜像。镜像替换会同时作用于主容器和账号初始化容器。
2. 默认 `APP_ORIGIN=http://localhost:8080`、`ALLOW_HTTP=true`，供 `kubectl port-forward` 验证；接入正式域名前按 4.4 修改。
3. 根据实际需要调整 `ADMIN_USERNAME`。
4. 默认数据库 PVC 是 10Gi、ReadWriteOnce，使用集群默认 StorageClass。无默认 StorageClass 时，取消模板中的存储 patch 注释并填入实际值，或预先准备匹配 PV。

不要公开输出渲染结果；Kubernetes Secret 的 Base64 不是加密。渲染结果包含实际密钥，可写入受限临时文件做检查后删除：

```sh
umask 077
kubectl kustomize .deploy/k8s > .deploy/k8s/rendered.yaml
```

私有镜像仓库：先创建命名空间及镜像拉取 Secret，然后在 overlay 为 Deployment 的 Pod 加入 `imagePullSecrets`。例如：

```sh
kubectl apply -f .deploy/k8s/namespace.yaml
# 使用本机已有、权限受控的 Docker 凭据文件；不要把密码直接写入命令历史。
kubectl -n mkdocsweb create secret generic registry-pull \
  --from-file=.dockerconfigjson=/secure/path/docker-config.json \
  --type=kubernetes.io/dockerconfigjson
```

把下面 patch 加到 `.deploy/k8s/kustomization.yaml` 的 `patches` 列表（如已有列表，追加条目）：

```yaml
patches:
  - target:
      kind: Deployment
      name: app
    patch: |-
      - op: add
        path: /spec/template/spec/imagePullSecrets
        value:
          - name: registry-pull
```

### 4.2 应用资源与自动初始化

```sh
kubectl apply -k .deploy/k8s
kubectl -n mkdocsweb rollout status statefulset/db --timeout=600s
kubectl -n mkdocsweb rollout status deployment/app --timeout=600s
kubectl -n mkdocsweb get pods,svc,pvc
```

非默认命名空间请替换命令中的 `mkdocsweb`。

资源包括：

| 资源                                   | 职责                                                 |
| -------------------------------------- | ---------------------------------------------------- |
| `StatefulSet/db`、`Service/db`         | 单实例 PostgreSQL 17，使用 UID/GID 70（Alpine 镜像） |
| PVC `data-db-0`                        | PostgreSQL 持久数据，默认 10Gi                       |
| ConfigMap `postgres-init-*`            | 与 Compose 同源的数据库角色/库初始化脚本             |
| Secret `mkdocsweb-secrets-*`           | 主密钥、数据库密码和初始管理员密码                   |
| ConfigMap `app-config-*`               | 非敏感应用配置                                       |
| Deployment `app` 的 initContainer      | 使用应用镜像执行 `bootstrap-admin`                   |
| Deployment `app` 主容器、Service `app` | UID/GID 10001，8080 端口，ClusterIP 内部服务         |

数据库慢于应用创建时，initContainer 可能暂时重试，数据库可用后会继续执行。初始化失败不会跳过并进入网页服务。已有用户时，每次 rollout 的初始化容器都会成功退出，不重置密码。主容器不挂载 PostgreSQL 超级用户密码或初始管理员密码；应用和初始化容器均使用只读根文件系统。

Secret/ConfigMap 名称由 Kustomize 带哈希生成，并自动更新引用。保留生成结果对应的 Secret；不要清理仍被 Pod 引用的旧 Secret。

### 4.3 首次访问与管理员登录

```sh
kubectl -n mkdocsweb port-forward service/app 8080:8080 --address 127.0.0.1
```

保持此命令运行，访问 `http://localhost:8080`。用户名为 overlay 中的 `ADMIN_USERNAME`，初始化密码在部署工作机 `.secrets/admin_password`。用户创建和 DeepSeek/Git 连接配置与 Compose 相同。

```sh
curl --fail http://localhost:8080/readyz
kubectl -n mkdocsweb logs deployment/app -c bootstrap-admin
kubectl -n mkdocsweb logs deployment/app -c app --tail=100
```

若已有其他本机程序占用 8080，换端口前也要把 `APP_ORIGIN` 改为浏览器实际地址并重新 apply。

### 4.4 正式域名入口

模板不会自动安装 Ingress Controller、签发证书或创建公共 DNS。

1. 将 `deploy/k8s/ingress.yaml.example` 复制为 `.deploy/k8s/ingress.yaml`，加入 overlay 的 `resources`。
2. 配置实际 `ingressClassName`、域名及已有 TLS Secret `mkdocsweb-tls`。示例中的 NGINX 注解仅适用于兼容的控制器；其他控制器按其文档设置 64 MiB 请求体和 120 秒读取超时。
3. 将 overlay 的 `APP_ORIGIN` 改为 `https://实际域名`，`ALLOW_HTTP=false`，`TRUSTED_PROXY_CIDR` 改为入口代理到应用时的真实来源 CIDR。
4. 仅允许入口代理到达应用的业务端口。根据 CNI 和入口部署方式设置 NetworkPolicy/防火墙，避免其他工作负载利用可信代理网段伪造 `X-Forwarded-Proto`。不要猜测代理网段或信任整个集群来省略网络约束。
5. `kubectl apply -k .deploy/k8s` 并等待应用 rollout 完成，再从实际域名验证登录与保存。

存活/就绪探针通过 Pod 内部 HTTP 检查，不受外部域名、TLS 和登录限制，不需要给探针设置伪造的 Host 或代理头。

### 4.5 可选 Jenkins MCP 服务

平台 Jenkins 控制台接入独立的只读 MCP 服务，使用单独的 Jenkins 账号与 Token，并提供内部网络隔离。准备脚本为 `scripts/setup-jenkins-mcp.sh`，Compose 附加配置为 `compose.jenkins.yaml`，Kubernetes 可选资源为 `deploy/k8s/jenkins-mcp.yaml.example`。完整配置见 [Jenkins 接入手册](JENKINS.md)。基础服务不要求 MCP 可用，Jenkins 凭据不纳入原四项初始化密钥。

## 5. 使用已有或托管 PostgreSQL

已有业务库必须能被指定主密钥解密；新业务库需要由 DBA 预先创建普通登录角色及它拥有的空数据库，用户名/库名可自定。应用角色需要连接、查询、写入以及在自己的数据库中创建业务表的权限，不需要 SUPERUSER。可将 `deploy/postgres/01-app-user.sh` 作为 DBA 初始化逻辑的参考，不要在托管数据库上直接执行容器内路径。

应用支持 `PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD_FILE/PGSSLMODE`，也支持 `DATABASE_URL_FILE`。外部数据库使用数据库服务要求的 TLS 模式与证书路径；使用完整连接串可配置 `sslmode=verify-full` 和 `sslrootcert`，将 CA 以只读卷挂载到对应路径。连接串属于敏感信息，不能放进公开的 ConfigMap。

Kubernetes 使用外部数据库时，在自己的 overlay 排除内置 StatefulSet/Service `db`，保留应用资源并设置实际连接配置、密码 Secret/CA 卷；删除不需要的 PostgreSQL 初始化 ConfigMap 与超级用户 Secret 项。Compose 可建立单独的外部数据库部署文件，只包含 `init` 和 `app`，移除对本地 `db` 的依赖并使用相同连接配置。不要只修改 PGHOST 却误以为模板已经停止运行本地数据库。

## 6. 升级、回滚与扩容

升级前完成第 7 节备份。应用镜像和 PostgreSQL 大版本升级是两件事；不要把 PostgreSQL 17 数据目录直接挂到 PostgreSQL 18 等其他大版本。

Compose 源码部署：

```sh
# 更新到经过验证的目标源码版本后
docker compose up -d --build --wait
docker compose ps -a
```

镜像部署：修改 `.env` 的 `APP_IMAGE` 为新版本，`docker compose pull app init`，再 `docker compose up -d --no-build --wait`。回滚时将 `APP_IMAGE` 改回之前已验证的版本并重复启动，不删除数据库卷。

Kubernetes：修改 overlay 中的应用镜像版本，执行 `kubectl apply -k .deploy/k8s`，等待 `kubectl -n mkdocsweb rollout status deployment/app --timeout=600s`。需要临时回滚时可以使用 `kubectl -n mkdocsweb rollout undo deployment/app`，然后同步修改 overlay 的版本，避免下次 apply 又恢复到失败版本。

当前版本自动建表，不提供通用的数据库降级迁移。未来版本若改变数据格式或 schema，应按对应发行说明恢复备份或执行兼容迁移，不能假设旧镜像总能读取新数据。

应用使用共享 PostgreSQL，可按实际负载评估多副本，但当前 AI 并发和登录限流是**每进程**的；默认配置保持一个应用副本，多副本需要部署级限流方案。内置数据库始终保持一个副本，不能靠增加 StatefulSet replicas 获得 PostgreSQL HA。生产数据库高可用应单独规划或使用托管服务。

PVC 的 StorageClass 等字段不能在创建后直接修改；容量扩展取决于 StorageClass 是否支持，并需扩容已存在的 PVC。更换 StorageClass 或集群通过备份恢复迁移，不能删卷重建当作更新。

## 7. 备份与账号恢复

### Compose 备份

```sh
umask 077
mkdir -p backups
backup_file="backups/mkdocsweb-$(date -u +%Y%m%dT%H%M%SZ).dump"
# 备份包含全部账号、文档、图片、会话和加密连接凭据。
docker compose exec -T db pg_dump -U postgres -d mkdocsweb -Fc \
  > "$backup_file"
# pg_dump 成功退出后检查归档目录可读取。
docker compose exec -T db pg_restore --list < "$backup_file" > /dev/null
```

备份主密钥到与数据库归档不同、权限受控的位置；同时保管部署配置、必要数据库凭据、镜像版本。不要仅备份 `.env`，也不要只保存数据库备份却丢失 `.secrets/master_key`。

### Kubernetes 备份

```sh
umask 077
mkdir -p backups
backup_file="backups/mkdocsweb-$(date -u +%Y%m%dT%H%M%SZ).dump"
kubectl -n mkdocsweb exec db-0 -- pg_dump -U postgres -d mkdocsweb -Fc \
  > "$backup_file"
kubectl -n mkdocsweb exec -i db-0 -- pg_restore --list \
  < "$backup_file" > /dev/null
```

保存部署工作机上的 `.secrets/master_key` 和 overlay 配置。若工作机密钥丢失但集群 Secret 尚在，应由具备授权的运维人员从当前 Pod 实际引用的 Secret 恢复，避免误取旧的带哈希 Secret。Secret 需要集群侧 RBAC 和静态加密保护；Base64 本身不是加密。

`pg_dump` 是数据库一致性逻辑备份，不需要停服。切换环境迁移时仍应停止旧应用写入后再生成最终归档，避免切换期间新增数据留在旧环境。定期在隔离目标库恢复验证，文件存在不代表能够解密和登录。

### 管理员密码遗失

优先由另一管理员通过“用户管理”重置密码。无法登录任何管理员时，可在服务器/集群终端创建一个**新的**恢复管理员，密码通过终端隐藏输入：

```sh
# Compose
docker compose exec app /app/mkdocsweb create-admin recovery_admin
# Kubernetes，指定主容器
kubectl -n mkdocsweb exec -it deployment/app -c app -- \
  /app/mkdocsweb create-admin recovery_admin
```

此操作增加管理员权限，应仅由部署运维人员执行。`bootstrap-admin` 和修改初始化密码文件不会重置已有用户；主密钥不匹配也不能靠创建管理员绕过。

## 8. 迁移到新机器 / Compose 与 Kubernetes 互迁

迁移使用 PostgreSQL 逻辑备份，**不直接复制运行中的 PostgreSQL 数据目录**。源与目标都使用本文 PostgreSQL 17 模板时，可跨 Compose/Kubernetes 恢复。下面仅适用于新的空目标，不能执行在当前生产库上。

### 8.1 准备与冻结写入

1. 在旧环境确认可登录，并记录镜像版本和实际管理员用户名。
2. 停止旧应用写入，保留旧数据库运行：Compose 执行 `docker compose stop app`；Kubernetes 执行 `kubectl -n mkdocsweb scale deployment/app --replicas=0`。
3. 生成最终 `pg_dump -Fc` 归档，并备份原主密钥。把归档和主密钥通过受控方式传到目标环境，主密钥与归档分开保管。
4. 在目标项目目录中**先**把原主密钥保存为 `.secrets/master_key`，目录权限 0700，再运行对应 setup 脚本生成其余缺少的密码。目标数据库角色密码可以重新生成，主密钥必须与旧数据一致。

### 8.2 新 Compose 目标恢复

```sh
./scripts/setup-compose.sh
# 先配置目标 .env，只启动数据库；此时不要启动 init/app。
docker compose up -d --wait db
# 检查目标库为空，预期为 0。
docker compose exec -T db psql -U postgres -d mkdocsweb -Atc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"
# 确认是全新空目标后恢复。--role 保证新表由业务角色拥有。
docker compose exec -T db pg_restore -U postgres -d mkdocsweb \
  --role=mkdocsweb --no-owner --no-privileges --exit-on-error \
  < /secure/path/mkdocsweb.dump
# 使用匹配镜像启动；源码部署改用 --build。
docker compose up -d --no-build --wait
```

不要添加 `--clean`、DROP 或 `down -v` 试图覆盖已有库。若表数非零，先排查是否启动过初始化或是否指向错误数据库。

### 8.3 新 Kubernetes 目标恢复

在首次 apply 前，在目标 `.deploy/k8s/kustomization.yaml` 增加：

```yaml
replicas:
  - name: app
    count: 0
```

这样数据库和 PVC 会创建，但应用初始化容器不会运行：

```sh
kubectl apply -k .deploy/k8s
kubectl -n mkdocsweb rollout status statefulset/db --timeout=600s
kubectl -n mkdocsweb exec db-0 -- psql -U postgres -d mkdocsweb -Atc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"
# 预期为 0，确认新目标为空后恢复。
kubectl -n mkdocsweb exec -i db-0 -- pg_restore -U postgres -d mkdocsweb \
  --role=mkdocsweb --no-owner --no-privileges --exit-on-error \
  < /secure/path/mkdocsweb.dump
```

恢复成功后，将 overlay 的 `app` count 改为 1，再 `kubectl apply -k .deploy/k8s` 并等待应用就绪。恢复的数据已有账号，初始化容器不会新建或重置管理员，应使用旧账号当前密码登录。

### 8.4 切换与验收

在目标验证登录、文档标题和正文、图片、保存后刷新、Git 仓库连接与 AI Key 状态。DeepSeek/Git 实际调用取决于目标网络和相应账户权限。再切换 DNS/入口，让用户重新登录；不建议在两个独立数据库环境同时写入。

原环境保留至验收和保留期结束。如果切回旧库，新环境切换后产生的写入不会自动回到旧库，需要单独处理，不能假设只回滚 DNS 就没有数据损失。

旧版 bbolt 的迁移是单独流程：使用原主密钥，将旧库只读挂载，设置 `LEGACY_DATA_FILE`，在任何用户/文档初始化前运行 `migrate-bbolt`，目标 PostgreSQL 必须为空。不要把 bbolt 文件当作 PostgreSQL dump 使用；完整示例见项目 README 的旧存储迁移说明。

## 9. 排障

| 现象                                 | 核对内容                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `APP_ORIGIN` 不匹配 / 403            | 浏览器协议、域名、端口是否一致，代理是否保留 Host                                            |
| HTTPS 入口返回 426                   | `ALLOW_HTTP=false` 时，真实代理来源是否匹配 `TRUSTED_PROXY_CIDR`，是否覆盖 X-Forwarded-Proto |
| `MASTER_KEY does not match database` | 恢复原主密钥；不要生成新密钥或删除数据库绕过                                                 |
| `init` 或 initContainer 失败         | `db` 是否健康、应用数据库和角色是否创建、Secret 文件权限、镜像与初始化密码格式               |
| Kubernetes Pod `Pending`             | PVC 是否 Bound、StorageClass/PV、容量、节点资源和调度事件                                    |
| `ImagePullBackOff`                   | 镜像标签、CPU 架构、仓库网络和 imagePullSecrets；初始化容器也需要拉取镜像                    |
| 已有数据库密码认证失败               | Secret 是否对应数据库实际密码；改文件不会自动 ALTER ROLE                                     |
| 初始化完成却不能用文件密码登录       | 是否已有账号或管理员已经改密；bootstrap 不覆盖旧账号                                         |
| `/healthz` 200、`/readyz` 503        | 应用存活但数据库不可用，检查 DB、网络和连接配置；就绪失败不等于要重建数据库                  |
| 上传 / 保存大工作区失败              | 代理请求体限制、超时、应用 64 MiB 保存上限与内存                                             |
| AI 不可用                            | 当前用户是否配置 Key、余额/权限、出站 DeepSeek 网络；Jenkins MCP 尚未随部署模板实现          |

```sh
# Compose
docker compose ps -a
docker compose logs --tail=100 db init app
# Kubernetes
kubectl -n mkdocsweb get pods,pvc,events
kubectl -n mkdocsweb describe pod db-0
kubectl -n mkdocsweb logs deployment/app -c bootstrap-admin --previous
kubectl -n mkdocsweb logs deployment/app -c app --tail=100
```

## 10. 停止与验证

Compose 用 `docker compose down` 停止并保留命名卷；不要使用 `down -v` 更新现有部署。Kubernetes 临时停服可将应用缩到 0；删除 StatefulSet 通常不自动删除 PVC，但删除命名空间会删除其中的 PVC，底层卷是否保留又取决于 PV reclaim policy。任何删除数据卷前都要完成可恢复备份。

仓库提供只在临时目录操作的配置与幂等检查，不连接 Kubernetes 集群：

```sh
./scripts/check-deploy.sh
```

它验证 Compose 配置、Kustomize 渲染、重复初始化保留密钥与配置、空密钥和不一致密钥的拒绝行为。它不替代目标集群的镜像、存储、入口和权限验收。

相关官方资料：[Compose 启动依赖](https://docs.docker.com/compose/how-tos/startup-order/)、[PostgreSQL 镜像](https://hub.docker.com/_/postgres)、[Kubernetes initContainer](https://kubernetes.io/docs/concepts/workloads/pods/init-containers/)、[Kustomize](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/)、[StatefulSet](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/)。

### 本次验证记录

已在 Docker Compose v2.30.3 与独立 kind v0.27.0 / Kubernetes v1.32.2 测试环境验证：全新数据库和普通角色初始化、首个管理员登录、文档保存读取、应用镜像升级后数据保留，以及 Compose 的 `pg_dump` 恢复到 Kubernetes 新库后，使用原账号和主密钥登录读取文档。Kustomize 使用 kubectl v1.32.3 渲染验证。另有 67 项前端测试、带 race 的后端隔离测试和配置幂等检查通过。未连接用户的远端生产集群；实际镜像仓库、Ingress/TLS、StorageClass 与高可用方案需要在目标环境验收。

Kubernetes 故障查询是可选 MCP 模块，不是本平台部署所必需的 Kubernetes 权限。只读集群身份、Compose 服务及平台接入见 [KUBERNETES.md](KUBERNETES.md)。
