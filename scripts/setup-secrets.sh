#!/bin/sh
# Shared first-install secret preparation. Never rotates an existing secret.
set -eu
cd "$(dirname "$0")/.."
command -v openssl >/dev/null || { echo 'openssl is required' >&2; exit 1; }
umask 077
mkdir -p .secrets
chmod 700 .secrets
for name in master_key postgres_password postgres_admin_password admin_password; do
  file=".secrets/$name"
  if [ -e "$file" ]; then
    [ -f "$file" ] && [ -s "$file" ] || { echo "Refusing to overwrite invalid $file" >&2; exit 1; }
  else
    temporary=$(mktemp .secrets/.new.XXXXXX)
    openssl rand -base64 32 > "$temporary"
    # Link creation is atomic and refuses to replace a concurrently created key.
    if ! ln "$temporary" "$file" 2>/dev/null; then
      rm -f "$temporary"
      echo "Secret $file appeared during initialization; rerun setup." >&2
      exit 1
    fi
    rm -f "$temporary"
  fi
  # Compose file secrets use source permissions; the containing directory is 0700.
  chmod 644 "$file"
done
