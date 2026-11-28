#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
./scripts/setup-secrets.sh
umask 077
if [ ! -f .env ]; then cp .env.example .env; chmod 600 .env; fi
printf '%s\n' 'Compose secrets prepared. Existing keys and passwords were preserved.' 'Start: docker compose up -d --build' 'Admin password: cat .secrets/admin_password'
