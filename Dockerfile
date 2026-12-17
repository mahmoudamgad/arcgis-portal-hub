# The local server in a container: Streamable HTTP on MCP_HTTP_PORT, with the audit trail on a volume.
# Build (needs a network once, for `npm ci`):  docker build -t arcgis-web-mcp:0.10.0 .
# Save for an offline host:                    docker save arcgis-web-mcp:0.10.0 -o arcgis-web-mcp-0.10.0.tar
# Run (nothing here reaches the internet):     docker run --rm -p 127.0.0.1:8787:8787 --env-file arcgis.env \
#                                                -v arcgis-audit:/var/log/arcgis arcgis-web-mcp:0.10.0
# The image holds no credentials: everything comes from the environment, and nothing is written outside /var/log/arcgis.
# MCP_HTTP_TOKEN is not in the image and has no default: without it the server refuses to start, on purpose.
FROM node:22-bookworm-slim AS build
WORKDIR /app
# only what the bundle needs, so the layer cache survives a docs or test edit
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
# `npm run checksum` is `node scripts/checksum.mjs`: without this COPY the build stage dies on a missing file
COPY scripts ./scripts
COPY worker-configuration.d.ts ./
# build:local reads src/ and tsconfig.json; checksum reads scripts/checksum.mjs and the bundle build:local just wrote
RUN npm run build:local && npm run checksum

FROM node:22-bookworm-slim
# no shell tools and no npm in the runtime image: it runs one file
ENV NODE_ENV=production \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=8787 \
    MCP_AUDIT_FILE=/var/log/arcgis/audit.log
LABEL org.opencontainers.image.title="arcgis-web-mcp" \
      org.opencontainers.image.description="MCP server for ArcGIS Online and ArcGIS Enterprise, served over Streamable HTTP" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/mahmoudamgad/arcgis-portal-hub" \
      org.opencontainers.image.documentation="https://mahmoudamgad.github.io/arcgis-portal-hub/self-hosting.html" \
      org.opencontainers.image.base.name="docker.io/library/node:22-bookworm-slim"
WORKDIR /app
# the bundle and its published checksum, so an operator can verify the file inside the image
COPY --from=build /app/dist/local.mjs /app/dist/local.mjs.sha256 ./
# a fixed uid, so a mounted audit directory has an owner you can name, and a writable HOME so AUTH_MODE=oauth has
# somewhere to keep its token cache: without it the process has no home directory and oauth mode cannot write one
RUN mkdir -p /var/log/arcgis /home/app && chown -R 10001:10001 /var/log/arcgis /home/app && chmod 700 /var/log/arcgis
ENV HOME=/home/app
USER 10001:10001
EXPOSE 8787
# /health needs no token and says nothing about the portal: it is safe for a probe
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.MCP_HTTP_PORT}/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["node", "/app/local.mjs"]
