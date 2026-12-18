# ArcGIS Web MCP

An MCP server for **ArcGIS Online** and **ArcGIS Enterprise**. Your MCP client (Claude Code, VS Code, Cursor, or any MCP
client) gets 31 tools that search, edit, publish and build apps as **you**: every call runs with your own ArcGIS
sign-in, and the server never sees your password.

**Documentation: https://mahmoudamgad.github.io/arcgis-portal-hub/** — the full site: install, configuration, every
tool, a worked dashboard example, the portal profile and version compatibility.

**Try it first, without installing anything: https://arcgis-web-mcp-demo.mahmoud-games.workers.dev** — a read-only
demo of six of the read tools over a small sample portal. It has no ArcGIS account, no credentials and no network, so it
cannot touch a real portal; the page runs the tools and shows their real answers, and `/mcp` on the same host is an MCP
endpoint a client can connect to. Run the same thing locally with `npx arcgis-web-mcp --demo`.

## Quick start

Requires **Node.js 22 or newer**.

```bash
git clone https://github.com/mahmoudamgad/arcgis-portal-hub
cd arcgis-portal-hub
npm ci
cp .dev.vars.example .dev.vars     # ARCGIS_PORTAL_URL and AUTH_MODE (token recommended)
npm run build:local                # -> dist/local.mjs
node dist/local.mjs                # stdio MCP server; logs go to stderr
```

Register it with Claude Code:

```bash
claude mcp add arcgis-portal \
  --env ARCGIS_PORTAL_URL=https://your-portal.example.com/portal \
  --env AUTH_MODE=token --env ARCGIS_TOKEN=your-token \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub
```

A portal on an intranet or behind a VPN: run the server on a machine that can see it. The Cloudflare Worker path stays
as a second option for portals reachable from the internet.

## Install from npm

The package is published as **`arcgis-web-mcp`**. It ships the bundled `dist/local.mjs`, so `npx` runs the server
without a clone, an install step or a build:

```bash
npx -y arcgis-web-mcp@0.10.0 --version     # 0.10.0
```

Register the published package with Claude Code:

```bash
claude mcp add arcgis-portal \
  --env ARCGIS_PORTAL_URL=https://your-portal.example.com/portal \
  --env AUTH_MODE=token --env ARCGIS_TOKEN=your-token \
  -- npx -y arcgis-web-mcp@0.10.0
```

Pin the version (`@0.10.0`) instead of following `latest`, so an upgrade is a change you make on purpose.
`arcgis-portal-hub` is the same binary under its older name, so a config that already names it keeps working. The
GitHub spec above stays useful when you want a commit that is not a release.

A machine with no internet at all, or a container host: see [docs/offline/README.md](docs/offline/README.md).

## What it does

- Search, inspect, move, share and protect items; folders, groups, users and roles.
- Query and edit features; a layer's fields, renderer, labels; views; publish hosted layers; build web maps.
- Build apps from a description: Dashboards, Experience Builder, Instant Apps, StoryMaps, Survey123, Field Maps,
  QuickCapture and Hub sites.
- Call any other REST endpoint with `portal_rest`, including binary uploads.
- Read what the portal actually runs with `portal_profile`, so a built app carries the version that portal accepts.

## Documentation

| Page | What is there |
| --- | --- |
| [Install and register](https://mahmoudamgad.github.io/arcgis-portal-hub/install.html) | Requirements, the build, registration in Claude Code and VS Code |
| [Configuration](https://mahmoudamgad.github.io/arcgis-portal-hub/configuration.html) | Environment variables, auth modes |
| [Tools](https://mahmoudamgad.github.io/arcgis-portal-hub/tools.html) | All 31 tools, one line each |
| [Build a dashboard](https://mahmoudamgad.github.io/arcgis-portal-hub/dashboards.html) | A worked example from a layer to a published dashboard |
| [Portal profile](https://mahmoudamgad.github.io/arcgis-portal-hub/profile.html) | The profile fields, and what "estimated" means |
| [Version compatibility](https://mahmoudamgad.github.io/arcgis-portal-hub/compatibility.html) | Which release ships which app build |
| [Troubleshooting](https://mahmoudamgad.github.io/arcgis-portal-hub/troubleshooting.html) | The failures people hit first |
| [Known limitations](https://mahmoudamgad.github.io/arcgis-portal-hub/limitations.html) | What it does not do |

The Arabic deployment guide is [README.ar.md](README.ar.md).

## License

MIT: see [LICENSE](LICENSE). ArcGIS, ArcGIS Online and ArcGIS Enterprise are trademarks of Esri; this project is not
affiliated with, endorsed or sponsored by Esri.

---

Developed and maintained by **Mahmoud Amgad** · GIS Developer
