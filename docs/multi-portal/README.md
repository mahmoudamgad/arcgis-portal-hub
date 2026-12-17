# Running the ArcGIS Web MCP server

The manual for `arcgis-web-mcp` 0.10.0: what the server is, how it is put together, all 31 tools, the
three sign-in modes, every configuration variable, running it locally and on Cloudflare, working against
several portals at once, and what it guarantees and refuses to do.

Everything below was checked against the code at tag `v0.10.0` (`npm run type-check`, `npm test`: 510 tests
in 57 files, and `npm run build:local` producing the committed `dist/local.mjs`).

## What it is

An MCP server for ArcGIS Online and ArcGIS Enterprise. Your MCP client gets 31 tools that read, write,
publish and build apps as the signed-in user: every call runs with that user's token and permissions, and
the server never sees a password in `token` or `oauth` mode.

- Tools: 31
- Sign-in modes: `token`, `password`, `oauth`
- Transport: stdio locally, Streamable HTTP on plain Node, or HTTP on a Cloudflare Worker
- Requires: Node 22 or newer

## Architecture

1. **Tools layer** (`src/tools`): one folder per tool. `index.ts` declares the name, the input schema and
   the tool's annotations; `handler.ts` does the work. Shared code lives in `src/tools/shared`:
   `context.ts` (the ArcGIS calls and the per-call request budget), `hosts.ts` (the host allowlist),
   `safety.ts` (confirm and audit), `mcp.ts` (the `{ok, data}` envelope), `items.ts`, `jobs.ts`,
   `lookup.ts`, `metadata.ts`, `renderer.ts`.
2. **Auth layer**: locally `src/local/auth.ts` implements all three modes and keeps the OAuth token cache
   in `~/.arcgis-web-mcp`. On the Worker, `src/auth` with `@cloudflare/workers-oauth-provider` makes the
   Worker an OAuth server for the MCP client and an OAuth client of ArcGIS; the ArcGIS tokens live
   encrypted in the grant props.
3. **Transport layer**: `serveStdio` in `dist/local.mjs` for the local server, Streamable HTTP on plain
   Node when `MCP_HTTP_TOKEN` is set (`src/local/http.ts`), or HTTP on the Worker at `/mcp` with
   `/authorize` and `/callback`, rate limited to 120 requests a minute per user.

## Sign-in modes

| Mode | Needs | Use it when | Renewal | Stored |
| --- | --- | --- | --- | --- |
| `token` | `ARCGIS_TOKEN` from `{portal}/sharing/rest/generateToken` or Profile → Security → Generate Token | Always, if you can: the only mode that passes SSO and MFA | None. When it expires you supply a new one | Not stored |
| `password` | `ARCGIS_USERNAME`, `ARCGIS_PASSWORD` | A portal that generates no tokens. It cannot pass SSO or MFA | The server renews it before it expires, and once on a `498` | In the config file you give the client: `chmod 600`, out of git |
| `oauth` | `ARCGIS_CLIENT_ID`, optionally `ARCGIS_CLIENT_SECRET` and `ARCGIS_OAUTH_PORT` | You have a registered OAuth app. The cleanest option for several portals | Renewed with the refresh token | A cache per portal in `~/.arcgis-web-mcp` |

The OAuth app's redirect URI must be `http://localhost:<ARCGIS_OAUTH_PORT>/callback`, 8765 by default.

## Configuration

All configuration is environment variables. The server reads `.dev.vars` and `.env` from the package root
and from the working directory, and a value already present in the environment wins over the file. There is
no config file and no flag other than `--version`.

