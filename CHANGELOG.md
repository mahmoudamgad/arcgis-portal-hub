# Changelog

Notable changes, newest first. Each version here is also a git tag and an npm release of `arcgis-web-mcp`. History
before 0.10.0 is in the commits; this file starts with the release that made the project distributable.

## 0.10.0 — 2026-12-16

### Packaging

- **MIT license**: a `LICENSE` file, `license` in `package.json`, and a license section in both READMEs. The Arabic
  README used to say the repository had no license.
- **Published on npm as `arcgis-web-mcp`**: `npx -y arcgis-web-mcp@0.10.0` runs the server with no clone, no install
  and no build, because the package ships the bundled `dist/local.mjs`. The package has no dependencies.
- `package.json` gained `license`, `repository`, `homepage`, `bugs`, `keywords` and `engines`, and its `files` list is
  narrowed to what a consumer needs: `dist/local.mjs`, `README.ar.md`, `.dev.vars.example`. README and LICENSE are
  included by npm itself.
- The `bin` map exposes `arcgis-web-mcp` and keeps `arcgis-portal-hub`, so a client config that names the older binary
  keeps working.
- **Docker for an offline host**: OCI labels on the image, the bundle's published checksum copied in beside it, and an
  air-gap runbook at [docs/offline/README.md](docs/offline/README.md): build on a connected machine, `docker save`,
  `docker load`, the environment the container needs, and the health and tool calls that prove it works with no
  internet.
- `CHANGELOG.md` starts here.

### The server in 0.10.0

- 31 MCP tools over stdio or Streamable HTTP, with `/health`, a bearer token on `/mcp`, `MCP_READ_ONLY` and
  `MCP_TOOLS`, and the audit trail in `MCP_AUDIT_FILE`.
- The single-file local entry point `dist/local.mjs` with its published checksum, which is what npm and the air-gapped
  install both run.
