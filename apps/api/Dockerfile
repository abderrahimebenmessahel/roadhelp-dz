# RoadHelp DZ API — multi-stage build.
#
# Stage order matters and is easy to get wrong: `@roadhelp/shared` publishes `dist/` (see
# `packages/shared/package.json` "exports"), so the API cannot be typechecked until shared has been
# built INSIDE the image. Copying only package.json files into the deps stage and then building the
# API fails with "Cannot find module '@roadhelp/shared'".

# ---- deps ----
FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Every workspace package the API depends on, transitively: `@roadhelp/shared` and
# `@roadhelp/dispatch` publish `dist/` (their `exports` maps point at it), so the API cannot be
# typechecked until both are built INSIDE the image, and `@roadhelp/worker` must be linked because
# the API depends on it. Naming the packages one at a time is what made this build fail silently:
# a package added to the workspace was not added here, `nest build` could not resolve
# `@roadhelp/dispatch`, and the last good image (from Phase 1) kept serving the old routes — a
# 404 that looks like a missing route rather than a build that never happened.
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/dispatch/package.json packages/dispatch/
COPY packages/api-client/package.json packages/api-client/
COPY apps/worker/package.json apps/worker/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @roadhelp/api... --prod=false

# ---- build ----
FROM deps AS build
WORKDIR /app
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/dispatch packages/dispatch
COPY packages/api-client packages/api-client
COPY apps/worker apps/worker
COPY apps/api apps/api

# Shared and dispatch must be built first: both `exports` maps point at dist/, and the API
# typechecks against both.
RUN pnpm --filter @roadhelp/shared run build
RUN pnpm --filter @roadhelp/dispatch run build
RUN pnpm --filter @roadhelp/api run build

# ---- runtime ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
# corepack was enabled in the deps stage, but each stage is a fresh filesystem: without this the
# production install fails with "pnpm: not found".
RUN corepack enable
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/packages packages
COPY --from=build /app/apps/api/package.json apps/api/package.json
COPY --from=build /app/apps/api/dist apps/api/dist
# Production install only. shared's dist is already present from `COPY --from=build /app/packages`,
# which is why it is NOT rebuilt here: `typescript` is a devDependency and a --prod install does not
# have it, so rebuilding would fail with "tsc: not found".
RUN pnpm install --frozen-lockfile --filter @roadhelp/api... --prod && pnpm store prune

# Never run as root (docs/SECURITY.md §5).
USER node
EXPOSE 4000
# --check validates the configuration and exits, so the container healthcheck can call it safely.
HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=60s \
  CMD ["node", "apps/api/dist/main.js", "--check"]
CMD ["node", "apps/api/dist/main.js"]
