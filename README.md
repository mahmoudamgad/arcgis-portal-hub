# ArcGIS Web MCP

An MCP server for **ArcGIS Online** and **ArcGIS Enterprise**. Your MCP client (Claude Code, VS Code, Cursor, or any MCP
client) gets 27 tools that search, edit, publish and build apps as **you**: every call runs with your own ArcGIS
sign-in, and the server never sees your password.

**Documentation: https://mahmoudamgad.github.io/arcgis-portal-hub/** — the full site: install, configuration, every
tool, a worked dashboard example, the portal profile and version compatibility.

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

## Run it inside your network (container)

For an Enterprise portal on a network with no internet: build the image where there is network, carry it across, and
run it as your client's stdio server. Nothing is installed on the portal host.

```bash
docker build -t arcgis-web-mcp:0.10.0 .
docker save arcgis-web-mcp:0.10.0 | gzip > arcgis-web-mcp-0.10.0.tar.gz
# carry the file into the network, then:
docker load -i arcgis-web-mcp-0.10.0.tar.gz
claude mcp add arcgis-portal -- docker run --rm -i --env-file /etc/arcgis-mcp.env arcgis-web-mcp:0.10.0
```

The full runbook, with the internal-CA setting and the hardening flags: [Offline & Docker](https://mahmoudamgad.github.io/arcgis-portal-hub/docker.html).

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
| [Tools](https://mahmoudamgad.github.io/arcgis-portal-hub/tools.html) | All 27 tools, one line each |
| [Build a dashboard](https://mahmoudamgad.github.io/arcgis-portal-hub/dashboards.html) | A worked example from a layer to a published dashboard |
| [Portal profile](https://mahmoudamgad.github.io/arcgis-portal-hub/profile.html) | The profile fields, and what "estimated" means |
| [Version compatibility](https://mahmoudamgad.github.io/arcgis-portal-hub/compatibility.html) | Which release ships which app build |
| [Troubleshooting](https://mahmoudamgad.github.io/arcgis-portal-hub/troubleshooting.html) | The failures people hit first |
| [Known limitations](https://mahmoudamgad.github.io/arcgis-portal-hub/limitations.html) | What it does not do |
| [Offline & Docker](https://mahmoudamgad.github.io/arcgis-portal-hub/docker.html) | The container image, for a portal on a network with no internet |
| [Security](https://mahmoudamgad.github.io/arcgis-portal-hub/security.html) | Where the token lives, what is logged, what needs a confirmation |

The Arabic deployment guide is [README.ar.md](README.ar.md).

---

Developed and maintained by **Mahmoud Amgad** · GIS Developer
