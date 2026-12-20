# RepoSense server image.
#
# BUILD CONTEXT IS THE REPOSITORY ROOT, not this folder, because the dependency tree is a
# npm workspace resolved by the root package-lock.json:
#   docker build -f server/Dockerfile -t reposense-server .
# docker-compose.yml already does this.
#
# WHY a multi-stage build: `tsc` and vitest are dev dependencies. Compiling in `build` and
# copying only `dist` + production modules into `runtime` means the shipped image cannot
# run a compiler, and its layer is a few tens of megabytes instead of the whole toolchain.
#
# WHY node:22 (not 20, not :latest): openai 7 declares engines.node >=22.0.0, mongoose 9
# declares >=20.19.0, and the root package.json repeats the >=22 floor. :latest would let
# an untested major arrive on the server by itself.

# ---------- build ----------
FROM node:22-alpine AS build
WORKDIR /app

# Manifests first, source second: `npm ci` is then cached unless a dependency changes,
# so editing a .ts file does not re-resolve 900 packages on the next build.
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci

COPY tsconfig.json ./
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npm run build --workspace server \
 && npm prune --omit=dev \
 && rm -rf server/src \
 && mkdir -p server/node_modules

# ---------- runtime ----------
FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.title="reposense-server" \
      org.opencontainers.image.description="Security-hardened agentic RAG API over GitHub repositories"

WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000 \
    LOG_LEVEL=info \
    TRUST_PROXY_HOPS=1 \
    INGEST_TMP_DIR=/tmp/reposense

# Only what is needed to run: production modules, the compiled output, and the two
# manifests npm needs to keep the workspace links valid. --chown so the copy is owned by
# the unprivileged user the process will actually run as.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/server/node_modules ./server/node_modules
COPY --from=build --chown=node:node /app/server/package.json ./server/
COPY --from=build --chown=node:node /app/server/dist ./server/dist
RUN mkdir -p /tmp/reposense && chown node:node /tmp/reposense

# Drop root before serving. The API writes only inside INGEST_TMP_DIR; everything else it
# touches is over the network. A container running as uid 0 that is escaped from is a much
# worse accident than one running as uid 1000.
USER node
EXPOSE 4000

# Readiness, not liveness: /api/readyz answers 503 while MongoDB is still unreachable, so
# a restart policy and a load balancer both get the honest signal. busybox wget is already
# in the alpine base - no curl, no extra attack surface.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-4000}/api/readyz" || exit 1

CMD ["node", "server/dist/index.js"]
