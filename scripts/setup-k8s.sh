#!/bin/sh
# Prepare a local, ignored Kustomize overlay. Does not contact any cluster.
set -eu
cd "$(dirname "$0")/.."
namespace=${K8S_NAMESPACE:-mkdocsweb}
case "$namespace" in ''|*[!a-z0-9-]*|-*|*-) echo 'Invalid K8S_NAMESPACE (use lowercase DNS label).' >&2; exit 1;; esac
[ "${#namespace}" -le 63 ] || { echo 'K8S_NAMESPACE is too long.' >&2; exit 1; }
umask 077
./scripts/setup-secrets.sh
mkdir -p .deploy/k8s/secrets .deploy/k8s/db-init
chmod 700 .deploy .deploy/k8s .deploy/k8s/secrets
for name in master_key postgres_password postgres_admin_password admin_password; do
  target=".deploy/k8s/secrets/$name"
  if [ -e "$target" ]; then
    cmp -s ".secrets/$name" "$target" || { echo "Secret mismatch: $target differs from .secrets/$name; resolve manually, no secrets changed." >&2; exit 1; }
  else
    cp ".secrets/$name" "$target"
  fi
  chmod 600 "$target"
done
if [ ! -f .deploy/k8s/kustomization.yaml ]; then
  sed "s/^namespace: mkdocsweb$/namespace: $namespace/" deploy/k8s/overlay.example.yaml > .deploy/k8s/kustomization.yaml
fi
if [ ! -f .deploy/k8s/namespace.yaml ]; then
  printf 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: %s\n' "$namespace" > .deploy/k8s/namespace.yaml
fi
cp deploy/postgres/01-app-user.sh .deploy/k8s/db-init/01-app-user.sh
printf '%s\n' 'Kubernetes overlay prepared; existing configuration and secrets preserved.' 'Edit .deploy/k8s/kustomization.yaml (image, origin, proxy, storage).' 'Render locally: kubectl kustomize .deploy/k8s' 'Deploy to your intended context only: kubectl apply -k .deploy/k8s'
