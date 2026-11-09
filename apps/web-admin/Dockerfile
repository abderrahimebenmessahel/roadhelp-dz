# Admin dashboard — multi-stage build.
# French-first, not RTL: the operators who moderate the platform read French (docs/PRD.md §4).

FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY packages/api-client/package.json packages/api-client/
COPY apps/web-admin/package.json apps/web-admin/
RUN pnpm install --frozen-lockfile --filter @roadhelp/web-admin... --prod=false

FROM deps AS build
WORKDIR /app
COPY packages/config packages/config
COPY packages/shared packages/shared
COPY packages/ui packages/ui
COPY packages/api-client packages/api-client
COPY apps/web-admin apps/web-admin
# Shared must be built first: its package.json "exports" points at dist/, so Vite cannot resolve it.
RUN pnpm --filter @roadhelp/shared run build
RUN pnpm --filter @roadhelp/web-admin run build

FROM nginx:1.27-alpine AS runtime
RUN printf '%s\n' \
  'server {' \
  '  listen 80;' \
  '  server_name _;' \
  '  root /usr/share/nginx/html;' \
  '  index index.html;' \
  '' \
  '  # The admin dashboard is not a PWA and must not be cached as one.' \
  '  location / {' \
  '    add_header Cache-Control "no-cache, must-revalidate";' \
  '    try_files $uri $uri/ /index.html;' \
  '  }' \
  '' \
  '  add_header X-Content-Type-Options "nosniff" always;' \
  '  add_header Referrer-Policy "strict-origin-when-cross-origin" always;' \
  '  add_header X-Frame-Options "DENY" always;' \
  '}' > /etc/nginx/conf.d/default.conf

COPY --from=build /app/apps/web-admin/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1
CMD ["nginx", "-g", "daemon off;"]
