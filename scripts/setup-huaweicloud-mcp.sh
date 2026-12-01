#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .secrets
chmod 700 .secrets
if [ ! -e .secrets/huaweicloud_accounts.json ]; then
  (set -C; printf '[]\n' > .secrets/huaweicloud_accounts.json)
fi
if [ ! -e .secrets/huaweicloud_mcp_token ]; then
  (set -C; openssl rand -hex 32 > .secrets/huaweicloud_mcp_token)
fi
chmod 600 .secrets/huaweicloud_accounts.json .secrets/huaweicloud_mcp_token
mkdir -p .deploy/huaweicloud
chmod 700 .deploy/huaweicloud
# Proxy token only; cloud AK/SK are never passed to the platform.
{ printf 'HUAWEICLOUD_MCP_TOKEN='; cat .secrets/huaweicloud_mcp_token; } > .deploy/huaweicloud/app.env
chmod 600 .deploy/huaweicloud/app.env
printf '%s\n' 'Prepared Huawei Cloud MCP. Existing credentials preserved.' 'Add accounts using deploy/huaweicloud-mcp/accounts.json.example as a guide.' 'Start: docker compose -f compose.yaml -f compose.huaweicloud.yaml --profile huaweicloud up -d --build --wait huaweicloud-mcp'
