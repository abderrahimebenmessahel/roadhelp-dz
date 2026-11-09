# RoadHelp DZ API — multi-stage build.
#
# Stage order is chosen so a code change rebuilds only the last stage in CI: the dependency layer is
# copied from pinned manifests, and the source layer is separate.

# ---- deps ----
FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Only the manifests of the packages this image needs, so a change to web-admin does not invalidate
# the API's dependency layer.
COPY packages/config/package.json  packages/config/
COPY packages/shared/package.json  packages/shared/
COPY packages/api-client/package.json packages/api-client/
COPY apps/api/package.json         apps/api/
RUN pnpm install --frozen-lockfile --filter @roadhelp/api... --prod=false

# ---- build ----
FROM deps AS build
WORKDIR /app
COPY packages/config  packages/config
COPY packages/shared  packages/shared
COPY packages/api-client packages/api-client
COPY apps/api         apps/api
RUN pnpm --filter @roadhelp/api run build

# ---- runtime ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/packages packages
COPY --from=build /app/apps/api/package.json apps/api/package.json
COPY --from=build /app/apps/api/dist apps/api/dist
# Production install: no dev dependencies, and only the API's slice of the workspace.
RUN pnpm install --frozen-lockfile --filter @roadhelp/api... --prod \
    && pnpm store prune

# Never run as root (docs/SECURITY.md §5).
USER node
EXPOSE 4000
# --check validates the configuration and exits, so the container healthcheck can call it safely.
HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=60s \
  CMD ["node", "apps/api/dist/main.js", "--check"]
CMD ["node", "apps/api/dist/main.js"]
