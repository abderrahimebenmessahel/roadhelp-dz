#!/usr/bin/env bash
# The one place the compose command is assembled, so every caller gets it right.
#
# Two things this solves:
#
#  1. `--env-file` is resolved relative to the *project directory* (the directory holding the compose
#     file), not the working directory. Running `pnpm infra:up` from the repo root therefore looked
#     for `compose/.env` and failed with "env file ... not found". `--project-directory` pins it.
#  2. The repository path contains a space (`Documents/Ana Hna`). Any caller that builds this command
#     as a string and word-splits it breaks the path in half, so the argv is assembled here as a
#     bash array and executed without ever becoming a string.
#
# Usage:
#   scripts/verify/compose-command.sh up -d
#   $(scripts/verify/compose-command.sh --print-args)   # for callers that must compose their own
#
# Prefer `pnpm infra:up` / `make infra-up`, which call this.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [ ! -f "$ROOT/.env" ]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  {
    echo "created $ROOT/.env from .env.example" >&2
    echo "ACTION REQUIRED: JWT_ACCESS_SECRET is a template value the API REFUSES to start with" >&2
    echo "  (a signing key shipped in a repository is a key an attacker has, AGENTS.md §2.2)." >&2
    echo "  Generate one and put it in .env:  openssl rand -hex 32" >&2
  }
fi

compose_argv() {
  COMPOSE_ARGS=(
    docker compose
    --project-directory "$ROOT"
    -f "$ROOT/compose/docker-compose.yml"
    --env-file "$ROOT/.env"
  )
}

if [ "${1:-}" = "--print-names" ]; then
  # The keys of the variables a script needs, for generating a wrapper.
  echo "COMPOSE_ROOT=$ROOT"
  exit 0
fi

compose_argv
exec "${COMPOSE_ARGS[@]}" "$@"
