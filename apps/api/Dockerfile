# Multi-stage Dockerfile for @reconly/api and background worker
# Stages:
#   - builder: installs all deps and compiles @reconly/shared, @reconly/synth, @reconly/engine, @reconly/api
#   - tools: includes tsx, node-pg-migrate, scripts/, and database/ for one-shot migrate & deploy:create-admin
#   - runtime (default): production dependencies only, no tsx, non-root user, healthcheck

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/synth/package.json packages/synth/tsconfig.json ./packages/synth/
COPY packages/engine/package.json packages/engine/tsconfig.json ./packages/engine/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY apps/web/package.json ./apps/web/

RUN npm ci

COPY packages ./packages
COPY apps/api ./apps/api
COPY scripts ./scripts
COPY database ./database
COPY tests/fixtures/mapping-profiles ./tests/fixtures/mapping-profiles

RUN npm run build --workspace=@reconly/shared \
 && npm run build --workspace=@reconly/synth \
 && npm run build --workspace=@reconly/engine \
 && npm run build --workspace=@reconly/api

FROM builder AS tools
ENV NODE_ENV=production
RUN apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/v3.20/main postgresql16-client
# Tools stage retains tsx, node-pg-migrate, postgresql16-client, scripts/, and database/ for migrate, create-admin, & backups

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/synth/package.json ./packages/synth/
COPY packages/engine/package.json ./packages/engine/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

RUN npm ci --omit=dev --ignore-scripts \
 && npm cache clean --force

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/synth/dist ./packages/synth/dist
COPY --from=builder /app/packages/engine/dist ./packages/engine/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist

RUN printf '#!/bin/sh\nset -eu\ncase "${1:-api}" in\n  api)\n    exec node apps/api/dist/server.js\n    ;;\n  worker)\n    exec node apps/api/dist/worker.js\n    ;;\n  *)\n    exec "$@"\n    ;;\nesac\n' > /usr/local/bin/reconly-entrypoint.sh \
 && chmod 0755 /usr/local/bin/reconly-entrypoint.sh \
 && addgroup -S reconly \
 && adduser -S -G reconly -H reconly \
 && mkdir -p /var/lib/reconly/storage \
 && chown -R reconly:reconly /var/lib/reconly /app \
 && chmod 0700 /var/lib/reconly/storage

USER reconly

EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/local/bin/reconly-entrypoint.sh"]
CMD ["api"]
