#!/bin/sh
set -eu
umask 077
# Docker Compose file secrets keep host ownership. Copy before dropping privileges.
cp /run/secrets/k8s_kubeconfig /tmp/k8s_kubeconfig
chmod 600 /tmp/k8s_kubeconfig
chown 65532:65532 /tmp/k8s_kubeconfig
exec su-exec 65532:65532 kubernetes-mcp-server --config /etc/kubernetes-mcp/config.toml