| Variable | What it does |
| --- | --- |
| `ARCGIS_PORTAL_URL` | The portal, with no `/sharing/rest` and no trailing slash: `https://host.example.com/portal`. ArcGIS Online: `https://www.arcgis.com` |
| `AUTH_MODE` | `token`, `password` or `oauth` |
| `ARCGIS_TOKEN` | A ready token, for `token` mode |
| `ARCGIS_USERNAME`, `ARCGIS_PASSWORD` | For `password` mode |
| `ARCGIS_CLIENT_ID`, `ARCGIS_CLIENT_SECRET` | For `oauth` mode |
| `ARCGIS_OAUTH_PORT` | The local callback port, 8765 by default |
| `ARCGIS_REFERER` | The referer sent with token requests, when the portal requires one |
| `ARCGIS_TOKEN_EXPIRATION` | Minutes a generated token should live, 120 by default |
| `ARCGIS_EXTRA_HOSTS` | Extra hosts allowed to receive the token, comma separated |
| `MAX_SUBREQUESTS` | Most requests to ArcGIS one call may make, 50 by default |
| `STRUCTURED_CONTENT` | `true` also returns `structuredContent`; leave it off unless the client needs it |
| `ARCGIS_ALLOW_HTTP` | `1` enables an explicit allowlist of http hosts for lab use: the portal and the hosts you name, and nothing else. Every other host is still refused |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | Where the plain-Node HTTP server listens, 127.0.0.1:8787 by default. Setting either one, or `MCP_HTTP_TOKEN`, serves the tools over HTTP instead of stdio |
| `MCP_HTTP_TOKEN` | The bearer token every `/mcp` request must carry. Required to serve HTTP at all |
| `MCP_HTTP_ALLOWED_HOSTS` | Host headers the HTTP server accepts, for the name a proxy, tunnel or load balancer sends |
| `MCP_HTTP_MAX_BODY_BYTES` | Largest request body accepted, 4 MiB by default |
| `MCP_READ_ONLY` | `1` refuses every call that can change data, before anything is sent |
| `MCP_TOOLS` | Comma-separated allowlist of tool names; the rest are neither listed nor callable |
| `MCP_AUDIT_FILE` | Append one JSON line per tool call and one per write to this file |
| `MCP_AUDIT_MAX_BYTES`, `MCP_AUDIT_MAX_FILES` | When the audit file rotates (10 MiB) and how many rotated files are kept (5) |

Worker only: `COOKIE_ENCRYPTION_KEY` (encrypts the KV token), `MCP_ACCESS_KEY` (for `password` mode on the
Worker), and `RESEND_API_KEY`, `CONTACT_TO`, `CONTACT_FROM` for the contact form.

## The 31 tools

### Identity and the portal

- `portal_whoami` — who is signed in: username, role, user type, organization, ArcGIS Online or Enterprise.
- `portal_profile` — what the portal runs: Enterprise release, Dashboards build, the chart schema it
  accepts, Experience Builder version, and which values were read and which estimated.

### Finding and reading content

- `portal_search` — items by text, exact type, owner or tags, newest first.
- `portal_item` — one item by id: get, data, update, move, protect, unprotect, delete, dependencies,
  export (csv, geojson, shapefile, fgdb, excel, geopackage, kml), job_status, suggest_metadata.
- `portal_audit` — read-only review: sharing levels, public layers anyone can edit, unused items, credits.
- `portal_health` — the report a manager hands upward: public items that should not be, publicly editable
  layers checked against the service's own capabilities, stale, broken, credit-spending, duplicate items and
  items whose owner left, scored per area with a summary.
- `portal_impact` — what breaks if this changes: every item that references this item, layer or field, with the
  JSON path or dependency record that proves each link, a severity (will_break, will_degrade, informational) and
  a readable summary.
- `portal_folders` — list, create and delete content folders.

### Creating and changing content

- `portal_item_create` — an item of any type from JSON, with its file resources written in the same call.
- `portal_item_data_update` — replace an item's JSON data (Dashboard, Web Map, ExB, Web Scene).
- `portal_item_resources` — list, read, write, delete an item's files; where ExB keeps `config/config.json`.
- `portal_item_clone` — copy an item as a template: data, typeKeywords, text/JSON resources.
- `portal_share` — share with the organization, groups or everyone, with before and after per item.
- `portal_groups` — find, read, create, update and delete groups.

### Data and layers

- `portal_publish` — data into a hosted feature layer: CSV text with coordinates or addresses, GeoJSON, a
  public file URL, an uploaded item; overwrite a service; change a layer's capabilities.
