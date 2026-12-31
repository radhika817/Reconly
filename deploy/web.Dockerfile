# Multi-stage Dockerfile for Reconly Web UI + Caddy reverse proxy
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/synth/package.json packages/synth/tsconfig.json ./packages/synth/
COPY packages/engine/package.json packages/engine/tsconfig.json ./packages/engine/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json apps/web/tsconfig.json ./apps/web/

RUN npm ci

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

RUN npm run build --workspace=@reconly/shared \
 && npm run build --workspace=@reconly/web

FROM caddy:2-alpine AS runtime

COPY --from=builder /app/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY deploy/Caddyfile.http /etc/caddy/Caddyfile.http

RUN printf '#!/bin/sh\nset -eu\nif [ "${HTTP_ONLY:-false}" = "true" ]; then\n  exec caddy run --config /etc/caddy/Caddyfile.http --adapter caddyfile\nfi\nexec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile\n' > /usr/local/bin/reconly-caddy.sh \
 && chmod 0755 /usr/local/bin/reconly-caddy.sh

EXPOSE 80 443

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
  CMD sh -c 'wget -q -O /dev/null --no-check-certificate http://127.0.0.1:80/api/v1/health || wget -q -O /dev/null --no-check-certificate https://127.0.0.1:443/api/v1/health || exit 1'

CMD ["/usr/local/bin/reconly-caddy.sh"]

