# The local server in a container: Streamable HTTP on MCP_HTTP_PORT, with the audit trail on a volume.
# Build:  docker build -t arcgis-web-mcp .
# Run:    docker run --rm -p 127.0.0.1:8787:8787 --env-file .env -v arcgis-audit:/var/log/arcgis arcgis-web-mcp
# The image holds no credentials: everything comes from the environment, and nothing is written outside /var/log/arcgis.
FROM node:22-bookworm-slim AS build
WORKDIR /app
# only what the bundle needs, so the layer cache survives a docs or test edit
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY worker-configuration.d.ts ./
RUN npm run build:local

FROM node:22-bookworm-slim
# no shell tools and no npm in the runtime image: it runs one file
ENV NODE_ENV=production \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=8787 \
    MCP_AUDIT_FILE=/var/log/arcgis/audit.log
WORKDIR /app
COPY --from=build /app/dist/local.mjs ./local.mjs
# a fixed uid, so a mounted audit directory has an owner you can name
RUN mkdir -p /var/log/arcgis && chown -R 10001:10001 /var/log/arcgis && chmod 700 /var/log/arcgis
USER 10001:10001
EXPOSE 8787
# /health needs no token and says nothing about the portal: it is safe for a probe
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.MCP_HTTP_PORT}/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["node", "/app/local.mjs"]