- `portal_layer_read` — schema, rows or GeoJSON, counts, statistics, distinct values, extent, attachments,
  related records; changes nothing.
- `portal_layer` — fields, capabilities, styles, labels, attachments, views; add, update, delete and
  calculate features; write Arcade into popups, labels and Field Maps forms.
- `portal_change` — change one field of a hosted layer (alias, visible, editable, delete) with the impact report
  first: a reference that would break stops the call unless force=true. The field definition is saved on the
  service item before the change and action=undo restores it; a delete removes the field and every value in it,
  and undo only re-creates the field, empty.

### Maps and apps

- `portal_map` — build and edit web maps from your layers, with popups, styles, filters, a basemap.
- `portal_app` — Instant Apps, Dashboards, Experience Builder, StoryMaps, Survey123, Field Maps.
- `portal_solutions` — ArcGIS Solutions, read only: catalogue, what deploying would create, what is deployed.
- `portal_survey123` — surveys in the web designer or as an XLSForm for Survey123 Connect, plus links.

### Places and geometry

- `portal_geocode` — address to coordinates, coordinates to address, with your organization's geocoder.
- `portal_geometry` — project, buffer, measure areas and lengths, distance between two geometries.

### Servers and geoprocessing

- `portal_server` — an ArcGIS Server's services: list, describe, status, start, stop, delete. Federated
  mode rides the portal sign-in; standalone takes a `server_token`.
- `portal_geoprocessing` — GP services, their tasks, and running one as a job you can poll.

### Administration and any REST

- `portal_users` — members: list, search, inspect, set role or profile fields, disable.
- `portal_roles` — custom roles and privileges: list, get, catalogue, create, update, delete.
- `portal_rest` — any ArcGIS REST request with your sign-in. A GET reads on the public REST API, but not
  everywhere: the admin endpoints change state through GET too (start, stop, delete, refresh), so an admin GET
  needs `confirm` unless its operation is on the read allowlist, and a POST needs `confirm` unless the operation
  is read-only (query, search, generateRenderer). Starting a geoprocessing job (submitJob, execute) is a write as
  well: a GET that submits work needs `confirm` like any other write, it is audited, and the answer says when a job
  was submitted. `portal_geoprocessing` action=submit does the same with more help. One caveat if the server
  sits behind a proxy that rewrites paths: the gate recognises a job submission by the `GPServer` segment in the
  path, so a proxy that strips it (`.../rest/services/Clip/submitJob`) makes a submitJob look like a plain GET
  and it is not gated. Do not put a path-rewriting proxy in front of this server.
- `portal_batch` — up to 10 tool calls in one request, each reusing earlier results. Within one process.
- `portal_recipe` — a named sequence of tool calls with {{placeholders}}: save, list, show, and run one with
  params. Every step is gated as if called directly, and a step that needs confirmation stops the run until you
  approve it.

## Running it locally

```bash
git clone https://github.com/mahmoudamgad/arcgis-portal-hub
cd arcgis-portal-hub
npm ci
cp .dev.vars.example .dev.vars     # ARCGIS_PORTAL_URL and AUTH_MODE
npm run build:local                # -> dist/local.mjs
node dist/local.mjs                # stdio server: logs on stderr, MCP on stdout
```

`dist/local.mjs` is committed, so `npx -y github:mahmoudamgad/arcgis-portal-hub` runs without a build. Add
`#v0.10.0` to pin a release. The package is also on npm: `npx -y arcgis-web-mcp@0.10.0` runs the same file. The local path is the primary one and the only one that works with a portal
behind a VPN or on an intranet.

## Running it on a Cloudflare Worker

```bash
npx wrangler secret put ARCGIS_CLIENT_ID       # OAuth app in the portal, redirect: <worker>/callback
npx wrangler secret put COOKIE_ENCRYPTION_KEY  # openssl rand -hex 32
npx wrangler deploy
# password mode on the Worker also needs:
npx wrangler secret put ARCGIS_USERNAME
npx wrangler secret put ARCGIS_PASSWORD
npx wrangler secret put MCP_ACCESS_KEY
```

