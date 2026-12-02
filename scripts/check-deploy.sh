#!/bin/sh
# Local rendering and idempotency checks; never contacts a Kubernetes cluster.
set -eu
repo_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
command -v kubectl >/dev/null || { echo 'kubectl is required' >&2; exit 1; }
command -v docker >/dev/null || { echo 'Docker Compose v2 is required' >&2; exit 1; }
fixture=$(mktemp -d "${TMPDIR:-/tmp}/mkdocsweb-deploy.XXXXXX")
trap 'rm -rf "$fixture"' EXIT HUP INT TERM
umask 077
mkdir "$fixture/scripts"
cp "$repo_dir/scripts/setup-secrets.sh" "$repo_dir/scripts/setup-compose.sh" "$repo_dir/scripts/setup-k8s.sh" "$fixture/scripts/"
cp -R "$repo_dir/deploy" "$fixture/deploy"
cp "$repo_dir/.env.example" "$fixture/.env.example"
cp "$repo_dir/compose.yaml" "$fixture/compose.yaml"
cd "$fixture"
./scripts/setup-compose.sh >/dev/null
mkdir snapshot
cp .secrets/* snapshot/
K8S_NAMESPACE=deployment-check ./scripts/setup-k8s.sh >/dev/null
printf '\n# preserve user configuration\n' >> .deploy/k8s/kustomization.yaml
cp .deploy/k8s/kustomization.yaml snapshot/kustomization.yaml
./scripts/setup-compose.sh >/dev/null
K8S_NAMESPACE=deployment-check ./scripts/setup-k8s.sh >/dev/null
for name in master_key postgres_password postgres_admin_password admin_password; do
  cmp ".secrets/$name" "snapshot/$name"
  cmp ".deploy/k8s/secrets/$name" "snapshot/$name"
done
cmp .deploy/k8s/kustomization.yaml snapshot/kustomization.yaml
kubectl kustomize .deploy/k8s > rendered.yaml
docker compose config --quiet
if [ -f "$repo_dir/compose.jenkins.yaml" ]; then
  cp "$repo_dir/compose.jenkins.yaml" compose.jenkins.yaml
  mkdir -p .deploy/jenkins-mcp .deploy/jenkins-k8s-check
  cp deploy/jenkins-mcp/jenkins.env.example .deploy/jenkins-mcp/jenkins.env
  printf 'deployment-check-token\n' > .secrets/jenkins_token
  docker compose -f compose.yaml -f compose.jenkins.yaml --profile jenkins config --quiet
  if [ -f "$repo_dir/compose.jenkins.local.yaml" ]; then
    cp "$repo_dir/compose.jenkins.local.yaml" compose.jenkins.local.yaml
    docker compose -f compose.yaml -f compose.jenkins.yaml -f compose.jenkins.local.yaml --profile jenkins config --quiet
  fi
  cp deploy/k8s/jenkins-mcp.yaml.example .deploy/jenkins-k8s-check/jenkins.yaml
  cp .secrets/jenkins_token .deploy/jenkins-k8s-check/jenkins_token
  cat > .deploy/jenkins-k8s-check/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: deployment-check
resources:
  - ../k8s
  - jenkins.yaml
configMapGenerator:
  - name: jenkins-config
    literals:
      - JENKINS_URL=https://jenkins.example.com
      - JENKINS_USER=platform-readonly
secretGenerator:
  - name: jenkins-secrets
    files:
      - jenkins_token
YAML
  kubectl kustomize .deploy/jenkins-k8s-check > rendered-jenkins.yaml
fi
if [ -f "$repo_dir/compose.huaweicloud.yaml" ]; then
  cp "$repo_dir/compose.huaweicloud.yaml" compose.huaweicloud.yaml
  cp "$repo_dir/scripts/setup-huaweicloud-mcp.sh" scripts/
  ./scripts/setup-huaweicloud-mcp.sh >/dev/null
  cp .secrets/huaweicloud_mcp_token snapshot/huaweicloud_mcp_token
  cp .secrets/huaweicloud_accounts.json snapshot/huaweicloud_accounts.json
  ./scripts/setup-huaweicloud-mcp.sh >/dev/null
  cmp .secrets/huaweicloud_mcp_token snapshot/huaweicloud_mcp_token
  cmp .secrets/huaweicloud_accounts.json snapshot/huaweicloud_accounts.json
  docker compose -f compose.yaml -f compose.huaweicloud.yaml --profile huaweicloud config --quiet
  mkdir -p .deploy/huaweicloud-k8s-check
  cp deploy/k8s/huaweicloud-mcp.yaml.example .deploy/huaweicloud-k8s-check/mcp.yaml
  cp .secrets/huaweicloud_mcp_token .deploy/huaweicloud-k8s-check/huaweicloud_mcp_token
  cp .secrets/huaweicloud_accounts.json .deploy/huaweicloud-k8s-check/huaweicloud_accounts
  cat > .deploy/huaweicloud-k8s-check/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../k8s
  - mcp.yaml
secretGenerator:
  - name: huaweicloud-secrets
    files:
      - huaweicloud_accounts
      - huaweicloud_mcp_token
YAML
  kubectl kustomize .deploy/huaweicloud-k8s-check > rendered-huaweicloud.yaml
fi
# Invalid state must fail rather than silently rotating a key.
: > .secrets/master_key
if ./scripts/setup-secrets.sh >/dev/null 2>&1; then echo 'Empty key was accepted' >&2; exit 1; fi
cp snapshot/master_key .secrets/master_key
printf 'different\n' > .deploy/k8s/secrets/master_key
if ./scripts/setup-k8s.sh >/dev/null 2>&1; then echo 'Conflicting keys were accepted' >&2; exit 1; fi
if K8S_NAMESPACE=INVALID ./scripts/setup-k8s.sh >/dev/null 2>&1; then echo 'Invalid namespace was accepted' >&2; exit 1; fi
printf '%s\n' 'Deployment checks passed: Compose config, Kustomize render, repeat setup, preserved secrets/config, invalid-state rejection.'

# Kubernetes companion rendering uses a disposable placeholder, never a real cluster.
if [ -f "$repo_dir/compose.k8s.yaml" ]; then
  cp "$repo_dir/compose.k8s.yaml" compose.k8s.yaml
  printf 'apiVersion: v1\nkind: Config\nclusters: []\ncontexts: []\nusers: []\n' > .secrets/k8s_kubeconfig
  docker compose -f compose.yaml -f compose.k8s.yaml --profile k8s config --quiet
  mkdir -p .deploy/k8s-rbac-check
  cp deploy/kubernetes-mcp/rbac.yaml .deploy/k8s-rbac-check/rbac.yaml
  printf 'resources: [rbac.yaml]\n' > .deploy/k8s-rbac-check/kustomization.yaml
  kubectl kustomize .deploy/k8s-rbac-check > /dev/null
fi
