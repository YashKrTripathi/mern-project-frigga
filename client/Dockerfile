# React client image: build with Vite, serve with nginx.
#
# BUILD CONTEXT IS THE REPOSITORY ROOT (same reason as server/Dockerfile - the workspace
# lockfile lives there):
#   docker build -f client/Dockerfile -t reposense-client .
#
# WHY the build output is not served by Node in production: `vite preview` is a dev tool
# that is explicitly not hardened for the internet. A static file server with no runtime
# code of our own is the smaller surface, and it is the same server that can proxy /api so
# the browser stays on one origin (see client/nginx.conf).

# ---------- build ----------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci

COPY client/tsconfig.json client/vite.config.ts client/index.html client/
COPY client/postcss.config.js client/tailwind.config.js client/
COPY client/src client/src
# Vite inlines import.meta.env.VITE_API_BASE_URL at build time, so an override would have
# to be baked in here. It is left alone on purpose: '' (the default) means "same origin",
# which is what nginx.conf is built around. Changing it means rebuilding, not redeploying.
RUN npm run build --workspace client

# ---------- runtime ----------
FROM nginx:1.27-alpine AS runtime
LABEL org.opencontainers.image.title="reposense-client" \
      org.opencontainers.image.description="RepoSense browser client (static assets + same-origin API proxy)"

# nginx.conf replaces the stock default site outright rather than being dropped alongside
# it: the default server block would still answer port 80 with nginx's own welcome page.
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/client/dist /usr/share/nginx/html

EXPOSE 80

# Checks that the page is actually being served. Deliberately not /api/readyz: a client
# that serves its own files is "up" even while the API is down, and the UI says so in the
# page instead of the orchestrator killing a healthy container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