Change the Worker name and remove the committed KV namespace id before the first deploy into your own
account. The portal goes in `ARCGIS_PORTAL_URL` inside `wrangler.jsonc`.

## Serving it over HTTP instead of stdio

Setting `MCP_HTTP_TOKEN`, or `MCP_HTTP_HOST` / `MCP_HTTP_PORT`, moves the same server off stdio and onto
Streamable HTTP on plain Node: no Cloudflare, no proxy, no second build.

```bash
ARCGIS_PORTAL_URL=https://gis.example.com/portal \
AUTH_MODE=token ARCGIS_TOKEN=<token> \
MCP_HTTP_TOKEN=<a long random string> \
MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_PORT=8787 \
node dist/local.mjs
```

- `/mcp` needs `Authorization: Bearer <MCP_HTTP_TOKEN>`. Without it the answer is a bare 401, with no detail
  about why.
- `/health` answers without a token: status, version, whether the deployment is read-only, and how many tools
  it exposes, so a container probe can use it.
- Stateless on purpose: every request gets its own server and transport, so two clients cannot share a
  session and a restart leaves no half-open state behind.
- `MCP_HTTP_ALLOWED_HOSTS` lists the Host headers accepted, which is what stops a DNS-rebinding request. It
  defaults to the bind address, so with `MCP_HTTP_HOST=0.0.0.0` add the name your proxy or tunnel sends.
- `MCP_HTTP_MAX_BODY_BYTES` caps a request body, 4 MiB by default. A larger one is answered 413 and never
  buffered.
- Every request signs in, or renews, before the tool runs, so a server that started before the portal was
  reachable recovers on its own.

## Read-only, and a tool allowlist

Two switches the operator sets, not the model:

- `MCP_READ_ONLY=1` (also `true`, `yes`, `on`) refuses every call that can change data, before anything is
  sent. It works per action, not per tool: a tool that both reads and writes stays listed with only its read
  actions, so reading stays whole and writing is impossible. Of the 31 tools, the six that only write are hidden
  entirely - `portal_item_create`, `portal_item_data_update`, `portal_item_clone`, `portal_share`, `portal_publish`
  and `portal_layer` - so a read-only deployment exposes 25, which is what `/health` reports as `tools`.
- `MCP_TOOLS=portal_search,portal_item,...` exposes only the tools you name. The rest are neither listed nor
  callable.

Both are enforced in three places on purpose: the list the client sees, the wrapper every call goes through,
and the two tools that can reach a write without being one (`portal_rest` with a POST or a job-submitting GET, `portal_batch`
reaching another tool). A hidden tool that can still be called is not hidden. They apply on the Worker too.

## The audit trail

With `MCP_AUDIT_FILE` set, the server appends one JSON line per tool call and one per write to that file:
who, which tool and action, whether it worked, how long it took, how many requests to ArcGIS it made. Never a
token, never the arguments.

The file rotates. `MCP_AUDIT_MAX_BYTES` (10 MiB by default) is the size that triggers it and
`MCP_AUDIT_MAX_FILES` (5) is how many rotated files are kept, oldest dropped; a single line larger than the
limit is still written whole. When the file cannot be written the line still reaches the console and the
reason is said once: an audit record is never dropped, and never allowed to fail the call it describes.

## More than one portal at a time

A process is bound to one portal for its lifetime: `configFromEnv()` runs once in `src/local.ts`, one
`TokenManager` and one props are built from it, `TrustedHosts` is constructed from `props.portal` (so any
other host answers `host_not_allowed`), and none of the 31 tools takes a portal or profile argument. So
several portals means several processes: one per portal, each with its own name, environment and
credentials, and no new code.

```bash
claude mcp add portal-staging \
  --env ARCGIS_PORTAL_URL=https://gis-staging.example.com/portal \
  --env AUTH_MODE=token \
  --env ARCGIS_TOKEN=<staging token> \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub#v0.10.0

claude mcp add portal-prod \
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal \
  --env AUTH_MODE=oauth \
  --env ARCGIS_CLIENT_ID=<production app client id> \
  --env ARCGIS_OAUTH_PORT=8766 \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub#v0.10.0
```

