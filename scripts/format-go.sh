#!/bin/sh
# Use the local Go formatter, or the same pinned Go toolchain as the backend.
set -eu
cd "$(dirname "$0")/.."
mode=${1:---check}
case "$mode" in
  --check|--write) ;;
  *) echo 'Usage: sh scripts/format-go.sh [--check|--write]' >&2; exit 2 ;;
esac
if ! command -v gofmt >/dev/null 2>&1; then
  if ! command -v docker >/dev/null 2>&1; then
    echo 'Install the Go toolchain from backend/go.mod, or Docker, to run gofmt.' >&2
    exit 1
  fi
  version=$(awk '$1 == "go" { print $2; exit }' backend/go.mod)
  readonly=true
  if [ "$mode" = --write ]; then readonly=false; fi
  exec docker run --rm --network none --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$(pwd),dst=/workspace,readonly=$readonly" \
    --workdir /workspace "golang:$version-alpine" sh scripts/format-go.sh "$mode"
fi
if [ "$mode" = --write ]; then
  exec gofmt -w backend
fi
unformatted=$(gofmt -l backend)
if [ -n "$unformatted" ]; then
  printf '%s\n' "$unformatted"
  echo 'Go formatting differs. Run npm run format:go.' >&2
  exit 1
fi
