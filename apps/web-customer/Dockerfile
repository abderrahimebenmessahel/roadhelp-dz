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
# A minimal cache policy for a PWA: HTML must revalidate, hashed assets can be cached forever.
RUN printf '%s\n' \
  'server {' \
  '  listen 80;' \
  '  server_name _;' \
  '  root /usr/share/nginx/html;' \
  '  index index.html;' \
  '' \
  '  gzip on;' \
  '  gzip_types text/css application/javascript application/json image/svg+xml;' \
  '' \
  '  # Service workers must never be cached, or a client can be stuck on a stale build.' \
  '  location = /sw.js {' \
  '    add_header Cache-Control "no-cache, no-store, must-revalidate";' \
  '    try_files $uri =404;' \
  '  }' \
  '' \
  '  location = /index.html {' \
  '    add_header Cache-Control "no-cache, must-revalidate";' \
  '  }' \
  '' \
  '  # Hashed build output is immutable.' \
  '  location /assets/ {' \
  '    add_header Cache-Control "public, max-age=31536000, immutable";' \
  '  }' \
  '' \
  '  # The vector tiles can be cached per region; the service worker does the real caching.' \
  '  location /tiles/ {' \
  '    add_header Cache-Control "public, max-age=86400";' \
  '  }' \
  '' \
  '  location / {' \
  '    try_files $uri $uri/ /index.html;' \
  '  }' \
  '' \
  '  # Security headers (docs/SECURITY.md §5). CSP is filled in by the Phase 3 work; until then the' \
  '  # defaults-only header set keeps a working policy in place.' \
  '  add_header X-Content-Type-Options "nosniff" always;' \
  '  add_header Referrer-Policy "strict-origin-when-cross-origin" always;' \
  '}' > /etc/nginx/conf.d/default.conf

COPY --from=build /app/apps/web-customer/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1
CMD ["nginx", "-g", "daemon off;"]