Or in the project's `.mcp.json`; see [`mcp.json.example`](mcp.json.example). The client namespaces each
server's tools, as in `mcp__portal-staging__portal_item`. To switch, name the server in the request, and
call `portal_whoami` to confirm which portal answered. `/mcp` in Claude Code lists the servers, their state,
and reconnects one after a config change.

**Watch the env files in the working directory.** The server reads `.dev.vars` and `.env` from the working
directory. If the production server is missing a variable, it can take it from the staging file sitting in
the same folder. Give every server all the variables it needs, and do not launch it from a folder holding
another portal's file.

To move an item from staging to production: read it with `portal_item` `action=data`, then
`portal_item_create` on production with the same type and data (for an Experience Builder app, pass
`resources=[{name: "config/config.json", text: <the file>}]`). For layers, export GeoJSON or CSV from
staging, then `portal_publish` `action=from_file`, up to 5 MB of text; larger goes up as an item first and
publishes by `item_id`. There is no cross-portal clone, and `portal_batch` runs within one process only.
Fix every layer URL in the JSON before you publish.

One env file per portal; see [`.env.example`](.env.example).

## Credentials and the token cache

- In the server config: a short-lived token only. If that config is committed to git, the token is exposed.
- `.dev.vars` for a password: gitignored, `chmod 600`, never inside `mcp.json`.
- `oauth` is the cleanest option for several portals: no secret in any config file.
- Never: a token or password in a README, a chat, a screenshot or an issue.
- The production account gets the narrowest role it can work with, and is not used by the staging server.

The OAuth cache is `~/.arcgis-web-mcp/tokens-<first 16 hex of sha256(portal)>.json`, file `0600` in a `0700`
directory, one file per portal. It is written in `oauth` mode only; `token` and `password` keep nothing on
disk. What invalidates it: a different `ARCGIS_PORTAL_URL` string, the portal refusing the refresh token, a
password change, revoking the OAuth app, or deleting the file. Warm it with one `portal_whoami` per server
after opening the client, and give each server its own `ARCGIS_OAUTH_PORT` (8765 and 8766) so two
interactive sign-ins never collide.

## What the server guarantees

- The token never travels in a URL: POST sends it in the body, GET in the `X-Esri-Authorization` header,
  because URLs end up in logs.
- Redirects are not followed: every request uses `redirect: "manual"`, and an SSO answer stops with a
  message, so the token never lands on a login page.
- Secrets are scrubbed: error messages and previews have tokens removed, any field named like a secret
  becomes `***`, and an error URL keeps only origin and path.
- A host allowlist runs before anything is sent: the portal, its owning system, the federated servers it
  reports, and `ARCGIS_EXTRA_HOSTS`. Any other host is refused by name.
- Deletes, overwrites, public sharing and credit-spending calls stop at `confirm_required` with a preview.
- Every write is audited as one JSON line: who, what, the outcome. Never tokens, never the call arguments.
- On the Worker the KV token is encrypted with AES-GCM, and each user is limited to 120 requests a minute.

## Known limits

- One portal per process. Two portals means two processes.
- No cross-portal clone; `portal_item_clone` stays inside one portal.
- A `token`-mode token is not renewed by the server.
- Binary uploads go through `portal_rest` as base64; there is no reading from your disk.
- No config reload: an env change needs a restart or a reconnect.
- A Dashboard on a build missing from the chart-schema table is refused by name rather than writing a
  schema that build cannot read.
- ArcGIS Online and Enterprise are not identical; a workflow tested on one can need a change on the other.

## Files in this folder

- [`README.md`](README.md) — this manual.
- [`README.ar.md`](README.ar.md) — the same manual in Arabic.
- [`.env.example`](.env.example) — one portal's env file. Copy it once per portal.
- [`mcp.json.example`](mcp.json.example) — two portals registered as two MCP servers.
