# Kubernetes 部署模板

从仓库根目录运行 `./scripts/setup-k8s.sh`，编辑生成的 `.deploy/k8s/kustomization.yaml`，再对目标集群执行 `kubectl apply -k .deploy/k8s`。这里是基础资源，不能单独作为完整部署使用；生成的 overlay 会补齐命名空间、配置、数据库初始化脚本和 Secret。

首次安装、初始化账号、镜像仓库、持久存储、Ingress、迁移和备份操作见 [部署与运维手册](../../docs/DEPLOYMENT.md)。不要把实际 Secret 或渲染后的 YAML 提交到仓库。
