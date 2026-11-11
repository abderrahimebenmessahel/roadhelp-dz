# RoadHelp DZ — same commands as the Makefile, for `just` users.
# `just` is a simpler command runner (https://github.com/casey/just). Optional.

compose := "bash scripts/verify/compose-command.sh"

setup: install infra-up db-migrate db-seed
    echo "Ready. Run 'just verify' to check everything."

install:
    pnpm install
    pnpm --filter @roadhelp/mobile-provider install || echo "mobile-provider deferred (Phase 4)"

verify: verify-full

verify-quick:
    pnpm run verify:quick

verify-full:
    pnpm run verify:full

infra-up:
    test -f .env || cp .env.example .env
    {{compose}} up -d
    {{compose}} ps

infra-down:
    {{compose}} down

infra-reset:
    {{compose}} down -v
    {{compose}} up -d

infra-logs:
    {{compose}} logs -f

db-migrate:
    pnpm db:migrate

db-migrate-down:
    pnpm db:migrate:down

db-seed:
    pnpm db:seed

db-reset:
    pnpm db:reset

simulate:
    pnpm simulate

maps:
    pnpm maps:download
    pnpm maps:osrm
    pnpm maps:tiles

openapi:
    pnpm run openapi:check

lint:
    pnpm lint

format:
    pnpm format

clean:
    pnpm run clean
