# Stage 1: Base image
FROM node:26-alpine AS base

# Install libc6-compat for alpine compatibility if needed
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Stage 2: Dependencies
FROM base AS deps
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# Stage 3: Build
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p public && npm run build

# Stage 4: Runner
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Used by the entrypoint to drop root rights
RUN apk add --no-cache su-exec
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/geopic-entrypoint

# Ensure persistent data directory exists and has correct ownership for named volume initialization
RUN mkdir -p /app/data && chown -R nextjs:nodejs /app/data

# Copy public directory if exists
COPY --from=builder /app/public ./public

# Copy standalone build output and static assets
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

EXPOSE 3000

# Starts as root only to fix the data directory's owner, the app itself runs as PUID:PGID (default 1001)
ENTRYPOINT ["geopic-entrypoint"]
CMD ["node", "server.js"]
