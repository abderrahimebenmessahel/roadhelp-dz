# Customer PWA — multi-stage build.
#
# The customer PWA is a static SPA; nginx serves the built assets and the service worker. There is no
# server-side rendering, because the app must work from a shared link on a slow connection.

# ---- deps ----
FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY packages/api-client/package.json packages/api-client/
COPY apps/web-customer/package.json apps/web-customer/
RUN pnpm install --frozen-lockfile --filter @roadhelp/web-customer... --prod=false

# ---- build ----
FROM deps AS build
WORKDIR /app
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/ui packages/ui
COPY packages/api-client packages/api-client
COPY apps/web-customer apps/web-customer
# Shared must be built first: its package.json "exports" points at dist/, so Vite cannot resolve it.
RUN pnpm --filter @roadhelp/shared run build
RUN pnpm --filter @roadhelp/web-customer run build

# ---- runtime ----
FROM nginx:1.27-alpine AS runtime
# The nginx config is a file, not a `printf` in a Dockerfile: the CSP alone needs single quotes
# inside a double-quoted header value inside a single-quoted shell argument, and the line that would
# have produced it was unreadable. Committed config files can also be linted and reviewed like code.
#
# Two files, not one: `security-headers.conf` is INCLUDED by every location in `default.conf`,
# because nginx's add_header inheritance silently drops inherited headers in any location that
# declares its own add_header — which is all four of them (Cache-Control). Verified over HTTP on
# every path; see docs/PHASE-REPORTS/phase-3.md §5.
COPY apps/web-customer/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY apps/web-customer/nginx/security-headers.conf /etc/nginx/conf.d/security-headers.conf

# The no-JavaScript block is rendered from the deployment's EMERGENCY_NUMBERS at container start,
# by this entrypoint, so the one page that works with JavaScript dead still shows the numbers the
# operator configured rather than digits a developer typed into index.html (AGENTS.md §6).
COPY apps/web-customer/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# LINE ENDINGS, normalised inside the image rather than trusted from the host.
#
# The build context comes from a Windows checkout, where git's `core.autocrlf` leaves CRLF in the
# working tree. A CRLF shell script's shebang is `#!/bin/sh\r`, which the kernel reports as "no such
# file or directory" while the file sits right there — and nginx would carry the `\r` into a header
# value. Both are failures that read as "the file is missing" or "the header is odd" rather than as
# line endings, and both were hit for real: the container crash-looped with
# `exec /usr/local/bin/docker-entrypoint.sh: no such file or directory` on 2026-11-15.
#
# The local file is committed with LF; this RUN is what makes the image immune to whoever checks it
# out next, which is the only durable version of "the file has the right endings".
RUN sed -i 's/\r$//' \
      /etc/nginx/conf.d/default.conf \
      /etc/nginx/conf.d/security-headers.conf \
      /usr/local/bin/docker-entrypoint.sh

COPY --from=build /app/apps/web-customer/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
