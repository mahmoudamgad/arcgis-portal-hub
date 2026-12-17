# Running on a host with no internet

An air-gapped install: the machine that runs the server cannot reach the internet, and the ArcGIS portal it talks to is
on the internal network. Two ways to get there. Both need a build or a download on a machine that **does** have
internet, and neither needs anything from the internet at run time.

| | The single file | The container |
| --- | --- | --- |
| What you carry | `local.mjs` + `local.mjs.sha256` (about 2 MB) | a `docker save` tarball: the Node base image plus one file |
| Needs on the target | Node.js 22 or newer | Docker, and nothing else |
| Updating | copy two files | load a new tarball and restart |
| Best for | one machine, one client, or a team that already runs Node | a host that is managed like a server, or a policy that says "container" |

## 1. The single file, no Docker

`dist/local.mjs` is the whole server: one bundled file, no dependencies, no build step, no network.

On a connected machine, from the repository at the tag you want:

```bash
git clone https://github.com/mahmoudamgad/arcgis-portal-hub
cd arcgis-portal-hub && git checkout v0.10.0
ls -l dist/local.mjs dist/local.mjs.sha256     # both are committed, nothing to build
```

Carry those two files to the offline host, then verify before running:

```bash
sha256sum -c local.mjs.sha256     # local.mjs: OK
```

A mismatch means the file changed in transit: stop and get it again. Run it with the Node you already have:

```bash
MCP_HTTP_TOKEN="$(openssl rand -hex 32)" MCP_HTTP_HOST=127.0.0.1 node local.mjs     # HTTP mode, /mcp + /health
node local.mjs                                                                     # or stdio, for one client
```

The same file is on npm (`npx -y arcgis-web-mcp@0.10.0`), which is the easier route whenever the host has a registry
mirror or a machine in front of it that does.

## 2. The container

The image is a two-stage build: `npm ci` and the bundle in the first stage, then a runtime stage that holds one file,
Node, and nothing else. No npm, no compilers, no shell tools in the final image, and no credentials: everything comes
from the environment at run time.

### Build it on a connected machine

```bash
git clone https://github.com/mahmoudamgad/arcgis-portal-hub
cd arcgis-portal-hub && git checkout v0.10.0
docker build -t arcgis-web-mcp:0.10.0 .
```

The build needs the internet once, for `npm ci`. Everything after that does not.

### Carry it across

```bash
docker save arcgis-web-mcp:0.10.0 -o arcgis-web-mcp-0.10.0.tar
sha256sum arcgis-web-mcp-0.10.0.tar > arcgis-web-mcp-0.10.0.tar.sha256
```

Move the `.tar` and its `.sha256` on whatever medium the site allows, then on the offline host:

```bash
sha256sum -c arcgis-web-mcp-0.10.0.tar.sha256
docker load -i arcgis-web-mcp-0.10.0.tar
docker image ls arcgis-web-mcp         # the tag is there, and nothing was pulled
```

`docker load` reads the tarball and reaches no registry. If the host refuses the load, the tarball was truncated in
transit: the checksum would have caught it first.

### Run it

Write an env file next to the tarball, readable only by the operator (`chmod 600`). It holds the portal settings and
the bearer token, and it never goes into the image:

```bash
cp docs/offline/arcgis.env.example arcgis.env && chmod 600 arcgis.env
$EDITOR arcgis.env
```

```bash
docker run -d --name arcgis-web-mcp --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  --env-file arcgis.env \
  -v arcgis-audit:/var/log/arcgis \
  arcgis-web-mcp:0.10.0
```

- `-p 127.0.0.1:8787:8787` keeps the port on loopback. The server speaks plain HTTP, so publish it through a reverse
  proxy that terminates TLS, or leave it on loopback and let clients on this machine use it.
- `-v arcgis-audit:/var/log/arcgis` keeps the audit trail (`MCP_AUDIT_FILE` is set to `/var/log/arcgis/audit.log` in the
  image). Without the volume the lines die with the container. The directory is owned by uid 10001, the user the
  server runs as.
- The image's `HEALTHCHECK` calls `/health`, which needs no token and says nothing about the portal or the user.

