# syntax=docker/dockerfile:1
#
# ArcGIS Web MCP as a container: the same stdio server (`dist/local.mjs`), for a machine that can reach the portal
# but has no internet. Build it where there is network and a registry, then move the image (docker save / docker load).
#
#   docker build -t arcgis-web-mcp:0.10.0 .
#   docker run --rm -i --env-file ./arcgis-mcp.env arcgis-web-mcp:0.10.0
#
# At runtime the container needs nothing but a route to the portal: no npm, no internet, no writable filesystem.

# --- build: TypeScript -> one bundled file ---------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build:local
# the bundle has to answer before it is copied anywhere: a broken build fails here, not on the portal host
RUN node dist/local.mjs --version

# --- runtime: node and the bundle, nothing else ----------------------------------------------------
FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.title="ArcGIS Web MCP" \
	org.opencontainers.image.description="MCP server for ArcGIS Online and ArcGIS Enterprise, over stdio" \
	org.opencontainers.image.source="https://github.com/mahmoudamgad/arcgis-portal-hub"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /src/dist/local.mjs ./local.mjs
# the image's own node user (uid 1000): the server never needs to write
USER node
# stdio MCP: the client keeps stdin open and reads stdout. Do not add -t; a TTY corrupts the protocol stream.
ENTRYPOINT ["node", "/app/local.mjs"]
