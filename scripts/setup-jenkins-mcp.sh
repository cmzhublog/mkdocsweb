#!/bin/sh
# Fetch a pinned upstream revision; preserve local configuration and credentials.
set -eu
cd "$(dirname "$0")/.."
command -v git >/dev/null || { echo 'git is required' >&2; exit 1; }
revision=6229a9f021ca2f2589b9dddc98a3a105728721ea
umask 077
mkdir -p .deploy/jenkins-mcp .secrets
chmod 700 .deploy .deploy/jenkins-mcp .secrets
if [ ! -d .deploy/jenkins-mcp/source ]; then
  git clone --no-checkout https://github.com/vesislavdimitrov/jenkins-read-only-mcp.git .deploy/jenkins-mcp/source
fi
if ! git -C .deploy/jenkins-mcp/source cat-file -e "$revision^{commit}" 2>/dev/null; then
  git -C .deploy/jenkins-mcp/source fetch origin "$revision"
fi
git -C .deploy/jenkins-mcp/source checkout --detach "$revision"
if ! git -C .deploy/jenkins-mcp/source diff --quiet || ! git -C .deploy/jenkins-mcp/source diff --cached --quiet; then
  echo 'Upstream source has local changes; resolve them before building.' >&2
  exit 1
fi
cp deploy/jenkins-mcp/Dockerfile deploy/jenkins-mcp/requirements.txt deploy/jenkins-mcp/requirements.lock deploy/jenkins-mcp/entrypoint.py .deploy/jenkins-mcp/
printf 'source/.git\njenkins.env\n' > .deploy/jenkins-mcp/.dockerignore
if [ ! -f .deploy/jenkins-mcp/jenkins.env ]; then
  cp deploy/jenkins-mcp/jenkins.env.example .deploy/jenkins-mcp/jenkins.env
fi
if [ ! -e .secrets/jenkins_token ]; then
  (set -C; : > .secrets/jenkins_token)
fi
[ -f .secrets/jenkins_token ] || { echo "jenkins_token must be a regular file" >&2; exit 1; }
chmod 600 .secrets/jenkins_token
printf '%s\n' 'Pinned Jenkins MCP source prepared. Existing configuration and token preserved.' 'Edit .deploy/jenkins-mcp/jenkins.env and .secrets/jenkins_token.' 'Start: docker compose -f compose.yaml -f compose.jenkins.yaml --profile jenkins up -d --build --wait'