### The environment it needs

| Variable | Required | What it does |
| --- | --- | --- |
| `ARCGIS_PORTAL_URL` | yes | The portal, with no `/sharing/rest` and no trailing slash: `https://gis.example.com/portal` |
| `MCP_HTTP_TOKEN` | yes | The bearer token `/mcp` requires, at least 16 characters (`openssl rand -hex 32`). The server refuses to start without it |
| `AUTH_MODE` | recommended | `token` (one token from the portal), `password` (`ARCGIS_USERNAME` + `ARCGIS_PASSWORD`), or `oauth`. Defaults to `password`. `oauth` keeps its token cache in `/home/app/.arcgis-web-mcp`, inside the container: mount it if it has to survive a restart |
| `ARCGIS_TOKEN` | for `AUTH_MODE=token` | A token from the portal's generate-token page. It cannot be renewed: when it expires, restart with a fresh one |
| `ARCGIS_USERNAME`, `ARCGIS_PASSWORD` | for `AUTH_MODE=password` | The portal account. Renewed automatically. Not for SSO or MFA accounts |
| `MCP_HTTP_PORT`, `MCP_HTTP_HOST` | no | `8787` and `0.0.0.0` in the image; the container needs `0.0.0.0` to be reachable through `-p` |
| `MCP_HTTP_ALLOWED_HOSTS` | when clients use another name | Comma-separated `host[:port]` the clients or the proxy send. Without it a request for another name is refused with `403 Invalid Host header` |
| `MCP_READ_ONLY` | no | `1` exposes read actions only: every write is refused before it is sent |
| `MCP_TOOLS` | no | Comma-separated tool names to expose, and nothing else |
| `MCP_AUDIT_FILE` | no | One JSON line per call and per write. Set in the image; point it at the mounted volume |
| `ARCGIS_EXTRA_HOSTS`, `ARCGIS_ALLOW_HTTP` | no | Additional hosts the tools may reach, and plain HTTP for a lab or intranet portal |
| `MAX_SUBREQUESTS` | no | Request budget per tool call. Default 50 |

The ArcGIS sign-in is separate from the bearer token: the bearer token guards the HTTP edge, the portal session
decides what the tools may do.

### Prove it works offline

Nothing below leaves the host except the call to your own portal.

```bash
docker logs arcgis-web-mcp          # "MCP ready on http://0.0.0.0:8787/mcp", and the portal it signed in to
curl -s http://127.0.0.1:8787/health
# {"status":"ok","version":"0.10.0","read_only":false,"tools":31}
```

`/health` proves the process is up and how many tools it exposes. The next two prove the MCP edge and then the portal:

```bash
curl -s -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer $MCP_HTTP_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
# one `data: {...}` line with 31 tools

curl -s -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer $MCP_HTTP_TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"portal_whoami","arguments":{}}}'
# the signed-in user, organization and platform of the portal
```

A `401` means the bearer token is missing or wrong. A `403 Invalid Host header` means the name you sent is not in
`MCP_HTTP_ALLOWED_HOSTS`. `portal_whoami` failing with `fetch failed` means the container cannot reach
`ARCGIS_PORTAL_URL` at all: the server starts anyway and says `sign-in deferred` in its log.

### Updating

Build a new tarball on the connected machine at the new tag, carry it, then:

```bash
docker load -i arcgis-web-mcp-0.11.0.tar
docker rm -f arcgis-web-mcp
docker run -d --name arcgis-web-mcp ... arcgis-web-mcp:0.11.0     # the same command, new tag
```

The audit volume keeps its lines across the restart. Keep the old tarball until the new one has answered
`portal_whoami`.

## What the image is, and is not

- It is the same server the npm package and the GitHub tag ship: one bundled file built from `src/` in the first stage.
- It is not a place for credentials. There is no `.env`, no `.dev.vars`, and no token in any layer: put them in the env
  file you pass at run time.
- It does not reach the internet. Nothing in the server calls anything except the portal (and the hosts you list in
  `ARCGIS_EXTRA_HOSTS`).
- It runs as uid 10001 with no shell, so there is nothing to `docker exec` into. Read the logs instead.
