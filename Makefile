# RoadHelp DZ — one-command entry points.
# Run `make help` for the list. Everything here eventually calls pnpm scripts,
# which are also the source of truth (see package.json).

SHELL := bash
.DEFAULT_GOAL := help
COMPOSE := bash scripts/verify/compose-command.sh

.PHONY: help setup install verify verify-quick verify-full infra infra-up infra-down infra-logs \
        db-migrate db-seed db-reset simulate maps openapi clean lint format test

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2}'

setup: install ## First-time setup: install, write .env from the template, bring the stack up
	@test -f .env || cp .env.example .env
	@$(MAKE) infra-up
	@$(MAKE) db-migrate
	@$(MAKE) db-seed
	@echo "Ready. Run 'make verify' to check everything."

install: ## Install workspace dependencies
	pnpm install
	@echo "Note: apps/mobile-provider is not in pnpm-workspace.yaml yet."
	@echo "      Its React Native/Expo dependencies are a Phase 4 deliverable (docs/KNOWN-LIMITS.md KL-02)."

verify: verify-full ## Full verification (requires Docker)

verify-quick: ## Typecheck + lint + format + fast unit tests (no Docker)
	pnpm run verify:quick

verify-full: ## Everything, including integration and compose smoke tests
	pnpm run verify:full

infra: infra-up ## Bring up the local infrastructure

infra-up: ## Start PostGIS, Redis, MinIO, OSRM, Prometheus, Grafana
	@test -f .env || cp .env.example .env
	$(COMPOSE) up -d
	$(COMPOSE) ps

infra-down: ## Stop the stack (keeps volumes)
	$(COMPOSE) down

infra-reset: ## Tear the stack down with its volumes, then bring it back up
	$(COMPOSE) down -v
	$(COMPOSE) up -d

infra-logs: ## Follow stack logs
	$(COMPOSE) logs -f

db-migrate: ## Apply pending migrations (up)
	pnpm db:migrate

db-migrate-down: ## Roll back the last migration
	pnpm db:migrate:down

db-seed: ## Seed realistic data
	pnpm db:seed

db-reset: ## Drop, recreate, migrate and seed
	pnpm db:reset

simulate: ## Run the fake-provider simulator (Phase 2 target: 200 providers, 500 requests)
	pnpm simulate

maps: ## Download the extract, build the OSRM graph and the region's PMTiles archive
	pnpm maps:download && pnpm maps:osrm && pnpm maps:tiles

openapi: ## Regenerate the OpenAPI spec from the code and check for drift
	pnpm run openapi:check

clean: ## Remove build output and dependencies
	pnpm run clean

lint: ## Lint and auto-fix
	pnpm lint --if-present -- --fix 2>/dev/null || pnpm lint

format: ## Format the whole repo
	pnpm format

test: ## Run fast tests
	pnpm run test:unit
