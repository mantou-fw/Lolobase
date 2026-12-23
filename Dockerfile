# syntax=docker/dockerfile:1

# pnpm version kept in sync with package.json packageManager and .github/workflows/ci.yml.
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="${PNPM_HOME}:${PATH}"
RUN npm install -g pnpm@10.34.10 --no-fund --no-audit && rm -rf /root/.npm
WORKDIR /app

# Stage 1: install all dependencies (including devDependencies needed for vite build).
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Stage 2: production-only node_modules (no devDependencies, no lifecycle scripts).
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts && rm -rf /root/.local/share/pnpm

# Stage 3: build the SvelteKit adapter-node production bundle into /app/build.
FROM deps AS build
COPY . .
RUN pnpm build

# Stage 4: minimal non-root runtime image. Only built output, migrations, start script,
# package.json, and production node_modules are copied (no src/, tests, .env, or .git).
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    ORIGIN=http://localhost:3000 \
    BODY_SIZE_LIMIT=20M \
    WIKI_ASSETS_DIR=/data/assets

WORKDIR /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --chown=node:node drizzle ./drizzle
COPY --chown=node:node scripts/start.mjs scripts/start-guard.mjs ./scripts/
COPY --chown=node:node package.json ./package.json

# node (uid 1000) is built into official node images; /data/assets is the upload volume target.
RUN mkdir -p /data/assets && chown -R node:node /data

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/_health', { redirect: 'manual', signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "scripts/start.mjs"]
