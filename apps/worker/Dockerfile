# RoadHelp DZ worker — multi-stage build.

FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/config/package.json packages/config/
COPY apps/worker/package.json    apps/worker/
RUN pnpm install --frozen-lockfile --filter @roadhelp/worker... --prod=false

FROM deps AS build
WORKDIR /app
COPY packages/shared packages/shared
COPY packages/config  packages/config
COPY apps/worker      apps/worker
RUN pnpm --filter @roadhelp/worker run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/packages packages
COPY --from=build /app/apps/worker/package.json apps/worker/package.json
COPY --from=build /app/apps/worker/dist apps/worker/dist
RUN pnpm install --frozen-lockfile --filter @roadhelp/worker... --prod && pnpm store prune

USER node
HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=60s \
  CMD ["node", "apps/worker/dist/main.js", "--check"]
CMD ["node", "apps/worker/dist/main.js"]
